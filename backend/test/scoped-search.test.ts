/**
 * Scoped search: a selected document is searched on its own, never crowded out by the rest of the
 * library. Runs on the search path (whole-scope reading off), with the fake embeddings and the real
 * database, so the vector and keyword queries themselves are exercised.
 */
process.env.WHOLE_CONTEXT_MAX_CHARS = '0';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';

const { db } = await import('../src/db.js');
const { processDocument } = await import('../src/ingest/process.js');
const { retrievePassages } = await import('../src/chat/retrieve.js');

async function index(userId: string, filename: string, text: string): Promise<string> {
  const id = crypto.randomUUID();
  const stored = path.join(process.env.DATA_DIR!, `${id}-${filename}`);
  fs.writeFileSync(stored, text);
  db.prepare(
    "INSERT INTO documents (id, user_id, filename, stored_path, status, attempts, created_at) VALUES (?, ?, ?, ?, 'processing', 1, ?)",
  ).run(id, userId, filename, stored, Date.now());
  await processDocument(id, 1);
  const { status } = db.prepare('SELECT status FROM documents WHERE id = ?').get(id) as { status: string };
  assert.equal(status, 'ready', filename);
  return id;
}

it('a selected document is not crowded out by better-matching chunks in other documents', async () => {
  const userId = crypto.randomUUID();
  db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, `${userId}@example.test`, 'x', Date.now());

  const selected = await index(userId, 'site-notes.txt', 'Site notes.\n\nThe Heron Router sits in rack 7 of the basement server room.');
  // Far more chunks than the library-wide candidate limit, each matching the question better.
  const noise = Array.from(
    { length: 200 },
    (_, i) => `Where is the Heron Router located? The Heron Router is located in hall ${i}. Heron Router location record ${i}: located, located, located. `.repeat(8),
  ).join('\n\n');
  await index(userId, 'inventory.txt', noise);
  const noiseChunks = (db.prepare('SELECT COUNT(*) AS n FROM chunks WHERE user_id = ? AND document_id != ?').get(userId, selected) as { n: number }).n;
  assert.ok(noiseChunks > 120, `only ${noiseChunks} competing chunks`);

  const r = await retrievePassages(userId, 'Where is the Heron Router located?', { documentIds: [selected] });
  assert.ok(r.passages.length > 0, 'no passages from the selected document');
  assert.ok(r.passages.every((p) => p.documentId === selected));
  assert.ok(r.passages.some((p) => p.text.includes('rack 7')));
});

it('aggregate search returns matching vendors and respects document scope', async () => {
  const userId = crypto.randomUUID();
  db.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(userId, `${userId}@example.test`, 'x', Date.now());
  // A library of short documents that fits the aggregate budget: search surfaces the obvious ones,
  // and the reranker scores the rest low, but one of those still holds an item.
  for (const v of ['Acme', 'Globex', 'Initech']) await index(userId, `${v}.txt`, `Vendor under review: ${v}. Review started this quarter.`);
  await index(userId, 'procurement.txt', 'Procurement is also evaluating Umbrella Corp before renewal.');
  for (let i = 0; i < 20; i++) await index(userId, `menu-${i}.txt`, `Cafeteria menu for day ${i}: tomato soup, green salad and bread.`);
  const library = await retrievePassages(userId, 'List all vendors under review', { intent: { kind: 'aggregate' } });
  assert.ok(library.passages.length > 0);
  assert.ok(library.passages.some((p) => p.text.includes('Vendor under review:')));

  const small = await index(userId, 'short-list.txt', 'Vendors under review: Acme and Globex.');
  const full = await retrievePassages(userId, 'List all vendors under review', { documentIds: [small], intent: { kind: 'aggregate' } });
  assert.ok(full.passages.length > 0);
  assert.ok(full.passages.every((p) => p.documentId === small));
  assert.ok(full.passages.some((p) => p.text.includes('Acme and Globex')));
});
