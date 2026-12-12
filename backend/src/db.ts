import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { ROOT_DIR, config } from './config.js';
import { logger } from './logger.js';

export const DATA_DIR = config.DATA_DIR ? path.resolve(config.DATA_DIR) : path.join(ROOT_DIR, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'), { allowExtension: true });
db.loadExtension(sqliteVec.getLoadablePath());

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');
// Deleted content is overwritten in the database file, not just unlinked from the b-tree.
db.exec('PRAGMA secure_delete = ON;');

/** Identifies the embedding model + size; vectors from different spaces are never compared. */
export const EMBED_SPACE = `gemini:${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}`;

function createSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      -- When the user last cleared their chat history: an answer begun earlier is not saved.
      history_cleared_at INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      content_hash TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'ready', 'failed')),
      pages INTEGER,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      chunker_version INTEGER,
      embed_space TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      -- A new version being indexed next to the live one it will replace.
      replaces_id TEXT
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('prose', 'table')),
      heading_path TEXT NOT NULL DEFAULT '',
      page_start INTEGER,
      page_end INTEGER,
      text TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      text, heading_path, filename, user_id UNINDEXED,
      tokenize = 'porter unicode61'
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      citations_json TEXT,
      created_at INTEGER NOT NULL,
      -- An answer's question (deleting a document removes both).
      reply_to TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_user_id ON chunks(user_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON chunks(document_id);
    -- One live document per filename; a staged replacement may share the name.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_live_name ON documents(user_id, filename) WHERE replaces_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
    CREATE INDEX IF NOT EXISTS idx_documents_queue ON documents(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_messages_user_id_created_at ON messages(user_id, created_at);

    -- Files whose removal failed (locked on Windows, crash between commit and unlink): retried.
    CREATE TABLE IF NOT EXISTS file_deletions (
      path TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    -- Per-user encrypted Gemini API keys and preferred answer model.
    CREATE TABLE IF NOT EXISTS user_gemini_keys (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      encrypted_key TEXT,
      iv TEXT,
      auth_tag TEXT,
      key_last4 TEXT,
      model TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

function ensureVectorTable(): void {
  const dim = config.GEMINI_EMBEDDING_DIM;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'embed_dim'").get() as { value: string } | undefined;
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunks_vec'").get();

  if (exists && row && Number(row.value) !== dim) {
    // Dimension changed: every stored vector is unusable. Drop them and re-index all documents.
    logger.warn('db', `embedding dimension changed ${row.value} -> ${dim}; re-indexing all documents`);
    withTransaction(() => {
      db.exec('DROP TRIGGER IF EXISTS chunks_after_delete');
      db.exec('DELETE FROM chunks; DELETE FROM chunks_fts; DROP TABLE chunks_vec;');
      db.exec("UPDATE documents SET status = 'queued', attempts = 0, next_attempt_at = 0 WHERE status <> 'failed'");
    });
  }

  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
      user_id TEXT PARTITION KEY,
      embedding FLOAT[${dim}] distance_metric=cosine
    );
  `);
  db.prepare("INSERT INTO meta(key, value) VALUES ('embed_dim', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(dim));

  // Deleting a chunk (directly or via ON DELETE CASCADE) removes its index entries too,
  // so deleted or replaced documents can never be retrieved.
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS chunks_after_delete AFTER DELETE ON chunks BEGIN
      DELETE FROM chunks_fts WHERE rowid = old.id;
      DELETE FROM chunks_vec WHERE rowid = old.id;
    END;
  `);
}

createSchema();
ensureVectorTable();
try {
  // FTS5 keeps deleted terms in its index until merged; secure-delete removes them at once.
  db.exec("INSERT INTO chunks_fts(chunks_fts, rank) VALUES('secure-delete', 1)");
} catch (err) {
  logger.warn('db', 'FTS5 secure-delete unavailable:', (err as Error).message);
}

/**
 * After a deletion: copy the WAL into the database (where secure_delete has zeroed the freed
 * pages) and truncate it, so the deleted text is not left in the write-ahead log.
 */
export function checkpointAfterDelete(): void {
  try {
    // A reader holding an old snapshot blocks the truncate (busy = 1); the next checkpoint
    // (after the next delete, or SQLite's automatic one) completes it.
    const r = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number } | undefined;
    if (r?.busy) logger.warn('db', 'WAL checkpoint blocked by an open reader; it will complete on a later checkpoint');
  } catch (err) {
    logger.warn('db', 'WAL checkpoint failed:', (err as Error).message);
  }
}

/** Record the unlink in the same transaction that removes the document row. */
export function queueStoredFileDeletion(filePath: string): void {
  db.prepare('INSERT OR IGNORE INTO file_deletions (path, created_at) VALUES (?, ?)').run(filePath, Date.now());
}

/** Removes a stored file; a failure is recorded and retried later, never silently ignored. */
export async function removeStoredFile(filePath: string): Promise<void> {
  try {
    await fs.promises.rm(filePath, { force: true });
    db.prepare('DELETE FROM file_deletions WHERE path = ?').run(filePath);
  } catch (err) {
    logger.warn('files', 'could not delete a stored file, will retry:', (err as Error).message);
    db.prepare(
      `INSERT INTO file_deletions (path, attempts, created_at) VALUES (?, 1, ?)
       ON CONFLICT(path) DO UPDATE SET attempts = attempts + 1`,
    ).run(filePath, Date.now());
  }
}

/** Retries file removals that failed earlier (called at startup and periodically). */
export async function retryFileDeletions(): Promise<void> {
  const rows = db.prepare('SELECT path FROM file_deletions').all() as { path: string }[];
  for (const r of rows) await removeStoredFile(r.path);
}

export function withTransaction<T>(fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
