import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { config } from '../config.js';
import {
  availableGeminiModels,
  deleteUserGeminiKey,
  getUserGeminiSettings,
  getUserSavedGeminiKey,
  saveUserGeminiSettings,
  testGeminiConnection,
} from '../gemini-keys.js';
import { kickWorker } from '../ingest/worker.js';
import { logger } from '../logger.js';

const router = Router();

const MAX_KEY_LENGTH = 512;
const MIN_KEY_LENGTH = 10;

const TEST_RATE_WINDOW_MS = 5 * 60 * 1000;
const TEST_RATE_MAX = 15;
const testAttemptsByUser = new Map<string, number[]>();

function testRateLimit(req: Request, res: Response, next: NextFunction): void {
  const userId = req.userId!;
  const now = Date.now();
  // Drop users with no recent attempts so the map can't grow without bound.
  if (testAttemptsByUser.size > 1000) {
    for (const [id, times] of testAttemptsByUser) {
      if (!times.some((ts) => now - ts < TEST_RATE_WINDOW_MS)) testAttemptsByUser.delete(id);
    }
  }
  const recent = (testAttemptsByUser.get(userId) ?? []).filter((ts) => now - ts < TEST_RATE_WINDOW_MS);
  if (recent.length >= TEST_RATE_MAX) {
    testAttemptsByUser.set(userId, recent);
    res.status(429).json({ error: 'Too many connection tests. Please wait a moment and try again.' });
    return;
  }
  recent.push(now);
  testAttemptsByUser.set(userId, recent);
  next();
}

const apiKeyField = z
  .string()
  .trim()
  .min(MIN_KEY_LENGTH, `API key must be at least ${MIN_KEY_LENGTH} characters`)
  .max(MAX_KEY_LENGTH, `API key must be at most ${MAX_KEY_LENGTH} characters`)
  .refine((k) => !/\s/.test(k), 'API key must not contain spaces');

const putGeminiSchema = z
  .object({
    apiKey: apiKeyField.optional(),
    model: z.string().trim().min(1, 'Model is required').max(100, 'Model name is too long').optional(),
  })
  .refine((v) => v.apiKey !== undefined || v.model !== undefined, {
    message: 'Provide an apiKey or model to update',
  });

const testGeminiSchema = z.object({
  apiKey: apiKeyField.optional(),
});

router.use(requireAuth);

router.get('/gemini', (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(getUserGeminiSettings(req.userId!));
  } catch (err) {
    next(err);
  }
});

router.put('/gemini', (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = putGeminiSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }
    const { apiKey, model } = parsed.data;
    if (model !== undefined && !availableGeminiModels().includes(model)) {
      res.status(400).json({ error: 'Unsupported Gemini model' });
      return;
    }

    const { settings, retriedDocuments } = saveUserGeminiSettings(req.userId!, { apiKey, model });
    logger.info(
      'settings',
      `user ${req.userId} updated gemini settings (key=${apiKey !== undefined ? 'saved' : 'unchanged'}, model=${settings.model})`,
    );
    if (retriedDocuments > 0) {
      logger.info('settings', `re-queued ${retriedDocuments} document(s) for user ${req.userId} after key save`);
      kickWorker();
    }
    res.json(settings);
  } catch (err) {
    next(err);
  }
});

router.post('/gemini/test', testRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = testGeminiSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }

    let keyToTest = parsed.data.apiKey ?? null;
    if (!keyToTest) {
      keyToTest = getUserSavedGeminiKey(req.userId!) ?? (config.GEMINI_API_KEY.trim() || null);
    }
    if (!keyToTest) {
      res.json({ ok: false, message: 'Add your Gemini key in Settings first.' });
      return;
    }

    const result = await testGeminiConnection(keyToTest);
    logger.info('settings', `user ${req.userId} tested gemini connection: ok=${result.ok}`);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.delete('/gemini', (req: Request, res: Response, next: NextFunction) => {
  try {
    const settings = deleteUserGeminiKey(req.userId!);
    logger.info('settings', `user ${req.userId} deleted saved gemini key`);
    res.json({ ok: true, ...settings });
  } catch (err) {
    next(err);
  }
});

export default router;
