import { countRequest } from '../usage.js';
import { GoogleGenAI } from '@google/genai';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, fakeAi } from '../config.js';
import { resolveUserGeminiKey } from '../gemini-keys.js';
import { UserFacingError } from './extract.js';
import { logger } from '../logger.js';

const BATCH_SIZE = 100;
const MAX_RETRIES = 3;
/** Per-request ceiling: a hung embedding call fails (and is retried) instead of blocking a worker slot. */
const REQUEST_TIMEOUT_MS = 30_000;

type TaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

function getClient(userId: string): GoogleGenAI {
  const { apiKey } = resolveUserGeminiKey(userId);
  return new GoogleGenAI({ apiKey });
}

function isRetryableError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  return status === 429 || (typeof status === 'number' && status >= 500 && status < 600);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Rate limits: the free tier allows ~100 embeddings per minute. Background work (indexing) waits
 * out a per-minute window and carries on, so a long PDF is not failed (and re-embedded from the
 * start) because it crossed a minute boundary. Interactive questions never wait more than a moment.
 * A daily quota is never waited for.
 */
const MAX_RATE_LIMIT_WAITS = 6;
const MAX_RATE_LIMIT_WAIT_MS = 70_000;
const INTERACTIVE_MAX_WAIT_MS = 2_000;

/** How long the provider asks us to wait, or null for a daily quota / no hint. */
export function rateLimitWaitMs(err: unknown): number | null {
  if ((err as { status?: number })?.status !== 429) return null;
  const message = String((err as Error)?.message ?? '');
  if (/PerDay|per day/i.test(message)) return null;
  const delay = /"retryDelay":"(\d+(?:\.\d+)?)s"|retry in (\d+(?:\.\d+)?)s/i.exec(message);
  return delay ? Math.ceil(Number(delay[1] ?? delay[2]) * 1000) + 500 : null;
}

type CacheDb = { get(key: string): number[] | undefined; set(key: string, v: number[]): void };
let devCache: CacheDb | null | undefined;

/** EMBED_CACHE_PATH (dev/eval only): content-addressed vectors on disk. */
function getDevCache(): CacheDb | null {
  if (devCache !== undefined) return devCache;
  devCache = null;
  if (!config.EMBED_CACHE_PATH || config.NODE_ENV === 'production') return null;
  const file = path.resolve(config.EMBED_CACHE_PATH);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cdb = new DatabaseSync(file);
  cdb.exec('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, vec TEXT NOT NULL)');
  const get = cdb.prepare('SELECT vec FROM cache WHERE key = ?');
  const put = cdb.prepare('INSERT OR REPLACE INTO cache (key, vec) VALUES (?, ?)');
  devCache = {
    get: (key) => {
      const row = get.get(key) as { vec: string } | undefined;
      return row ? (JSON.parse(row.vec) as number[]) : undefined;
    },
    set: (key, v) => void put.run(key, JSON.stringify(v)),
  };
  return devCache;
}

async function embedBatch(ai: GoogleGenAI, input: string[], taskType: TaskType, background: boolean): Promise<number[][]> {
  const cache = getDevCache();
  if (!cache) return embedBatchRemote(ai, input, taskType, background);
  const keys = input.map((t) =>
    crypto.createHash('sha256').update(`${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}:${taskType}:${t}`).digest('hex'),
  );
  const out = keys.map((k) => cache.get(k));
  const missing = out.flatMap((v, i) => (v ? [] : [i]));
  if (missing.length > 0) {
    const fresh = await embedBatchRemote(ai, missing.map((i) => input[i]!), taskType, background);
    missing.forEach((i, j) => {
      out[i] = fresh[j]!;
      cache.set(keys[i]!, fresh[j]!);
    });
  }
  return out as number[][];
}

