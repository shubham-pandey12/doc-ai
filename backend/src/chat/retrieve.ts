import { config } from '../config.js';
import { EMBED_SPACE, db } from '../db.js';
import { embedQueries } from '../ingest/embed.js';
import { identifiersIn, type SearchIntent } from './intent.js';
import { rerankScores } from './reranker.js';
import { logger } from '../logger.js';

/**
 * Hybrid retrieval fuses scoped vector and keyword rankings, removes near-duplicates and
 * reranks the remaining passages. Small scopes can be read in full. Both search and
 * document reads use only the user's ready documents in the current embedding space.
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

interface SearchResult {
  passages: RetrievedPassage[];
  /** Weak matches use a shorter result set and a caveat in the agent tool response. */
  weakMatch?: boolean;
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

type ChunkRow = {
  id: number;
  document_id: string;
  filename: string;
  heading_path: string;
  kind: 'prose' | 'table';
  page_start: number | null;
  page_end: number | null;
  text: string;
};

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
    .all(...ids, userId, userId, EMBED_SPACE, ...(documentIds ?? [])) as ChunkRow[];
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
    logger.warn('retrieve', 'keyword search failed:', (err as Error).message);
    return [];
  }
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

export async function retrievePassages(
  userId: string,
  question: string,
  options: { documentIds?: string[]; intent?: SearchIntent } = {},
): Promise<SearchResult> {
  const t0 = Date.now();
  const { documentIds, intent = { kind: 'lookup' } } = options;
  const comparing = intent.kind === 'compare';
  const identifiers = identifiersIn(question).slice(0, 4);
  const whole = identifiers.length > 0 ? null : wholeScope(userId, documentIds);
  if (whole) return { passages: keywordMatchesFirst(whole, keywordSearch(userId, question, CANDIDATES, documentIds)) };

  const queries = [question, ...(intent.parts ?? [])];
  // If the embedding provider is unavailable, search by keywords and rerank the candidates.
  let vectors: Float32Array[] | null = null;
  let embeddingUnavailable = false;
  try {
    vectors = await embedQueries(userId, queries);
  } catch (err) {
    // Only a provider failure (an HTTP status, or a timeout reported as 504) falls back; a local
    // bug must surface, not silently turn into keyword-only search.
    const status = (err as { status?: number }).status;
    if (typeof status !== 'number') throw err;
    embeddingUnavailable = true;
    logger.warn('retrieve', `embeddings unavailable, searching by keywords only: ${status}`);
  }
  const t1 = Date.now();

  const similarity = new Map<number, number>();
  const fused = new Map<number, number>();
  const anchorIds = new Set(identifiers.flatMap((id) => keywordSearch(userId, id, CANDIDATES, documentIds)));
  const addList = (ids: number[]) =>
    ids.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

  queries.forEach((query, i) => {
    const vecHits = vectors ? vectorSearch(userId, vectors[i]!, CANDIDATES, documentIds) : [];
    for (const h of vecHits) similarity.set(h.id, Math.max(similarity.get(h.id) ?? 0, h.similarity));
    addList(vecHits.map((h) => h.id));
    addList(keywordSearch(userId, query, CANDIDATES, documentIds));
  });
  addList([...anchorIds]);

  const rows = loadChunks(userId, [...fused.keys()], documentIds);
  let ranked: RetrievedPassage[] = [...fused.keys()]
    .filter((id) => rows.has(id))
    .sort((a, b) => fused.get(b)! - fused.get(a)!)
    .map((id) => toPassage(rows.get(id)!, similarity.get(id) ?? null));

  // Similar manuals often repeat the same procedure with different values. When the
  // named ID is found, retrieve its evidence instead of neighboring models' sections.
  const hasIdentifier = (p: RetrievedPassage) =>
    identifiersIn(`${p.filename} ${p.headingPath} ${p.text}`).some((id) => identifiers.includes(id));
  const anchored = identifiers.length > 0 ? ranked.filter(hasIdentifier) : [];
  if (anchored.length > 0 && !comparing) ranked = anchored;

  const aggregating = intent.kind === 'aggregate';
  const pool = aggregating
    ? diversify(ranked, AGGREGATE_POOL, AGGREGATE_DOC_CAP)
    : diversify(ranked, POOL, comparing ? COMPARE_DOC_CAP : PER_DOC_CAP, comparing);

  if (pool.length === 0) return { passages: [] };

  const scores = await rerankScores(question, pool.map(rerankText));
  const t2 = Date.now();

  const finalK = comparing ? COMPARE_K : aggregating ? AGGREGATE_K : FINAL_K;
  const bestSimilarity = Math.max(0, ...pool.map((p) => p.similarity ?? 0));
  let ordered = pool;
  if (scores) {
    pool.forEach((p, i) => (p.relevance = scores[i]!));
    ordered = [...pool].sort((a, b) => b.relevance! - a.relevance!);
  }
  const bestRelevance = ordered[0]!.relevance;
  const relevant = anchored.length > 0 || bestSimilarity >= config.MIN_SCORE ||
    (bestRelevance !== null && (bestRelevance >= HIGH_RELEVANCE || bestRelevance >= config.MIN_RERANK_SCORE));

  let passages = ordered.slice(0, relevant ? finalK : 3);
  if (relevant && aggregating && identifiers.length === 0) {
    passages = expandSections(userId, passages);
  }

  const debug = {
    intent: intent.kind,
    queries: queries.length,
    candidates: fused.size,
    pool: pool.length,
    reranked: Boolean(scores),
    matchedIdentifier: anchored.length > 0,
    embeddingUnavailable,
    weakMatch: !relevant,
    passages: passages.length,
    bestSimilarity: Number(bestSimilarity.toFixed(3)),
    top: ordered.slice(0, 3).map((p) => ({
      doc: p.documentId.slice(0, 8),
      sim: p.similarity?.toFixed(3) ?? null,
      rel: p.relevance?.toFixed(2) ?? null,
    })),
    ms: { embed: t1 - t0, searchAndRerank: t2 - t1 },
  };
  logger.info('retrieve', JSON.stringify(debug));

  return { passages, weakMatch: !relevant };
}

