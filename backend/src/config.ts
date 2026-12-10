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
  ANTHROPIC_API_KEY: z.string().optional().default(''),
  ANTHROPIC_MODEL: z.string().optional().default('claude-sonnet-5-5'),
  MIN_SCORE: z.coerce.number().min(0).max(1).default(0.3),
  NODE_ENV: z.string().optional().default('development'),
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

export const aiStatus = {
  embeddings: Boolean(config.GEMINI_API_KEY),
  answers: Boolean(config.ANTHROPIC_API_KEY),
};

export function missingAiKeys(): string[] {
  const missing: string[] = [];
  if (!aiStatus.embeddings) missing.push('GEMINI_API_KEY');
  if (!aiStatus.answers) missing.push('ANTHROPIC_API_KEY');
  return missing;
}

// The dev admin account exists only outside production and only when both values are set.
export const devAdmin =
  config.NODE_ENV !== 'production' && config.DEV_ADMIN_EMAIL && config.DEV_ADMIN_PASSWORD.length >= 8
    ? { email: config.DEV_ADMIN_EMAIL.toLowerCase(), password: config.DEV_ADMIN_PASSWORD }
    : null;
