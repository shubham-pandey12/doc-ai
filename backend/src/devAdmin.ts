import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { devAdmin } from './config.js';
import { db } from './db.js';
import { logger } from './logger.js';

export function seedDevAdmin(): void {
  if (!devAdmin) return;

  const existing = db
    .prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get(devAdmin.email) as { id: string; password_hash: string } | undefined;

  if (!existing) {
    db.prepare(
      'INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
    ).run(crypto.randomUUID(), devAdmin.email, bcrypt.hashSync(devAdmin.password, 10), Date.now());
    logger.info('dev', `created dev admin account ${devAdmin.email}`);
    return;
  }

  // An existing account's password is never overwritten from .env: someone may have signed up
  // with this email and chosen their own password.
  if (!bcrypt.compareSync(devAdmin.password, existing.password_hash)) {
    logger.warn('dev', 'an account with the dev admin email already exists with a different password; left unchanged');
  }
}
