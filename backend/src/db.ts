import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as sqliteVec from 'sqlite-vec';
import { ROOT_DIR, config } from './config.js';

export const DATA_DIR = config.DATA_DIR ? path.resolve(config.DATA_DIR) : path.join(ROOT_DIR, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'), { allowExtension: true });
db.loadExtension(sqliteVec.getLoadablePath());

db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');

const SCHEMA_VERSION = 3;

/** Identifies the embedding model + size; vectors from different spaces are never compared. */
export const EMBED_SPACE = `gemini:${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}`;

function userVersion(): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

function createSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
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
      summary TEXT,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      chunker_version INTEGER,
      embed_space TEXT,
      doc_type TEXT,
      enrichment TEXT NOT NULL DEFAULT 'none' CHECK(enrichment IN ('none', 'pending', 'running', 'done', 'failed')),
      enrich_attempts INTEGER NOT NULL DEFAULT 0,
      next_enrich_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE(user_id, filename)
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

    -- Questions each chunk answers, written by the LLM at upload ("enrichment"). They are embedded
    -- in questions_vec, so a user's wording can match a question even when it shares no words
    -- with the document text ("home broadband" vs "residential high-speed internet").
    CREATE TABLE IF NOT EXISTS chunk_questions (
      id INTEGER PRIMARY KEY,
      chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      citations_json TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_user_id ON chunks(user_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_document_id ON chunks(document_id);
    CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
    CREATE INDEX IF NOT EXISTS idx_documents_queue ON documents(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_chunk_questions_chunk_id ON chunk_questions(chunk_id);
    CREATE INDEX IF NOT EXISTS idx_messages_user_id_created_at ON messages(user_id, created_at);
  `);
}

function ensureVectorTable(): void {
  const dim = config.GEMINI_EMBEDDING_DIM;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'embed_dim'").get() as { value: string } | undefined;
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'chunks_vec'").get();

  if (exists && row && Number(row.value) !== dim) {
    // Dimension changed: every stored vector is unusable. Drop them and re-index all documents.
    console.warn(`[db] embedding dimension changed ${row.value} -> ${dim}; re-indexing all documents`);
    withTransaction(() => {
      db.exec('DROP TRIGGER IF EXISTS chunks_after_delete');
      db.exec('DROP TRIGGER IF EXISTS chunk_questions_after_delete');
      db.exec('DELETE FROM chunk_questions; DELETE FROM chunks; DELETE FROM chunks_fts; DROP TABLE chunks_vec;');
      db.exec('DROP TABLE IF EXISTS questions_vec');
      db.exec("UPDATE documents SET status = 'queued', attempts = 0, next_attempt_at = 0 WHERE status <> 'failed'");
    });
  }

  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
      user_id TEXT PARTITION KEY,
      embedding FLOAT[${dim}] distance_metric=cosine
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS questions_vec USING vec0(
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
    CREATE TRIGGER IF NOT EXISTS chunk_questions_after_delete AFTER DELETE ON chunk_questions BEGIN
      DELETE FROM questions_vec WHERE rowid = old.id;
    END;
  `);
}

function migrateFromV1(): void {
  // v1 stored embeddings as BLOBs on chunks and had no job-queue columns. Chunks are rebuilt
  // by re-indexing from the stored files; documents are kept and queued.
  console.log('[db] migrating schema v1 -> v2 (documents will be re-indexed)');
  withTransaction(() => {
    db.exec('DROP TABLE IF EXISTS chunks');
    // Indexes follow a renamed table; drop them so createSchema() builds them on the new table.
    db.exec('DROP INDEX IF EXISTS idx_documents_user_id');
    db.exec('ALTER TABLE documents RENAME TO documents_v1');
    createSchema();
    db.exec(`
      INSERT INTO documents (id, user_id, filename, stored_path, status, pages, summary, error, created_at, updated_at)
      SELECT id, user_id, filename, stored_path, 'queued', NULL, NULL, NULL, created_at, created_at FROM documents_v1;
      DROP TABLE documents_v1;
    `);
    // Recorded inside the same transaction, so a crash can never re-run this migration on v2 data.
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}

// Only a genuine v1 database (user_version 0 or 1) is rebuilt; later versions migrate in place.
const hasV1Documents =
  userVersion() < 2 &&
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'documents'").get();

/**
 * Documents without a content hash (migrated from v1, or older rows) get it recomputed from the
 * stored file — the same SHA-256 the upload route uses — so re-uploading identical bytes stays a
 * no-op. Missing files are skipped.
 */
function backfillContentHashes(): void {
  const rows = db.prepare('SELECT id, stored_path FROM documents WHERE content_hash IS NULL').all() as {
    id: string;
    stored_path: string;
  }[];
  let fixed = 0;
  for (const r of rows) {
    try {
      const hash = crypto.createHash('sha256').update(fs.readFileSync(r.stored_path)).digest('hex');
      db.prepare('UPDATE documents SET content_hash = ? WHERE id = ? AND content_hash IS NULL').run(hash, r.id);
      fixed++;
    } catch {
      // File gone: nothing to hash. The document still works; a re-upload simply re-indexes it.
    }
  }
  if (fixed > 0) console.log(`[db] restored content hashes for ${fixed} document(s)`);
}

/** v2 → v3: enrichment columns on documents (new tables come from createSchema). Idempotent. */
function addMissingColumns(): void {
  const have = new Set((db.prepare('PRAGMA table_info(documents)').all() as { name: string }[]).map((c) => c.name));
  const add: [string, string][] = [
    ['doc_type', 'TEXT'],
    ['enrichment', "TEXT NOT NULL DEFAULT 'none' CHECK(enrichment IN ('none', 'pending', 'running', 'done', 'failed'))"],
    ['enrich_attempts', 'INTEGER NOT NULL DEFAULT 0'],
    ['next_enrich_at', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  const missing = add.filter(([name]) => !have.has(name));
  if (missing.length === 0) return;
  withTransaction(() => {
    for (const [name, type] of missing) db.exec(`ALTER TABLE documents ADD COLUMN ${name} ${type}`);
  });
  console.log(`[db] added columns: ${missing.map(([n]) => n).join(', ')}`);
}

if (hasV1Documents) {
  migrateFromV1();
} else {
  createSchema();
}
addMissingColumns();
backfillContentHashes();
ensureVectorTable();
db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);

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
