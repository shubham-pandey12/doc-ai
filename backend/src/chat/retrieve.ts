import { config } from '../config.js';
import { EMBED_SPACE, db } from '../db.js';
import { embedQueries } from '../ingest/embed.js';
import type { Intent } from './intent.js';
import { rerankScores } from './reranker.js';

/**
 * Retrieval makes no LLM calls; the answer is the only one per question.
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
 * Whole-document questions ("summarise the contract") read the document's opening sections plus
 * the best search hits; comparisons search each compared item separately.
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
/** Whole-document questions: how much of each document's opening is read. */
const WHOLE_DOC_CHUNKS = 6;
const WHOLE_DOC_CHARS = 7000;
const WHOLE_DOC_MAX_DOCS = 3;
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

function vectorSearch(userId: string, query: Float32Array, k: number): { id: number; similarity: number }[] {
  const rows = db
    .prepare(
      `SELECT rowid, distance FROM chunks_vec
       WHERE embedding MATCH ? AND user_id = ? AND k = ?
       ORDER BY distance`,
    )
    .all(new Uint8Array(query.buffer, query.byteOffset, query.byteLength), userId, k) as {
    rowid: number;
    distance: number;
  }[];
  return rows.map((r) => ({ id: Number(r.rowid), similarity: 1 - r.distance }));
}

/**
 * Searches the questions written for each chunk at upload (enrichment) and returns each chunk's
 * best match. A user's wording often matches one of these far better than the document text.
 */
