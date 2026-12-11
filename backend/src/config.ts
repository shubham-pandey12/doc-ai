import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Repo root is two levels up from backend/src/ (or backend/dist/ when compiled)
export const ROOT_DIR = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(ROOT_DIR, '.env') });

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  FRONTEND_ORIGIN: z.string().url('FRONTEND_ORIGIN must be a valid URL').default('http://localhost:3000'),
  /** Interface the API listens on. Loopback by default: the app is meant to run on your own machine. */
  HOST: z.string().optional().default('127.0.0.1'),
  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters long')
    .refine(
      (s) => !/replace|change[ _-]?me|example|secret{2,}|^(.)\1+$/i.test(s) && !/\s/.test(s) && new Set(s).size >= 10,
      'JWT_SECRET is a placeholder or too simple. Run `npm start` (it generates one) or set 32+ random characters.',
    ),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_EMBEDDING_MODEL: z.string().optional().default('gemini-embedding-001'),
  GEMINI_EMBEDDING_DIM: z.coerce.number().int().positive().default(1536),
  GEMINI_CHAT_MODEL: z.string().optional().default('gemini-3.5-flash-lite'),
  GEMINI_FALLBACK_MODELS: z.string().optional().default('gemini-flash-lite-latest,gemini-3.5-flash'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL: z.string().optional().default('claude-sonnet-5-5'),
  /**
   * Best vector similarity below which the documents count as unrelated. A question is refused
   * without an LLM call only when this AND the reranker both say so (see MIN_RERANK_SCORE).
   * Calibrated for gemini-embedding-001 on eval/questions.json: off-topic 0.50-0.58.
   */
  MIN_SCORE: z.coerce.number().min(0).max(1).default(0.6),
  NODE_ENV: z.string().optional().default('development'),
  DATA_DIR: z.string().optional().default(''),
  /** Local cross-encoder reranker (no API calls). 'off' falls back to fused search order. */
  RERANKER: z.enum(['local', 'off']).optional().default('local'),
  RERANKER_MODEL: z.string().optional().default('Xenova/ms-marco-MiniLM-L-6-v2'),
  /**
   * Similarity between the user's question and a question indexed at enrichment at which the
   * documents count as related on their own (question-to-question similarity runs higher than
   * question-to-text). Calibrated on eval/questions.json.
   */
  MIN_QUESTION_SCORE: z.coerce.number().min(0).max(1).default(0.8),
  /** Local claim verifier (NLI): removes answer sentences their cited passage contradicts. */
  VERIFIER: z.enum(['local', 'off']).optional().default('local'),
  VERIFIER_MODEL: z.string().optional().default('Xenova/nli-deberta-v3-xsmall'),
  /** Contradiction probability at which a sentence is removed (contradictions measured 0.80-1.00, correct claims <= 0.26; 0.9 so paraphrases are never removed). */
  CONTRADICTION_THRESHOLD: z.coerce.number().min(0.5).max(1).default(0.9),
  /** CPU threads for the reranker and verifier. Measured on 22 cores: 4 is fastest and steadiest. */
  RERANKER_THREADS: z.coerce.number().int().min(1).max(64).default(4),
  /**
   * Best reranker score below which the documents count as unrelated (together with MIN_SCORE).
   * Model-specific: calibrated for ms-marco-MiniLM on eval/questions.json (off-topic <= -10.6;
   * one answerable paraphrase scored -10.1, which is why similarity must agree before refusing).
   */
  MIN_RERANK_SCORE: z.coerce.number().default(-9),
  /**
   * When the documents in scope total at most this many characters, the answer model reads all of
   * them in order instead of the top search hits (about 6k tokens). Questions whose answer is spread
   * over several sections (counts, lists, timelines) fail when only a few passages are retrieved.
   * 0 turns it off.
   */
  WHOLE_CONTEXT_MAX_CHARS: z.coerce.number().int().min(0).default(24000),
  /**
   * Development/evaluation only (ignored in production): a persistent embedding cache file, so
   * repeated eval runs over the same sample files don't spend embedding quota again.
   * Never point it at real users' data: cached vectors would outlive deleted documents.
   */
  EMBED_CACHE_PATH: z.string().optional().default(''),
  /** Where the reranker model is cached (default: <DATA_DIR>/models). */
  MODELS_DIR: z.string().optional().default(''),
  /**
   * Upload-time enrichment: the LLM writes a document profile and the questions each chunk answers
   * (about 1 LLM call per 30k characters, once per upload). Strongly improves paraphrased questions.
   * Best-effort and retried in the background; turn off to save LLM quota.
   */
  ENRICHMENT: z.enum(['on', 'off']).optional().default('on'),
  /** Gemini model(s) for enrichment, comma-separated: a cheap model with its own quota, never the answer model's. */
  ENRICHMENT_MODEL: z.string().optional().default('gemini-3.5-flash-lite'),
  /** Test-only: deterministic fake embeddings and answers, so the suite runs offline. Ignored unless NODE_ENV=test. */
  AI_FAKE: z.enum(['0', '1']).optional().default('0'),
  DEV_ADMIN_EMAIL: z.string().trim().optional().default(''),
  DEV_ADMIN_PASSWORD: z.string().optional().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) {
    console.error(`  - ${issue.path.join('.') || 'env'}: ${issue.message}`);
  }
  process.exit(1);
}

export const config = parsed.data;

/** Offline test mode: fake AI providers. Can never be enabled outside NODE_ENV=test. */
export const fakeAi = config.NODE_ENV === 'test' && config.AI_FAKE === '1';

// Gemini is required (embeddings). Answers use Claude if ANTHROPIC_API_KEY is set, else Gemini.
export const aiStatus = {
  embeddings: fakeAi || Boolean(config.GEMINI_API_KEY),
  answers: fakeAi || Boolean(config.ANTHROPIC_API_KEY || config.GEMINI_API_KEY),
  answerProvider: (fakeAi ? 'fake' : config.ANTHROPIC_API_KEY ? 'anthropic' : config.GEMINI_API_KEY ? 'gemini' : null) as
    | 'fake'
    | 'anthropic'
    | 'gemini'
    | null,
};

export function missingAiKeys(): string[] {
  return aiStatus.embeddings ? [] : ['GEMINI_API_KEY'];
}

/** The frontend's origin, plus its 127.0.0.1/localhost twin (the same page, opened either way). */
export const allowedOrigins = (() => {
  const u = new URL(config.FRONTEND_ORIGIN);
  const twin = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname === '127.0.0.1' ? 'localhost' : null;
  return [u.origin, ...(twin ? [`${u.protocol}//${twin}${u.port ? `:${u.port}` : ''}`] : [])];
})();

/** True when the server only accepts connections from this machine. */
export const listensLocally = ['127.0.0.1', 'localhost', '::1'].includes(config.HOST);

// The dev admin account (and the endpoint that shows its login on the sign-in page) exists only
// when both values are set, outside production, and while the server is reachable only locally.
export const devAdmin =
  config.NODE_ENV !== 'production' && listensLocally && config.DEV_ADMIN_EMAIL && config.DEV_ADMIN_PASSWORD.length >= 8
    ? { email: config.DEV_ADMIN_EMAIL.toLowerCase(), password: config.DEV_ADMIN_PASSWORD }
    : null;
