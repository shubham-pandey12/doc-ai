/**
 * Retrieval and gating evaluation (npm run eval:retrieval). No server and no chat-LLM calls: it
 * indexes the sample documents into a throwaway database with the real embedding model, then runs
 * every question in eval/questions.json through routing and retrieval and reports, per question type:
 *
 *   recall@k      the expected fact is in the passages that would be sent to the answer model
 *   MRR           how high the first passage containing it is ranked
 *   refused       answerable questions stopped before the LLM (false refusals: lower is better)
 *   passed        unanswerable questions that would reach the LLM (it should then refuse; the
 *                 grounding guard is the last line of defence)
 *   routed        meta / chat / wholedoc questions sent to the right handler
 *   latency       retrieval time (embedding + search + rerank)
 *
 * EVAL_VERBOSE=1 prints each question. Needs GEMINI_API_KEY (embeddings only).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'virallens-eval-'));
process.env.DATA_DIR = tmp;
process.env.MODELS_DIR ??= path.join(ROOT, 'data', 'models');
// Sample files only: repeated runs reuse their embeddings instead of spending quota again.
process.env.EMBED_CACHE_PATH ??= path.join(ROOT, 'data', 'eval-embedding-cache.db');
const VERBOSE = process.env.EVAL_VERBOSE === '1';

interface Case {
  type: string;
  q: string;
  expect?: string[];
  file?: string;
  refuse?: boolean;
  history?: string[];
}

const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/questions.json'), 'utf8')) as {
  documents: string[];
  cases: Case[];
};

const { db } = await import('../backend/src/db.js');
const { processDocument } = await import('../backend/src/ingest/process.js');
const { retrievePassages } = await import('../backend/src/chat/retrieve.js');
const { classifyIntent } = await import('../backend/src/chat/intent.js');
const { warmUpReranker } = await import('../backend/src/chat/reranker.js');
const { rateLimitWaitMs } = await import('../backend/src/ingest/embed.js');

/** The free tier allows ~100 embeddings a minute; the eval waits rather than failing a question. */
async function paced<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const wait = rateLimitWaitMs(err);
      if (wait === null || i >= 5) throw err;
      console.log(`  (rate limited, waiting ${Math.round(wait / 1000)}s)`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

warmUpReranker();
const userId = crypto.randomUUID();
db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, 'eval@example.test', 'x', Date.now());

const t0 = Date.now();
for (const file of spec.documents) {
  const id = crypto.randomUUID();
  const stored = path.join(tmp, path.basename(file));
  fs.copyFileSync(path.join(ROOT, file), stored);
  db.prepare(
    "INSERT INTO documents (id, user_id, filename, stored_path, status, attempts, created_at) VALUES (?, ?, ?, ?, 'processing', 1, ?)",
  ).run(id, userId, path.basename(file), stored, Date.now());
  await processDocument(id, 1);
}
console.log(`indexed ${spec.documents.length} documents in ${Date.now() - t0}ms\n`);

const docNames = spec.documents.map((d) => path.basename(d));
const intentFor: Record<string, string> = { meta: 'meta', chat: 'chat', wholedoc: 'wholedoc', aggregate: 'aggregate' };

interface Row {
  type: string;
  n: number;
  recall: number;
  rr: number;
  refused: number;
  passed: number;
  routed: number;
  routable: number;
}
const rows = new Map<string, Row>();
const latencies: number[] = [];
const failures: string[] = [];

