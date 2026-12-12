/**
 * End-to-end API tests. Starts the real backend in a child process with a throwaway database,
 * fake embeddings/LLM (NODE_ENV=test, AI_FAKE=1) and the real local reranker, then drives it over
 * HTTP: auth, upload and ingestion, grounded answers, refusals, streaming, cancellation,
 * concurrency, versioning, deletion and cross-user privacy. No API keys or quota needed.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { assetRows, makeLongTablePdf, makeTwoPageTablePdf, policyRows } from './fixtures/long-table.js';
import { makeLongSummaryPdf, summaryFacts } from './fixtures/long-summary.js';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const samplesDir = path.resolve(backendDir, '../samples');
const PORT = 4400 + Math.floor(Math.random() * 400);
const API = `http://127.0.0.1:${PORT}`;

let server: ChildProcess;
let serverLog = '';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  cookie = '';

  constructor(private readonly baseUrl = API) {}

  async req(method: string, url: string, body?: unknown, signal?: AbortSignal) {
    const isForm = body instanceof FormData;
    const res = await fetch(this.baseUrl + url, {
      method,
      signal,
      headers: {
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(body !== undefined && !isForm ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return res;
  }

  async json(method: string, url: string, body?: unknown) {
    const res = await this.req(method, url, body);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  }

  async signup(name: string) {
    const r = await this.json('POST', '/api/auth/signup', { email: `${name}-${Date.now()}@example.test`, password: 'test-password-1' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }

  async upload(filename: string, content: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(content)]), filename);
    return this.json('POST', '/api/documents', form);
  }

  async waitReady() {
    for (let i = 0; i < 200; i++) {
      const { body } = await this.json('GET', '/api/documents');
      const docs = body.documents as { status: string; filename: string; error: string | null; pages: number | null }[];
      const failed = docs.find((d) => d.status === 'failed');
      if (failed) throw new Error(`${failed.filename} failed: ${failed.error}`);
      if (docs.every((d) => d.status === 'ready')) return docs;
      await sleep(150);
    }
    throw new Error('documents never became ready');
  }

  ask(question: string, documentIds?: string[]) {
    return this.json('POST', '/api/chat', { question, ...(documentIds ? { documentIds } : {}) });
  }

  /** Reads an SSE response into its events. */
  async askStream(question: string, signal?: AbortSignal, onEvent?: (e: string) => void, documentIds?: string[]) {
    const res = await this.req('POST', '/api/chat/stream', { question, documentIds }, signal);
    if (!res.headers.get('content-type')?.includes('text/event-stream')) {
      return { status: res.status, events: [] as { event: string; data: any }[], body: await res.json() };
    }
    const events: { event: string; data: any }[] = [];
    const text = res.body!.pipeThrough(new TextDecoderStream());
    let buffer = '';
    for await (const part of text) {
      buffer += part;
      let i: number;
      while ((i = buffer.indexOf('\n\n')) !== -1) {
        const raw = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        const event = /^event: (.*)$/m.exec(raw)?.[1];
        const data = /^data: (.*)$/m.exec(raw)?.[1];
        if (event && data) {
          events.push({ event, data: JSON.parse(data) });
          onEvent?.(event);
        }
      }
    }
    return { status: res.status, events, body: null };
  }
}