/**
 * Count / list / total questions: items are usually spread over a whole section (a table split
 * into row groups, a list across chunks). The sections of the best hits are read whole, in
 * reading order, then the other hits, within a character budget.
 */
function expandSections(userId: string, top: RetrievedPassage[]): RetrievedPassage[] {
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
      .all(s.documentId, s.headingPath, userId, userId, EMBED_SPACE) as ChunkRow[];
    let prev: RetrievedPassage | null = null;
    for (const r of rows) {
      const base = toPassage(r, null);
      const p = prev && prev.kind === 'prose' && base.kind === 'prose' ? { ...base, text: trimOverlap(prev.text, base.text) } : base;
      if (!add(p)) break;
      prev = base;
    }
  }
  for (const p of top) add(p);
  return out;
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
 * Whole-scope results list every document in filename order, and a model can overlook a short
 * document in the middle. Documents with keyword matches for the question go first (best match
 * first); passages inside each document keep their reading order.
 */
export function keywordMatchesFirst(passages: RetrievedPassage[], hitChunkIds: number[]): RetrievedPassage[] {
  const chunkRank = new Map(hitChunkIds.map((id, i) => [id, i]));
  const docRank = new Map<string, number>();
  for (const p of passages) {
    const r = chunkRank.get(p.chunkId);
    if (r !== undefined) docRank.set(p.documentId, Math.min(docRank.get(p.documentId) ?? r, r));
  }
  if (docRank.size === 0) return passages;
  const rank = (p: RetrievedPassage) => docRank.get(p.documentId) ?? Number.POSITIVE_INFINITY;
  return passages.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p);
}

/**
 * Small scopes are read whole: every chunk of every document in scope, in reading order. Scope is
 * the selected documents, or all ready documents when there is no selection.
 * Returns null when the scope is larger than WHOLE_CONTEXT_MAX_CHARS (search is used instead).
 */
function wholeScope(userId: string, documentIds?: string[]): RetrievedPassage[] | null {
  const limit = config.WHOLE_CONTEXT_MAX_CHARS;
  if (limit <= 0) return null;
  const scope = documentIds?.length ? documentIds : undefined;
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
    .all(...args) as ChunkRow[];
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
  logger.info('retrieve', JSON.stringify(debug));
  return passages;
}

export function wholeDocument(userId: string, documentIds: string[]) {
  const rows = documentIds.length === 0 ? [] : db.prepare(
    `SELECT c.id, c.document_id, c.page_start, c.page_end, d.pages,
            length(CAST(c.text AS BLOB)) + length(CAST(c.heading_path AS BLOB)) +
            length(CAST(d.filename AS BLOB)) + 128 AS bytes
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE c.user_id = ? AND d.user_id = ? AND d.status = 'ready' AND d.embed_space = ?
       AND d.id IN (${documentIds.map(() => '?').join(',')})
     ORDER BY d.filename COLLATE NOCASE, d.id, c.idx`,
  ).all(userId, userId, EMBED_SPACE, ...documentIds) as {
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
  logger.info('retrieve', JSON.stringify({ intent: 'wholedoc', documents: documentIds.length, ...summaryCoverage }));
  return { passages, summaryCoverage };
}
