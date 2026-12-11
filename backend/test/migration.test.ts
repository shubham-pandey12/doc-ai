/**
 * Schema migrations run against real old-format databases: a v3 database (table-level
 * UNIQUE(user_id, filename)) and one left broken by an earlier faulty v4 migration (chunks'
 * foreign key pointing at a dropped "documents_v3"). Each case opens the database through db.ts
 * in a child process, exactly as the server does at startup.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as sqliteVec from 'sqlite-vec';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const V3_DOCUMENTS = `CREATE TABLE documents (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  filename TEXT NOT NULL, stored_path TEXT NOT NULL, content_hash TEXT,
  status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'ready', 'failed')),
  pages INTEGER, summary TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0, chunker_version INTEGER, embed_space TEXT, doc_type TEXT,
  enrichment TEXT NOT NULL DEFAULT 'none', enrich_attempts INTEGER NOT NULL DEFAULT 0,
  next_enrich_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, filename))`;
const chunksReferencing = (parent: string) => `CREATE TABLE chunks (
  id INTEGER PRIMARY KEY, document_id TEXT NOT NULL REFERENCES ${parent}(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('prose', 'table')), heading_path TEXT NOT NULL DEFAULT '',
  page_start INTEGER, page_end INTEGER, text TEXT NOT NULL)`;

function makeDb(documentsSql: string, chunksSql: string, extraDoc = false): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-migrate-'));
  const db = new DatabaseSync(path.join(dir, 'app.db'), { enableForeignKeyConstraints: false });
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    ${documentsSql}; ${chunksSql};
    INSERT INTO users VALUES ('u1', 'a@example.test', 'x', 1);
    INSERT INTO documents (id, user_id, filename, stored_path, content_hash, status, created_at)
      VALUES ('d1', 'u1', 'policy.pdf', '/nowhere/d1.pdf', 'h1', 'ready', 1);
    INSERT INTO chunks (id, document_id, user_id, idx, kind, text) VALUES (1, 'd1', 'u1', 0, 'prose', 'alpha');
    PRAGMA user_version = 3;`);
  // A chunk whose document was deleted while the foreign key was broken (no cascade happened).
  if (extraDoc) db.exec("INSERT INTO chunks (id, document_id, user_id, idx, kind, text) VALUES (2, 'gone', 'u1', 0, 'prose', 'orphan')");
  db.close();
  return dir;
}

function openWithApp(dir: string): void {
  execFileSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/db.ts')"], {
    cwd: backendDir,
    env: { ...process.env, DATA_DIR: dir, NODE_ENV: 'test', AI_FAKE: '1' },
    stdio: 'pipe',
  });
}

/** Opens the migrated database the way the app does (the chunk triggers need sqlite-vec). */
function openApp(dir: string): DatabaseSync {
  const db = new DatabaseSync(path.join(dir, 'app.db'), { allowExtension: true });
  db.loadExtension(sqliteVec.getLoadablePath());
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function check(dir: string) {
  const db = new DatabaseSync(path.join(dir, 'app.db'));
  const chunksSql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'chunks'").get() as { sql: string }).sql;
  const docsSql = (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'documents'").get() as { sql: string }).sql;
  const out = {
    chunksSql,
    docsSql,
    docs: (db.prepare('SELECT COUNT(*) AS n FROM documents').get() as { n: number }).n,
    chunks: (db.prepare('SELECT id FROM chunks ORDER BY id').all() as { id: number }[]).map((r) => r.id),
    leftovers: (db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%\\_v3' ESCAPE '\\' OR name LIKE '%\\_new' ESCAPE '\\'").all() as { name: string }[]).length,
  };
  db.close();
  return out;
}

describe('schema migrations', () => {
  it('v3 -> v4 keeps every row and the chunks -> documents cascade', () => {
    const dir = makeDb(V3_DOCUMENTS, chunksReferencing('documents'));
    openWithApp(dir);
    const r = check(dir);
    assert.doesNotMatch(r.docsSql, /UNIQUE\s*\(\s*user_id\s*,\s*filename\s*\)/i);
    assert.match(r.chunksSql, /REFERENCES\s+"?documents"?\s*\(id\)/i);
    assert.equal(r.docs, 1);
    assert.deepEqual(r.chunks, [1]);
    assert.equal(r.leftovers, 0);

    // The cascade works: deleting the document deletes its chunks.
    const db = openApp(dir);
    db.exec("DELETE FROM documents WHERE id = 'd1'");
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n, 0);
    db.close();

    // Opening again is a no-op.
    openWithApp(dir);
    assert.equal(check(dir).leftovers, 0);
  });

  it('repairs a database left with chunks pointing at a dropped documents_v3', () => {
    const v4Docs = V3_DOCUMENTS.replace(',\n  UNIQUE(user_id, filename))', ', replaces_id TEXT)');
    const dir = makeDb(v4Docs, chunksReferencing('"documents_v3"'), true);
    openWithApp(dir);
    const r = check(dir);
    assert.match(r.chunksSql, /REFERENCES\s+"?documents"?\s*\(id\)/i);
    assert.deepEqual(r.chunks, [1], 'the orphan chunk of a deleted document is removed');
    const db = openApp(dir);
    db.exec("DELETE FROM documents WHERE id = 'd1'");
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n, 0);
    db.close();
  });
});

describe('index consistency at startup', () => {
  it('removes keyword and vector entries whose chunk is gone, so new chunks can reuse the ids', () => {
    const dir = makeDb(V3_DOCUMENTS, chunksReferencing('documents'));
    openWithApp(dir); // creates the indexes
    const db = openApp(dir);
    db.exec("INSERT INTO chunks_fts (rowid, text, heading_path, filename, user_id) VALUES (99, 'deleted secret text', '', 'x', 'u1')");
    db.close();
    openWithApp(dir);
    const after = openApp(dir);
    assert.equal((after.prepare('SELECT COUNT(*) AS n FROM chunks_fts WHERE rowid = 99').get() as { n: number }).n, 0);
    after.close();
  });
});

describe('startup configuration (Phase 3)', () => {
  const start = (env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', '-e', "await import('./src/config.ts')"], {
      cwd: backendDir,
      env: { ...process.env, ...env },
      encoding: 'utf8',
    });

  it('refuses the example JWT secret and other placeholders', () => {
    for (const secret of ['replace with 32+ random characters', 'a'.repeat(40), 'changeme-changeme-changeme-changeme']) {
      const r = start({ JWT_SECRET: secret });
      assert.equal(r.status, 1, secret);
      assert.match(r.stderr, /JWT_SECRET/);
    }
    assert.equal(start({ JWT_SECRET: 'q8Zk2Lw9Vt4Yp7Rx1Nc6Hs3Mf5Jd0Gb-Ea_Ku' }).status, 0);
  });
});
