import { config } from '../config.js';
import { EMBED_SPACE, db } from '../db.js';
import { embedQueries } from '../ingest/embed.js';
import { rerankScores } from './reranker.js';

/**
 * Retrieval makes no LLM calls; the answer is the only one per question.
 *
 *   1. queries: the question, plus "previous question + question" for follow-ups ("and for Q2?"),
 *      embedded together in one request (cached)
 *   2. per query: vector KNN (sqlite-vec, partitioned by user) + BM25 (FTS5)
 *   3. reciprocal-rank fusion across all lists
 *   4. near-duplicate removal and a per-document cap
 *   5. local cross-encoder rerank (milliseconds, no API) → relevance gate: if no passage clears
 *      MIN_RERANK_SCORE the answer is "not found" and no LLM call is made at all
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

export interface RetrievalResult {
  passages: RetrievedPassage[];
  closestMatches: RetrievedPassage[];
  notFound: boolean;
  debug: Record<string, unknown>;
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

const CANDIDATES = 30;
const RRF_K = 60;
const POOL = 20;
const FINAL_K = 6;
const PER_DOC_CAP = 4;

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

const FOLLOW_UP =
  /^(and|but|also|so|then|what about|how about|same for|why|how come)\b|\b(it|its|that|this|those|these|they|them|their|there|he|she|his|her|him|former|latter|above|previous)\b/i;

/**
 * Follow-ups ("and for AWS?", "when does it start?") are searched with the previous question as
 * context. Standalone questions are not, so they aren't polluted by an unrelated earlier topic.
 */
export function buildSearchQueries(question: string, history: HistoryTurn[]): string[] {
  const previous = [...history].reverse().find((m) => m.role === 'user')?.content.trim();
  const words = question.trim().split(/\s+/).length;
  if (!previous || (!FOLLOW_UP.test(question) && words > 5)) return [question];
  return [question, `${previous.slice(0, 500)}\n${question}`];
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

function diversify(candidates: RetrievedPassage[], limit: number): RetrievedPassage[] {
  const kept: { p: RetrievedPassage; t: Set<string> }[] = [];
  const perDoc = new Map<string, number>();
  for (const p of candidates) {
    if ((perDoc.get(p.documentId) ?? 0) >= PER_DOC_CAP) continue;
    const t = tokens(p.text);
    // Overlapping chunks repeat the same text; keep the better-ranked one only.
    if (kept.some((k) => overlap(k.t, t) > 0.85)) continue;
    kept.push({ p, t });
    perDoc.set(p.documentId, (perDoc.get(p.documentId) ?? 0) + 1);
    if (kept.length >= limit) break;
  }
  return kept.map((k) => k.p);
}

/** The reranker sees where a chunk sits ("Policy › 3. Stipend"), like the embedder does. */
const rerankText = (p: RetrievedPassage) => (p.headingPath ? `${p.headingPath}\n${p.text}` : p.text);

export async function retrievePassages(
  userId: string,
  question: string,
  options: { documentIds?: string[]; history?: HistoryTurn[] } = {},
): Promise<RetrievalResult> {
  const t0 = Date.now();
  const { documentIds } = options;
  const filtered = Boolean(documentIds && documentIds.length > 0);
  // A document filter is applied after KNN, so look further when one is set.
  const k = filtered ? CANDIDATES * 4 : CANDIDATES;

  const queries = buildSearchQueries(question, options.history ?? []);
  const vectors = await embedQueries(queries);
  const t1 = Date.now();

  const similarity = new Map<number, number>();
  const fused = new Map<number, number>();
  const keywordIds = new Set<number>();
  const addList = (ids: number[]) =>
    ids.forEach((id, rank) => fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

  queries.forEach((query, i) => {
    const vecHits = vectorSearch(userId, vectors[i]!, k);
    for (const h of vecHits) similarity.set(h.id, Math.max(similarity.get(h.id) ?? 0, h.similarity));
    addList(vecHits.map((h) => h.id));
    const kwHits = keywordSearch(userId, query, k);
    kwHits.forEach((id) => keywordIds.add(id));
    addList(kwHits);
  });

  const rows = loadChunks(userId, [...fused.keys()], documentIds);
  const ranked: RetrievedPassage[] = [...fused.entries()]
    .filter(([id]) => rows.has(id))
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => {
      const r = rows.get(id)!;
      return {
        chunkId: r.id,
        documentId: r.document_id,
        filename: r.filename,
        headingPath: r.heading_path,
        kind: r.kind,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        text: r.text,
        similarity: similarity.get(id) ?? null,
        relevance: null,
      };
    });

  const pool = diversify(ranked, POOL);
  if (pool.length === 0) {
    return { passages: [], closestMatches: [], notFound: true, debug: { reason: 'no candidates', queries: queries.length } };
  }

  // For follow-ups the reranker judges against the question with its context.
  const scores = await rerankScores(queries[queries.length - 1]!, pool.map(rerankText));
  const t2 = Date.now();

  let ordered: RetrievedPassage[];
  let passages: RetrievedPassage[];
  if (scores) {
    pool.forEach((p, i) => (p.relevance = scores[i]!));
    ordered = [...pool].sort((a, b) => b.relevance! - a.relevance!);
    passages = ordered.filter((p) => p.relevance! >= config.MIN_RERANK_SCORE).slice(0, FINAL_K);
  } else {
    // Reranker unavailable: fused order, gated on vector similarity or a keyword match that
    // survived the user/ready/document filters.
    ordered = pool;
    const confident = pool.some((p) => (p.similarity ?? 0) >= config.MIN_SCORE || keywordIds.has(p.chunkId));
    passages = confident ? pool.slice(0, FINAL_K) : [];
  }
  const notFound = passages.length === 0;

  const debug = {
    queries: queries.length,
    candidates: fused.size,
    pool: pool.length,
    reranked: Boolean(scores),
    kept: passages.length,
    top: ordered.slice(0, 4).map((p) => ({
      file: p.filename,
      section: p.headingPath,
      sim: p.similarity?.toFixed(3) ?? null,
      rel: p.relevance?.toFixed(2) ?? null,
    })),
    ms: { embed: t1 - t0, searchAndRerank: t2 - t1 },
  };
  console.log('[retrieve]', JSON.stringify(debug));

  return { passages, closestMatches: notFound ? ordered.slice(0, 3) : [], notFound, debug };
}
