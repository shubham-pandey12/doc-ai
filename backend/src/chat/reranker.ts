import path from 'node:path';
import { config } from '../config.js';
import { DATA_DIR } from '../db.js';

/**
 * Local cross-encoder reranker (ms-marco MiniLM, ONNX, quantised, ~23 MB).
 *
 * It scores (question, passage) pairs directly, which is far more reliable for "does this passage
 * answer the question?" than embedding similarity, and it runs in-process in milliseconds with no
 * API cost or rate limit. This replaces an LLM rerank call, keeping each question to one LLM call.
 *
 * The model loads lazily (and is warmed up at startup). If it cannot load — offline first run,
 * unsupported platform — retrieval falls back to fused search order and the similarity gate, and
 * the failure is logged once. A load failure is retried after a cool-down rather than forever.
 */

type Tokenizer = (
  text: string[],
  options: { text_pair: string[]; padding: boolean; truncation: boolean; max_length: number },
) => unknown;
type Classifier = (inputs: unknown) => Promise<{ logits: { data: ArrayLike<number> } }>;

interface LoadedModel {
  tokenizer: Tokenizer;
  model: Classifier;
}

const MAX_TOKENS = 512;
const BATCH = 16;
const RETRY_LOAD_AFTER_MS = 5 * 60_000;

let loading: Promise<LoadedModel> | null = null;
let failedAt = 0;
let lastError: string | null = null;

async function load(): Promise<LoadedModel> {
  const { AutoTokenizer, AutoModelForSequenceClassification, env } = await import('@huggingface/transformers');
  env.cacheDir = config.MODELS_DIR ? path.resolve(config.MODELS_DIR) : path.join(DATA_DIR, 'models');
  env.allowLocalModels = false;
  const started = Date.now();
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(config.RERANKER_MODEL),
    AutoModelForSequenceClassification.from_pretrained(config.RERANKER_MODEL, { dtype: 'q8' }),
  ]);
  console.log(`[reranker] ${config.RERANKER_MODEL} ready in ${Date.now() - started}ms`);
  return { tokenizer: tokenizer as unknown as Tokenizer, model: model as unknown as Classifier };
}

function getModel(): Promise<LoadedModel> | null {
  if (config.RERANKER === 'off') return null;
  if (!loading) {
    if (failedAt && Date.now() - failedAt < RETRY_LOAD_AFTER_MS) return null;
    loading = load().catch((err) => {
      failedAt = Date.now();
      lastError = (err as Error).message;
      loading = null;
      console.warn(`[reranker] unavailable, using fused search order instead: ${lastError}`);
      throw err;
    });
  }
  return loading;
}

/** Start loading in the background so the first question doesn't pay for it. */
export function warmUpReranker(): void {
  getModel()?.catch(() => {});
}

export function rerankerStatus(): { enabled: boolean; ready: boolean; error: string | null } {
  return { enabled: config.RERANKER !== 'off', ready: Boolean(loading) && !failedAt, error: lastError };
}

/**
 * Relevance logits for each passage (higher = more relevant; > 0 usually means it answers the
 * question, < -5 means unrelated). Returns null when the reranker is off or unavailable, or when
 * scoring takes longer than `timeoutMs` (the caller then falls back).
 */
export async function rerankScores(question: string, passages: string[], timeoutMs = 4000): Promise<number[] | null> {
  if (passages.length === 0) return [];
  const pending = getModel();
  if (!pending) return null;

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });

  const work = (async () => {
    const { tokenizer, model } = await pending;
    const scores: number[] = [];
    for (let i = 0; i < passages.length; i += BATCH) {
      const batch = passages.slice(i, i + BATCH);
      const inputs = tokenizer(new Array<string>(batch.length).fill(question), {
        text_pair: batch,
        padding: true,
        truncation: true,
        max_length: MAX_TOKENS,
      });
      const { logits } = await model(inputs);
      scores.push(...Array.from(logits.data));
    }
    return scores;
  })().catch((err) => {
    console.warn('[reranker] scoring failed:', (err as Error).message);
    return null;
  });

  try {
    const result = await Promise.race([work, timeout]);
    if (result === null) console.warn('[reranker] skipped (timeout or error)');
    return result;
  } finally {
    clearTimeout(timer);
  }
}