function questionSearch(userId: string, query: Float32Array, k: number): { id: number; similarity: number }[] {
  const hits = db
    .prepare(
      `SELECT q.chunk_id AS chunk_id, v.distance AS distance
       FROM (SELECT rowid, distance FROM questions_vec WHERE embedding MATCH ? AND user_id = ? AND k = ?) v
       JOIN chunk_questions q ON q.id = v.rowid
       WHERE q.user_id = ?
       ORDER BY v.distance`,
    )
    .all(new Uint8Array(query.buffer, query.byteOffset, query.byteLength), userId, k, userId) as {
    chunk_id: number;
    distance: number;
  }[];
  const best = new Map<number, number>();
  for (const h of hits) if (!best.has(Number(h.chunk_id))) best.set(Number(h.chunk_id), 1 - h.distance);
  return [...best.entries()].map(([id, similarity]) => ({ id, similarity }));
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

function keywordSearch(userId: string, query: string, k: number): number[] {
  const match = toFtsQuery(query);
  if (!match) return [];
  try {
    const rows = db
      .prepare(
        `SELECT rowid FROM chunks_fts
         WHERE chunks_fts MATCH ? AND user_id = ?
         ORDER BY bm25(chunks_fts, 1.0, 0.6, 0.4) LIMIT ?`,
      )
      .all(match, userId, k) as { rowid: number }[];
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
function isFollowUp(question: string): boolean {
  if (FOLLOW_UP_START.test(question.trim())) return true;
  if (!PRONOUN.test(question)) return false;
  const content = (question.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length > 2 && !QUESTION_WORDS.has(w));
  return content.length <= 2;
}

/**
 * Follow-ups ("and for AWS?", "when does it start?") are searched with the previous question as
 * context. Standalone questions are not, so they aren't polluted by an unrelated earlier topic.
 */
export function buildSearchQueries(question: string, history: HistoryTurn[]): string[] {
  const previous = [...history].reverse().find((m) => m.role === 'user')?.content.trim();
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

export function diversify(candidates: RetrievedPassage[], limit: number, perDocCap = PER_DOC_CAP): RetrievedPassage[] {
  const kept: { p: RetrievedPassage; t: Set<string>; n: string }[] = [];
  const perDoc = new Map<string, number>();
  for (const p of candidates) {
    if ((perDoc.get(p.documentId) ?? 0) >= perDocCap) continue;
    const t = tokens(p.text);
    const n = numbersOf(p.text);
    // Overlapping chunks repeat the same text; keep the better-ranked one only. Near-identical
    // passages with different figures (two versions of a price table, Q1 vs Q2 rows) are both kept.
    if (kept.some((k) => k.n === n && overlap(k.t, t) > 0.85)) continue;
    kept.push({ p, t, n });
    perDoc.set(p.documentId, (perDoc.get(p.documentId) ?? 0) + 1);
    if (kept.length >= limit) break;
  }
  return kept.map((k) => k.p);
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

/** The opening chunks of each document, in reading order, within a character budget. */
function openingPassages(userId: string, documentIds: string[]): RetrievedPassage[] {
  const out: RetrievedPassage[] = [];
  const perDocBudget = Math.floor(WHOLE_DOC_CHARS / Math.max(1, documentIds.length));
  for (const docId of documentIds) {
    const rows = db
      .prepare(
        `SELECT c.id, c.document_id, d.filename, c.heading_path, c.kind, c.page_start, c.page_end, c.text
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE c.document_id = ? AND c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ?
         ORDER BY c.idx LIMIT ?`,
      )
      .all(docId, userId, userId, EMBED_SPACE, WHOLE_DOC_CHUNKS) as unknown as ChunkRow[];
    let used = 0;
    for (const r of rows) {
      if (used > 0 && used + r.text.length > perDocBudget) break;
      used += r.text.length;
      out.push(toPassage(r, null));
    }
  }
  return out;
}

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
  options: { documentIds?: string[]; history?: HistoryTurn[]; intent?: Intent } = {},
): Promise<RetrievalResult> {
  const t0 = Date.now();
  const { documentIds } = options;
  const intent: Intent = options.intent ?? { kind: 'lookup' };
  const filtered = Boolean(documentIds && documentIds.length > 0);
  // A document filter is applied after KNN, so look further when one is set.
  const k = filtered ? CANDIDATES * 4 : CANDIDATES;
  const comparing = intent.kind === 'compare';

  // Small scopes are read whole and the answer model decides whether they answer the question.
  // No pre-LLM refusal here: measured on a resume, related short questions ("skills" 0.58, "total
  // number of companies" 0.57) and unrelated ones ("his salary" 0.57, "weather today" 0.53) overlap
  // in both vector similarity and reranker score, so any threshold refuses answerable questions.
  // The cost is one LLM call for an unrelated question in a small library.
  const whole = wholeScope(userId, documentIds, intent.namedDocuments ?? []);
  if (whole) return whole;

  const queries = [...buildSearchQueries(question, options.history ?? []), ...(intent.parts ?? [])];
  const vectors = await embedQueries(queries);
  const t1 = Date.now();

  const similarity = new Map<number, number>();
  const questionSimilarity = new Map<number, number>();
  const fused = new Map<number, number>();
  const addList = (ids: number[]) =>
    ids.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

  queries.forEach((query, i) => {
    const vecHits = vectorSearch(userId, vectors[i]!, k);
    for (const h of vecHits) similarity.set(h.id, Math.max(similarity.get(h.id) ?? 0, h.similarity));
    addList(vecHits.map((h) => h.id));
    addList(keywordSearch(userId, query, k));
    const qHits = questionSearch(userId, vectors[i]!, k);
    for (const h of qHits) questionSimilarity.set(h.id, Math.max(questionSimilarity.get(h.id) ?? 0, h.similarity));
    addList(qHits.map((h) => h.id));
  });

  const rows = loadChunks(userId, [...fused.keys()], documentIds);
  const named = new Set(documentIdsByName(userId, intent.namedDocuments ?? []));
  const score = (id: number) => fused.get(id)! * (named.has(rows.get(id)!.document_id) ? NAMED_DOC_BOOST : 1);
  const ranked: RetrievedPassage[] = [...fused.keys()]
    .filter((id) => rows.has(id))
    .sort((a, b) => score(b) - score(a))
    .map((id) => toPassage(rows.get(id)!, similarity.get(id) ?? null));

  const aggregating = intent.kind === 'aggregate';
  const pool = aggregating
    ? diversify(ranked, AGGREGATE_POOL, AGGREGATE_DOC_CAP)
    : diversify(ranked, POOL, comparing ? COMPARE_DOC_CAP : PER_DOC_CAP);

  if (intent.kind === 'wholedoc') {
    return wholeDocument(userId, question, pool, documentIds, named, { queries: queries.length, embedMs: t1 - t0 });
  }

  if (pool.length === 0) {
    return { passages: [], closestMatches: [], notFound: true, confidence: 'none', debug: { reason: 'no candidates' } };
  }

  // Follow-ups are scored against the question with its context; everything else against the question itself.
  const followUp = !comparing && queries.length > 1 && queries[1]!.endsWith(`\n${question}`);
  const scores = await rerankScores(followUp ? queries[1]! : question, pool.map(rerankText));
  const t2 = Date.now();

  const finalK = comparing ? COMPARE_K : aggregating ? AGGREGATE_K : FINAL_K;
  const bestSimilarity = Math.max(0, ...pool.map((p) => p.similarity ?? 0));
  const bestQuestion = Math.max(0, ...pool.map((p) => questionSimilarity.get(p.chunkId) ?? 0));
  // A near-identical indexed question is strong evidence on its own.
  const matchesQuestion = bestQuestion >= config.MIN_QUESTION_SCORE;
  let ordered: RetrievedPassage[];
  let confidence: Confidence;
  if (scores) {
    pool.forEach((p, i) => (p.relevance = scores[i]!));
    ordered = [...pool].sort((a, b) => b.relevance! - a.relevance!);
    const best = ordered[0]!.relevance!;
    // Refuse without an LLM call only when every signal says the documents are unrelated.
    if (best >= HIGH_RELEVANCE) confidence = 'high';
    else if (best >= config.MIN_RERANK_SCORE || bestSimilarity >= config.MIN_SCORE || matchesQuestion) confidence = 'medium';
    else confidence = 'none';
  } else {
    // Reranker unavailable: fused order; similarity is the only semantic signal left.
    ordered = pool;
    confidence = bestSimilarity >= config.MIN_SCORE || matchesQuestion ? 'medium' : 'none';
  }

  let passages = confidence === 'none' ? [] : ordered.slice(0, finalK);
  let coverage: RetrievalResult['coverage'];
  if (aggregating && passages.length > 0) {
    const expanded = expandSections(userId, passages, ordered.slice(finalK));
    passages = expanded.passages;
    coverage = expanded.partial ? 'partial' : 'full';
  }
  const notFound = passages.length === 0;

  const debug = {
    intent: intent.kind,
    queries: queries.length,
    candidates: fused.size,
    pool: pool.length,
    reranked: Boolean(scores),
    confidence,
    ...(coverage ? { coverage, passages: passages.length } : {}),
    bestSimilarity: Number(bestSimilarity.toFixed(3)),
    bestQuestion: Number(bestQuestion.toFixed(3)),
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
 * reading order, then the other hits, within a character budget. Partial when something relevant
 * did not fit, so the answer can say it may be incomplete.
 */
function expandSections(
  userId: string,
  top: RetrievedPassage[],
  rest: RetrievedPassage[],
): { passages: RetrievedPassage[]; partial: boolean } {
  const sections: { documentId: string; headingPath: string }[] = [];
  for (const p of top) {
    if (sections.length >= AGGREGATE_SECTIONS) break;
    if (!sections.some((s) => s.documentId === p.documentId && s.headingPath === p.headingPath)) {
      sections.push({ documentId: p.documentId, headingPath: p.headingPath });
    }
  }
  const out: RetrievedPassage[] = [];
  const seen = new Set<number>();
  let used = 0;
  let partial = false;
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
         ORDER BY c.idx`,
      )
      .all(s.documentId, s.headingPath, userId, userId, EMBED_SPACE) as unknown as ChunkRow[];
    let prev: RetrievedPassage | null = null;
    for (const r of rows) {
      const base = toPassage(r, null);
      const p = prev && prev.kind === 'prose' && base.kind === 'prose' ? { ...base, text: trimOverlap(prev.text, base.text) } : base;
      if (!add(p)) {
        partial = true;
        break;
      }
      prev = base;
    }
  }
  for (const p of top) if (!add(p)) partial = true;
  // Hits that were relevant but beyond the passage limit: coverage is not complete.
  if (rest.some((p) => !seen.has(p.chunkId) && (p.relevance ?? -Infinity) >= config.MIN_RERANK_SCORE)) partial = true;
  return { passages: out, partial };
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
    const text = prev && prev.documentId === r.document_id ? trimOverlap(prev.text, r.text) : r.text;
    if (!text.trim()) continue;
    passages.push({ ...toPassage(r, null), text });
  }
  if (passages.reduce((n, p) => n + p.text.length, 0) > limit) return null;
  const debug = { intent: 'whole-scope', documents: new Set(rows.map((r) => r.document_id)).size, passages: passages.length, chars: size.n };
  console.log('[retrieve]', JSON.stringify(debug));
  return { passages, closestMatches: [], notFound: false, confidence: 'high', debug };
}

/**
 * Whole-document questions read the target documents from the start (where titles, parties,
 * purpose and summaries usually are) plus the best search hits from anywhere in them.
 * Target: documents named in the question, else the selected ones, else those search ranks best.
 */
function wholeDocument(
  userId: string,
  question: string,
  pool: RetrievedPassage[],
  documentIds: string[] | undefined,
  named: Set<string>,
  info: Record<string, unknown>,
): RetrievalResult {
  const scope = documentIds && documentIds.length > 0 ? new Set(documentIds) : null;
  let targets = [...named].filter((id) => !scope || scope.has(id));
  if (targets.length === 0 && scope && scope.size <= WHOLE_DOC_MAX_DOCS) targets = [...scope];
  if (targets.length === 0) {
    const ranked = [...new Set(pool.map((p) => p.documentId))];
    // "What are these documents about?" covers several; otherwise the best match.
    const plural = /\b(?:documents|files|docs|pdfs)\b/i.test(question);
    targets = ranked.slice(0, plural ? WHOLE_DOC_MAX_DOCS : 1);
  }
  targets = targets.slice(0, WHOLE_DOC_MAX_DOCS);

  const opening = openingPassages(userId, targets);
  const seen = new Set(opening.map((p) => p.chunkId));
  const hits = pool.filter((p) => targets.includes(p.documentId) && !seen.has(p.chunkId)).slice(0, 2);
  const passages = [...opening, ...hits];
  const notFound = passages.length === 0;
  console.log('[retrieve]', JSON.stringify({ intent: 'wholedoc', documents: targets.length, passages: passages.length, ...info }));
  return {
    passages,
    closestMatches: [],
    notFound,
    confidence: notFound ? 'none' : 'high',
    debug: { intent: 'wholedoc', documents: targets.length, ...info },
  };
}
