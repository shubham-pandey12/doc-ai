/**
 * End-to-end RAG evaluation against a running backend (npm run dev, then npm run eval).
 *
 * Measures:
 *   - answer accuracy: expected fact appears in the answer AND the right file is cited
 *   - refusal accuracy: questions the documents cannot answer get "not found"
 *   - versioning: after re-uploading a file, only the new version's facts are returned
 *   - deletion: a deleted document can no longer be retrieved
 *   - privacy: a second user can neither see, query nor delete the first user's documents
 *
 * Uses two throwaway accounts. EVAL_DELAY_MS paces chat calls (Gemini free tier is ~5/min/model).
 * EVAL_TYPES=paraphrase,refuse limits the run to some question types: the full set needs ~60 LLM
 * calls, more than a free-tier key allows per day. For retrieval-only metrics without LLM calls,
 * use npm run eval:retrieval.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = process.env.EVAL_API_URL ?? 'http://localhost:4000';
const DELAY_MS = Number(process.env.EVAL_DELAY_MS ?? 13000);

interface Case {
  type?: string;
  history?: string[];
  q: string;
  expect?: string[];
  file?: string;
  refuse?: boolean;
}
interface ChatMessage {
  content: string;
  notFound: boolean;
  sources: { filename: string; page: number | null }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  private cookie = '';
  constructor(readonly name: string) {}

  async req(method: string, url: string, body?: unknown): Promise<{ status: number; json: any }> {
    const isForm = body instanceof FormData;
    const res = await fetch(API + url, {
      method,
      headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body && !isForm ? { 'content-type': 'application/json' } : {}) },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return { status: res.status, json: await res.json().catch(() => null) };
  }

  async signup() {
    const email = `eval-${this.name}-${Date.now()}@example.test`;
    const r = await this.req('POST', '/api/auth/signup', { email, password: 'eval-password-123' });
    if (r.status >= 300) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.json)}`);
  }

  async upload(filename: string, content: Buffer) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(content)]), filename);
    const r = await this.req('POST', '/api/documents', form);
    if (r.status >= 300) throw new Error(`upload ${filename} failed: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.document.id as string;
  }

  async waitReady(timeoutMs = 180_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const docs = (await this.req('GET', '/api/documents')).json.documents as { filename: string; status: string; error: string | null }[];
      const failed = docs.filter((d) => d.status === 'failed');
      if (failed.length) throw new Error(`ingest failed: ${failed.map((d) => `${d.filename}: ${d.error}`).join('; ')}`);
      if (docs.every((d) => d.status === 'ready')) return;
      await sleep(1500);
    }
    throw new Error('timed out waiting for documents');
  }

  async ask(question: string): Promise<ChatMessage> {
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(DELAY_MS);
      const r = await this.req('POST', '/api/chat', { question });
      if (r.status === 200) return r.json.message;
      if (r.status === 429) throw new Error(`AI quota used up — stopping (${r.json?.error})`);
      if (r.status !== 502 && r.status !== 503 && r.status !== 504) throw new Error(`chat ${r.status}: ${JSON.stringify(r.json)}`);
      console.log('   (AI service busy, retrying)');
      await sleep(30_000);
    }
    throw new Error('AI service unavailable');
  }
}

const results: { name: string; pass: boolean; detail: string }[] = [];
function record(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `\n      ${detail}`}`);
}

async function main() {
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval', 'questions.json'), 'utf8')) as {
    documents: string[];
    cases: Case[];
  };

  const alice = new Client('a');
  const bob = new Client('b');
  await alice.signup();
  await bob.signup();

  console.log(`Uploading ${spec.documents.length} documents...`);
  const ids: Record<string, string> = {};
  for (const rel of spec.documents) {
    ids[path.basename(rel)] = await alice.upload(path.basename(rel), fs.readFileSync(path.join(ROOT, rel)));
  }
  await alice.waitReady();

  const types = process.env.EVAL_TYPES?.split(',').map((t) => t.trim()).filter(Boolean);
  const cases = spec.cases.filter((c) => !types || types.includes(c.type ?? ''));

  console.log(`\n-- Answers and refusals (${cases.length} questions)`);
  for (const c of cases) {
    // Follow-ups need their conversation first (each turn is a real question).
    for (const h of c.history ?? []) await alice.ask(h);
    const m = await alice.ask(c.q);
    const label = `${c.type ?? 'answer'}: ${c.q}`;
    if (c.refuse) {
      record(label, m.notFound, `answered: ${m.content.slice(0, 160)}`);
    } else if (c.type === 'chat') {
      record(label, !m.notFound && m.sources.length === 0, m.content.slice(0, 160));
    } else {
      const hasFact = (c.expect ?? []).every((e) => m.content.toLowerCase().includes(e.toLowerCase()));
      const cited = !c.file || m.sources.some((s) => s.filename === c.file);
      record(label, !m.notFound && hasFact && cited, `notFound=${m.notFound} cited=${m.sources.map((s) => s.filename)} answer=${m.content.slice(0, 160)}`);
    }
  }

  console.log('\n-- Versioning');
  await alice.upload('pricing.txt', Buffer.from('Pricing Sheet\nThe Enterprise plan costs $4,800 per year.\n'));
  await alice.waitReady();
  await alice.upload('pricing.txt', Buffer.from('Pricing Sheet\nThe Enterprise plan costs $6,250 per year.\n'));
  await alice.waitReady();
  const docs = (await alice.req('GET', '/api/documents')).json.documents as { filename: string }[];
  record('replace keeps one copy', docs.filter((d) => d.filename === 'pricing.txt').length === 1, `${docs.length} docs`);
  const v = await alice.ask('How much does the Enterprise plan cost per year?');
  record('new version answered, old version gone', v.content.includes('6,250') && !v.content.includes('4,800'), v.content);

  console.log('\n-- Privacy');
  const bobDocs = (await bob.req('GET', '/api/documents')).json.documents as unknown[];
  record('other user sees no documents', bobDocs.length === 0, `${bobDocs.length} visible`);
  const leak = await bob.ask('What is the Q1 budget for Datadog?');
  record('other user cannot retrieve them', leak.notFound && leak.sources.length === 0, leak.content);
  const del = await bob.req('DELETE', `/api/documents/${ids['sample-table.pdf']}`);
  record("other user cannot delete them", del.status === 404, `status ${del.status}`);

  console.log('\n-- Deletion');
  await alice.req('DELETE', `/api/documents/${ids['sample-table.pdf']}`);
  const gone = await alice.ask('What is the Q1 budget for Datadog?');
  record('deleted document is not retrievable', !gone.content.includes('14,300') && !gone.sources.some((s) => s.filename === 'sample-table.pdf'), gone.content);

  const byType = new Map<string, { pass: number; total: number }>();
  for (const r of results) {
    const t = r.name.includes(':') ? r.name.split(':')[0]! : 'other';
    const row = byType.get(t) ?? { pass: 0, total: 0 };
    row.total++;
    if (r.pass) row.pass++;
    byType.set(t, row);
  }
  console.log('\nby type:');
  for (const [t, r] of byType) console.log(`  ${t.padEnd(12)} ${r.pass}/${r.total}`);

  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  fs.mkdirSync(path.join(ROOT, 'eval', 'results'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, 'eval', 'results', 'latest.json'),
    JSON.stringify({ at: new Date().toISOString(), passed, total: results.length, results }, null, 2),
  );
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
