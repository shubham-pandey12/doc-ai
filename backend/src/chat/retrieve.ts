import { config } from '../config.js';
import { EMBED_SPACE, db } from '../db.js';
import { embedQueries } from '../ingest/embed.js';
import { identifiersIn, mentionsDocumentTitle, type Intent } from './intent.js';
import { rerankScores } from './reranker.js';

/**
 * Retrieval makes no generation calls.
 *
 *   1. queries: the question, plus "previous question + question" for follow-ups ("and for Q2?"),
 *      embedded together in one request (cached)
 *   2. per query: vector KNN (sqlite-vec, partitioned by user) + BM25 (FTS5)
 *   3. reciprocal-rank fusion across all lists
 *   4. near-duplicate removal and a per-document cap
 *   5. local cross-encoder rerank: orders the passages
 *   6. confidence from every signal (reranker score, vector similarity). Only when ALL of them say
 *      "unrelated" is the answer "not found" without an LLM call. Otherwise the answer model
 *      decides whether the passages answer the question — it understands synonyms and intent
 *      ("college" = "Institute") — and the grounding guard checks what it writes.
 *
 * Whole-document questions read the target documents in order. Search identifies a target only
 * when the document isn't explicit. Comparisons search each compared item separately.
 *
 * Every query is filtered by user_id twice (index partition + SQL join), and only ready documents
 * indexed in the current embedding space are searchable.
 */

export interface RetrievedPassage {
  chunkId: number;
  documentId: string;
  filename: string;
  headingPath: string;
  kind: 'prose' | 'table';
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  /** Cosine similarity (0..1) of the best query and the chunk, when found by vector search. */
  similarity: number | null;
  /** Cross-encoder relevance logit (> 0 ≈ answers the question), null when not reranked. */
  relevance: number | null;
}

export type Confidence = 'high' | 'medium' | 'none';

