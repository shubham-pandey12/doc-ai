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
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_EMBEDDING_MODEL: z.string().optional().default('gemini-embedding-001'),
  GEMINI_EMBEDDING_DIM: z.coerce.number().int().positive().default(1536),
  GEMINI_CHAT_MODEL: z.string().optional().default('gemini-3.8-flash'),
  GEMINI_FALLBACK_MODELS: z.string().optional().default('gemini-3.7-flash,gemini-3.5-flash'),
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL: z.string().optional().default('claude-sonnet-5-5'),
  MIN_SCORE: z.coerce.number().min(0).max(1).default(0.3),
  NODE_ENV: z.string().optional().default('development'),
  DATA_DIR: z.string().optional().default(''),
  RERANK: z.enum(['auto', 'always', 'off']).optional().default('auto'),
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

// Gemini is required (embeddings). Answers use Claude if ANTHROPIC_API_KEY is set, else Gemini.
export const aiStatus = {
  embeddings: Boolean(config.GEMINI_API_KEY),
  answers: Boolean(config.ANTHROPIC_API_KEY || config.GEMINI_API_KEY),
  answerProvider: config.ANTHROPIC_API_KEY ? 'anthropic' : config.GEMINI_API_KEY ? 'gemini' : null,
};

export function missingAiKeys(): string[] {
  return aiStatus.embeddings ? [] : ['GEMINI_API_KEY'];
}

// The dev admin account exists only outside production and only when both values are set.
export const devAdmin =
  config.NODE_ENV !== 'production' && config.DEV_ADMIN_EMAIL && config.DEV_ADMIN_PASSWORD.length >= 8
    ? { email: config.DEV_ADMIN_EMAIL.toLowerCase(), password: config.DEV_ADMIN_PASSWORD }
    : null;
