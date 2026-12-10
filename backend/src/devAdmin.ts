import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { devAdmin } from './config.js';
import { db } from './db.js';

export function seedDevAdmin(): void {
  if (!devAdmin) return;

  const existing = db
    .prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get(devAdmin.email) as { id: string; password_hash: string } | undefined;

  if (!existing) {
    db.prepare(
      'INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)',
    ).run(crypto.randomUUID(), devAdmin.email, bcrypt.hashSync(devAdmin.password, 10), Date.now());
    console.log(`[dev] created dev admin account ${devAdmin.email}`);
    return;
  }

  // Keep the stored password in sync with .env so changing it there just works.
  if (!bcrypt.compareSync(devAdmin.password, existing.password_hash)) {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      bcrypt.hashSync(devAdmin.password, 10),
      existing.id,
    );
    console.log(`[dev] updated dev admin password for ${devAdmin.email}`);
  }
}
