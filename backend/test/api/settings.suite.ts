import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { backendDir, Client, createApiSuite, providerPort, sleep } from '../helpers.js';

describe('Gemini settings API (end to end)', () => {
  const { createClient, getLog } = createApiSuite();
  const alice = createClient();
  const bob = createClient();

  before(async () => {
    await alice.signup('settings-alice');
    await bob.signup('settings-bob');
  });

  it('rejects unauthenticated requests with 401', async () => {
    const anon = createClient();
    assert.equal((await anon.json('GET', '/api/settings/gemini')).status, 401);
    assert.equal((await anon.json('PUT', '/api/settings/gemini', { apiKey: 'AIzaSyAnonTestKey1234567' })).status, 401);
    assert.equal((await anon.json('POST', '/api/settings/gemini/test', {})).status, 401);
    assert.equal((await anon.json('DELETE', '/api/settings/gemini')).status, 401);
  });

  it('saves, reads, replaces and deletes a key without ever returning the full key or logging it', async () => {
    const key1 = 'AIzaSyFirstSecretKey00001111';
    const key2 = 'AIzaSySecondSecretKey00002222';

    const initialRes = await alice.req('GET', '/api/settings/gemini');
    assert.equal(initialRes.status, 200);
    const initial = (await initialRes.json()) as {
      hasKey: boolean;
      keyLast4: string | null;
      model: string;
      availableModels: string[];
      source: string;
    };
    assert.equal(initial.hasKey, false);
    assert.equal(initial.keyLast4, null);
    assert.ok(initial.availableModels.length > 0);

    const put1Res = await alice.req('PUT', '/api/settings/gemini', { apiKey: key1, model: 'gemini-2.5-flash' });
    assert.equal(put1Res.status, 200);
    const put1Raw = await put1Res.text();
    assert.ok(!put1Raw.includes(key1), 'PUT response must never contain the full key');
    const put1 = JSON.parse(put1Raw) as { hasKey: boolean; keyLast4: string | null; model: string; source: string };
    assert.equal(put1.hasKey, true);
    assert.equal(put1.keyLast4, '1111');
    assert.equal(put1.model, 'gemini-2.5-flash');
    assert.equal(put1.source, 'user');

    const get1Res = await alice.req('GET', '/api/settings/gemini');
    assert.equal(get1Res.status, 200);
    const get1Raw = await get1Res.text();
    assert.ok(!get1Raw.includes(key1), 'GET response must never contain the full key');
    const get1 = JSON.parse(get1Raw) as { hasKey: boolean; keyLast4: string | null; model: string; source: string };
    assert.equal(get1.hasKey, true);
    assert.equal(get1.keyLast4, '1111');
    assert.equal(get1.model, 'gemini-2.5-flash');
    assert.equal(get1.source, 'user');

    // Replace key without changing model
    const put2Res = await alice.req('PUT', '/api/settings/gemini', { apiKey: key2 });
    assert.equal(put2Res.status, 200);
    const put2Raw = await put2Res.text();
    assert.ok(!put2Raw.includes(key2), 'replace response must never contain the full key');
    const put2 = JSON.parse(put2Raw) as { hasKey: boolean; keyLast4: string | null; model: string };
    assert.equal(put2.hasKey, true);
    assert.equal(put2.keyLast4, '2222');
    assert.equal(put2.model, 'gemini-2.5-flash');

    // Bob cannot see or delete Alice's key
    const bobGet = await bob.json('GET', '/api/settings/gemini');
    assert.equal(bobGet.status, 200);
    assert.equal(bobGet.body.hasKey, false);
    assert.equal(bobGet.body.keyLast4, null);
    assert.equal((await bob.json('DELETE', '/api/settings/gemini')).status, 200);
    const aliceStillHasKey = await alice.json('GET', '/api/settings/gemini');
    assert.equal(aliceStillHasKey.body.hasKey, true);
    assert.equal(aliceStillHasKey.body.keyLast4, '2222');

    // Alice deletes her key
    const del = await alice.json('DELETE', '/api/settings/gemini');
    assert.equal(del.status, 200);
    assert.equal(del.body.hasKey, false);
    assert.equal(del.body.keyLast4, null);

    // Neither key ever appeared in server logs
    const logs = getLog();
    assert.ok(!logs.includes(key1), 'server logs must not contain key1');
    assert.ok(!logs.includes(key2), 'server logs must not contain key2');
  });

  it('rejects invalid models, empty payloads, and oversized keys with 400', async () => {
    assert.equal((await alice.json('PUT', '/api/settings/gemini', {})).status, 400);
    assert.equal((await alice.json('PUT', '/api/settings/gemini', { model: 'gemini-nonexistent-model' })).status, 400);
    assert.equal((await alice.json('PUT', '/api/settings/gemini', { apiKey: 'short' })).status, 400);
    assert.equal((await alice.json('PUT', '/api/settings/gemini', { apiKey: 'k'.repeat(513) })).status, 400);
    assert.equal((await alice.json('PUT', '/api/settings/gemini', { apiKey: 'AIzaSy has spaces 12345' })).status, 400);
    assert.equal((await alice.json('POST', '/api/settings/gemini/test', { apiKey: 'k'.repeat(513) })).status, 400);
  });
});