async function embedBatchRemote(ai: GoogleGenAI, input: string[], taskType: TaskType, background: boolean): Promise<number[][]> {
  let attempt = 0;
  let rateLimitWaits = 0;
  while (true) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      let response;
      try {
        countRequest(config.GEMINI_EMBEDDING_MODEL, 'embed');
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
      const status = (err as { status?: number })?.status;
      const msg = String((err as Error)?.message ?? '');
      if (status === 401 || status === 403 || (status === 400 && /api[_ ]?key/i.test(msg))) {
        throw new UserFacingError('Your Gemini API key was rejected. Check your key in Settings.');
      }
      const wait = rateLimitWaitMs(err);
      const limit = background ? MAX_RATE_LIMIT_WAIT_MS : INTERACTIVE_MAX_WAIT_MS;
      if (wait !== null && wait <= limit && rateLimitWaits < MAX_RATE_LIMIT_WAITS) {
        rateLimitWaits++;
        if (background) logger.warn('embed', `rate limited, waiting ${Math.round(wait / 1000)}s before continuing`);
        await sleep(wait);
        continue;
      }
      attempt++;
      if (attempt > MAX_RETRIES || !isRetryableError(err) || (err as { status?: number }).status === 429) {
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

/**
 * Embeds document chunks in batches. beforeBatch runs before each request and may throw to stop:
 * a document deleted mid-way sends none of its remaining text to the provider.
 */
export async function embedTexts(userId: string, texts: string[], beforeBatch?: () => void): Promise<Float32Array[]> {
  const ai = fakeAi ? null : getClient(userId);
  const vectors: Float32Array[] = [];
  for (const batch of planBatches(texts)) {
    beforeBatch?.();
    if (!ai) {
      vectors.push(...batch.map(fakeEmbedding));
      continue;
    }
    for (const vec of await embedBatch(ai, batch, 'RETRIEVAL_DOCUMENT', true)) {
      vectors.push(new Float32Array(vec));
    }
  }
  return vectors;
}

/**
 * Small LRU so retried or repeated questions don't pay for (or spend quota on) re-embedding.
 * Per user, keyed by a hash (never the question text), and cleared with that user's history or
 * documents (clearQueryCache): a question may quote a document, and delete means gone.
 */
const QUERY_CACHE_SIZE = 500;
const queryCache = new Map<string, Float32Array>();

/** Cache keys held for a user (tests check that delete clears them and that no key holds question text). */
export function cachedQueryKeys(userId: string): string[] {
  return [...queryCache.keys()].filter((k) => k.startsWith(`${userId}:`));
}

/** Bumped by each clear: a request that started before the clear must not write its vectors after it. */
const cacheGeneration = new Map<string, number>();

export function clearQueryCache(userId: string): void {
  cacheGeneration.set(userId, (cacheGeneration.get(userId) ?? 0) + 1);
  for (const key of [...queryCache.keys()]) if (key.startsWith(`${userId}:`)) queryCache.delete(key);
}

/** Embeds several search queries in a single request, serving repeats from the cache. */
export async function embedQueries(userId: string, texts: string[]): Promise<Float32Array[]> {
  const keys = texts.map(
    (t) => `${userId}:${crypto.createHash('sha256').update(`${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}:${t}`).digest('hex')}`,
  );
  const found = new Map<string, Float32Array>();
  for (const k of keys) {
    const v = queryCache.get(k);
    if (!v) continue;
    found.set(k, v);
    // Refresh recency.
    queryCache.delete(k);
    queryCache.set(k, v);
  }
  const missing = [...new Set(keys.filter((k) => !found.has(k)))];
  if (missing.length > 0) {
    const generation = cacheGeneration.get(userId) ?? 0;
    const missingTexts = missing.map((k) => texts[keys.indexOf(k)]!);
    const vectors = fakeAi
      ? await Promise.resolve(missingTexts.map(fakeEmbedding)) // yields like a provider call
      : (await embedBatch(getClient(userId), missingTexts, 'RETRIEVAL_QUERY', false)).map((v) => new Float32Array(v));
    // Cleared while the provider was answering: use the vectors, but do not keep them.
    const keep = (cacheGeneration.get(userId) ?? 0) === generation;
    missing.forEach((k, i) => {
      found.set(k, vectors[i]!);
      if (!keep) return;
      queryCache.set(k, vectors[i]!);
      if (queryCache.size > QUERY_CACHE_SIZE) queryCache.delete(queryCache.keys().next().value!);
    });
  }
  return keys.map((k) => found.get(k)!);
}

