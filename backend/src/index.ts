import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { aiStatus, config, missingAiKeys } from './config.js';
import { db } from './db.js';
import { seedDevAdmin } from './devAdmin.js';
import { startWorker } from './ingest/worker.js';
import { rerankerStatus, warmUpReranker } from './chat/reranker.js';
import { verifierStatus, warmUpVerifier } from './chat/verifier.js';
import authRouter from './routes/auth.js';
import chatRouter from './routes/chat.js';
import documentsRouter from './routes/documents.js';

seedDevAdmin();
startWorker();
// Load the local reranker in the background so the first question doesn't wait for it.
warmUpReranker();
warmUpVerifier();

const app = express();

app.use(
  cors({
    origin: config.FRONTEND_ORIGIN,
    credentials: true,
  }),
);
app.use(express.json());
app.use(cookieParser());

app.use('/api/auth', authRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/chat', chatRouter);

app.get('/api/health', (_req: Request, res: Response, next: NextFunction) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({ ok: true, db: true, ai: aiStatus, reranker: rerankerStatus(), verifier: verifierStatus(), missingKeys: missingAiKeys() });
  } catch (err) {
    next(err);
  }
});

// Central error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : 'Internal server error';
  const status = typeof (err as { status?: unknown })?.status === 'number'
    ? (err as { status: number }).status
    : 500;
  res.status(status).json({ error: message });
});

app.listen(config.PORT, () => {
  console.log(`Backend listening on http://localhost:${config.PORT}`);
  if (aiStatus.answerProvider) {
    const model = aiStatus.answerProvider === 'anthropic' ? config.ANTHROPIC_MODEL : config.GEMINI_CHAT_MODEL;
    console.log(`[config] Answers and summaries use ${aiStatus.answerProvider} (${model})`);
  }
  const missing = missingAiKeys();
  if (missing.length > 0) {
    console.warn(
      `[config] Missing ${missing.join(', ')} in .env — uploads and chat are disabled until set (restart after editing .env).`,
    );
  }
});
