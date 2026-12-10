import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  TOKEN_COOKIE_NAME,
  getClearCookieOptions,
  getCookieOptions,
  getUserIdFromRequest,
  signToken,
} from '../auth.js';
import { devAdmin } from '../config.js';
import { db } from '../db.js';

const router = Router();

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX = 10;
const attemptsByIp = new Map<string, number[]>();

function authRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const recent = (attemptsByIp.get(ip) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    attemptsByIp.set(ip, recent);
    res.status(429).json({ error: 'Too many attempts, try again later' });
    return;
  }
  recent.push(now);
  attemptsByIp.set(ip, recent);
  next();
}

const credentialsSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
}

interface PublicUserRow {
  id: string;
  email: string;
}

router.post('/signup', authRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const id = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(parsed.data.password, 10);
    const createdAt = Date.now();

    try {
      db.prepare(
        'INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
      ).run(id, email, passwordHash, createdAt);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE constraint failed')) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      throw err;
    }

    res.cookie(TOKEN_COOKIE_NAME, signToken(id), getCookieOptions());
    res.status(201).json({ user: { id, email } });
  } catch (err) {
    next(err);
  }
});

router.post('/login', authRateLimit, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid input' });
      return;
    }

    const email = parsed.data.email.toLowerCase();
    const user = db
      .prepare('SELECT id, email, password_hash FROM users WHERE email = ?')
      .get(email) as UserRow | undefined;

    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await bcrypt.compare(parsed.data.password, user.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    res.cookie(TOKEN_COOKIE_NAME, signToken(user.id), getCookieOptions());
    res.json({ user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (_req: Request, res: Response) => {
  res.clearCookie(TOKEN_COOKIE_NAME, getClearCookieOptions());
  res.json({ ok: true });
});

router.get('/dev-credentials', (_req: Request, res: Response) => {
  res.json({ credentials: devAdmin });
});

// Logged-out is a normal state here, so answer 200 { user: null } instead of 401.
router.get('/me', (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = getUserIdFromRequest(req);
    const user = userId
      ? (db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId) as
          | PublicUserRow
          | undefined)
      : undefined;

    if (!user) {
      res.json({ user: null });
      return;
    }

    res.json({ user: { id: user.id, email: user.email } });
  } catch (err) {
    next(err);
  }
});

export default router;
