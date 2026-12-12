import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { backendDir, Client, providerPort, sleep } from '../helpers.js';

it('survives provider failures without burning quota: keyword fallback and a per-question call cap', async (t) => {
  let embedDown = false;
  let generationDown = false;
  let sickPolicy = false;
  const generationRequests: string[] = [];
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += String(part);
    const endpoint = req.url!.split('?')[0]!;
    if (endpoint.endsWith(':batchEmbedContents')) {
      if (embedDown) return void res.writeHead(503).end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
      const { requests } = JSON.parse(body) as { requests: unknown[] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ embeddings: requests.map(() => ({ values: Array(1536).fill(1) })) }));
    } else if (endpoint.endsWith(':streamGenerateContent')) {
      if (body.includes('<followups_request/>')) {
        // Suggestions are best effort: an unusable reply gives none and the answer still stands.
        const data = { candidates: [{ content: { role: 'model', parts: [{ text: 'No suggestions.' }] }, finishReason: 'STOP' }] };
        res.setHeader('content-type', 'text/event-stream');
        return void res.end(`data: ${JSON.stringify(data)}\n\n`);
      }
      generationRequests.push(endpoint);
      if (generationDown) return void res.writeHead(503).end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
      const prompt = (JSON.parse(body) as { contents: { parts: { text: string }[] }[] })
        .contents.flatMap(({ parts }) => parts.map((part) => part.text)).join('\n');
      const question = /<question>(.*?)<\/question>/s.exec(prompt)?.[1] ?? '';
      const searches = (prompt.match(/<tool_call>/g) ?? []).length;
      const sickSource = [...prompt.matchAll(/<passage id="(\d+)"[^>]* page="2"[^>]*>\n([\s\S]*?)<\/passage>/g)]
        .find((match) => match[2]!.includes('Medical documentation is required after three consecutive working days.'));
      const tool = (query: string) => `<tool>${JSON.stringify({ name: 'search_documents', query })}</tool>`;
      const text = searches === 0
        ? tool(question.replace(/&#39;|&apos;/g, "'"))
        : sickPolicy
          ? sickSource
            ? `Medical documentation is required after three consecutive working days [${sickSource[1]}].`
            // Like a real model: nothing useful came back, so search again in the documents' words.
            : searches < 2 ? tool('medical documentation sick leave consecutive working days') : "The documents don't say."
          : 'The escalation contact is Avery [1].';
      const data = { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] };
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify(data)}\n\n`);
    } else {
      res.writeHead(404).end();
    }
  });
  provider.listen(0, '127.0.0.1');
  t.after(() => { provider.close(); });
  await once(provider, 'listening');
  const address = provider.address();
  assert.ok(address && typeof address !== 'string');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-failure-'));
  const port = providerPort + 1;
  const baseUrl = `http://127.0.0.1:${port}`;
  let log = '';
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: backendDir,
    env: {
      ...process.env,
      DATA_DIR: dir, LOG_LEVEL: 'info', HOST: '127.0.0.1', PORT: String(port),
      AI_FAKE: '0', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
      GOOGLE_GENAI_USE_VERTEXAI: 'false',
      ANTHROPIC_API_KEY: '', GEMINI_API_KEY: 'local-stub', GEMINI_CHAT_MODEL: 'test-chat',
      GEMINI_FALLBACK_MODELS: 'test-fallback-a,test-fallback-b',
      WHOLE_CONTEXT_MAX_CHARS: '0',
      GEMINI_EMBEDDING_MODEL: 'test-embed', GEMINI_EMBEDDING_DIM: '1536', EMBED_CACHE_PATH: '',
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

  const client = new Client(baseUrl);
  let healthy = false;
  for (let i = 0; i < 300; i++) {
    const response = await fetch(`${baseUrl}/api/health`).catch(() => null);
    if (response?.ok && (await response.json()).reranker.ready) {
      healthy = true;
      break;
    }
    await sleep(200);
  }
  assert.ok(healthy, `the backend started:\n${log}`);
  await client.signup('failure-test');
  assert.equal((await client.upload('operations.txt', Buffer.from('The escalation contact is Avery.'))).status, 201);
  await client.waitReady();

  // Embeddings down: the question is still answered from keyword search, checked by the reranker.
  embedDown = true;
  const keywordOnly = await client.ask('Who is the escalation contact?');
  assert.equal(keywordOnly.status, 200, JSON.stringify(keywordOnly.body));
  assert.match(keywordOnly.body.message.content, /Avery/);
  assert.match(log, /\[retrieve\] embeddings unavailable/);

  embedDown = false;

  // An uploaded PDF uses different language from the question and the embedding service is down.
  const uploaded = await client.upload('employee_handbook_v1.pdf',
    fs.readFileSync(new URL('../fixtures/employee-handbook.pdf', import.meta.url)));
  assert.equal(uploaded.status, 201);
  assert.equal((await client.upload('travel_policy_v1.txt', Buffer.from('Rail travel claims require an itemized receipt.'))).status, 201);
  await client.waitReady();
  embedDown = true;
  sickPolicy = true;
  generationRequests.length = 0;
  const paraphrase = await client.ask("When do I need to provide a doctor's certificate?");
  assert.equal(paraphrase.status, 200);
  assert.match(paraphrase.body.message.content, /three consecutive working days/);
  assert.ok(paraphrase.body.message.sources.some((s: { filename: string; page: number }) =>
    s.filename === 'employee_handbook_v1.pdf' && s.page === 2));
  assert.equal(generationRequests.length, 3, 'search, search again with other words, answer');
  sickPolicy = false;
  embedDown = false;

  // Every model failing: one question makes at most 3 generation requests, not models x retries.
  generationDown = true;
  generationRequests.length = 0;
  const failed = await client.ask('What is the escalation contact called?');
  assert.equal(generationRequests.length, 3, `made ${generationRequests.length} generation requests`);
  assert.ok(!generationRequests.some((e) => e.includes('test-fallback-b')));
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  assert.match(log, /\[usage\] test-chat answer: \d+ today/);
  assert.match(log, /\[usage\] test-embed embed: \d+ today/);
});
