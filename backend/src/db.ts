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
// Deleted content is overwritten in the database file, not just unlinked from the b-tree.
db.exec('PRAGMA secure_delete = ON;');

const SCHEMA_VERSION = 5;

/** Identifies the embedding model + size; vectors from different spaces are never compared. */
export const EMBED_SPACE = `gemini:${config.GEMINI_EMBEDDING_MODEL}:${config.GEMINI_EMBEDDING_DIM}`;

function userVersion(): number {
  return (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
}

/** The documents table, under a given name (a rebuild creates it as documents_new first). */
const documentsTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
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
      -- A new version being indexed next to the live one it will replace (see LIVE_NAME_INDEX).
      replaces_id TEXT
    );`;

/** The chunks table, under a given name. Its foreign key always names "documents". */
const chunksTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
      id INTEGER PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('prose', 'table')),
      heading_path TEXT NOT NULL DEFAULT '',
      page_start INTEGER,
      page_end INTEGER,
      text TEXT NOT NULL
    );`;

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

    ${documentsTable('documents')}

    ${chunksTable('chunks')}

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
    CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
    CREATE INDEX IF NOT EXISTS idx_documents_queue ON documents(status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_messages_user_id_created_at ON messages(user_id, created_at);

    -- Files whose removal failed (locked on Windows, crash between commit and unlink): retried.
    CREATE TABLE IF NOT EXISTS file_deletions (
      path TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
  `);
}

/** One live document per filename; a staged new version (replaces_id set) may share the name. */
const LIVE_NAME_INDEX =
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_live_name ON documents(user_id, filename) WHERE replaces_id IS NULL';

/**
 * Rebuilds a table with a new definition, keeping its rows (SQLite's documented procedure: create
 * the new table, copy, drop the old, rename the new). The rename must go new -> old name: renaming
 * the OLD table first would make SQLite repoint other tables' foreign keys at the renamed copy.
 * Foreign keys are off during the swap and checked before commit.
 */
function rebuildTable(name: string, ddl: (name: string) => string): void {
  const cols = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);
  const newCols = new Set((() => {
    db.exec(ddl(`${name}_new`));
    return (db.prepare(`PRAGMA table_info(${name}_new)`).all() as { name: string }[]).map((c) => c.name);
  })());
  const shared = cols.filter((c) => newCols.has(c)).join(', ');
  db.exec(`INSERT INTO ${name}_new (${shared}) SELECT ${shared} FROM ${name}`);
  db.exec(`DROP TABLE ${name}`);
  db.exec(`ALTER TABLE ${name}_new RENAME TO ${name}`);
}

function withForeignKeysOff(fn: () => void): void {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    withTransaction(() => {
      fn();
      createSchema(); // indexes dropped with the old tables
      const broken = db.prepare('PRAGMA foreign_key_check').all();
      if (broken.length > 0) throw new Error(`foreign key check failed: ${JSON.stringify(broken.slice(0, 3))}`);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

const tableSql = (name: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as { sql: string } | undefined)?.sql ?? '';

/**
 * Repairs databases migrated by an earlier, faulty v4 migration that left chunks' foreign key
 * pointing at a dropped "documents_v3" table (no cascade on delete, inserts failing).
 */
function repairChunkForeignKey(): void {
  if (!/REFERENCES\s+"?documents_v3"?/i.test(tableSql('chunks'))) return;
  console.warn('[db] repairing chunks foreign key (left by an earlier migration)');
  // Documents deleted while the key was broken left their chunks behind (no cascade ran).
  db.exec('DELETE FROM chunks WHERE document_id NOT IN (SELECT id FROM documents)');
  rebuildTable('chunks', chunksTable);
}

/**
 * Keeps the indexes in step with their tables: chunks whose document is gone, then keyword and
 * vector entries whose chunk is gone. Such leftovers would keep deleted text
 * searchable, and block new chunks that reuse their row ids. (Seen after the faulty v4 migration
 * left chunks without a working foreign key for a while.)
 */
function removeOrphanChunks(): void {
  const r = db.prepare('DELETE FROM chunks WHERE document_id NOT IN (SELECT id FROM documents)').run();
  if (Number(r.changes) > 0) console.warn(`[db] removed ${r.changes} chunk(s) of deleted documents`);
  const sweep = (index: string, table: string) => {
    const ids = (db.prepare(`SELECT rowid AS id FROM ${index} WHERE rowid NOT IN (SELECT id FROM ${table})`).all() as { id: number }[]).map(
      (x) => BigInt(x.id),
    );
    if (ids.length === 0) return;
    const del = db.prepare(`DELETE FROM ${index} WHERE rowid = ?`);
    withTransaction(() => ids.forEach((id) => del.run(id)));
    console.warn(`[db] removed ${ids.length} stale ${index} entr${ids.length === 1 ? 'y' : 'ies'}`);
  };
  sweep('chunks_fts', 'chunks');
  sweep('chunks_vec', 'chunks');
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

function migrateFromV1(): void {
  // v1 stored embeddings as BLOBs on chunks and had no job-queue columns. Chunks are rebuilt
  // by re-indexing from the stored files; documents are kept and queued.
  console.log('[db] migrating schema v1 -> v2 (documents will be re-indexed)');
  withForeignKeysOff(() => {
    db.exec('DROP TABLE IF EXISTS chunks');
    db.exec(documentsTable('documents_new'));
    db.exec(`
      INSERT INTO documents_new (id, user_id, filename, stored_path, status, created_at, updated_at)
      SELECT id, user_id, filename, stored_path, 'queued', created_at, created_at FROM documents;
      DROP TABLE documents;
      ALTER TABLE documents_new RENAME TO documents;
      PRAGMA user_version = 2;
    `);
  });
}

function migrateToV5(): void {
  console.log('[db] migrating schema to v5');
  withForeignKeysOff(() => {
    db.exec('DROP TABLE IF EXISTS chunk_questions; DROP TABLE IF EXISTS questions_vec');
    rebuildTable('documents', documentsTable);
    repairChunkForeignKey();
    db.exec(LIVE_NAME_INDEX);
  });
}

function truncateMigrationWal(): void {
  const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number };
  if (result.busy) throw new Error('Schema migration requires a WAL checkpoint. Close other database readers and restart.');
}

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

/** Adds missing columns to older tables retained in place. */
function addMissingColumns(): void {
  const columnsOf = (t: string) => new Set((db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name));
  const other: [string, string, string][] = [
    ['messages', 'reply_to', 'TEXT'],
    ['users', 'history_cleared_at', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [table, name, type] of other) {
    if (!columnsOf(table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

const version = userVersion();
const hasDocuments = Boolean(tableSql('documents'));
const upgrading = hasDocuments && version < SCHEMA_VERSION;
if (hasDocuments && version < 2) migrateFromV1();
else if (upgrading) migrateToV5();
createSchema();
addMissingColumns();
db.exec(LIVE_NAME_INDEX);
backfillContentHashes();
ensureVectorTable();
removeOrphanChunks();
try {
  // FTS5 keeps deleted terms in its index until merged; secure-delete removes them at once.
  db.exec("INSERT INTO chunks_fts(chunks_fts, rank) VALUES('secure-delete', 1)");
} catch (err) {
  console.warn('[db] FTS5 secure-delete unavailable:', (err as Error).message);
}

// Record v5 only after scrubbing both files. If startup is interrupted, the table migration
// can repeat and startup retries the purge.
if (upgrading) {
  db.exec('VACUUM');
  truncateMigrationWal();
}
if (version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
if (upgrading) truncateMigrationWal();

/**
 * After a deletion: copy the WAL into the database (where secure_delete has zeroed the freed
 * pages) and truncate it, so the deleted text is not left in the write-ahead log.
 */
export function checkpointAfterDelete(): void {
  try {
    // A reader holding an old snapshot blocks the truncate (busy = 1); the next checkpoint
    // (after the next delete, or SQLite's automatic one) completes it.
    const r = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number } | undefined;
    if (r?.busy) console.warn('[db] WAL checkpoint blocked by an open reader; it will complete on a later checkpoint');
  } catch (err) {
    console.warn('[db] WAL checkpoint failed:', (err as Error).message);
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
    console.warn('[files] could not delete a stored file, will retry:', (err as Error).message);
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
