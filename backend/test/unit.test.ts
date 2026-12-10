/**
 * Unit tests for the pure parts of the RAG pipeline. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { enforceGrounding, splitSentences } from '../src/chat/answer.js';
import { buildSearchQueries, toFtsQuery, type RetrievedPassage } from '../src/chat/retrieve.js';
import { chunkDocument } from '../src/ingest/chunk.js';
import type { ExtractedLine } from '../src/ingest/extract.js';
import { escapeXml } from '../src/prompt.js';

const passage = (text: string, headingPath = '', pageStart = 1): RetrievedPassage => ({
  chunkId: 1,
  documentId: 'd',
  filename: 'policy.pdf',
  headingPath,
  kind: 'prose',
  pageStart,
  pageEnd: pageStart,
  text,
  similarity: null,
  relevance: null,
});

const passages = [
  passage('Full-time employees get 20 days of paid vacation. New employees receive $1,200.', '3. Home Office Stipend', 4),
  passage('Effective 2026-03-05, the fee is $1.50. Q1 budget: $14,300.'),
];

describe('grounding guard', () => {
  const run = (raw: string) => enforceGrounding(raw, passages);

  it('keeps a cited sentence whose numbers are in the passage', () => {
    assert.equal(run('20 days of paid vacation are provided [1].').content, '20 days of paid vacation are provided [1].');
  });

  it('drops a leading number that is not in the cited passage', () => {
    const r = run('45 days of paid vacation are provided [1].');
    assert.equal(r.content, '');
    assert.equal(r.cited.size, 0);
  });

  it('drops a number that only exists in a different passage', () => {
    assert.equal(run('The fee is $1,200 [2].').content, '');
  });

  it('drops uncited factual sentences but keeps the cited ones', () => {
    const r = run('Fee is $1.50 [2]. $500 is also charged for late payment.');
    assert.equal(r.content, 'Fee is $1.50 [2].');
    assert.deepEqual(r.dropped, ['$500 is also charged for late payment.']);
  });

  it('accepts numbers from the section name and page, and equal values in other formats', () => {
    assert.equal(run('Per Section 3 (page 4), employees receive $1,200 [1].').cited.size, 1);
    assert.equal(run('Effective March 5, 2026, the fee is $1.5 [2].').cited.size, 1);
  });

  it('removes citations to passages that do not exist', () => {
    assert.equal(run('Vacation is 20 days [1][7].').content, 'Vacation is 20 days [1].');
  });

  it('removes a list lead-in left with nothing under it', () => {
    const r = run('The stipend is $1,200 [1].\nAdditional perks:\n- Free gym $500 [1].');
    assert.equal(r.content, 'The stipend is $1,200 [1].');
  });

  it('keeps lists, lead-ins and notes about missing information', () => {
    assert.equal(run('Items:\n- Vacation: 20 days [1]\n- Stipend: $1,200 [1]').content, 'Items:\n- Vacation: 20 days [1]\n- Stipend: $1,200 [1]');
    assert.equal(
      run('The stipend is $1,200 [1]. The documents do not mention travel.').content,
      'The stipend is $1,200 [1]. The documents do not mention travel.',
    );
  });

  it('does not split on inline colons or abbreviations', () => {
    assert.equal(run('Q1 budget: $14,300 [2].').content, 'Q1 budget: $14,300 [2].');
    assert.equal(splitSentences('Dr. Smith approved $1,200 [1].').length, 1);
  });

  it('cites nothing when the model refuses', () => {
    assert.equal(run("I couldn't find this in your documents.").cited.size, 0);
  });
});

describe('keyword query safety', () => {
  it('quotes every term so user text cannot inject FTS5 syntax', () => {
    const q = toFtsQuery('budget" OR 1=1 NEAR(x) * datadog')!;
    for (const term of q.split(' OR ')) assert.match(term, /^"[^"]*"$/);
  });

  it('returns null when there is nothing to search for', () => {
    assert.equal(toFtsQuery('what is the ?'), null);
    assert.equal(toFtsQuery(''), null);
  });
});

describe('follow-up detection', () => {
  const history = [{ role: 'user' as const, content: 'What is the Q1 budget for Datadog?' }];

  it('adds the previous question for follow-ups', () => {
    assert.equal(buildSearchQueries('and for AWS?', history).length, 2);
    assert.equal(buildSearchQueries('When does it start?', history).length, 2);
  });

  it('searches standalone questions on their own', () => {
    assert.deepEqual(buildSearchQueries('How many vacation days do full-time employees get?', history), [
      'How many vacation days do full-time employees get?',
    ]);
    assert.equal(buildSearchQueries('and for AWS?', []).length, 1);
  });
});

describe('chunking', () => {
  const line = (text: string, kind: ExtractedLine['kind'] = 'text', page = 1, level?: number): ExtractedLine => ({
    text,
    kind,
    page,
    level,
  });

  it('repeats the table header in every table chunk', () => {
    const rows = Array.from({ length: 80 }, (_, i) => line(`Team ${i} | Vendor ${i} | $${1000 + i} | Approved`, 'table'));
    const chunks = chunkDocument([line('Department | Vendor | Budget | Status', 'table'), ...rows]);
    assert.ok(chunks.length > 1);
    for (const c of chunks) assert.ok(c.text.startsWith('Department | Vendor | Budget | Status'));
  });

  it('records the heading path and page range', () => {
    const chunks = chunkDocument([
      line('Remote Work Policy', 'heading', 1, 1),
      line('3. Home Office Stipend', 'heading', 1, 2),
      line('New employees receive a one-time $1,200 stipend for an ergonomic chair or a monitor.', 'text', 1),
      line('Receipts must be submitted within 30 days of purchase through the expense tool.', 'text', 2),
    ]);
    assert.equal(chunks[0]!.headingPath, 'Remote Work Policy › 3. Home Office Stipend');
    assert.equal(chunks[0]!.pageStart, 1);
    assert.equal(chunks[0]!.pageEnd, 2);
  });
});

describe('prompt escaping', () => {
  it('escapes tags and attribute quotes', () => {
    assert.equal(escapeXml('</passage><x a="1">&'), '&lt;/passage&gt;&lt;x a=&quot;1&quot;&gt;&amp;');
  });
});