export interface RetrievalResult {
  passages: RetrievedPassage[];
  closestMatches: RetrievedPassage[];
  notFound: boolean;
  /** high: a passage clearly answers it; medium: related passages, the answer model decides. */
  confidence: Confidence;
  /** partial: a count/list question whose matching passages did not all fit; the answer says so. */
  coverage?: 'full' | 'partial';
  summaryCoverage?: {
    passagesRead: number;
    totalPassages: number;
    unindexedPages: number;
  };
  debug: Record<string, unknown>;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

const CANDIDATES = 30;
const RRF_K = 60;
/** Passages the reranker scores: about 0.4 s on CPU (it costs ~30 ms per passage). */
const POOL = 12;
const FINAL_K = 6;
const PER_DOC_CAP = 4;
/** Comparisons need passages for every compared item. */
const COMPARE_K = 8;
const COMPARE_DOC_CAP = 6;
/** Count / list / total questions: more passages, and whole sections around the best hits. */
const AGGREGATE_POOL = 24;
const AGGREGATE_K = 12;
const AGGREGATE_DOC_CAP = 12;
const AGGREGATE_SECTIONS = 3;
const AGGREGATE_CHARS = 16000;
/** Bounded input for one summary request, including room for each passage's metadata. */
const SUMMARY_INPUT_BYTES = 96_000;
/** Reranker score at which a passage clearly answers the question. */
const HIGH_RELEVANCE = 0;
/** Named documents ("in the contract, …") get their chunks moved up the fused ranking. */
const NAMED_DOC_BOOST = 1.5;

interface ChunkRow {
  id: number;
  document_id: string;
  filename: string;
  heading_path: string;
  kind: 'prose' | 'table';
  page_start: number | null;
  page_end: number | null;
  text: string;
}

function loadChunks(userId: string, ids: number[], documentIds?: string[]): Map<number, ChunkRow> {
  if (ids.length === 0) return new Map();
  const docFilter = documentIds && documentIds.length > 0 ? `AND d.id IN (${documentIds.map(() => '?').join(',')})` : '';
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, d.filename, c.heading_path, c.kind, c.page_start, c.page_end, c.text
       FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.id IN (${ids.map(() => '?').join(',')})
         AND c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ? ${docFilter}`,
    )
    .all(...ids, userId, userId, EMBED_SPACE, ...(documentIds ?? [])) as unknown as ChunkRow[];
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * The selected documents' chunks, as a SQL filter on a rowid column: search ranks within the
 * selection, so the rest of the library can never crowd a selected document out of the top k.
 */
function scopeFilter(column: string, userId: string, documentIds?: string[]): { sql: string; args: string[] } {
  if (!documentIds || documentIds.length === 0) return { sql: '', args: [] };
  return {
    sql: `AND ${column} IN (SELECT id FROM chunks WHERE user_id = ? AND document_id IN (${documentIds.map(() => '?').join(',')}))`,
    args: [userId, ...documentIds],
  };
}

function vectorSearch(userId: string, query: Float32Array, k: number, documentIds?: string[]): { id: number; similarity: number }[] {
  const blob = new Uint8Array(query.buffer, query.byteOffset, query.byteLength);
  const scope = scopeFilter('rowid', userId, documentIds);
  // With a selection: exact distances over the selected chunks only (bounded by the selection),
  // instead of a library-wide nearest-neighbour search filtered afterwards.
  const rows = (
    scope.sql
      ? db
          .prepare(
            `SELECT rowid, vec_distance_cosine(embedding, ?) AS distance FROM chunks_vec
             WHERE user_id = ? ${scope.sql}
             ORDER BY distance LIMIT ?`,
          )
          .all(blob, userId, ...scope.args, k)
      : db
          .prepare(
            `SELECT rowid, distance FROM chunks_vec
             WHERE embedding MATCH ? AND user_id = ? AND k = ?
             ORDER BY distance`,
          )
          .all(blob, userId, k)
  ) as { rowid: number; distance: number }[];
  return rows.map((r) => ({ id: Number(r.rowid), similarity: 1 - r.distance }));
}

const STOPWORDS = new Set(
  'a an and are as at be by can do does for from how i in is it its me my of on or our the this to was we what when where which who why will with you your'.split(
    ' ',
  ),
);

/** User text never reaches FTS5 syntax: each term is quoted, then OR-ed. */
export function toFtsQuery(text: string): string | null {
  const terms = [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.,$%-]*/gu) ?? [])
        .map((t) => t.replace(/[.,]+$/, ''))
        .filter((t) => t.length > 1 && !STOPWORDS.has(t)),
    ),
  ].slice(0, 24);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}

function keywordSearch(userId: string, query: string, k: number, documentIds?: string[]): number[] {
  const match = toFtsQuery(query);
  if (!match) return [];
  const scope = scopeFilter('rowid', userId, documentIds);
  try {
    const rows = db
      .prepare(
        `SELECT rowid FROM chunks_fts
         WHERE chunks_fts MATCH ? AND user_id = ? ${scope.sql}
         ORDER BY bm25(chunks_fts, 1.0, 0.6, 0.4) LIMIT ?`,
      )
      .all(match, userId, ...scope.args, k) as { rowid: number }[];
    return rows.map((r) => Number(r.rowid));
  } catch (err) {
    console.warn('[retrieve] keyword search failed:', (err as Error).message);
    return [];
  }
}

/** Openers that continue the previous question ("and for contractors?", "what about Q2?"). */
const FOLLOW_UP_START = /^(and|but|also|so|then|what about|how about|same for|why|how come)\b/i;
const PRONOUN = /\b(it|its|that|this|those|these|they|them|their|there|he|she|his|her|him|former|latter|above|previous)\b/i;
const QUESTION_WORDS = new Set(
  ('what which who whom whose when where why how is are was were do does did can could would should will the a an of ' +
    'to in on for from with about and or does me tell give show list it its that this those these they them their there ' +
    'he she his her him former latter above previous much many').split(' '),
);

/**
 * A pronoun makes a question a follow-up only when the question has no referent of its own:
 * "what is his name?" (nothing but the pronoun) is; "when does the refund policy apply and what
 * does it cover?" ("it" = the refund policy) is not.
 */
const REVISION = /^(?:now )?(?:(?:can|could|would) you |please )?(?:summari[sz]e|simplify|rephrase|rewrite|reword|shorten|explain|put)(?: (?:it|them|this|that|the above|(?:your|the) (?:last |previous )?(?:answer|response)|what you (?:just )?said))?(?: (?:again|simply|more simply|briefly|like i(?:'m| am) (?:five|5)|in (?:an? )?(?:short|simple|plain|easy|simple and easy) (?:words|terms|language|way)|in (?:plain English|one sentence|bullet points|bullets)))?[\s.!?]*$/i;

/** "Make it shorter", "explain that simply": a request about the previous answer, not a search topic. */
function revisesPreviousAnswer(question: string): boolean {
  return REVISION.test(question) ||
    /^(?:make (?:it|this|that) )?(?:shorter|simpler|easier to understand|more concise|in (?:plain English|bullet points|one sentence))[\s.!?]*$/i.test(question);
}

function isFollowUp(question: string): boolean {
  if (FOLLOW_UP_START.test(question.trim())) return true;
  if (/^(?:does|did|will|would|can|could|is|was|are|were|when does|who does)\s+(?:it|this|that|they|those|these)\b/i.test(question)) return true;
  if (!PRONOUN.test(question)) return false;
  const content = (question.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length > 2 && !QUESTION_WORDS.has(w));
  return content.length <= 2;
}

/**
 * Follow-ups ("and for AWS?", "when does it start?") are searched with the previous question as
 * context. Standalone questions are not, so they aren't polluted by an unrelated earlier topic.
 */
export function buildSearchQueries(question: string, history: HistoryTurn[]): string[] {
  const previous = [...history].reverse().find((m) => m.role === 'user' && !revisesPreviousAnswer(m.content))?.content.trim();
  // Only real follow-ups: a short standalone question ("name", "skills") is not one.
  if (!previous || !isFollowUp(question)) return [question];
  return [question, `${previous.slice(0, 500)}\n${question}`];
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

const numbersOf = (text: string) => [...new Set(text.match(/\d[\d,.]*/g) ?? [])].sort().join(' ');

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

export function diversify(
  candidates: RetrievedPassage[],
  limit: number,
  perDocCap = PER_DOC_CAP,
  keepAcrossDocuments = false,
): RetrievedPassage[] {
  const kept: { p: RetrievedPassage; t: Set<string>; n: string }[] = [];
  const perDoc = new Map<string, number>();
  for (const p of candidates) {
    if ((perDoc.get(p.documentId) ?? 0) >= perDocCap) continue;
    const t = tokens(p.text);
    const n = numbersOf(p.text);
    // Overlapping chunks repeat the same text; keep the better-ranked one only. Near-identical
    // passages with different figures (two versions of a price table, Q1 vs Q2 rows) are both kept.
    if (kept.some((k) =>
      (!keepAcrossDocuments || k.p.documentId === p.documentId) && k.n === n && overlap(k.t, t) > 0.85,
    )) continue;
    kept.push({ p, t, n });
    perDoc.set(p.documentId, (perDoc.get(p.documentId) ?? 0) + 1);
    if (kept.length >= limit) break;
  }
  return kept.map((k) => k.p);
}

function prioritizeComparedFiles(passages: RetrievedPassage[], filenames: string[]): RetrievedPassage[] {
  const firstByFile = filenames.flatMap((filename) => {
    const first = passages.find((p) => p.filename === filename);
    return first ? [first] : [];
  });
  const selected = new Set(firstByFile.map((p) => p.chunkId));
  return [...firstByFile, ...passages.filter((p) => !selected.has(p.chunkId))];
}

/** The reranker sees where a chunk sits ("Policy › 3. Stipend"), like the embedder does. */
const rerankText = (p: RetrievedPassage) => (p.headingPath ? `${p.headingPath}\n${p.text}` : p.text);

const toPassage = (r: ChunkRow, similarity: number | null): RetrievedPassage => ({
  chunkId: r.id,
  documentId: r.document_id,
  filename: r.filename,
  headingPath: r.heading_path,
  kind: r.kind,
  pageStart: r.page_start,
  pageEnd: r.page_end,
  text: r.text,
  similarity,
  relevance: null,
});

/** Filenames → ids of the user's ready documents (for documents named in the question). */
function documentIdsByName(userId: string, filenames: string[]): string[] {
  if (filenames.length === 0) return [];
  return (
    db
      .prepare(
        `SELECT id FROM documents WHERE user_id = ? AND status = 'ready' AND filename IN (${filenames.map(() => '?').join(',')})`,
      )
      .all(userId, ...filenames) as { id: string }[]
  ).map((r) => r.id);
}

export async function retrievePassages(
  userId: string,
  question: string,
  options: {
    documentIds?: string[];
    history?: HistoryTurn[];
    intent?: Intent;
    recovery?: boolean;
    keywordOnly?: boolean;
    rewrites?: string[];
  } = {},
): Promise<RetrievalResult> {
  const t0 = Date.now();
  const intent: Intent = options.intent ?? { kind: 'lookup' };
  let { documentIds } = options;
  const comparing = intent.kind === 'compare';
  const explicitFiles = intent.explicitDocuments ?? (intent.namedDocuments ?? []).filter((file) => mentionsDocumentTitle(question, file));
  if (explicitFiles.length >= (comparing ? 2 : 1)) {
    const explicitIds = documentIdsByName(userId, explicitFiles)
      .filter((id) => !documentIds?.length || documentIds.includes(id));
    if (explicitIds.length < explicitFiles.length) {
      return { passages: [], closestMatches: [], notFound: true, confidence: 'none', debug: { reason: 'named document outside scope' } };
    }
    documentIds = explicitIds;
  }
  const filtered = Boolean(documentIds && documentIds.length > 0);
  const named = new Set(documentIdsByName(userId, intent.namedDocuments ?? []));
  const summarizing = intent.kind === 'wholedoc';
  if (summarizing) {
    const namedInScope = [...named].filter((id) => !filtered || documentIds!.includes(id));
    const explicit = namedInScope.length > 0 ? namedInScope : documentIds;
    if (explicit?.length) return wholeDocument(userId, explicit);

    const available = db.prepare("SELECT id FROM documents WHERE user_id = ? AND status = 'ready' AND embed_space = ? ORDER BY filename COLLATE NOCASE, id")
      .all(userId, EMBED_SPACE) as { id: string }[];
    if (available.length <= 1 || /\b(?:documents|files|docs|pdfs)\b/i.test(question)) {
      return wholeDocument(userId, available.map((d) => d.id));
    }
  }
  const recovery = options.recovery ?? false;
  const k = recovery ? CANDIDATES * 2 : CANDIDATES;
  const identifiers = summarizing ? [] : identifiersIn(question).slice(0, 4);

  // Small scopes are read whole and the answer model decides whether they answer the question.
  // No pre-LLM refusal here: measured on a resume, related short questions ("skills" 0.58, "total
  // number of companies" 0.57) and unrelated ones ("his salary" 0.57, "weather today" 0.53) overlap
  // in both vector similarity and reranker score, so any threshold refuses answerable questions.
  // The cost is one LLM call for an unrelated question in a small library.
  const whole = summarizing || identifiers.length > 0 ? null : wholeScope(userId, documentIds, intent.namedDocuments ?? []);
  if (whole) return whole;

  const queries = [...buildSearchQueries(question, options.history ?? []), ...(intent.parts ?? [])];
  const followUpQuery = !comparing && queries[1]?.endsWith(`\n${question}`) ? queries[1] : undefined;
  const rewrites = (options.rewrites ?? []).filter((q) => !queries.includes(q));
  if (recovery) {
    const focused = question.match(/[\p{L}\p{N}][\p{L}\p{N}\u2010-\u2015-]*/gu)
      ?.filter((word) => !QUESTION_WORDS.has(word.toLowerCase())).join(' ');
    if (focused && !queries.includes(focused)) queries.push(focused);
  }
  for (const rewrite of rewrites) {
    if (!queries.includes(rewrite)) queries.push(rewrite);
  }
  // Embeddings down (outage, quota): search by keywords alone. The reranker still judges every
  // candidate; without it there is no meaning-based signal left and the question is refused.
  let vectors: Float32Array[] | null = null;
  let embeddingUnavailable = options.keywordOnly ?? false;
  try {
    if (!embeddingUnavailable) vectors = await embedQueries(userId, queries);
  } catch (err) {
    // Only a provider failure (an HTTP status, or a timeout reported as 504) falls back; a local
    // bug must surface, not silently turn into keyword-only search.
    const status = (err as { status?: number }).status;
    if (typeof status !== 'number') throw err;
    embeddingUnavailable = true;
    console.warn(`[retrieve] embeddings unavailable, searching by keywords only: ${status}`);
  }
  const t1 = Date.now();

  const similarity = new Map<number, number>();
  const fused = new Map<number, number>();
  const rewrittenHits = new Set<number>();
  const rewriteSet = new Set(rewrites);
  const anchorIds = new Set(identifiers.flatMap((id) => keywordSearch(userId, id, k, documentIds)));
  const addList = (ids: number[]) =>
    ids.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

  queries.forEach((query, i) => {
    const vecHits = vectors ? vectorSearch(userId, vectors[i]!, k, documentIds) : [];
    for (const h of vecHits) similarity.set(h.id, Math.max(similarity.get(h.id) ?? 0, h.similarity));
    addList(vecHits.map((h) => h.id));
    const hits = keywordSearch(userId, query, k, documentIds);
    if (rewriteSet.has(query)) hits.forEach((id) => rewrittenHits.add(id));
    addList(hits);
  });
  addList([...anchorIds]);

  const rows = loadChunks(userId, [...fused.keys()], documentIds);
  const score = (id: number) => fused.get(id)! * (named.has(rows.get(id)!.document_id) ? NAMED_DOC_BOOST : 1);
  let ranked: RetrievedPassage[] = [...fused.keys()]
    .filter((id) => rows.has(id))
    .sort((a, b) => score(b) - score(a))
    .map((id) => toPassage(rows.get(id)!, similarity.get(id) ?? null));

  // Similar manuals often repeat the same procedure with different values. When the
  // named ID is found, retrieve its evidence instead of neighboring models' sections.
  const hasIdentifier = (p: RetrievedPassage) =>
    identifiersIn(`${p.filename} ${p.headingPath} ${p.text}`).some((id) => identifiers.includes(id));
  const anchored = identifiers.length > 0 ? ranked.filter(hasIdentifier) : [];
  if (anchored.length > 0 && !comparing) ranked = anchored;
  if (comparing && explicitFiles.length > 1) ranked = prioritizeComparedFiles(ranked, explicitFiles);

  const aggregating = intent.kind === 'aggregate';
  const pool = aggregating
    ? diversify(ranked, AGGREGATE_POOL, AGGREGATE_DOC_CAP)
    : diversify(ranked, recovery ? POOL * 2 : POOL, comparing || recovery ? COMPARE_DOC_CAP : PER_DOC_CAP, comparing);

  if (summarizing) {
    return wholeDocument(userId, pool[0] ? [pool[0].documentId] : []);
  }

  if (pool.length === 0) {
    return { passages: [], closestMatches: [], notFound: true, confidence: 'none', debug: { reason: 'no candidates', embeddingUnavailable } };
  }

  // The model sees the original question as well as alternate terminology that recovered matches.
  const originalQuery = followUpQuery ?? question;
  const rerankQuery = rewrites.length > 0 ? [originalQuery.slice(0, 600), ...rewrites].join('\n') : originalQuery;
  const scores = await rerankScores(rerankQuery, pool.map(rerankText));
  const t2 = Date.now();

  const finalK = comparing ? COMPARE_K : aggregating ? AGGREGATE_K : recovery ? COMPARE_K : FINAL_K;
  const bestSimilarity = Math.max(0, ...pool.map((p) => p.similarity ?? 0));
  let ordered: RetrievedPassage[];
  let confidence: Confidence;
  if (scores) {
    pool.forEach((p, i) => (p.relevance = scores[i]!));
    ordered = [...pool].sort((a, b) => b.relevance! - a.relevance!);
    const best = ordered[0]!.relevance!;
    // Refuse without an LLM call only when every signal says the documents are unrelated.
    if (best >= HIGH_RELEVANCE) confidence = 'high';
    else if (best >= config.MIN_RERANK_SCORE || bestSimilarity >= config.MIN_SCORE) confidence = 'medium';
    else confidence = 'none';
  } else {
    // Fused order. A rewritten lexical match can be sent for a grounded answer even
    // if both the embedding provider and the reranker are unavailable.
    ordered = pool;
    confidence = bestSimilarity >= config.MIN_SCORE || pool.some((p) => rewrittenHits.has(p.chunkId)) ? 'medium' : 'none';
  }

  if (anchored.length > 0 && confidence === 'none') confidence = 'medium';
  if (comparing && explicitFiles.length > 1) {
    ordered = prioritizeComparedFiles(ordered, explicitFiles);
  }

  let passages = confidence === 'none' ? [] : ordered.slice(0, finalK);
  let coverage: RetrievalResult['coverage'];
  if (aggregating && passages.length > 0 && identifiers.length === 0) {
    const expanded = expandSections(userId, passages);
    passages = expanded.passages;
    coverage = readsWholeScope(userId, passages, documentIds) ? 'full' : 'partial';
  }
  if (recovery && passages.length > 0 && !aggregating) {
    passages = expandSections(userId, passages, true).passages;
  }
  const notFound = passages.length === 0;

  const debug = {
    intent: intent.kind,
    queries: queries.length,
    candidates: fused.size,
    pool: pool.length,
    reranked: Boolean(scores),
    recovery,
    rewrittenQueries: rewrites.length,
    matchedIdentifier: anchored.length > 0,
    embeddingUnavailable,
    confidence,
    ...(coverage ? { coverage, passages: passages.length } : {}),
    bestSimilarity: Number(bestSimilarity.toFixed(3)),
    top: ordered.slice(0, 3).map((p) => ({
      doc: p.documentId.slice(0, 8),
      sim: p.similarity?.toFixed(3) ?? null,
      rel: p.relevance?.toFixed(2) ?? null,
    })),
    ms: { embed: t1 - t0, searchAndRerank: t2 - t1 },
  };
  console.log('[retrieve]', JSON.stringify(debug));

  return { passages, closestMatches: notFound ? ordered.slice(0, 3) : [], notFound, confidence, coverage, debug };
}

/**
 * Count / list / total questions: items are usually spread over a whole section (a table split
 * into row groups, a list across chunks). The sections of the best hits are read whole, in
 * reading order, then the other hits, within a character budget.
 */
function expandSections(userId: string, top: RetrievedPassage[], samePage = false): { passages: RetrievedPassage[] } {
  const sections: { documentId: string; headingPath: string; page: number | null }[] = [];
  for (const p of top) {
    if (sections.length >= AGGREGATE_SECTIONS) break;
    const page = samePage ? p.pageStart : null;
    if (!sections.some((s) => s.documentId === p.documentId && s.headingPath === p.headingPath && s.page === page)) {
      sections.push({ documentId: p.documentId, headingPath: p.headingPath, page });
    }
  }
  const out: RetrievedPassage[] = [];
  const seen = new Set<number>();
  let used = 0;
  const add = (p: RetrievedPassage): boolean => {
    if (seen.has(p.chunkId)) return true;
    if (used + p.text.length > AGGREGATE_CHARS) return false;
    seen.add(p.chunkId);
    used += p.text.length;
    out.push(p);
    return true;
  };
  // The best hits first, then the rest of their sections in reading order.
  for (const p of top.slice(0, AGGREGATE_SECTIONS)) add(p);
  for (const s of sections) {
    const rows = db
      .prepare(
        `SELECT c.id, c.document_id, d.filename, c.heading_path, c.kind, c.page_start, c.page_end, c.text
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE c.document_id = ? AND c.heading_path = ? AND c.user_id = ? AND d.user_id = ?
           AND d.status = 'ready' AND d.embed_space = ?
           AND (? IS NULL OR c.page_start = ?)
         ORDER BY c.idx`,
      )
      .all(s.documentId, s.headingPath, userId, userId, EMBED_SPACE, s.page, s.page) as unknown as ChunkRow[];
    let prev: RetrievedPassage | null = null;
    for (const r of rows) {
      const base = toPassage(r, null);
      const p = prev && prev.kind === 'prose' && base.kind === 'prose' ? { ...base, text: trimOverlap(prev.text, base.text) } : base;
      if (!add(p)) break;
      prev = base;
    }
  }
  for (const p of top) add(p);
  return { passages: out };
}

/**
 * A count or total is complete only if every chunk of the scope (the selected documents, or the
 * whole library) was read. Search cannot show that a section it never surfaced holds no item, and
 * the reranker's scores cannot either, so anything less is partial and the answer says so.
 */
function readsWholeScope(userId: string, passages: RetrievedPassage[], documentIds?: string[]): boolean {
  const scoped = documentIds && documentIds.length > 0;
  const { n } = db
    .prepare(
      `SELECT COUNT(*) AS n FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ?
         ${scoped ? `AND d.id IN (${documentIds.map(() => '?').join(',')})` : ''}`,
    )
    .get(userId, userId, EMBED_SPACE, ...(scoped ? documentIds : [])) as { n: number };
  return new Set(passages.map((p) => p.chunkId)).size >= n;
}

/** Removes the start of `next` that repeats the end of `prev` (chunks overlap by up to ~200 chars). */
export function trimOverlap(prev: string, next: string): string {
  const max = Math.min(prev.length, next.length, 400);
  for (let n = max; n >= 20; n--) {
    // Never empties a chunk: one wholly repeated in the previous one is kept as it is.
    if (prev.endsWith(next.slice(0, n))) return next.slice(n).trimStart() || next;
  }
  return next;
}

/**
 * Small scopes are read whole: every chunk of every document in scope, in reading order. Scope is
 * the selected documents, else the documents named in the question, else all ready documents.
 * Returns null when the scope is larger than WHOLE_CONTEXT_MAX_CHARS (search is used instead).
 */
function wholeScope(userId: string, documentIds: string[] | undefined, namedFiles: string[]): RetrievalResult | null {
  const limit = config.WHOLE_CONTEXT_MAX_CHARS;
  if (limit <= 0) return null;
  let scope = documentIds && documentIds.length > 0 ? documentIds : undefined;
  if (!scope) {
    const named = documentIdsByName(userId, namedFiles);
    if (named.length > 0) scope = named;
  }
  const docFilter = scope ? `AND d.id IN (${scope.map(() => '?').join(',')})` : '';
  const base = `FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ? ${docFilter}`;
  const args = [userId, userId, EMBED_SPACE, ...(scope ?? [])];
  const size = db.prepare(`SELECT COALESCE(SUM(LENGTH(c.text)), 0) AS n, COUNT(*) AS c ${base}`).get(...args) as {
    n: number;
    c: number;
  };
  // Overlap between chunks is removed before measuring, so the check counts what is actually sent.
  // (Overlap is at most ~200 characters per chunk: anything above that cannot fit.)
  if (size.c === 0 || size.n - size.c * 400 > limit) return null;

  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, d.filename, c.heading_path, c.kind, c.page_start, c.page_end, c.text
       ${base} ORDER BY d.filename COLLATE NOCASE, c.document_id, c.idx`,
    )
    .all(...args) as unknown as ChunkRow[];
  const passages: RetrievedPassage[] = [];
  for (const r of rows) {
    const prev = passages[passages.length - 1];
    const text = prev?.kind === 'prose' && r.kind === 'prose' && prev.documentId === r.document_id && prev.pageEnd === r.page_start
      ? trimOverlap(prev.text, r.text) : r.text;
    if (!text.trim()) continue;
    passages.push({ ...toPassage(r, null), text });
  }
  if (passages.reduce((n, p) => n + p.text.length, 0) > limit) return null;
  const debug = { intent: 'whole-scope', documents: new Set(rows.map((r) => r.document_id)).size, passages: passages.length, chars: size.n };
  console.log('[retrieve]', JSON.stringify(debug));
  return { passages, closestMatches: [], notFound: false, confidence: 'high', debug };
}

