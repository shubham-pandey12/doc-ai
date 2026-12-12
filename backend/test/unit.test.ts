/**
 * Unit tests for the pure parts of document chat and ingestion. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseFollowUps } from '../src/chat/followups.js';
import {
  decryptApiKey,
  encryptApiKey,
  extractKeyLast4,
  maskApiKey,
  resolveGeminiKeyFromSources,
  testGeminiConnection,
} from '../src/gemini-keys.js';
import { classifyIntent } from '../src/chat/intent.js';
import { rateLimitWaitMs } from '../src/ingest/embed.js';
import { quotaWaitMs } from '../src/ingest/worker.js';
import { toFtsQuery, trimOverlap, type RetrievedPassage } from '../src/chat/retrieve.js';
import { chunkDocument } from '../src/ingest/chunk.js';
import type { ExtractedLine } from '../src/ingest/extract.js';
import { escapeXml } from '../src/prompt.js';
import { assetRows, assetsAndPoliciesPdf } from './fixtures/long-table.js';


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

describe('chunking', () => {
  const line = (text: string, kind: ExtractedLine['kind'] = 'text', page = 1, level?: number): ExtractedLine => ({
    text,
    kind,
    page,
    level,
  });

  it('never drops a short fact, before a table or at the end of a document', () => {
    const t = (s: string) => line(s, 'table');
    const before = chunkDocument([line('Refunds: no.'), t('| Item | Fee |'), t('|---|---|'), t('| Widget | $499 |'), t('| Gadget | $99 |')]);
    assert.ok(before.some((c) => c.text.includes('Refunds: no.')), JSON.stringify(before));
    // Never inside the table chunk: its first line stays the header, and it cites its own page.
    const paged = chunkDocument([line('Refunds: no.', 'text', 1), t('| Item | Fee |'), { ...t('|---|---|'), page: 2 }, { ...t('| Widget | $499 |'), page: 2 }, { ...t('| Gadget | $99 |'), page: 2 }]);
    const fact = paged.find((c) => c.text.includes('Refunds: no.'))!;
    assert.equal(fact.kind, 'prose');
    assert.equal(fact.pageStart, 1);
    assert.ok(paged.filter((c) => c.kind === 'table').every((c) => c.text.startsWith('| Item | Fee |')));
    const end = chunkDocument([line('A long paragraph about the warranty terms that apply to every order placed online.'), line('Refunds: no.')]);
    assert.ok(end.some((c) => c.text.includes('Refunds: no.')), JSON.stringify(end));
  });

  it('keeps a markdown separator under the header, never as a data row', () => {
    const t = (s: string) => line(s, 'table');
    const chunks = chunkDocument([t('| Item | Fee |'), t('|---|---|'), t('| Widget | $499 |'), t('| Gadget | $99 |')]);
    assert.equal(chunks.length, 1, JSON.stringify(chunks));
    assert.equal(chunks[0]!.text, '| Item | Fee |\n|---|---|\n| Widget | $499 |\n| Gadget | $99 |');
  });

  it('a long table row split across chunks names its row in every piece', () => {
    const t = (s: string) => line(s, 'table');
    const notes = 'Long notes about delivery and handling. '.repeat(60);
    const chunks = chunkDocument([t('| Item | Notes | Fee |'), t('|---|---|---|'), t(`| Widget | ${notes} | $499 |`), t('| Gadget | short | $99 |')]);
    const fee = chunks.find((c) => c.text.includes('$499'));
    assert.ok(fee, JSON.stringify(chunks));
    assert.match(fee!.text, /\| Widget \(continued\) \|/);
    assert.match(fee!.text, /^\| Item \| Notes \| Fee \|\n\|---\|---\|---\|/);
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

describe('layout-aware chunking', () => {
  const line = (text: string, kind: ExtractedLine['kind'] = 'text', level?: number): ExtractedLine => ({ text, kind, page: 1, level });

  it('keeps the heading of a short section that is merged into the next one', () => {
    const chunks = chunkDocument([
      line('Jane Doe', 'heading', 1),
      line('Education', 'heading', 2),
      line('Example Institute of Technology | Boston', 'table'),
      line('Skills', 'heading', 2),
      line('Go, Python, SQL and a long list of other skills that makes this section long enough to stand alone '.repeat(2)),
    ]);
    const edu = chunks.find((c) => c.text.includes('Example Institute'))!;
    assert.match(edu.text, /Education/);
  });

  it('keeps two-column layout lines with the text under them', () => {
    const chunks = chunkDocument([
      line('Experience', 'heading', 1),
      line('Acme Corp | Denver, CO', 'table'),
      line('Senior Engineer | 2022 - Present', 'table'),
      line('- Led the migration of the billing service to Go and cut latency in half.'),
    ]);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.kind, 'prose');
    assert.match(chunks[0]!.text, /Acme Corp[\s\S]*Led the migration/);
  });

  it('still treats three or more rows as a real table', () => {
    const chunks = chunkDocument([
      line('Item | Cost', 'table'),
      line('Laptop | $1,200', 'table'),
      line('Monitor | $300', 'table'),
    ]);
    assert.equal(chunks[0]!.kind, 'table');
  });
});

describe('quota and rate-limit handling', () => {
  const apiError = (message: string) => Object.assign(new Error(message), { status: 429 });

  it('waits out a per-minute limit but never a daily one', () => {
    assert.equal(rateLimitWaitMs(apiError('per minute limit... "retryDelay":"46s"')), 46_500);
    assert.equal(rateLimitWaitMs(apiError('EmbedContentRequestsPerDayPerProjectPerModel "retryDelay":"48950s"')), null);
    assert.equal(rateLimitWaitMs(Object.assign(new Error('x'), { status: 500 })), null);
  });

  it('treats a used-up quota as a wait, not a failed attempt', () => {
    assert.equal(quotaWaitMs(apiError('daily quota exceeded')), 60 * 60_000);
    assert.equal(quotaWaitMs(apiError('quota exceeded PerDay "retryDelay":"120s"')), 120_000);
    assert.equal(quotaWaitMs(new Error('network down')), null);
  });
});



describe('whole-scope reading', () => {
  it('removes the overlap a chunk repeats from the previous one', () => {
    const prev = 'Alpha beta gamma. The overlapping tail of the chunk is here.';
    assert.equal(trimOverlap(prev, 'The overlapping tail of the chunk is here. New text.'), 'New text.');
    assert.equal(trimOverlap(prev, 'Unrelated start.'), 'Unrelated start.');
  });
});

describe('retrieval', () => {
  it('splits comparisons into one search per item', () => {
    assert.deepEqual(classifyIntent('Compare the AWS and GitHub budgets').parts, ['AWS budgets', 'GitHub budgets']);
    assert.equal(classifyIntent('What is the vs code setting?').kind, 'lookup');
  });

  it('keeps normal search breadth for library questions and summary requests', () => {
    assert.equal(classifyIntent('How many pdfs have I uploaded?').kind, 'lookup');
    assert.equal(classifyIntent('Summarize how many vendors are under review').kind, 'lookup');
    assert.equal(classifyIntent('How many vendors are in the summary table?').kind, 'aggregate');
  });

  it('widens searches for counts, lists and totals', () => {
    for (const q of ['How many companies has he worked at?', 'List all vendors under review', 'What is the total amount budgeted for Q1?', 'How much in total for AWS?']) {
      assert.equal(classifyIntent(q).kind, 'aggregate', q);
    }
    for (const q of ['What is the Q1 budget for Datadog?', 'What is the total cost of the Enterprise plan?', 'Does every employee get a laptop?', 'What is the count of retries before failover?']) {
      assert.equal(classifyIntent(q).kind, 'lookup', q);
    }
  });

  it('near-duplicate passages with different figures are both kept (#13)', async () => {
    const { diversify } = await import('../src/chat/retrieve.js');
    const a = { ...passage('The Enterprise plan costs $4,800 per year for up to 50 seats.'), chunkId: 1 };
    const b = { ...passage('The Enterprise plan costs $6,250 per year for up to 50 seats.'), chunkId: 2, documentId: 'd2' };
    const c = { ...passage('The Enterprise plan costs $4,800 per year for up to 50 seats.'), chunkId: 3, documentId: 'd3' };
    assert.deepEqual(diversify([a, b, c], 10).map((p) => p.chunkId), [1, 2]);
  });

  it('preserves identical passages from different files when comparing them', async () => {
    const { diversify } = await import('../src/chat/retrieve.js');
    const first = { ...passage('Annual leave is 18 days.'), chunkId: 1 };
    const other = { ...first, documentId: 'd2', chunkId: 2 };
    const duplicate = { ...first, chunkId: 3 };
    assert.deepEqual(diversify([first, other, duplicate], 10, 6, true).map((p) => p.chunkId), [1, 2]);
  });

  it('overlap trimming never empties a chunk (#19)', () => {
    const prev = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron.';
    const next = 'eta theta iota kappa lambda mu nu xi omicron.';
    assert.ok(prev.endsWith(next));
    assert.equal(trimOverlap(prev, next), next, 'a chunk wholly repeated is kept, not emptied');
    assert.equal(trimOverlap(prev, 'lambda mu nu xi omicron. And the next part follows here.'), 'And the next part follows here.');
  });
});

describe('Phase 4: ingestion quality', () => {
  type Raw = import('../src/ingest/extract.js').RawLine;
  const raw = (page: number, text: string, extra: Partial<Raw> = {}): Raw => ({
    page,
    text,
    fontSize: 10,
    isTable: false,
    cells: [{ text, x: 50 }],
    right: 500,
    ...extra,
  });

  async function tableOnSecondPage(pdf: URL) {
    const { extractDocument } = await import('../src/ingest/extract.js');
    const extracted = await extractDocument(fileURLToPath(pdf), '.pdf');
    return chunkDocument(extracted.lines, { keepPagesSeparate: true }).filter((c) => c.pageStart === 2 && c.kind === 'table');
  }

  it('keeps an unrelated plain-text table header even when the previous table fills its page', async () => {
    const [table] = await tableOnSecondPage(assetsAndPoliciesPdf);
    assert.equal(table?.text, assetRows.map((r) => r.join(' | ')).join('\n'));
  });

  it('keeps a continued numeric column when the first continuation rows have missing values', async () => {
    const header = ['Supplier', 'Region', 'Budget'];
    const laterRows = [['Vendor 41', 'South', 'N/A'], ['Vendor 42', 'South', '—'], ['Vendor 43', 'East', '$2100']];
    const [table] = await tableOnSecondPage(new URL('./fixtures/continued-budget.pdf', import.meta.url));
    assert.equal(table?.pageEnd, 2);
    assert.equal(table?.text, [header, ...laterRows].map((r) => r.join(' | ')).join('\n'));
  });

  it('carries the old header when the new page explicitly marks a continuation', async () => {
    const header = ['Speaker', 'Venue', 'Topic'];
    const continuation = [['Noor Ali', 'Auditorium', 'Schools'], ['Sam Bell', 'Sports hall', 'Energy']];
    const [table] = await tableOnSecondPage(new URL('./fixtures/continued-meetings.pdf', import.meta.url));
    assert.equal(table?.text, [header, ...continuation].map((r) => r.join(' | ')).join('\n'));
  });

  it('running headers must match exactly; table rows and changing figures stay (#15, M5)', async () => {
    const { stripHeadersAndFooters } = await import('../src/ingest/extract.js');
    const pages = [1, 2, 3].map((n) => [
      raw(n, 'Acme Corp Confidential'),
      raw(n, `Revenue ${2022 + n}`),
      raw(n, `Body text of page ${n} goes here.`),
      raw(n, 'Item | Amount', { isTable: true }),
      raw(n, `Acme Corp · Page ${n} of 3`),
    ]);
    const kept = stripHeadersAndFooters(pages).flat().map((l) => l.text);
    assert.ok(!kept.includes('Acme Corp Confidential'));
    assert.ok(!kept.some((t) => t.startsWith('Acme Corp · Page')));
    assert.ok(kept.includes('Revenue 2023') && kept.includes('Revenue 2025'), 'different years are content');
    assert.equal(kept.filter((t) => t === 'Item | Amount').length, 3, 'table header rows are kept');
  });

  it('reads a two-column page column by column, not as table rows (#16)', async () => {
    const { splitTwoColumns } = await import('../src/ingest/extract.js');
    const lines = Array.from({ length: 10 }, (_, i) => {
      const l = `Left column sentence number ${i} continues here`;
      const r = `Right column sentence number ${i} continues here`;
      return raw(1, `${l} | ${r}`, { isTable: true, cells: [{ text: l, x: 50 }, { text: r, x: 310 }], right: 560 });
    });
    const out = splitTwoColumns(lines);
    assert.equal(out.length, 20);
    assert.ok(out.slice(0, 10).every((l) => l.text.startsWith('Left') && !l.isTable));
    assert.ok(out.slice(10).every((l) => l.text.startsWith('Right')));
    // A key/value table (short labels) is left alone.
    const kv = Array.from({ length: 10 }, (_, i) =>
      raw(1, `Key ${i} | Value ${i}`, { isTable: true, cells: [{ text: `Key ${i}`, x: 50 }, { text: `Value ${i}`, x: 310 }], right: 560 }),
    );
    assert.equal(splitTwoColumns(kv), kv);
    // Nor is a table with long descriptions and amounts.
    const invoice = Array.from({ length: 10 }, (_, i) => {
      const d = `Professional services rendered for phase ${i} migration`;
      return raw(1, `${d} | $1000.00`, { isTable: true, cells: [{ text: d, x: 50 }, { text: '$1000.00', x: 300 }], right: 560 });
    });
    assert.equal(splitTwoColumns(invoice), invoice);
  });

  it('a one-word file still produces a chunk (#16)', () => {
    const chunks = chunkDocument([{ page: 1, text: 'Approved', kind: 'text' }]);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]!.text, 'Approved');
  });

  it("table chunks cite their rows' pages and split oversized rows (#25)", () => {
    const lines: ExtractedLine[] = [
      { page: 1, text: 'Vendor | Notes | Cost', kind: 'table' },
      ...Array.from({ length: 30 }, (_, i): ExtractedLine => ({
        page: i < 15 ? 1 : 2,
        text: `Vendor ${i} | Some notes about vendor ${i} here | $${i}00`,
        kind: 'table',
      })),
      { page: 3, text: `Big | ${'very long cell text '.repeat(120)}| $1`, kind: 'table' },
    ];
    const tables = chunkDocument(lines).filter((c) => c.kind === 'table');
    assert.ok(tables.some((c) => c.pageStart === 2), "a chunk of page-2 rows cites page 2, not the header's page 1");
    assert.ok(tables.every((c) => c.pageStart === c.pageEnd), 'table chunks never mix rows from different pages');
    assert.ok(tables.every((c) => c.text.startsWith('Vendor | Notes | Cost')));
    assert.ok(tables.every((c) => c.text.length <= 1300), 'no chunk is oversized');
  });
});










describe('usage counter', () => {
  it('counts requests per model and purpose', async () => {
    const { countRequest, usageToday } = await import('../src/usage.js');
    const before = usageToday()['unit-model answer'] ?? 0;
    countRequest('unit-model', 'answer');
    assert.equal(countRequest('unit-model', 'answer'), before + 2);
    assert.equal(usageToday()['unit-model embed'] ?? 0, 0);
  });
});

describe('provider request errors', () => {
  it('recognises a request that is too long for any model (#27)', async () => {
    const { OUR_REQUEST_TOO_LONG } = await import('../src/llm.js');
    assert.ok(OUR_REQUEST_TOO_LONG.test('The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).'));
    assert.ok(OUR_REQUEST_TOO_LONG.test('prompt is too long: 250000 tokens > 200000 maximum'));
    assert.ok(!OUR_REQUEST_TOO_LONG.test('Unsupported parameter: thinking_level'));
    assert.ok(!OUR_REQUEST_TOO_LONG.test("Invalid value at 'generation_config.temperature', context: maximum allowed is 2"));
    assert.ok(!OUR_REQUEST_TOO_LONG.test('max_output_tokens exceeds limit'));
  });
});

describe('agent protocol', () => {
  it('parses a tool call, with or without a code fence or closing tag', async () => {
    const { parseToolCall } = await import('../src/chat/agent.js');
    assert.deepEqual(parseToolCall('<tool>{"name":"search_documents","query":"sick leave"}</tool>'), { name: 'search_documents', args: { query: 'sick leave' } });
    assert.deepEqual(parseToolCall('<tool>```json\n{"name":"read_document","document":"a.pdf"}\n```'), { name: 'read_document', args: { document: 'a.pdf' } });
    assert.equal(parseToolCall('You get 18 days [1].'), null);
    assert.equal(parseToolCall('<tool>not json</tool>'), null);
  });

  it('puts documents with keyword matches first in whole-scope results, keeping reading order', async () => {
    const { keywordMatchesFirst } = await import('../src/chat/retrieve.js');
    const p = (chunkId: number, documentId: string) => ({
      chunkId, documentId, filename: documentId, headingPath: '', kind: 'prose' as const,
      pageStart: 1, pageEnd: 1, text: String(chunkId), similarity: null, relevance: null,
    });
    const passages = [p(1, 'a'), p(2, 'a'), p(3, 'b'), p(4, 'c'), p(5, 'c')];
    assert.deepEqual(keywordMatchesFirst(passages, [5, 3]).map((x) => x.chunkId), [4, 5, 3, 1, 2]);
    assert.deepEqual(keywordMatchesFirst(passages, []).map((x) => x.chunkId), [1, 2, 3, 4, 5]);
  });

  it('renumbers every citation form in reading order', async () => {
    const { renumberCitations } = await import('../src/chat/agent.js');
    const known = (n: number) => n >= 1 && n <= 40;
    const r = renumberCitations('A [13]. B [31, 4]. C [4][13]. D [2; 99]. Year [2026] too.', known);
    assert.equal(r.content, 'A [1]. B [2][3]. C [3][1]. D [4]. Year [2026] too.');
    assert.deepEqual(r.order, [13, 31, 4, 2]);
  });

  it('resolves document names loosely but never guesses between unrelated files', async () => {
    const { resolveDocuments } = await import('../src/chat/agent.js');
    const docs = [
      { id: 'a', filename: 'Employee Handbook V2.pdf', pages: 3, status: 'ready' },
      { id: 'b', filename: 'travel-policy.txt', pages: 1, status: 'ready' },
    ];
    assert.deepEqual(resolveDocuments('employee handbook v2', docs), { ids: ['a'], unknown: [] });
    assert.deepEqual(resolveDocuments(['Travel Policy'], docs), { ids: ['b'], unknown: [] });
    assert.deepEqual(resolveDocuments('budget.xlsx', docs), { ids: [], unknown: ['budget.xlsx'] });
  });
});

describe('parseFollowUps', () => {
  it('keeps up to three distinct questions and drops repeats of the asked question', () => {
    const text = 'Sure: ["How many leave days do I get?", "How is sick leave approved?", "how is sick leave approved", 4, "Not a question", "Who approves remote work?", "What about carry-over?"]';
    assert.deepEqual(parseFollowUps(text, 'How many leave days do I get?'), [
      'How is sick leave approved?',
      'Who approves remote work?',
      'What about carry-over?',
    ]);
  });

  it('returns nothing for text that is not a JSON array', () => {
    assert.deepEqual(parseFollowUps('No suggestions.', 'q'), []);
    assert.deepEqual(parseFollowUps('[not json?]', 'q'), []);
  });
});

describe('Gemini API key encryption, masking and resolution', () => {
  const secret = 'unit-test-encryption-secret-with-plenty-of-entropy-123456';

  it('round-trips a key through AES-256-GCM encryption and decryption', () => {
    const original = 'AIzaSyDemoKeyValue1234567890abcd';
    const enc = encryptApiKey(original, secret);
    assert.notEqual(enc.encryptedKey, original);
    assert.ok(enc.iv.length > 0 && enc.authTag.length > 0);
    assert.equal(decryptApiKey(enc, secret), original);
    // Random IV means encrypting the same key twice produces different ciphertexts.
    const enc2 = encryptApiKey(original, secret);
    assert.notEqual(enc2.iv, enc.iv);
    assert.notEqual(enc2.encryptedKey, enc.encryptedKey);
  });

  it('rejects a tampered ciphertext or auth tag', () => {
    const enc = encryptApiKey('AIzaSyTamperCheckKey9876543210', secret);
    const badCipher = Buffer.from(enc.encryptedKey, 'base64');
    badCipher[0] = (badCipher[0]! ^ 0xff) & 0xff;
    assert.throws(() => decryptApiKey({ ...enc, encryptedKey: badCipher.toString('base64') }, secret));

    const badTag = Buffer.from(enc.authTag, 'base64');
    badTag[0] = (badTag[0]! ^ 0xff) & 0xff;
    assert.throws(() => decryptApiKey({ ...enc, authTag: badTag.toString('base64') }, secret));

    assert.throws(() => decryptApiKey(enc, 'a-completely-different-secret-that-is-also-long-enough'));
  });

  it('masks keys to show only the last 4 characters', () => {
    const key = 'AIzaSySecretKeyEndingIn9876';
    const last4 = extractKeyLast4(key);
    assert.equal(last4, '9876');
    assert.equal(maskApiKey(last4), '••••••••9876');
    assert.equal(maskApiKey(null), '');
    assert.ok(!maskApiKey(last4).includes('AIzaSy'));
  });

  it('resolves user key > env key > UserFacingError', () => {
    assert.deepEqual(resolveGeminiKeyFromSources('user-key-1', 'env-key-1'), { apiKey: 'user-key-1', source: 'user' });
    assert.deepEqual(resolveGeminiKeyFromSources(null, 'env-key-1'), { apiKey: 'env-key-1', source: 'server' });
    assert.deepEqual(resolveGeminiKeyFromSources('   ', 'env-key-1'), { apiKey: 'env-key-1', source: 'server' });
    assert.throws(
      () => resolveGeminiKeyFromSources(null, ''),
      (err: unknown) => err instanceof Error && err.name === 'UserFacingError' && /Add your Gemini key in Settings/.test(err.message),
    );
  });

  it('maps Gemini test connection responses to plain messages without leaking the key', async () => {
    const key = 'AIzaSyUnitTestSecretKey1234';
    const makeFetch = (status: number): typeof fetch => async (input, init) => {
      assert.ok(!String(input).includes(key), 'key must never be placed in the URL');
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('x-goog-api-key'), key);
      return new Response('{}', { status });
    };

    const ok = await testGeminiConnection(key, makeFetch(200));
    assert.equal(ok.ok, true);
    assert.equal(ok.message, 'Connected');

    for (const status of [400, 403]) {
      const bad = await testGeminiConnection(key, makeFetch(status));
      assert.equal(bad.ok, false);
      assert.match(bad.message, /Invalid API key/i);
      assert.ok(!bad.message.includes(key));
    }

    const quota = await testGeminiConnection(key, makeFetch(429));
    assert.equal(quota.ok, false);
    assert.match(quota.message, /Quota exceeded/i);

    const net = await testGeminiConnection(key, async () => {
      throw new Error(`ECONNREFUSED raw-internal-error ${key}`);
    });
    assert.equal(net.ok, false);
    assert.match(net.message, /Network error/i);
    assert.ok(!net.message.includes('ECONNREFUSED'));
    assert.ok(!net.message.includes(key));
  });
});