for (const c of spec.cases) {
  const row = rows.get(c.type) ?? { type: c.type, n: 0, recall: 0, rr: 0, refused: 0, passed: 0, routed: 0, routable: 0 };
  rows.set(c.type, row);
  row.n++;

  const history = (c.history ?? []).map((content) => ({ role: 'user' as const, content }));
  const intent = classifyIntent(c.q, docNames);
  if (intentFor[c.type]) {
    row.routable++;
    if (intent.kind === intentFor[c.type]) row.routed++;
    else failures.push(`[${c.type}] routed as ${intent.kind}: ${c.q}`);
    if (c.type !== 'wholedoc' && c.type !== 'aggregate') continue;
  }

  const started = Date.now();
  const r = await paced(() => retrievePassages(userId, c.q, { history, intent }));
  latencies.push(Date.now() - started);

  const texts = r.passages.map((p) => `${p.headingPath}\n${p.text}`);
  if (c.refuse) {
    if (!r.notFound) {
      row.passed++;
      if (VERBOSE) failures.push(`[refuse] reaches LLM (${r.confidence}): ${c.q}`);
    }
  } else {
    if (r.notFound) row.refused++;
    const expect = c.expect ?? [];
    const allFound = expect.every((e) => texts.some((t) => t.includes(e)));
    if (allFound && !r.notFound) row.recall++;
    else failures.push(`[${c.type}] ${r.notFound ? 'REFUSED' : 'missing ' + JSON.stringify(expect)} (${r.confidence}): ${c.q}`);
    const rank = texts.findIndex((t) => t.includes(expect[0] ?? '\u0000'));
    if (rank >= 0 && !r.notFound) row.rr += 1 / (rank + 1);
  }
  if (VERBOSE) {
    const top = r.passages[0];
    console.log(
      `${r.notFound ? 'NOTFOUND' : 'pass    '} ${String(r.confidence).padEnd(6)} ${String(Date.now() - started).padStart(5)}ms  ` +
        `sim=${String((r.debug as any).bestSimilarity ?? '-').padEnd(5)} ` +
        `${c.type.padEnd(10)} ${c.q}  → ${top ? `${top.filename} rel=${top.relevance?.toFixed(2)}` : '-'}`,
    );
  }
}

const pct = (a: number, b: number) => (b === 0 ? '   -' : `${Math.round((100 * a) / b)}%`.padStart(4));
console.log('type        n  recall  MRR   refused(bad)  passed-to-LLM  routed');
const total = { n: 0, ans: 0, recall: 0, rr: 0, refused: 0, ref: 0, passed: 0, routed: 0, routable: 0 };
for (const r of rows.values()) {
  const answerable = r.type === 'refuse' || r.type === 'meta' || r.type === 'chat' ? 0 : r.n;
  const refusable = r.type === 'refuse' ? r.n : 0;
  total.n += r.n;
  total.ans += answerable;
  total.recall += r.recall;
  total.refused += r.refused;
  total.ref += refusable;
  total.passed += r.passed;
  total.rr += r.rr;
  total.routed += r.routed;
  total.routable += r.routable;
  console.log(
    `${r.type.padEnd(10)} ${String(r.n).padStart(2)}   ${pct(r.recall, answerable)}  ${answerable ? (r.rr / answerable).toFixed(2) : '   -'}` +
      `   ${pct(r.refused, answerable)}          ${pct(r.passed, refusable)}           ${pct(r.routed, r.routable)}`,
  );
}
latencies.sort((a, b) => a - b);
const q = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] ?? 0;
console.log(
  `\nanswerable: recall ${pct(total.recall, total.ans)}, false refusals ${pct(total.refused, total.ans)}` +
    ` | unanswerable reaching the LLM: ${pct(total.passed, total.ref)} | retrieval p50 ${q(0.5)}ms p95 ${q(0.95)}ms`,
);
if (failures.length) console.log(`\nmisses:\n  ${failures.join('\n  ')}`);

// Regression gate: CLAUDE.md allows no retrieval regressions, so the eval fails when any overall
// metric is worse than the recorded baseline for this mode (eval/retrieval-baseline.json).
const mode = process.env.WHOLE_CONTEXT_MAX_CHARS === '0' ? 'search' : 'default';
const measured = {
  recall: total.ans ? total.recall / total.ans : 1,
  mrr: total.ans ? total.rr / total.ans : 1,
  falseRefusals: total.ans ? total.refused / total.ans : 0,
  unanswerablePassed: total.ref ? total.passed / total.ref : 0,
  routed: total.routable ? total.routed / total.routable : 1,
};
const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/retrieval-baseline.json'), 'utf8'))[mode] as
  | Record<keyof typeof measured, number>
  | undefined;
const EPS = 1e-9;
const regressions: string[] = [];
if (!baseline) regressions.push(`no baseline recorded for mode "${mode}"`);
else
  for (const key of Object.keys(measured) as (keyof typeof measured)[]) {
    const higherIsBetter = key !== 'falseRefusals' && key !== 'unanswerablePassed';
    const worse = higherIsBetter ? measured[key] < baseline[key] - EPS : measured[key] > baseline[key] + EPS;
    if (worse) regressions.push(`${key}: ${measured[key].toFixed(3)} (baseline ${baseline[key].toFixed(3)})`);
  }
console.log(`\nmode ${mode}: ${JSON.stringify(Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, +v.toFixed(3)])))}`);
console.log(regressions.length ? `\nREGRESSION vs baseline:\n  ${regressions.join('\n  ')}` : '\nno regression vs baseline');

db.close();
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold the file briefly.
}
process.exit(regressions.length ? 1 : 0);