function wholeDocument(userId: string, documentIds: string[]): RetrievalResult {
  const rows = documentIds.length === 0 ? [] : db.prepare(
    `SELECT c.id, c.document_id, c.page_start, c.page_end, d.pages,
            length(CAST(c.text AS BLOB)) + length(CAST(c.heading_path AS BLOB)) +
            length(CAST(d.filename AS BLOB)) + 128 AS bytes
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ?
       AND d.id IN (${documentIds.map(() => '?').join(',')})
     ORDER BY d.filename COLLATE NOCASE, d.id, c.idx`,
  ).all(userId, userId, EMBED_SPACE, ...documentIds) as unknown as {
    id: number; document_id: string; page_start: number | null; page_end: number | null; pages: number | null; bytes: number;
  }[];

  // Measure pages without any indexed text independently of the model's input budget.
  const indexed = new Map<string, { pages: number; seen: Set<number> }>();
  for (const row of rows) {
    if (row.pages == null || row.page_start == null || row.page_end == null) continue;
    const doc = indexed.get(row.document_id) ?? { pages: row.pages, seen: new Set<number>() };
    if (!indexed.has(row.document_id)) indexed.set(row.document_id, doc);
    for (let page = row.page_start; page <= Math.min(row.page_end, doc.pages); page++) doc.seen.add(page);
  }
  const unindexedPages = [...indexed.values()].reduce((n, doc) => n + doc.pages - doc.seen.size, 0);

  let selected = rows;
  if (rows.reduce((n, row) => n + row.bytes, 0) > SUMMARY_INPUT_BYTES) {
    // Reserve the endpoints, then subdivide the gaps so the sample covers the full length.
    const chosen = new Set<number>();
    let remaining = SUMMARY_INPUT_BYTES;
    const add = (i: number) => {
      if (chosen.has(i) || rows[i]!.bytes > remaining) return;
      chosen.add(i);
      remaining -= rows[i]!.bytes;
    };
    add(0);
    add(rows.length - 1);
    const gaps = [{ first: 1, last: rows.length - 2 }];
    for (let i = 0; i < gaps.length && remaining > 128; i++) {
      const { first, last } = gaps[i]!;
      if (first > last) continue;
      const middle = Math.floor((first + last) / 2);
      add(middle);
      if (first < middle) gaps.push({ first, last: middle - 1 });
      if (middle < last) gaps.push({ first: middle + 1, last });
    }
    selected = rows.filter((_, i) => chosen.has(i));
  }
  const chunks = loadChunks(userId, selected.map((row) => row.id), documentIds);
  const passages = selected.flatMap((row) => {
    const chunk = chunks.get(row.id);
    return chunk ? [toPassage(chunk, null)] : [];
  });
  const summaryCoverage = { passagesRead: passages.length, totalPassages: rows.length, unindexedPages };
  const notFound = passages.length === 0;
  const debug = { intent: 'wholedoc', documents: documentIds.length, ...summaryCoverage };
  console.log('[retrieve]', JSON.stringify(debug));
  return {
    passages,
    closestMatches: [],
    notFound,
    confidence: notFound ? 'none' : 'high',
    summaryCoverage,
    debug,
  };
}
