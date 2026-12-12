import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { expandedReviewPdf, operationsReviewPdf, summaryFacts } from '../fixtures/long-summary.js';
import { backendDir, Client, providerPort, sleep } from '../helpers.js';

it('uses embeddings for uploads and calls the generation endpoint only for a question', async (t) => {
  const generationRequests: string[] = [];
  // Suggested follow-ups are one separate call after a cited answer; counted apart from answering.
  let followUpRequests = 0;
  const answerInputs: string[] = [];
  const summaryInputs: { page: number; text: string }[][] = [];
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
      const { contents } = JSON.parse(body) as { contents: { parts: { text: string }[] }[] };
      const prompt = contents.flatMap(({ parts }) => parts.map((part) => part.text)).join('\n');
      const question = /<question>(.*?)<\/question>/s.exec(prompt)?.[1] ?? '';
      if (prompt.includes('<followups_request/>')) {
        followUpRequests++;
        const data = { candidates: [{ content: { role: 'model', parts: [{ text: '["Who is the backup contact?"]' }] }, finishReason: 'STOP' }] };
        res.setHeader('content-type', 'text/event-stream');
        return void res.end(`data: ${JSON.stringify(data)}\n\n`);
      }
      generationRequests.push(endpoint);
      answerInputs.push(prompt);
      const searched = prompt.includes('<tool_result>');
      const passages = [...prompt.matchAll(/<passage id="(\d+)"[^>]* page="(\d+)"[^>]*>\n([\s\S]*?)\n<\/passage>/g)];
      const cite = (needle: string) => passages.find((p) => p[3]!.includes(needle))?.[1];
      const tool = (call: object) => `<tool>${JSON.stringify(call)}</tool>`;
      let text: string;
      if (['hi', 'thanks', 'okay understood', 'makes sense'].includes(question)) {
        text = 'Glad to help. Ask me anything about your documents.';
      } else if (question === 'explain that in simpler words') {
        const n = /<previous_answer_sources[^>]*>\n<passage id="(\d+)"/.exec(prompt)?.[1];
        text = `You get 10 days of sick leave a year [${n}].`;
      } else if (!searched) {
        if (/^Summari[sz]e/.test(question)) {
          text = tool({ name: 'read_document', document: /^- (.+?) \(ready, selected\)$/m.exec(prompt)?.[1] });
        } else {
          text = tool({ name: 'search_documents', query: question === 'and for sick leave?' ? 'sick leave policy' : question });
        }
      } else if (/^Summari[sz]e/.test(question)) {
        summaryInputs.push(passages.map((p) => ({ page: Number(p[2]), text: p[3]! })));
        // The stub can return a fact only if the request supplied its original cited passage.
        text = summaryFacts.flatMap((fact) => {
          const n = cite(fact);
          return n ? [`${fact.slice(0, -1)} [${n}].`] : [];
        }).join('\n\n') || 'The document does not say.';
      } else if (question === 'and for sick leave?') text = `Sick leave is 10 days a year [${cite('Sick leave')}].`;
      else if (question === 'How much annual leave is available?') text = `Annual leave is 18 days a year [${cite('Annual leave')}].`;
      else if (question === 'Who is the satellite operator?') text = "Your documents don't mention a satellite operator; they cover leave and travel.";
      else text = `The escalation contact is Avery [${cite('Avery') ?? 1}].`;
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
  const port = providerPort;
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
      GEMINI_EMBEDDING_MODEL: 'test-embed', GEMINI_EMBEDDING_DIM: '1536', EMBED_CACHE_PATH: '',
      RERANKER: 'off',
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

  const answer = await client.ask('Who is the escalation contact?');
  assert.equal(answer.status, 200);
  assert.match(answer.body.message.content, /escalation contact is Avery/);
  assert.equal(answer.body.message.sources[0].filename, 'operations.txt');
  assert.equal(generationRequests.length, 2, 'one call to choose a search, one to answer');
  assert.equal(followUpRequests, 1, 'one call for suggested follow-ups');
  assert.deepEqual(answer.body.message.followUps, ['Who is the backup contact?']);
  assert.match(generationRequests[0]!, /\/models\/test-chat:streamGenerateContent$/);

  await t.test('summarizes a long PDF from start to finish with the three exact source pages', async () => {
    const uploaded = await client.upload('operations-review.pdf', fs.readFileSync(operationsReviewPdf));
    assert.equal(uploaded.status, 201);
    await client.waitReady();
    const before = generationRequests.length;
    const result = await client.ask('Summarize the operations-review.pdf', [uploaded.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { message } = result.body;
    assert.equal(generationRequests.length, before + 2, 'read the document, then one call for the whole summary');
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
    const uploaded = await client.upload('expanded-review.pdf', fs.readFileSync(expandedReviewPdf));
    assert.equal(uploaded.status, 201);
    await client.waitReady();
    const result = await client.ask('Summarize this document', [uploaded.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const { message } = result.body;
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

  await t.test('understands conversation, follow-ups and revisions', async () => {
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
    const storedCitations = storage.prepare('SELECT citations_json FROM messages WHERE id = ?');
    const retrievals = () => [...log.matchAll(/^\S+ \[retrieve\] /gm)].length;
    try {
      const annual = await ask('How much annual leave is available?');
      assert.match(annual.content, /18 days/);
      assert.deepEqual(JSON.parse(String(storedCitations.get(annual.id)?.citations_json)), { sources: annual.sources, followUps: annual.followUps });
      const calls = generationRequests.length;
      const embeddings = embedded;
      const lookups = retrievals();
      for (const q of ['hi', 'thanks', 'okay understood', 'makes sense']) {
        const message = await ask(q);
        assert.match(message.content, /Glad to help/, q);
        assert.deepEqual(message.sources, []);
      }
      assert.equal(generationRequests.length, calls + 4, 'conversation is one model call, without a search');
      const streamedReply = await client.askStream('makes sense', undefined, undefined, scope);
      assert.deepEqual([...new Set(streamedReply.events.map(({ event }) => event))], ['delta', 'final']);
      assert.equal(embedded, embeddings);
      assert.equal(retrievals(), lookups);

      const sick = await ask('and for sick leave?');
      assert.match(sick.content, /10 days/);
      assert.equal(retrievals(), lookups + 1);
      assert.match(answerInputs.at(-1)!, /Annual leave is 18 days/, 'the model sees the conversation');

      const beforeRevision = embedded;
      const revised = await client.askStream('explain that in simpler words', undefined, undefined, scope);
      assert.equal(revised.status, 200);
      assert.ok(revised.events.some((e) => e.event === 'delta'));
      const message = revised.events.find((e) => e.event === 'final')!.data.message;
      assert.match(message.content, /10 days of sick leave/);
      assert.deepEqual(message.sources.map((s: { excerpt: string }) => s.excerpt), sick.sources.map((s: { excerpt: string }) => s.excerpt));
      assert.equal(embedded, beforeRevision);
      assert.equal(retrievals(), lookups + 1, 'a revision reuses the cited passages without searching');

      const missing = await ask('Who is the satellite operator?');
      assert.match(missing.content, /don't mention a satellite operator/);
      assert.deepEqual(missing.sources, []);
    } finally {
      storage.close();
    }
  });
});
