import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { aiStatus, allowedOrigins, config, listensLocally, missingAiKeys } from './config.js';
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
    origin: allowedOrigins,
    credentials: true,
  }),
);
app.disable('x-powered-by');
// Security headers for an API that only serves JSON.
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  next();
});
// A browser request that changes something must come from the app's own page (defence in depth
// on top of SameSite cookies). Requests without an Origin header are not from a browser page.
app.use((req: Request, res: Response, next: NextFunction) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin && !allowedOrigins.includes(origin)) {
    res.status(403).json({ error: 'Request from an unexpected origin' });
    return;
  }
  next();
});
app.use(express.json());
app.use(cookieParser());

app.use('/api/auth', authRouter);
app.use('/api/documents', documentsRouter);
app.use('/api/chat', chatRouter);

app.get('/api/health', (_req: Request, res: Response, next: NextFunction) => {
  try {
    db.prepare('SELECT 1').get();
    const reranker = rerankerStatus();
    const verifier = verifierStatus();
    const missingKeys = missingAiKeys();
    // setup_needed: no AI key · starting: local models loading · degraded: a local model failed
    // (answers still work, less well) · ready.
    const status =
      missingKeys.length > 0
        ? 'setup_needed'
        : [reranker, verifier].some((m) => m.state === 'failed')
          ? 'degraded'
          : [reranker, verifier].some((m) => m.state === 'loading')
            ? 'starting'
            : 'ready';
    res.json({ ok: true, status, db: true, ai: aiStatus, reranker, verifier, missingKeys });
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

app.listen(config.PORT, config.HOST, () => {
  console.log(`Backend listening on http://${config.HOST}:${config.PORT}`);
  if (!listensLocally) console.warn('[config] HOST is not loopback: the API is reachable from other machines; use HTTPS and NODE_ENV=production');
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