it('uses embeddings for uploads and calls the generation endpoint only for a question', async (t) => {
  const generationRequests: string[] = [];
  const plannerInputs: string[] = [];
  const answerInputs: string[] = [];
  const summaryInputs: { page: number; text: string }[][] = [];
  let plannerUnavailable = false;
  let embedded = 0;
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += String(part);
    const endpoint = req.url!.split('?')[0]!;
    if (endpoint.endsWith(':batchEmbedContents')) {
      const { requests } = JSON.parse(body) as { requests: unknown[] };
      embedded += requests.length;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ embeddings: requests.map(() => ({ values: Array(1536).fill(1) })) }));
    } else if (endpoint.endsWith(':streamGenerateContent')) {
      let text = 'The escalation contact is Avery [1].';
      const { contents } = JSON.parse(body) as { contents: { parts: { text: string }[] }[] };
      const prompt = contents.flatMap(({ parts }) => parts.map((part) => part.text)).join('\n');
      const question = /<question>(.*?)<\/question>/s.exec(prompt)?.[1];
      if (prompt.startsWith('<conversation_plan>')) {
        plannerInputs.push(prompt);
        if (plannerUnavailable) return void res.writeHead(503).end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
        const plans: Record<string, object> = {
          'okay understood': { action: 'reply', reply: 'acknowledge' },
          'makes sense': { action: 'reply', reply: 'acknowledge' },
          'got it thanks': { action: 'reply', reply: 'thanks' },
          'alright cool': { action: 'reply', reply: 'acknowledge' },
          "that's not what I asked": { action: 'reply', reply: 'correction' },
          'and for sick leave?': { action: 'search', query: 'What is the sick leave policy?' },
          'no, I meant the travel policy': { action: 'search', query: 'What is the travel policy?' },
          'explain that in simpler words': { action: 'revise' },
        };
        text = JSON.stringify(plans[question ?? ''] ?? { action: 'search' });
      } else {
        generationRequests.push(endpoint);
        answerInputs.push(prompt);
        if (prompt.includes('Revise the immediately preceding assistant answer')) {
          text = 'You get 10 days of sick leave a year [1].';
        } else if (prompt.includes('<task>')) {
          const passages = [...prompt.matchAll(/<passage id="(\d+)"[^>]* page="(\d+)"[^>]*>\n([\s\S]*?)\n<\/passage>/g)];
          summaryInputs.push(passages.map((p) => ({ page: Number(p[2]), text: p[3]! })));
          // The stub can return a fact only if the request supplied its original cited passage.
          text = summaryFacts.flatMap((fact) => {
            const source = passages.find((p) => p[3]!.includes(fact));
            return source ? [`${fact.slice(0, -1)} [${source[1]}].`] : [];
          }).join('\n\n') || "I couldn't find this in your documents.";
        } else if (question === 'What is the sick leave policy?') text = 'Sick leave is 10 days a year [1].';
        else if (question === 'What is the travel policy?') text = 'Travel meals require itemized receipts [1].';
        else if (question === 'How much annual leave is available?') text = 'Annual leave is 18 days a year [1].';
        else if (question === 'Who is the satellite operator?') text = "I couldn't find this in your documents.";
      }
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

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-upload-'));
  const port = PORT + 400;
  const baseUrl = `http://127.0.0.1:${port}`;
  let log = '';
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: backendDir,
    env: {
      ...process.env,
      DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port),
      AI_FAKE: '0', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
      GOOGLE_GENAI_USE_VERTEXAI: 'false',
      ANTHROPIC_API_KEY: '', GEMINI_API_KEY: 'local-stub', GEMINI_CHAT_MODEL: 'test-chat',
      GEMINI_EMBEDDING_MODEL: 'test-embed', GEMINI_EMBEDDING_DIM: '1536', EMBED_CACHE_PATH: '',
      RERANKER: 'off', VERIFIER: 'off',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.stdout!.on('data', (chunk) => { log += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const client = new Client(baseUrl);
  let healthy = false;
  // Startup loads local models; give it time on a busy machine (the whole suite runs servers).
  for (let i = 0; i < 300; i++) {
    const response = await fetch(`${baseUrl}/api/health`).catch(() => null);
    if (response?.ok) {
      healthy = true;
      break;
    }
    await sleep(100);
  }
  assert.ok(healthy, 'the backend connected to the local provider stub');
  await client.signup('upload-test');
  const upload = await client.upload('operations.txt', Buffer.from('The escalation contact is Avery.'));
  assert.equal(upload.status, 201);
  const docs = await client.waitReady();
  assert.equal(docs.length, 1);
  assert.ok(embedded > 0);
  assert.deepEqual(generationRequests, []);
  assert.deepEqual(plannerInputs, []);

  const answer = await client.ask('Who is the escalation contact?');
  assert.equal(answer.status, 200);
  assert.match(answer.body.message.content, /escalation contact is Avery/);
  assert.equal(answer.body.message.sources[0].filename, 'operations.txt');
  assert.equal(generationRequests.length, 1);
  assert.match(generationRequests[0]!, /\/models\/test-chat:streamGenerateContent$/);

  await t.test('summarizes a long PDF from start to finish with the three exact source pages', async () => {
    const uploaded = await client.upload('operations-review.pdf', await makeLongSummaryPdf());
    assert.equal(uploaded.status, 201);
    await client.waitReady();
    const result = await client.ask('Summarize the operations-review.pdf', [uploaded.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { message } = result.body;
    assert.equal(message.notFound, false);
    assert.equal(generationRequests.length, 2, 'one generation call for the whole summary');
    assert.deepEqual([...new Set(summaryInputs[0]?.map((p) => p.page))], Array.from({ length: 13 }, (_, i) => i + 1));
    assert.ok(summaryInputs[0]!.reduce((n, p) => n + p.text.length, 0) > 24_000, 'exercises a document beyond the normal lookup budget');
    assert.deepEqual(message.sources.map((s: { page: number }) => s.page), [1, 7, 13]);
    for (const [i, fact] of summaryFacts.entries()) {
      const source = message.sources[i];
      assert.equal(source.filename, 'operations-review.pdf');
      assert.equal(source.page, source.pageEnd);
      assert.ok(source.excerpt.includes(fact));
      assert.ok(message.content.includes(`${fact.slice(0, -1)} [${source.n}].`));
    }
    assert.doesNotMatch(message.content, /coverage is incomplete/i);
  });

  await t.test('reports the input limit and pages without text in an oversized PDF summary', async () => {
    const uploaded = await client.upload('expanded-review.pdf', await makeLongSummaryPdf(52, 26));
    assert.equal(uploaded.status, 201);
    await client.waitReady();
    const result = await client.ask('Summarize this document', [uploaded.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { message } = result.body;
    assert.equal(message.notFound, false);
    const sent = summaryInputs[1]!;
    assert.equal(sent[0]?.page, 1);
    assert.equal(sent.at(-1)?.page, 52);
    assert.ok(sent.some((p) => p.page >= 24 && p.page <= 29), 'the sample includes the middle');
    const coverage = /Coverage is incomplete\.\*\* The summary used (\d+) of (\d+) indexed passages/.exec(message.content);
    assert.ok(coverage, message.content);
    assert.equal(Number(coverage[1]), sent.length);
    assert.ok(Number(coverage[1]) < Number(coverage[2]));
    assert.match(message.content, /One page had no searchable text/);
    const { body: history } = await client.json('GET', '/api/chat/history');
    assert.equal(history.messages.find((m: { id: string }) => m.id === message.id)?.content, message.content);
  });

  await t.test('interprets chat, corrections, revisions and follow-ups before document lookup', async () => {
    const uploaded = await client.upload('topic-policy.txt', Buffer.from(
      'Annual leave is 18 days a year.\nSick leave is 10 days a year.\nTravel meals require itemized receipts.',
    ));
    const scope = [uploaded.body.document.id];
    await client.waitReady();
    const ask = async (question: string) => {
      const result = await client.ask(question, scope);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body.message;
    };
    const storage = new DatabaseSync(path.join(dir, 'app.db'), { readOnly: true });
    const route = (id: string) => storage.prepare("SELECT json_extract(citations_json, '$.route') AS route FROM messages WHERE id = ?").get(id)?.route;
    const retrievals = () => [...log.matchAll(/^\[retrieve\]/gm)].length;
    try {
      const annual = await ask('How much annual leave is available?');
      assert.match(annual.content, /18 days/);
      assert.equal(route(annual.id), 'search');
      const calls = generationRequests.length;
      const embeddings = embedded;
      const plans = plannerInputs.length;
      const lookups = retrievals();
      for (const q of ['hi', 'thanks']) assert.equal(route((await ask(q)).id), 'reply');
      assert.equal(plannerInputs.length, plans, 'obvious small talk skips the planner');
      for (const q of ['okay understood', 'makes sense', 'got it thanks', 'alright cool', "that's not what I asked"]) {
        const message = await ask(q);
        assert.equal(route(message.id), 'reply', q);
        assert.equal(message.notFound, false);
        assert.deepEqual(message.sources, []);
        assert.equal(message.closestMatches, undefined);
        assert.equal(message.followUps, undefined);
        if (q.includes('not what I asked')) assert.match(message.content, /search again/);
      }
      assert.equal(plannerInputs.length, plans + 5);
      const streamedReply = await client.askStream('makes sense', undefined, undefined, scope);
      assert.deepEqual(streamedReply.events.map(({ event }) => event), ['delta', 'final']);
      assert.equal(route(streamedReply.events[1]!.data.message.id), 'reply');
      assert.equal(generationRequests.length, calls);
      assert.equal(embedded, embeddings);
      assert.equal(retrievals(), lookups);

      const sick = await ask('and for sick leave?');
      assert.equal(route(sick.id), 'search');
      assert.match(sick.content, /10 days/);
      assert.equal(retrievals(), lookups + 1);
      assert.match(answerInputs.at(-1)!, /<question>What is the sick leave policy\?<\/question>/);
      for (const prompt of [plannerInputs.at(-1)!, answerInputs.at(-1)!]) {
        assert.match(prompt, /Annual leave is 18 days/);
        assert.doesNotMatch(prompt, /okay understood|got it thanks|search again/);
      }

      const beforeRevision = embedded;
      const revised = await client.askStream('explain that in simpler words', undefined, undefined, scope);
      assert.equal(revised.status, 200);
      assert.ok(revised.events.some((e) => e.event === 'delta'));
      const message = revised.events.at(-1)!.data.message;
      assert.equal(route(message.id), 'revise');
      assert.match(message.content, /10 days of sick leave/);
      assert.deepEqual(message.sources, sick.sources);
      assert.equal(embedded, beforeRevision);
      assert.equal(retrievals(), lookups + 1);
      assert.match(answerInputs.at(-1)!, /Revise the immediately preceding assistant answer/);

      const correction = await ask('no, I meant the travel policy');
      assert.equal(route(correction.id), 'search');
      assert.match(correction.content, /itemized receipts/);
      const missing = await ask('Who is the satellite operator?');
      assert.equal(route(missing.id), 'search');
      assert.equal(missing.notFound, true);
      assert.ok(missing.closestMatches?.length);

      plannerUnavailable = true;
      const beforeFallback = generationRequests.length;
      assert.equal(route((await ask('okay understood')).id), 'reply');
      assert.equal(generationRequests.length, beforeFallback);
      const fallback = await ask('How much annual leave is available?');
      assert.equal(route(fallback.id), 'search');
      assert.match(fallback.content, /18 days/);
    } finally {
      plannerUnavailable = false;
      storage.close();
    }
  });
});

it('survives provider failures without burning quota: keyword fallback and a per-question call cap', async (t) => {
  let embedDown = false;
  let generationDown = false;
  let forceRecovery = false;
  let sickPolicy = false;
  let rewriteUnavailable = false;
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
      generationRequests.push(endpoint);
      if (generationDown) return void res.writeHead(503).end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
      const prompt = (JSON.parse(body) as { contents: { parts: { text: string }[] }[] })
        .contents.flatMap(({ parts }) => parts.map((part) => part.text)).join('\n');
      const rewriting = prompt.includes('<search_rewrite>');
      if (rewriting && rewriteUnavailable) {
        return void res.writeHead(503).end(JSON.stringify({ error: { code: 503, message: 'overloaded' } }));
      }
      const sickSource = [...prompt.matchAll(/<passage id="(\d+)"[^>]* page="2"[^>]*>\n([\s\S]*?)<\/passage>/g)]
        .find((match) => match[2]!.includes('Medical documentation is required after three consecutive working days.'));
      const text = prompt.startsWith('<conversation_plan>')
        ? '{"action":"search"}'
        : rewriting
        ? JSON.stringify({ queries: sickPolicy ? ['medical documentation for sick leave', 'proof of illness and consecutive working days'] : ['escalation contact'] })
        : sickPolicy
          ? sickSource
            ? `Medical documentation is required after three consecutive working days [${sickSource[1]}].`
            : "I couldn't find this in your documents."
        : forceRecovery
        ? generationRequests.length === 2
          ? 'The escalation contact is Morgan and the response time is 999 minutes [1].'
          : prompt.includes('The escalation contact is Avery.')
            ? JSON.stringify({ excerpts: [{ passage: 1, quote: 'The escalation contact is Avery.' }] })
            : JSON.stringify({ excerpts: [] })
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
  const port = PORT + 401;
  const baseUrl = `http://127.0.0.1:${port}`;
  let log = '';
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: backendDir,
    env: {
      ...process.env,
      DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port),
      AI_FAKE: '0', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${address.port}`,
      GOOGLE_GENAI_USE_VERTEXAI: 'false',
      ANTHROPIC_API_KEY: '', GEMINI_API_KEY: 'local-stub', GEMINI_CHAT_MODEL: 'test-chat',
      GEMINI_FALLBACK_MODELS: 'test-fallback-a,test-fallback-b',
      WHOLE_CONTEXT_MAX_CHARS: '0',
      GEMINI_EMBEDDING_MODEL: 'test-embed', GEMINI_EMBEDDING_DIM: '1536', EMBED_CACHE_PATH: '',
      VERIFIER: 'off',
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
  forceRecovery = true;
  generationRequests.length = 0;
  const recovered = await client.ask('Who should I get in touch with for escalation?');
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.message.notFound, false);
  assert.match(recovered.body.message.content, /Avery.*\[1\]/);
  assert.doesNotMatch(recovered.body.message.content, /Morgan/);
  assert.equal(recovered.body.message.sources[0].filename, 'operations.txt');
  assert.equal(generationRequests.length, 3, 'planner, grounded draft, and excerpt recovery share the request budget');
  assert.match(log, /"recovery":true/);
  assert.match(log, /recovered a cited source excerpt/);

  // An uploaded PDF uses different language from the question and the embedding service is down.
  const handbook = await PDFDocument.create();
  handbook.addPage().drawText('Employee Handbook Revision 1', { x: 48, y: 760 });
  const sickLeave = handbook.addPage();
  sickLeave.drawText('02. Sick leave', { x: 48, y: 760 });
  sickLeave.drawText('Medical documentation is required after three consecutive working days.', { x: 48, y: 726, size: 11 });
  const uploaded = await client.upload('employee_handbook_v1.pdf', Buffer.from(await handbook.save()));
  assert.equal(uploaded.status, 201);
  assert.equal((await client.upload('travel_policy_v1.txt', Buffer.from('Rail travel claims require an itemized receipt.'))).status, 201);
  await client.waitReady();
  embedDown = true;
  sickPolicy = true;
  forceRecovery = false;
  generationRequests.length = 0;
  const paraphrase = await client.ask("When do I need to provide a doctor's certificate?");
  assert.equal(paraphrase.status, 200);
  assert.equal(paraphrase.body.message.notFound, false);
  assert.match(paraphrase.body.message.content, /three consecutive working days/);
  assert.ok(paraphrase.body.message.sources.some((s: { filename: string; page: number }) =>
    s.filename === 'employee_handbook_v1.pdf' && s.page === 2));
  assert.equal(generationRequests.length, 3, 'one plan, one rewrite and one grounded answer');
  assert.match(log, /"rewrittenQueries":2/);

  const ambiguous = await client.ask("When do I need a doctor's certificate under V1?");
  assert.match(ambiguous.body.message.content, /Which document does/);
  assert.equal(generationRequests.length, 4, 'clarification uses the planner without drafting an answer');
  const scoped = await client.ask("When do I need a doctor's certificate under V1?", [uploaded.body.document.id]);
  assert.equal(scoped.body.message.notFound, false);
  assert.ok(scoped.body.message.sources.some((s: { filename: string; page: number }) =>
    s.filename === 'employee_handbook_v1.pdf' && s.page === 2));
  const beforeScopeMismatch = generationRequests.length;
  const incompleteSelection = await client.ask('Compare employee_handbook_v1.pdf and Travel Policy V1.', [uploaded.body.document.id]);
  assert.equal(incompleteSelection.status, 200);
  assert.match(incompleteSelection.body.message.content, /outside the current selection/);
  assert.deepEqual(incompleteSelection.body.message.sources, []);
  assert.equal(generationRequests.length, beforeScopeMismatch + 1, 'a scope conflict uses the planner without drafting an answer');

  rewriteUnavailable = true;
  generationRequests.length = 0;
  const unavailable = await client.ask("When do I need a clinician's letter?");
  assert.equal(unavailable.status, 200);
  assert.equal(unavailable.body.message.notFound, true);
  assert.equal(generationRequests.length, 2, 'planning and a failed rewrite do not exhaust provider retries');
  rewriteUnavailable = false;
  sickPolicy = false;
  embedDown = false;

  // Every model failing: one question makes at most 3 generation requests, not models x retries.
  generationDown = true;
  generationRequests.length = 0;
  const failed = await client.ask('What is the escalation contact called?');
  // One failed planner request leaves two attempts for document generation.
  assert.equal(generationRequests.length, 3, `made ${generationRequests.length} generation requests`);
  assert.ok(!generationRequests.some((e) => e.includes('test-fallback-b')));
  assert.equal(failed.status, 503, JSON.stringify(failed.body));
  assert.match(log, /request cap reached \(3\)/);
  assert.match(log, /\[usage\] test-chat answer: \d+ today/);
  assert.match(log, /\[usage\] test-embed embed: \d+ today/);
});

before(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: backendDir,
    env: { ...process.env, PORT: String(PORT), FRONTEND_ORIGIN: 'http://localhost:3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', (d) => (serverLog += d));
  server.stderr!.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 150; i++) {
    try {
      const r = await fetch(`${API}/api/health`);
      if (r.ok && (await r.json()).reranker.ready) return;
    } catch {
      // not up yet
    }
    await sleep(200);
  }
  throw new Error(`server did not start:\n${serverLog}`);
});

after(() => {
  server?.kill();
  // TEST_VERBOSE=1 prints the server's log (retrieval decisions, LLM calls) for debugging.
  if (process.env.TEST_VERBOSE === '1') console.log(serverLog);
});

describe('chat API (end to end)', () => {
  const alice = new Client();
  const bob = new Client();
  const docIds: Record<string, string> = {};

  before(async () => {
    await alice.signup('alice');
    await bob.signup('bob');
    for (const f of ['sample-policy.pdf', 'sample-table.pdf', 'sample-notes.txt']) {
      const r = await alice.upload(f, fs.readFileSync(path.join(samplesDir, f)));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      docIds[f] = r.body.document.id;
    }
    await alice.waitReady();
  });

  it('rejects unauthenticated and invalid requests', async () => {
    assert.equal((await new Client().json('POST', '/api/chat', { question: 'hi' })).status, 401);
    assert.equal((await alice.ask('   ')).status, 400);
    assert.equal((await alice.ask('x'.repeat(2001))).status, 400);
    assert.equal((await alice.json('POST', '/api/chat', { question: 42 })).status, 400);
  });

  it('auth does not reveal accounts and refuses cross-site writes (Phase 3)', async () => {
    assert.equal((await new Client().json('GET', '/api/auth/dev-credentials')).status, 404, 'dev login off unless enabled');
    const email = `dup-${Date.now()}@example.test`;
    const first = new Client();
    assert.equal((await first.json('POST', '/api/auth/signup', { email, password: 'test-password-1' })).status, 201);
    const again = await new Client().json('POST', '/api/auth/signup', { email, password: 'other-password-2' });
    assert.equal(again.status, 409);
    assert.doesNotMatch(again.body.error, /exists/i, 'the reply must not confirm the email is registered');
    const tooLong = await new Client().json('POST', '/api/auth/signup', { email: `x${email}`, password: 'é'.repeat(40) });
    assert.equal(tooLong.status, 400, '80 bytes is over bcrypt\'s 72-byte limit');
    const cross = await fetch(`${API}/api/chat/history`, { method: 'DELETE', headers: { cookie: alice.cookie, origin: 'https://evil.example' } });
    assert.equal(cross.status, 403);
    const twin = await fetch(`${API}/api/chat/history`, { headers: { cookie: alice.cookie, origin: 'http://127.0.0.1:3000' } });
    assert.equal(twin.status, 200);
    const twinWrite = await fetch(`${API}/api/auth/logout`, { method: 'POST', headers: { origin: 'http://127.0.0.1:3000' } });
    assert.equal(twinWrite.status, 200, '127.0.0.1 and localhost are the same page');
    const health = await fetch(`${API}/api/health`);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.match((await health.json()).status, /^(ready|starting|degraded)$/);
  });

  it('answers from the right document with a citation', async () => {
    const r = await alice.ask('What is the Q1 budget for Datadog?');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.message.notFound, false);
    assert.equal(r.body.message.sources[0].filename, 'sample-table.pdf');
    assert.match(r.body.message.sources[0].excerpt, /Datadog/);
    assert.match(r.body.message.content, /\[\d+\]/);
  });

  it('answers from continued PDF table rows and cites their exact pages', async () => {
    const reader = new Client();
    await reader.signup('table-citations');
    const filename = 'procurement-register.pdf';
    const { status, body } = await reader.upload(filename, await makeLongTablePdf());
    assert.equal(status, 201);
    const [doc] = await reader.waitReady();
    assert.equal(doc?.pages, 13);

    const cases = [
      ['What is the yearly budget for Cedarpoint Transit?', '$72,600', 'Supplier | Service Description | Yearly Budget | Status', 2],
      ['What is the yearly budget for Sunbird Systems?', '$81,375', 'Supplier | Service Description | Yearly Budget | Status', 6],
      ['What is the yearly budget for Osprey Network?', '$93,750', 'Supplier | Service Description | Yearly Budget | Status', 12],
      ['What is the room number for the Heron Router?', '5721', 'Asset | Location | Room Number | Category', 13],
    ] as const;
    for (const [question, value, header, page] of cases) {
      const r = await reader.ask(question, [body.document.id]);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const { message } = r.body;
      assert.ok(message.content.includes(value), `${question}: ${message.content}`);
      assert.equal(message.sources.length, 1);
      const [source] = message.sources;
      assert.equal(source.filename, filename);
      assert.equal(source.page, page);
      assert.equal(source.pageEnd, page);
      assert.equal(source.excerpt.split('\n').filter((line: string) => line === header).length, 1);
      if (page === 12) assert.ok(source.excerpt.includes('Osprey Network |  | $93,750 | Active'));
    }
  });

  it('cites the new table with its own headers when a same-layout PDF page starts a different table', async () => {
    const reader = new Client();
    await reader.signup('separate-tables');
    const upload = await reader.upload('assets-and-policies.pdf', await makeTwoPageTablePdf(policyRows, assetRows));
    assert.equal(upload.status, 201);
    await reader.waitReady();

    const result = await reader.ask('Where is the Heron Router located?', [upload.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.match(result.body.message.content, /North office/);
    const [source] = result.body.message.sources;
    assert.equal(source.page, 2);
    assert.equal(source.pageEnd, 2);
    assert.equal(source.excerpt.split('\n')[0], 'Asset | Location | Category');
  });

  it('only answers factual questions supported by the uploaded documents', async () => {
    for (const q of ['What is React?', 'What is the capital of France?', "What is the CEO's salary?"]) {
      const r = await alice.ask(q);
      assert.equal(r.status, 200);
      assert.equal(r.body.message.notFound, true, q);
      assert.equal(r.body.message.sources.length, 0);
    }
  });

  it('responds to small talk without looking up evidence or requiring an upload', async () => {
    const user = new Client();
    await user.signup('small-talk');
    const greeting = await user.ask('how are you?');
    assert.equal(greeting.status, 200);
    assert.match(greeting.body.message.content, /ready to help/);
    assert.equal(greeting.body.message.notFound, false);
    assert.deepEqual(greeting.body.message.sources, []);
    assert.equal(greeting.body.message.closestMatches, undefined);
  });

  it('keeps answer revisions on the conversation topic and cites the same evidence', async () => {
    const user = new Client();
    await user.signup('contextual-chat');
    await user.upload('leave.txt', Buffer.from('Annual leave allowance is 18 days.\n'));
    const other = await user.upload('travel.txt', Buffer.from('Travel meals are limited to 1800 INR per day.\n'));
    await user.waitReady();
    const initial = await user.ask('How much annual leave is available?');
    assert.match(initial.body.message.content, /18 days/);
    const greeting = await user.ask('how are you?');
    assert.match(greeting.body.message.content, /ready to help/);
    for (const question of ['explain in simple and easy way', 'summarize them']) {
      const followUp = await user.ask(question);
      assert.equal(followUp.body.message.notFound, false, question);
      assert.match(followUp.body.message.content, /18 days/);
      assert.doesNotMatch(followUp.body.message.content, /travel meals|1800/i);
      assert.deepEqual(followUp.body.message.sources, initial.body.message.sources);
    }
    const scoped = await user.ask('Summarize the travel.txt', [other.body.document.id]);
    assert.match(scoped.body.message.content, /1800 INR/);
    assert.equal(scoped.body.message.sources[0].filename, 'travel.txt');
  });

  it('streams draft text, then the grounded final message', async () => {
    const r = await alice.askStream('How much is the home office stipend for new employees?');
    assert.equal(r.status, 200);
    const kinds = r.events.map((e) => e.event);
    assert.ok(kinds.filter((k) => k === 'delta').length > 1, 'expected several deltas');
    assert.equal(kinds.at(-1), 'final');
    const message = r.events.at(-1)!.data.message;
    assert.equal(message.notFound, false);
    assert.equal(message.sources[0].filename, 'sample-policy.pdf');
    assert.equal(r.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('').trim().length > 0, true);
  });

  it('returns JSON errors before the stream starts', async () => {
    const r = await alice.askStream('');
    assert.equal(r.status, 400);
    assert.equal(r.events.length, 0);
  });

  it('cancelling a stream saves nothing and frees the user for the next question', async () => {
    const before = (await alice.json('GET', '/api/chat/history')).body.messages.length;
    const controller = new AbortController();
    await alice
      .askStream('How many days of paid vacation do full-time employees get?', controller.signal, (e) => {
        if (e === 'delta') controller.abort();
      })
      .catch(() => {});
    await sleep(300);
    const afterCount = (await alice.json('GET', '/api/chat/history')).body.messages.length;
    assert.equal(afterCount, before, 'a cancelled answer must not be saved');
    assert.equal((await alice.ask('What VPN must be used on public Wi-Fi?')).status, 200);
  });

  it('allows one question at a time per user', async () => {
    const [a, b] = await Promise.all([alice.ask('What VPN must be used on public Wi-Fi?'), alice.ask('What VPN must be used on public Wi-Fi?')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('keeps documents private to their owner', async () => {
    assert.equal((await bob.json('GET', '/api/documents')).body.documents.length, 0);
    const leak = await bob.ask('What is the Q1 budget for Datadog?');
    assert.equal(leak.body.message.notFound, false);
    assert.match(leak.body.message.content, /Upload a document/);
    assert.equal(leak.body.message.sources.length, 0);
    assert.equal((leak.body.message.closestMatches ?? []).length, 0);
    assert.equal((await bob.ask('What is the Q1 budget for Datadog?', [docIds['sample-table.pdf']!])).status, 400);
    assert.equal((await bob.json('DELETE', `/api/documents/${docIds['sample-table.pdf']}`)).status, 404);
    assert.equal((await bob.json('POST', `/api/documents/${docIds['sample-table.pdf']}/retry`)).status, 404);
  });

  it('scopes answers to selected documents', async () => {
    const r = await alice.ask('What is the Q1 budget for Datadog?', [docIds['sample-policy.pdf']!]);
    assert.equal(r.status, 200);
    for (const s of r.body.message.sources) assert.equal(s.filename, 'sample-policy.pdf');
  });

  it('suggests grounded follow-up questions, kept with the answer and gone with its document', async () => {
    const doc = Buffer.from(
      'Leave Handbook\nEmployees get 18 days of annual leave each year.\nCan unused annual leave be carried forward?\n' +
        'Unused annual leave can be carried forward to the next year.\nWhat is the vesting schedule for stock options?\n',
    );
    const up = await alice.upload('leave-handbook.txt', doc);
    assert.equal(up.status, 201);
    await alice.waitReady();
    const r = await alice.ask('How many days of annual leave do employees get each year?');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.message.content, /18 days/);
    assert.doesNotMatch(r.body.message.content, /Follow-up questions/, 'suggestions are not part of the answer text');
    assert.doesNotMatch(r.body.message.content, /may not include every item/, 'a stated figure needs no completeness note');
    assert.deepEqual(r.body.message.followUps, ['Can unused annual leave be carried forward?']);
    const hist = await alice.json('GET', '/api/chat/history');
    const saved = hist.body.messages.find((m: { id: string }) => m.id === r.body.message.id);
    assert.deepEqual(saved.followUps, r.body.message.followUps);

    assert.equal((await alice.json('DELETE', `/api/documents/${up.body.document.id}`)).status, 200);
    const after = await alice.json('GET', '/api/chat/history');
    assert.ok(!after.body.messages.some((m: { id: string }) => m.id === r.body.message.id), 'deleting the document removes the answer and its suggestions');
  });

  it('a re-uploaded file replaces the old version', async () => {
    const v1 = Buffer.from('Pricing Sheet\nThe Enterprise plan costs $4,800 per year.\n');
    const v2 = Buffer.from('Pricing Sheet\nThe Enterprise plan costs $6,250 per year.\n');
    assert.equal((await alice.upload('pricing.txt', v1)).status, 201);
    await alice.waitReady();
    const same = await alice.upload('pricing.txt', v1);
    assert.equal(same.body.unchanged, true, 'identical bytes are a no-op');
    const replaced = await alice.upload('pricing.txt', v2);
    assert.equal(replaced.body.replaced, true);
    const docs = await alice.waitReady();
    assert.equal(docs.filter((d) => d.filename === 'pricing.txt').length, 1);

    const r = await alice.ask('How much does the Enterprise plan cost per year?');
    const excerpts = r.body.message.sources.map((s: { excerpt: string }) => s.excerpt).join(' ');
    assert.match(excerpts, /6,250/);
    assert.doesNotMatch(excerpts + r.body.message.content, /4,800/);
  });

  it('re-uploading the live file discards a different version staged meanwhile', async () => {
    const good = fs.readFileSync(path.join(samplesDir, 'sample-policy.pdf'));
    assert.equal((await alice.upload('keep.pdf', good)).status, 201);
    const live = (await alice.waitReady()).find((d) => d.filename === 'keep.pdf') as unknown as { id: string };
    const staged = await alice.upload('keep.pdf', Buffer.from('%PDF-1.7\nnot really a pdf\n'));
    assert.equal(staged.body.staged, true);
    const again = await alice.upload('keep.pdf', good);
    assert.equal(again.status, 200);
    assert.equal(again.body.unchanged, true);
    const docs = (await alice.json('GET', '/api/documents')).body.documents.filter((d: { filename: string }) => d.filename === 'keep.pdf');
    assert.deepEqual(docs.map((d: { id: string }) => d.id), [live.id], 'only the live version is left');
    assert.equal((await alice.json('DELETE', `/api/documents/${live.id}`)).status, 200);
  });

  it('a deleted document can no longer be retrieved', async () => {
    assert.equal((await alice.json('DELETE', `/api/documents/${docIds['sample-table.pdf']}`)).status, 200);
    const r = await alice.ask('What is the Q1 budget for Datadog?');
    const files = [...r.body.message.sources, ...(r.body.message.closestMatches ?? [])].map((s: { filename: string }) => s.filename);
    assert.ok(!files.includes('sample-table.pdf'));
    // Answers that used the deleted document are gone from history, not just stripped of excerpts.
    const history = (await alice.json('GET', '/api/chat/history')).body.messages;
    for (const m of history) {
      for (const s of [...m.sources, ...(m.closestMatches ?? [])]) assert.notEqual(s.documentId, docIds['sample-table.pdf']);
      assert.doesNotMatch(m.content, /Datadog Monitoring/);
    }
  });

  it('deletes saved answers and library overviews across all versions of a document', async () => {
    const owner = new Client();
    await owner.signup('version-deletion');
    const filename = 'Versioned Contacts.txt';
    const question = 'Who is the escalation contact?';
    const storedFiles = (dir: string) => fs.readdirSync(dir, { recursive: true }).filter((p) => p.endsWith('.txt'));
    const uploads = path.join(process.env.DATA_DIR!, 'uploads');
    const before = storedFiles(uploads);
    for (const marker of ['Hawthorn Wrenbridge', 'Nightjar Foxgrove', 'Goldcrest Mirewood']) {
      const upload = await owner.upload(filename, Buffer.from(`Contacts\nThe escalation contact is ${marker}.\n`));
      assert.equal(upload.status, 201);
      await owner.waitReady();
      const r = await owner.ask(question, [upload.body.document.id]);
      assert.equal(r.status, 200);
      assert.ok(r.body.message.content.includes(marker));
    }
    assert.equal((await bob.upload(filename, Buffer.from('Contacts\nThe escalation contact is Bob.\n'))).status, 201);
    await bob.waitReady();
    const overview = await owner.ask('What documents do I have?');
    assert.match(overview.body.message.content, /Versioned Contacts\.txt/);
    const keep = await owner.ask('hello');
    const historyBefore = (await owner.json('GET', '/api/chat/history')).body.messages;
    assert.equal(historyBefore.filter((m: { sources: { outdated?: boolean }[] }) => m.sources.some((s) => s.outdated)).length, 2);
    const docs = (await owner.json('GET', '/api/documents')).body.documents;
    const [live] = docs;
    const discard = await owner.json('DELETE', `/api/documents/${live.id}?staged=true`);
    assert.equal(discard.status, 409, 'a stale discard cannot delete the active document');
    const filesBeforeDelete = storedFiles(uploads);

    const deleted = await owner.json('DELETE', `/api/documents/${live.id}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.removedMessages, 8);
    assert.deepEqual(deleted.body.deletedDocumentIds, [live.id]);
    assert.deepEqual((await owner.json('GET', '/api/documents')).body.documents, []);
    const history = (await owner.json('GET', '/api/chat/history')).body.messages;
    assert.deepEqual(history.map((m: { content: string }) => m.content), ['hello', keep.body.message.content]);
    const filesAfterDelete = storedFiles(uploads);
    assert.equal(filesBeforeDelete.length - filesAfterDelete.length, 1);
    assert.equal(filesAfterDelete.length - before.length, 1, 'the other account still has its file');
    assert.ok((await bob.json('GET', '/api/documents')).body.documents.some((d: { filename: string }) => d.filename === filename));
    for (const name of ['app.db', 'app.db-wal']) {
      const file = path.join(process.env.DATA_DIR!, name);
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      for (const marker of ['Hawthorn', 'Nightjar', 'Goldcrest']) {
        assert.equal(bytes.includes(Buffer.from(marker)), false, `${marker} remained in ${name}`);
      }
    }
  });

  it('a new version that fails keeps the previous version live', async () => {
    const good = fs.readFileSync(path.join(samplesDir, 'sample-policy.pdf'));
    assert.equal((await alice.upload('handbook.pdf', good)).status, 201);
    await alice.waitReady();
    const staged = await alice.upload('handbook.pdf', Buffer.from('%PDF-1.7\nthis is not really a pdf\n'));
    assert.equal(staged.status, 201);
    assert.equal(staged.body.staged, true);
    type Doc = { id: string; filename: string; status: string; error: string | null; replacesId: string | null };
    let docs: Doc[] = [];
    for (let i = 0; i < 100; i++) {
      docs = (await alice.json('GET', '/api/documents')).body.documents.filter((d: Doc) => d.filename === 'handbook.pdf');
      if (docs.some((d) => d.status === 'failed')) break;
      await sleep(150);
    }
    const live = docs.find((d) => !d.replacesId)!;
    const failed = docs.find((d) => d.status === 'failed')!;
    assert.equal(live.status, 'ready', 'the working version is still there');
    assert.equal(failed.replacesId, live.id);
    assert.match(failed.error ?? '', /previous version is still in use/);
    const r = await alice.ask('How much is the home office stipend for new employees?', [live.id]);
    assert.equal(r.body.message.notFound, false);
    // Clean up the failed candidate; the live document is unaffected.
    const discard = await alice.json('DELETE', `/api/documents/${failed.id}?staged=true`);
    assert.equal(discard.status, 200);
    assert.deepEqual(discard.body.deletedDocumentIds, [failed.id]);

    const replacement = await alice.upload('handbook.pdf', Buffer.from('%PDF-1.7\nthis is still not a pdf\n'));
    assert.equal(replacement.body.staged, true);
    const deletion = await alice.json('DELETE', `/api/documents/${live.id}`);
    assert.equal(deletion.status, 200);
    assert.deepEqual(deletion.body.deletedDocumentIds, [live.id, replacement.body.document.id]);
    const remaining = (await alice.json('GET', '/api/documents')).body.documents as Doc[];
    assert.equal(remaining.some((d) => d.filename === 'handbook.pdf'), false);
  });

  it('deleted text is gone from the database file and the WAL', async () => {
    const marker = 'Quillfeather Vandermolen';
    const up = await alice.upload('marker.txt', Buffer.from(`Contacts\nThe escalation contact is ${marker}.\n`));
    await alice.waitReady();
    const r = await alice.ask('Who is the escalation contact?');
    assert.match(r.body.message.content, /Quillfeather/);
    assert.equal((await alice.json('DELETE', `/api/documents/${up.body.document.id}`)).status, 200);
    const dir = process.env.DATA_DIR!;
    for (const f of ['app.db', 'app.db-wal']) {
      const file = path.join(dir, f);
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.includes(Buffer.from('Quillfeather')), false, `marker found in ${f}`);
    }
  });

  it('an answer still being written when history is cleared is not saved', async () => {
    let clearing: Promise<unknown> | null = null;
    const r = await alice.askStream('How much is the home office stipend for new employees?', undefined, (e) => {
      if (e === 'delta' && !clearing) clearing = alice.json('DELETE', '/api/chat/history');
    });
    await clearing;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    assert.equal((await alice.json('GET', '/api/chat/history')).body.messages.length, 0);
  });

  it('an answer whose document is deleted while it is written is not saved', async () => {
    const up = await alice.upload('codeword.txt', Buffer.from('Project Note\nThe temporary code word is zebra forty two.\n'));
    await alice.waitReady();
    let deletion: Promise<unknown> | null = null;
    const r = await alice.askStream('What is the temporary code word?', undefined, (e) => {
      if (e === 'delta' && !deletion) deletion = alice.json('DELETE', `/api/documents/${up.body.document.id}`);
    });
    await deletion;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    const history = (await alice.json('GET', '/api/chat/history')).body.messages;
    assert.ok(history.every((m: { content: string }) => !/zebra/.test(m.content)));
  });

  it('does not save an answer generated with chat history that was deleted mid-turn', async () => {
    const up = await alice.upload('retired-contact.txt', Buffer.from('Contacts\nThe escalation contact is Indigo Swift.\n'));
    await alice.waitReady();
    const previous = await alice.ask('Who is the escalation contact?', [up.body.document.id]);
    assert.match(previous.body.message.content, /Indigo Swift/);

    let deletion: Promise<unknown> | null = null;
    const r = await alice.askStream('How much is the home office stipend for new employees?', undefined, (event) => {
      if (event === 'delta' && !deletion) deletion = alice.json('DELETE', `/api/documents/${up.body.document.id}`);
    });
    await deletion;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    assert.match(r.events.at(-1)!.data.error, /history changed/);
  });

  it('answers greetings and library questions without search or an LLM call', async () => {
    const hi = await alice.ask('hello');
    assert.equal(hi.status, 200);
    assert.equal(hi.body.message.notFound, false);
    assert.equal(hi.body.message.sources.length, 0);
    const lib = await alice.ask('What documents do I have?');
    assert.match(lib.body.message.content, /^- \*\*sample-policy\.pdf\*\* \(\d+ pages?\) — ready$/mu);
    assert.match(lib.body.message.content, /^- \*\*sample-notes\.txt\*\* \(\d+ pages?\) — ready$/mu);
    assert.match(serverLog, /llm=0, notFound=false, sources=0, intent=meta/);
    // Bob's library is his own.
    assert.doesNotMatch((await bob.ask('list my files')).body.message.content, /sample-policy/);
  });

  it('summarises a named document using only its own passages', async () => {
    const r = await alice.ask('Summarize the notes');
    assert.equal(r.status, 200);
    assert.equal(r.body.message.notFound, false);
    for (const s of r.body.message.sources) assert.equal(s.filename, 'sample-notes.txt');
    assert.match(serverLog, /intent=wholedoc/);
  });

  it('reports the local models in the health check', async () => {
    const health = await (await fetch(`${API}/api/health`)).json();
    assert.equal(health.reranker.ready, true);
    assert.equal(health.verifier.enabled, true);
  });

  it('rejects unsupported and disguised files', async () => {
    assert.equal((await alice.upload('evil.pdf', Buffer.from('not a pdf'))).status, 400);
    assert.equal((await alice.upload('image.png', Buffer.from('\x89PNG'))).status, 400);
    assert.equal((await alice.upload('binary.txt', Buffer.from([0x41, 0x00, 0x42]))).status, 400);
  });

  it('server logs carry no document text, answer sentences or filenames (Phase 3)', () => {
    for (const secret of ['Quillfeather', 'zebra forty', 'sample-policy.pdf', 'sample-table.pdf', 'pricing.txt', '6,250', 'Datadog']) {
      assert.equal(serverLog.includes(secret), false, `"${secret}" appeared in the server log`);
    }
  });
});
