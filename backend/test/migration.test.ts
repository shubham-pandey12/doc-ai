/**
 * Schema migrations run against real v3 and v4 databases, including one left with a broken
 * chunks foreign key. Each case opens the database through db.ts as the server does at startup.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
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
  it('upgrades v3 while keeping every row and the chunks -> documents cascade', () => {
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

describe('v4 database migration', () => {
  it('purges generated text and preserves isolated documents, indexes and history', async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-migrate-v4-'));
    const file = path.join(dir, 'app.db');
    const old = openApp(dir);
    let db: DatabaseSync | undefined;
    t.after(() => {
      db?.close();
      old.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    old.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    old.exec(fs.readFileSync(path.join(backendDir, 'test/fixtures/schema-v4.sql'), 'utf8'));
    old.exec("INSERT INTO meta VALUES ('embed_dim', '1536')");
    const markers = ['legacy_profile_e2e', 'legacy_type_e2e', 'legacy_question_e2e'];
    const vector = new Float32Array(1536).fill(1);
    const text = ['The escalation contact is Avery.', 'The escalation contact is Morgan.'];
    const filenames = ['operations.txt', 'private.txt'];
    const paths = filenames.map((name) => path.join(dir, name));
    for (const [i, name] of filenames.entries()) {
      const userId = `user-${i}`;
      const docId = `doc-${i}`;
      const rowId = i + 1;
      fs.writeFileSync(paths[i]!, text[i]!);
      old.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, 1)')
        .run(userId, `${userId}@example.test`, 'x');
      old.prepare(`INSERT INTO documents (id, user_id, filename, stored_path, content_hash, status, pages,
        summary, doc_type, enrichment, enrich_attempts, chunker_version, embed_space, created_at)
        VALUES (?, ?, ?, ?, ?, 'ready', 1, ?, ?, 'done', 1, 4, 'gemini:gemini-embedding-001:1536', 1)`)
        .run(docId, userId, name, paths[i]!, `hash-${i}`, markers[0]!, markers[1]!);
      old.prepare("INSERT INTO chunks (id, document_id, user_id, idx, kind, text) VALUES (?, ?, ?, 0, 'prose', ?)")
        .run(rowId, docId, userId, text[i]!);
      old.prepare("INSERT INTO chunks_fts (rowid, text, heading_path, filename, user_id) VALUES (?, ?, '', ?, ?)")
        .run(rowId, text[i]!, name, userId);
      old.prepare('INSERT INTO chunks_vec (rowid, user_id, embedding) VALUES (?, ?, ?)').run(BigInt(rowId), userId, vector);
      old.prepare('INSERT INTO chunk_questions (id, chunk_id, user_id, text) VALUES (?, ?, ?, ?)')
        .run(rowId, rowId, userId, markers[2]!);
      old.prepare('INSERT INTO questions_vec (rowid, user_id, embedding) VALUES (?, ?, ?)').run(BigInt(rowId), userId, vector);
      old.prepare("INSERT INTO messages (id, user_id, role, content, created_at) VALUES (?, ?, 'user', ?, 1)")
        .run(`msg-${i}`, userId, `Prior question from ${userId}`);
    }
    old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    for (const marker of markers) assert.ok(fs.readFileSync(file).includes(marker));
    old.prepare('UPDATE chunk_questions SET text = ? WHERE id = 1').run(`${markers[2]}_wal`);
    assert.ok(fs.readFileSync(`${file}-wal`).includes(`${markers[2]}_wal`));

    const settings = {
      DATA_DIR: dir,
      GEMINI_EMBEDDING_DIM: '1536',
      GEMINI_EMBEDDING_MODEL: 'gemini-embedding-001',
      WHOLE_CONTEXT_MAX_CHARS: '24000',
      VERIFIER: 'off',
    };
    const previous = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
    Object.assign(process.env, settings);
    try {
      ({ db } = await import('../src/db.js'));
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 5);
    const columns = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
    for (const name of ['summary', 'doc_type', 'enrichment', 'enrich_attempts', 'next_enrich_at']) {
      assert.ok(!columns.includes(name), name);
    }
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'questions_vec%' OR name LIKE '%chunk_questions%'").all(), []);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    for (const marker of markers) assert.ok(!fs.readFileSync(file).includes(marker), marker);
    assert.equal(fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0);
    for (const [i, filename] of paths.entries()) assert.equal(fs.readFileSync(filename, 'utf8'), text[i]);
    assert.deepEqual(db.prepare('SELECT user_id FROM chunks ORDER BY id').all().map((r) => r.user_id), ['user-0', 'user-1']);
    assert.deepEqual(db.prepare('SELECT embedding FROM chunks_vec ORDER BY rowid').all()
      .map((r) => Buffer.from(r.embedding as Uint8Array)), [Buffer.from(vector.buffer), Buffer.from(vector.buffer)]);

    const { signToken } = await import('../src/auth.js');
    const { default: chatRouter } = await import('../src/routes/chat.js');
    const { default: documentsRouter } = await import('../src/routes/documents.js');
    const app = express().use(cookieParser(), express.json()).use('/chat', chatRouter).use('/documents', documentsRouter);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.close(); });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const [i, filename] of filenames.entries()) {
      const headers = { cookie: `token=${signToken(`user-${i}`)}`, 'content-type': 'application/json' };
      const request = (endpoint: string, question?: string) => fetch(`http://127.0.0.1:${address.port}${endpoint}`, {
        headers, ...(question ? { method: 'POST', body: JSON.stringify({ question }) } : {}),
      });
      const docs = await request('/documents');
      assert.equal(docs.status, 200);
      assert.deepEqual((await docs.json()).documents.map((d: { filename: string; status: string }) => [d.filename, d.status]), [[filename, 'ready']]);
      const history = await request('/chat/history');
      assert.equal(history.status, 200);
      assert.deepEqual((await history.json()).messages.map((m: { id: string; content: string }) => [m.id, m.content]),
        [[`msg-${i}`, `Prior question from user-${i}`]]);
      const answer = await request('/chat', 'Who is the escalation contact?');
      assert.equal(answer.status, 200);
      const { message } = await answer.json();
      assert.equal(message.notFound, false);
      assert.ok(message.content.includes(text[i]!.slice(0, -1)));
      assert.deepEqual(message.sources.map((source: { filename: string }) => source.filename), [filename]);
    }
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

  it('ignores obsolete environment settings', () => {
    const r = start({ ENRICHMENT: 'invalid', MIN_QUESTION_SCORE: 'invalid', ENRICHMENT_MODEL: 'obsolete' });
    assert.equal(r.status, 0, r.stderr);
  });
});