it('uses per-user Gemini keys with env fallback, isolates users, and tests connection states', async (t) => {
  const seenEmbedKeys: string[] = [];
  const seenGenerateCalls: { key: string; endpoint: string }[] = [];
  let testModelStatus = 200;

  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += String(part);
    const apiKey = String(req.headers['x-goog-api-key'] ?? '');
    const endpoint = req.url!.split('?')[0]!;

    if (endpoint === '/v1/models') {
      res.writeHead(testModelStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(testModelStatus === 200 ? { models: [] } : { error: { code: testModelStatus, message: 'stub error' } }));
      return;
    }

    if (endpoint.endsWith(':batchEmbedContents')) {
      seenEmbedKeys.push(apiKey);
      const { requests } = JSON.parse(body) as { requests: unknown[] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ embeddings: requests.map(() => ({ values: Array(1536).fill(1) })) }));
      return;
    }

    if (endpoint.endsWith(':streamGenerateContent')) {
      if (body.includes('<followups_request/>')) {
        const data = { candidates: [{ content: { role: 'model', parts: [{ text: '[]' }] }, finishReason: 'STOP' }] };
        res.setHeader('content-type', 'text/event-stream');
        res.end(`data: ${JSON.stringify(data)}\n\n`);
        return;
      }
      seenGenerateCalls.push({ key: apiKey, endpoint });
      const prompt = (JSON.parse(body) as { contents: { parts: { text: string }[] }[] })
        .contents.flatMap(({ parts }) => parts.map((p) => p.text)).join('\n');
      const searched = prompt.includes('<tool_result>');
      const text = searched
        ? 'The escalation contact is Priya Nair [1].'
        : '<tool>{"name":"search_documents","query":"escalation contact"}</tool>';
      const data = { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] };
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify(data)}\n\n`);
      return;
    }

    res.writeHead(404).end();
  });

  provider.listen(0, '127.0.0.1');
  t.after(() => { provider.close(); });
  await once(provider, 'listening');
  const address = provider.address();
  assert.ok(address && typeof address !== 'string');
  const stubBaseUrl = `http://127.0.0.1:${address.port}`;

  async function startServer(port: number, envGeminiKey: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-settings-'));
    let log = '';
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: backendDir,
      env: {
        ...process.env,
        DATA_DIR: dir,
        LOG_LEVEL: 'info',
        HOST: '127.0.0.1',
        PORT: String(port),
        AI_FAKE: '0',
        GOOGLE_GEMINI_BASE_URL: stubBaseUrl,
        GOOGLE_GENAI_USE_VERTEXAI: 'false',
        ANTHROPIC_API_KEY: '',
        GEMINI_API_KEY: envGeminiKey,
        GEMINI_CHAT_MODEL: 'gemini-3.5-flash-lite',
        GEMINI_FALLBACK_MODELS: 'gemini-3.1-flash-lite,gemini-3.5-flash',
        GEMINI_EMBEDDING_MODEL: 'test-embed',
        GEMINI_EMBEDDING_DIM: '1536',
        EMBED_CACHE_PATH: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (d) => (log += d));
    child.stderr!.on('data', (d) => (log += d));
    const exited = once(child, 'exit');
    t.after(async () => {
      child.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let i = 0; i < 300; i++) {
      const r = await fetch(`${baseUrl}/api/health`).catch(() => null);
      if (r?.ok && (await r.json()).reranker.ready) {
        ready = true;
        break;
      }
      await sleep(200);
    }
    assert.ok(ready, `backend failed to start:\n${log}`);
    return { baseUrl, getLog: () => log };
  }

  // Server 1: env key present -> user A uses own key & chosen model; user B falls back to env key.
  const envKey = 'AIzaSyEnvServerFallbackKey9999';
  const userAKey = 'AIzaSyUserAPersonalSecretKey1111';
  const srvWithEnv = await startServer(providerPort + 2, envKey);
  const userA = new Client(srvWithEnv.baseUrl);
  const userB = new Client(srvWithEnv.baseUrl);
  await userA.signup('byok-a');
  await userB.signup('byok-b');

  assert.equal((await userA.json('PUT', '/api/settings/gemini', { apiKey: userAKey, model: 'gemini-2.5-flash' })).status, 200);

  // Test Connection paths: 200, 400, 403, 429
  testModelStatus = 200;
  const okTest = await userA.json('POST', '/api/settings/gemini/test', {});
  assert.equal(okTest.status, 200);
  assert.equal(okTest.body.ok, true);
  assert.equal(okTest.body.message, 'Connected');

  testModelStatus = 400;
  const bad400 = await userA.json('POST', '/api/settings/gemini/test', { apiKey: 'AIzaSyUnsavedBadKey0000' });
  assert.equal(bad400.status, 200);
  assert.equal(bad400.body.ok, false);
  assert.match(bad400.body.message, /Invalid API key/i);

  testModelStatus = 403;
  const bad403 = await userA.json('POST', '/api/settings/gemini/test', {});
  assert.equal(bad403.status, 200);
  assert.equal(bad403.body.ok, false);
  assert.match(bad403.body.message, /Invalid API key/i);

  testModelStatus = 429;
  const quota429 = await userA.json('POST', '/api/settings/gemini/test', {});
  assert.equal(quota429.status, 200);
  assert.equal(quota429.body.ok, false);
  assert.match(quota429.body.message, /Quota exceeded/i);
  testModelStatus = 200;

  // User A uploads and asks -> uses userAKey and gemini-2.5-flash
  seenEmbedKeys.length = 0;
  seenGenerateCalls.length = 0;
  assert.equal((await userA.upload('runbook.txt', Buffer.from('Escalation contact: Priya Nair.'))).status, 201);
  await userA.waitReady();
  assert.ok(seenEmbedKeys.length > 0 && seenEmbedKeys.every((k) => k === userAKey));

  const ansA = await userA.ask('Who is the escalation contact?');
  assert.equal(ansA.status, 200, JSON.stringify(ansA.body));
  assert.ok(seenGenerateCalls.length > 0 && seenGenerateCalls.every((c) => c.key === userAKey));
  assert.ok(seenGenerateCalls.some((c) => c.endpoint.includes('gemini-2.5-flash')));

  // User B has no key -> falls back to envKey, never uses userAKey
  seenEmbedKeys.length = 0;
  seenGenerateCalls.length = 0;
  assert.equal((await userB.upload('runbook.txt', Buffer.from('Escalation contact: Priya Nair.'))).status, 201);
  await userB.waitReady();
  assert.ok(seenEmbedKeys.length > 0 && seenEmbedKeys.every((k) => k === envKey));

  const ansB = await userB.ask('Who is the escalation contact?');
  assert.equal(ansB.status, 200, JSON.stringify(ansB.body));
  assert.ok(seenGenerateCalls.length > 0 && seenGenerateCalls.every((c) => c.key === envKey));
  assert.ok(!seenGenerateCalls.some((c) => c.key === userAKey));

  const logs1 = srvWithEnv.getLog();
  assert.ok(!logs1.includes(userAKey), 'server logs must not contain user A key');
  assert.ok(!logs1.includes(envKey), 'server logs must not contain env key');

  // Server 2: NO env key -> upload & chat return plain "Add your Gemini key in Settings" error until user saves a key.
  const userCKey = 'AIzaSyUserCPersonalSecretKey3333';
  const userDKey = 'AIzaSyUserDPersonalSecretKey4444';
  const srvNoEnv = await startServer(providerPort + 3, '');
  const userC = new Client(srvNoEnv.baseUrl);
  const userD = new Client(srvNoEnv.baseUrl);
  await userC.signup('nokey-c');
  await userD.signup('nokey-d');

  const cSettings = await userC.json('GET', '/api/settings/gemini');
  assert.equal(cSettings.body.source, 'none');
  assert.equal(cSettings.body.serverKeyAvailable, false);

  const blockedUpload = await userC.upload('notes.txt', Buffer.from('Hello world.'));
  assert.equal(blockedUpload.status, 503);
  assert.match(blockedUpload.body.error, /Add your Gemini key in Settings/i);

  const blockedChat = await userC.ask('What is in my notes?');
  assert.equal(blockedChat.status, 503);
  assert.match(blockedChat.body.error, /Add your Gemini key in Settings/i);

  // User D saves their own key -> D works, C is STILL blocked (never uses D's key!)
  assert.equal((await userD.json('PUT', '/api/settings/gemini', { apiKey: userDKey })).status, 200);
  seenEmbedKeys.length = 0;
  assert.equal((await userD.upload('notes.txt', Buffer.from('Escalation contact: Priya Nair.'))).status, 201);
  await userD.waitReady();
  assert.ok(seenEmbedKeys.every((k) => k === userDKey));

  // User C still cannot upload, chat, or test D's key
  assert.equal((await userC.upload('notes.txt', Buffer.from('Hello'))).status, 503);
  assert.equal((await userC.ask('Hi')).status, 503);
  const cTest = await userC.json('POST', '/api/settings/gemini/test', {});
  assert.equal(cTest.body.ok, false);

  // User C saves their own key -> now C can upload and chat with C's key
  assert.equal((await userC.json('PUT', '/api/settings/gemini', { apiKey: userCKey })).status, 200);
  seenEmbedKeys.length = 0;
  seenGenerateCalls.length = 0;
  assert.equal((await userC.upload('notes.txt', Buffer.from('Escalation contact: Priya Nair.'))).status, 201);
  await userC.waitReady();
  assert.ok(seenEmbedKeys.every((k) => k === userCKey));
  const ansC = await userC.ask('Who is the escalation contact?');
  assert.equal(ansC.status, 200, JSON.stringify(ansC.body));
  assert.ok(seenGenerateCalls.every((c) => c.key === userCKey));

  const logs2 = srvNoEnv.getLog();
  assert.ok(!logs2.includes(userCKey), 'server logs must not contain user C key');
  assert.ok(!logs2.includes(userDKey), 'server logs must not contain user D key');
});
