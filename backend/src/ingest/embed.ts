import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import { config, fakeAi } from '../config.js';
import { UserFacingError } from './extract.js';

const BATCH_SIZE = 100;
const MAX_RETRIES = 3;
/** Per-request ceiling: a hung embedding call fails (and is retried) instead of blocking a worker slot. */
const REQUEST_TIMEOUT_MS = 30_000;

type TaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!config.GEMINI_API_KEY) {
    throw new UserFacingError('Server is missing GEMINI_API_KEY');
  }
  if (!client) {
    client = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  }
  return client;
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || (typeof status === 'number' && status >= 500 && status < 600);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function embedBatch(ai: GoogleGenAI, input: string[], taskType: TaskType): Promise<number[][]> {
  let attempt = 0;
  while (true) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let response;
      try {
        response = await ai.models.embedContent({
          model: config.GEMINI_EMBEDDING_MODEL,
          contents: input,
          config: { taskType, outputDimensionality: config.GEMINI_EMBEDDING_DIM, abortSignal: controller.signal },
        });
      } catch (err) {
        if (controller.signal.aborted) throw Object.assign(new Error('Embedding request timed out'), { status: 504 });
        throw err;
      } finally {
        clearTimeout(timer);
      }
      const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
      if (vectors.length !== input.length || vectors.some((v) => v.length === 0)) {
        throw new Error(`Gemini returned ${vectors.length} embeddings for ${input.length} inputs`);
      }
      return vectors;
    } catch (err) {
      attempt++;
      if (attempt > MAX_RETRIES || !isRetryableError(err)) {
        throw err;
      }
      await sleep(500 * Math.pow(2, attempt - 1));
    }
  }
}

const BATCH_MAX_CHARS = 40_000;

/** Batches are capped by item count AND total characters to stay under request limits. */
function planBatches(texts: string[]): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let chars = 0;
  for (const text of texts) {
    if (current.length > 0 && (current.length >= BATCH_SIZE || chars + text.length > BATCH_MAX_CHARS)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(text);
    chars += text.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Test-only embeddings: hashed bag of word stems, L2-normalised. Similar wording gives similar
 * vectors, so retrieval behaves sensibly offline. Never used outside NODE_ENV=test.
 */
function fakeEmbedding(text: string): Float32Array {
  const vec = new Float32Array(config.GEMINI_EMBEDDING_DIM);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const stem = word.slice(0, 6);
    const h = crypto.createHash('md5').update(stem).digest();
    vec[h.readUInt32LE(0) % vec.length]! += 1;
  }
  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => v / norm);
}

export async function embedTexts(texts: string[]): Promise<Float32Array[]> {
  if (fakeAi) return texts.map(fakeEmbedding);
  const ai = getClient();
  const vectors: Float32Array[] = [];
  for (const batch of planBatches(texts)) {
    for (const vec of await embedBatch(ai, batch, 'RETRIEVAL_DOCUMENT')) {
      vectors.push(new Float32Array(vec));
    }
  }
  return vectors;
}

/** Small LRU so retried or repeated questions don't pay for (or spend quota on) re-embedding. */
const QUERY_CACHE_SIZE = 500;
const queryCache = new Map<string, Float32Array>();

/** Embeds several search queries in a single request, serving repeats from the cache. */
export async function embedQueries(texts: string[]): Promise<Float32Array[]> {
  const keys = texts.map((t) => `${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}:${t}`);
  const missing = [...new Set(keys.filter((k) => !queryCache.has(k)))];
  if (missing.length > 0) {
    const missingTexts = missing.map((k) => texts[keys.indexOf(k)]!);
    const vectors = fakeAi
      ? missingTexts.map(fakeEmbedding)
      : (await embedBatch(getClient(), missingTexts, 'RETRIEVAL_QUERY')).map((v) => new Float32Array(v));
    missing.forEach((k, i) => {
      queryCache.set(k, vectors[i]!);
      if (queryCache.size > QUERY_CACHE_SIZE) queryCache.delete(queryCache.keys().next().value!);
    });
  }
  return keys.map((k) => {
    const v = queryCache.get(k)!;
    // Refresh recency.
    queryCache.delete(k);
    queryCache.set(k, v);
    return v;
  });
}

export async function embedQuery(text: string): Promise<Float32Array> {
  return (await embedQueries([text]))[0]!;
}
