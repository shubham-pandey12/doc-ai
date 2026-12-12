/**
 * History sent with a new question: an earlier answer whose sources were replaced or deleted, or
 * that cites a document outside the current selection, never reaches the new prompt.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { it } from 'node:test';

const { db } = await import('../src/db.js');
const { recentHistory } = await import('../src/routes/chat.js');

it('leaves outdated, deleted and out-of-scope answers out of the prompt history, keeping the questions', () => {
  const userId = crypto.randomUUID();
  db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, `${userId}@example.test`, 'x', Date.now());
  let t = Date.now();
  const say = (role: 'user' | 'assistant', content: string, sources?: object[]) =>
    db
      .prepare('INSERT INTO messages (id, user_id, role, content, citations_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, role, content, sources ? JSON.stringify({ sources }) : null, t++);
  const src = (documentId: string, extra: object = {}) => ({ n: 1, documentId, filename: `${documentId}.pdf`, page: 1, excerpt: 'x', ...extra });

  say('user', 'What did the old price sheet say?');
  say('assistant', 'The plan cost $4,800 [1].', [src('a', { outdated: true, excerpt: null })]);
  say('user', 'And the contract?');
  say('assistant', 'The term is 18 months [1].', [src('b')]);

  const all = recentHistory(userId).map((h) => h.content);
  assert.deepEqual(all, ['What did the old price sheet say?', 'And the contract?', 'The term is 18 months [1].']);

  const scoped = recentHistory(userId, ['c']).map((h) => h.content);
  assert.deepEqual(scoped, ['What did the old price sheet say?', 'And the contract?']);
  assert.deepEqual(recentHistory(userId, ['b']).map((h) => h.content), all);

  say('user', 'Who is the contact?');
  say('assistant', 'Avery [1].', [src('d', { deleted: true })]);
  assert.ok(!recentHistory(userId).some((h) => h.content.includes('Avery')));
});

it('the query cache holds no question text and is cleared per user', async () => {
  const { embedQueries, cachedQueryKeys, clearQueryCache } = await import('../src/ingest/embed.js');
  await embedQueries('alice', ['What is the secret project budget?']);
  await embedQueries('bob', ['What is the secret project budget?']);
  assert.equal(cachedQueryKeys('alice').length, 1);
  assert.ok(!cachedQueryKeys('alice').some((k) => k.includes('secret')));
  clearQueryCache('alice');
  assert.equal(cachedQueryKeys('alice').length, 0);
  assert.equal(cachedQueryKeys('bob').length, 1, "another user's cache is untouched");
});

it('embedding stops before the next batch once the document is gone', async () => {
  const { embedTexts } = await import('../src/ingest/embed.js');
  const texts = Array.from({ length: 400 }, (_, i) => `chunk ${i} ${'text '.repeat(50)}`);
  let batches = 0;
  await assert.rejects(
    embedTexts('test-user', texts, () => {
      batches++;
      if (batches > 1) throw new Error('deleted');
    }),
    /deleted/,
  );
  assert.equal(batches, 2, 'no request after the check failed');
  let all = 0;
  assert.equal((await embedTexts('test-user', texts, () => void all++)).length, texts.length);
  assert.ok(all > 1, 'the check runs before every batch');
});

it('a server error never returns its exception text; a client error keeps its message', async () => {
  const { errorHandler } = await import('../src/errors.js');
  const reply = (err: unknown) => {
    const out: { status?: number; body?: { error: string } } = {};
    const res = { status: (s: number) => ((out.status = s), res), json: (b: { error: string }) => ((out.body = b), res) };
    errorHandler(err, {} as never, res as never, () => {});
    return out;
  };
  const server = reply(new Error('SQLITE_ERROR: no such table at C:\\data\\app.db'));
  assert.equal(server.status, 500);
  assert.doesNotMatch(server.body!.error, /SQLITE|app\.db/);
  const client = reply(Object.assign(new Error('File too large'), { status: 413 }));
  assert.deepEqual(client, { status: 413, body: { error: 'File too large' } });
});

it('a clear during an in-flight query embedding leaves nothing cached', async () => {
  const { embedQueries, cachedQueryKeys, clearQueryCache } = await import('../src/ingest/embed.js');
  const pending = embedQueries('carol', ['What does the deleted memo say?']);
  clearQueryCache('carol'); // arrives while the provider call is in flight
  assert.equal((await pending).length, 1, 'the request still gets its vector');
  assert.equal(cachedQueryKeys('carol').length, 0);
});
