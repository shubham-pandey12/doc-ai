/**
 * Measures recall, reciprocal rank and latency for the agent's search and read tools.
 * Uses sample documents, real embeddings and the local reranker. No chat model is called.
 * EVAL_VERBOSE=1 prints each query. WHOLE_CONTEXT_MAX_CHARS=0 forces the ranked search path.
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
  history?: string[];
}

const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/questions.json'), 'utf8')) as {
  documents: string[];
  cases: Case[];
};

const { db } = await import('../backend/src/db.js');
const { processDocument } = await import('../backend/src/ingest/process.js');
const { retrievePassages, wholeDocument } = await import('../backend/src/chat/retrieve.js');
const { classifyIntent } = await import('../backend/src/chat/intent.js');
const { config } = await import('../backend/src/config.js');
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

const idsByFilename = new Map<string, string>();
const t0 = Date.now();
for (const file of spec.documents) {
  const id = crypto.randomUUID();
  const stored = path.join(tmp, path.basename(file));
  fs.copyFileSync(path.join(ROOT, file), stored);
  db.prepare(
    "INSERT INTO documents (id, user_id, filename, stored_path, status, attempts, created_at) VALUES (?, ?, ?, ?, 'processing', 1, ?)",
  ).run(id, userId, path.basename(file), stored, Date.now());
  await processDocument(id, 1);
  const doc = db.prepare('SELECT status, error FROM documents WHERE id = ?').get(id) as { status: string; error: string | null };
  if (doc.status !== 'ready') throw new Error(`Could not index ${file}: ${doc.error ?? doc.status}`);
  idsByFilename.set(path.basename(file), id);
}
console.log(`indexed ${spec.documents.length} documents in ${Date.now() - t0}ms\n`);

const docNames = [...idsByFilename.keys()];
const documentIds = [...idsByFilename.values()];
const cases = spec.cases.filter((c): c is Case & { file: string; expect: [string, ...string[]] } =>
  Boolean(c.file && c.expect?.length && !c.history?.length),
);
const rows = new Map<string, { n: number; recall: number; rr: number }>();
const latencies: number[] = [];
const failures: string[] = [];

for (const c of cases) {
  const row = rows.get(c.type) ?? { n: 0, recall: 0, rr: 0 };
  rows.set(c.type, row);
  row.n++;

  const started = Date.now();
  const result = c.type === 'wholedoc'
    ? wholeDocument(userId, [idsByFilename.get(c.file)!])
    : await paced(() => retrievePassages(userId, c.q, { documentIds, intent: classifyIntent(c.q, docNames) }));
  const elapsed = Date.now() - started;
  latencies.push(elapsed);

  // Count hits only in the document that supplies the expected fact. Keep the original rank.
  const texts = result.passages.map((p) => p.filename === c.file ? p.headingPath + '\n' + p.text : '');
  const [first, ...rest] = c.expect;
  const rank = texts.findIndex((t) => t.includes(first));
  const allFound = rank >= 0 && rest.every((fact) => texts.some((t) => t.includes(fact)));
  if (allFound) row.recall++;
  else failures.push('[' + c.type + '] ' + c.q + ' (' + c.file + ')');
  if (rank >= 0) row.rr += 1 / (rank + 1);

  if (VERBOSE) console.log((allFound ? 'hit ' : 'miss') + ' ' + elapsed + 'ms ' + c.q);
}

console.log('type        n  recall  MRR');
let recall = 0;
let rr = 0;
for (const [type, row] of rows) {
  recall += row.recall;
  rr += row.rr;
  console.log(type.padEnd(10), String(row.n).padStart(2), (row.recall / row.n).toFixed(3), (row.rr / row.n).toFixed(3));
}
latencies.sort((a, b) => a - b);
const q = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))] ?? 0;
console.log('retrieval p50 ' + q(0.5) + 'ms p95 ' + q(0.95) + 'ms');
if (failures.length) console.log('misses:\n  ' + failures.join('\n  '));

const mode = config.WHOLE_CONTEXT_MAX_CHARS === 0 ? 'search' : 'default';
const measured = { recall: recall / cases.length, mrr: rr / cases.length };
const baseline = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/retrieval-baseline.json'), 'utf8'))[mode] as
  | Record<keyof typeof measured, number>
  | undefined;
const regressions: string[] = [];
if (!baseline) regressions.push('no baseline recorded for mode "' + mode + '"');
else {
  for (const key of Object.keys(measured) as (keyof typeof measured)[]) {
    if (measured[key] < baseline[key] - 1e-9) {
      regressions.push(key + ': ' + measured[key].toFixed(3) + ' (baseline ' + baseline[key].toFixed(3) + ')');
    }
  }
}
console.log('mode ' + mode + ': ' + JSON.stringify(measured));
console.log(regressions.length ? 'REGRESSION vs baseline:\n  ' + regressions.join('\n  ') : 'no regression vs baseline');

db.close();
try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch {
  // Windows may hold the file briefly.
}
process.exit(regressions.length ? 1 : 0);
