import { config } from '../config.js';
import { LocalPairModel } from './local-models.js';

/**
 * Local cross-encoder reranker (ms-marco MiniLM by default, ONNX, 8-bit, ~23 MB). It ORDERS the
 * search results by how well each passage answers the question, in-process (~30 ms per passage on
 * CPU), with no API cost or rate limit. It does not decide on its own whether a question is
 * answerable: a small model matches wording, not meaning, so that decision combines several signals
 * (see retrieve.ts) and is left to the answer model whenever the documents look related at all.
 *
 * RERANKER_MODEL can point at a larger model (e.g. mixedbread-ai/mxbai-rerank-xsmall-v1: better
 * ranking, ~4x slower on CPU); MIN_RERANK_SCORE must then be recalibrated for its score scale.
 */
const reranker = new LocalPairModel('reranker', () => config.RERANKER_MODEL, () => config.RERANKER !== 'off');

export const warmUpReranker = () => reranker.warmUp();
export const rerankerStatus = () => reranker.status();

/**
 * Relevance scores, one per passage (higher = more relevant), or null when the reranker is off,
 * unavailable, or slower than timeoutMs (the caller then falls back to search order).
 */
export async function rerankScores(question: string, passages: string[], timeoutMs = 4000): Promise<number[] | null> {
  if (passages.length === 0) return [];
  const result = await reranker.score(
    passages.map((p) => [question, p]),
    timeoutMs,
  );
  if (!result) return null;
  // One output per pair (a relevance logit), or [not relevant, relevant] for two-label models.
  return result.rows.map((row) => (row.length === 2 ? row[1]! - row[0]! : row[0]!));
}
