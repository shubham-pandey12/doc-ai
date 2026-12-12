import { config } from '../config.js';
import { LocalPairModel } from './local-models.js';

/**
 * Local cross-encoder reranker. Scores each query and passage pair in process.
 * If RERANKER_MODEL changes, recalibrate MIN_RERANK_SCORE for that model's score scale.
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
