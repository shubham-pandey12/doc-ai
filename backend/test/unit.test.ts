/**
 * Unit tests for the pure parts of the RAG pipeline. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildSearchQueries, toFtsQuery, trimOverlap, type RetrievedPassage } from '../src/chat/retrieve.js';
import { chunkDocument } from '../src/ingest/chunk.js';
import type { ExtractedLine } from '../src/ingest/extract.js';
import { escapeXml } from '../src/prompt.js';
import { assetRows, makeTwoPageTablePdf, policyRows } from './fixtures/long-table.js';


describe('document version shorthand', () => {
  const handbook = 'employee_handbook_v1.pdf';
  const next = 'employee_handbook_v2.pdf';
  const travel = 'travel_policy_v1.pdf';
  const question = "When do I need a doctor's certificate under V1?";

  it('selects the one matching version without matching a longer version number', () => {
    assert.deepEqual(classifyIntent(question, [handbook, next, 'employee_handbook_v10.pdf']).explicitDocuments, [handbook]);
    assert.equal(classifyIntent(question.replace('V1', 'V9'), [handbook, next]).unresolvedVersion, 'V9');
  });

  it('asks for clarification when a version is ambiguous and honors an explicit selection', () => {
    assert.equal(classifyIntent(question, [handbook, travel, next]).unresolvedVersion, 'V1');
    assert.deepEqual(classifyIntent(question, [handbook, travel, next], [handbook, next]).explicitDocuments, [handbook]);
    assert.equal(classifyIntent(question, [handbook, travel, next], [next]).unresolvedVersion, 'V1');
  });

  it('keeps full file references and recognizes explicitly compared shorthand', () => {
    assert.deepEqual(classifyIntent('Compare sick leave under V1 vs V2', [handbook, next]).explicitDocuments, [handbook, next]);
    assert.deepEqual(classifyIntent('Sick leave in employee_handbook_v1.pdf?', [handbook, 'employee_handbook_v1.txt']).explicitDocuments, [handbook]);
  });

  it('does not substitute an existing revision for a named revision that was never uploaded', () => {
    assert.equal(classifyIntent('What does Employee Handbook V9 say about sick leave?', [handbook, next]).unresolvedVersion, 'v9');
    assert.equal(classifyIntent('Compare sick leave in Employee Handbook V1 and Employee Handbook V9.', [handbook, next]).unresolvedVersion, 'v9');
    assert.equal(classifyIntent('What about version 9 of the Employee Handbook?', [handbook, next]).unresolvedVersion, 'version 9');
  });

  it('finds both references when a comparison mixes a filename, a title, and revision shorthand', () => {
    assert.deepEqual(classifyIntent('Compare employee_handbook_v1.pdf and Employee Handbook V2.', [handbook, next]).explicitDocuments,
      [handbook, next]);
    assert.deepEqual(classifyIntent('Compare Employee Handbook V1 and V2.', [handbook, next, 'travel_policy_v2.pdf']).explicitDocuments,
      [handbook, next]);
  });

  it('gives a longer title precedence over a separately uploaded file with a shorter title', () => {
    const other = 'handbook_v1.txt';
    assert.deepEqual(classifyIntent('What does Employee Handbook V1 say about sick leave?', [other, handbook]).explicitDocuments,
      [handbook]);
    assert.deepEqual(classifyIntent('Compare Handbook V1 and Employee Handbook V1.', [other, handbook]).explicitDocuments,
      [other, handbook]);
    assert.deepEqual(classifyIntent('What does Employee Handbook V2 say about sick leave?', [other, next]).explicitDocuments,
      [next]);
  });
});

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

// ---------------------------------------------------------------------------------------------
// Added with intent routing, layout-aware chunking, quota handling and the verifier.
// ---------------------------------------------------------------------------------------------
import { classifyIntent } from '../src/chat/intent.js';
import { rateLimitWaitMs } from '../src/ingest/embed.js';
import { quotaWaitMs } from '../src/ingest/worker.js';

describe('intent routing', () => {
  const files = ['sample-contract.txt', 'q3-report.pdf', 'resume.pdf'];
  const kind = (q: string) => classifyIntent(q, files).kind;

  it('recognises greetings only when the whole message is one', () => {
    for (const q of ['hi', 'Hello!', 'thanks', 'Thank you so much', 'ok']) assert.equal(kind(q), 'chat', q);
    assert.equal(kind('hi, what is the stipend?'), 'lookup');
  });

  it('answers library questions from the database', () => {
    for (const q of ['What documents do I have?', 'list my files', 'how many pdfs have I uploaded']) assert.equal(kind(q), 'meta', q);
    assert.equal(kind('Which document mentions the VPN?'), 'lookup');
  });

  it('treats summary requests as whole-document questions, but not specific questions', () => {
    for (const q of ['Summarize the contract', 'What is this document about?', 'key points of the q3 report', 'tell me about the resume'])
      assert.equal(kind(q), 'wholedoc', q);
    for (const q of ['What does the contract say about termination?', 'What is the Q1 budget?', 'Tell me about the stipend for new hires'])
      assert.equal(kind(q), 'lookup', q);
  });

  it('splits comparisons into one search per item', () => {
    assert.deepEqual(classifyIntent('Compare the AWS and GitHub budgets').parts, ['AWS budgets', 'GitHub budgets']);
    assert.equal(kind('What is the vs code setting?'), 'lookup');
  });

  it('finds documents named in the question', () => {
    assert.deepEqual(classifyIntent('What does the contract say about fees?', files).namedDocuments, ['sample-contract.txt']);
  });

  it('never pulls an older version in by a shared name word (Codex #10)', () => {
    const versions = ['policy-v1.txt', 'policy-v2.txt', 'plan.txt'];
    assert.deepEqual(classifyIntent('Which offices are in policy-v2.txt?', versions).namedDocuments, ['policy-v2.txt']);
    assert.deepEqual(classifyIntent('What does policy v2 say about offices?', versions).namedDocuments, ['policy-v2.txt']);
    assert.deepEqual(classifyIntent('What does the policy say about offices?', versions).namedDocuments, []);
    assert.deepEqual(classifyIntent('Give me an explanation of the refund rules', versions).namedDocuments, []);
    assert.deepEqual(classifyIntent('What is in data.txt?', ['a.txt', 'data.txt']).namedDocuments, ['data.txt']);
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

describe('short questions are not follow-ups', () => {
  it('does not merge a short standalone question with the previous one', () => {
    const history = [{ role: 'user' as const, content: 'college' }];
    assert.deepEqual(buildSearchQueries('name', history), ['name']);
    assert.equal(buildSearchQueries('what about his skills?', history).length, 2);
  });
});

describe('Phase 4: retrieval coverage', () => {
  it('routes count / list / total questions to the aggregate intent (#12)', async () => {
    const { classifyIntent } = await import('../src/chat/intent.js');
    for (const q of ['How many companies has he worked at?', 'List all vendors under review', 'What is the total amount budgeted for Q1?', 'How much in total for AWS?']) {
      assert.equal(classifyIntent(q).kind, 'aggregate', q);
    }
    for (const q of ['What is the Q1 budget for Datadog?', 'What is the total cost of the Enterprise plan?', 'Does every employee get a laptop?', 'What is the count of retries before failover?']) {
      assert.equal(classifyIntent(q).kind, 'lookup', q);
    }
  });

  it('a summary word inside another question is not a summary request (#20)', async () => {
    const { classifyIntent } = await import('../src/chat/intent.js');
    assert.equal(classifyIntent('What is the deadline for the executive summary?').kind, 'lookup');
    assert.equal(classifyIntent('Which page has the overview table?').kind, 'lookup');
    assert.equal(classifyIntent('Who signs the summary of findings?').kind, 'lookup');
    assert.equal(classifyIntent('what does the summary of changes table say about v2').kind, 'lookup');
    assert.equal(classifyIntent('What is the summary of the contract?').kind, 'wholedoc');
    for (const q of ['Summarize the contract', 'Give me a short overview', 'Key points of the policy?', 'summary of the runbook', 'TL;DR']) {
      assert.equal(classifyIntent(q).kind, 'wholedoc', q);
    }
  });

  it('a pronoun with its referent in the question is not a follow-up (#20)', () => {
    const history = [{ role: 'user' as const, content: 'What is the vacation policy?' }];
    assert.equal(buildSearchQueries('When does the refund policy apply and what does it cover?', history).length, 1);
    assert.equal(buildSearchQueries('what is his name?', history).length, 2);
    assert.equal(buildSearchQueries('and for contractors?', history).length, 2);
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

  async function tableOnSecondPage(firstPage: string[][], secondPage: string[][], continuationLabel?: string) {
    const target = path.join(process.env.DATA_DIR!, 'table-continuation-probe.pdf');
    await fs.writeFile(target, await makeTwoPageTablePdf(firstPage, secondPage, continuationLabel));
    const { extractDocument } = await import('../src/ingest/extract.js');
    const extracted = await extractDocument(target, '.pdf');
    return chunkDocument(extracted.lines, { keepPagesSeparate: true }).filter((c) => c.pageStart === 2 && c.kind === 'table');
  }

  it('keeps an unrelated plain-text table header even when the previous table fills its page', async () => {
    const [table] = await tableOnSecondPage(policyRows, assetRows);
    assert.equal(table?.text, assetRows.map((r) => r.join(' | ')).join('\n'));
  });

  it('keeps a continued numeric column when the first continuation rows have missing values', async () => {
    const header = ['Supplier', 'Region', 'Budget'];
    const budget = [header, ...Array.from({ length: 40 }, (_, i) => [`Vendor ${i + 1}`, 'North', `$${1000 + i}`])];
    const laterRows = [['Vendor 41', 'South', 'N/A'], ['Vendor 42', 'South', '—'], ['Vendor 43', 'East', '$2100']];
    const [table] = await tableOnSecondPage(budget, laterRows);
    assert.equal(table?.pageEnd, 2);
    assert.equal(table?.text, [header, ...laterRows].map((r) => r.join(' | ')).join('\n'));
  });

  it('carries the old header when the new page explicitly marks a continuation', async () => {
    const header = ['Speaker', 'Venue', 'Topic'];
    const firstRows = [header, ['Amir Shah', 'Library', 'Housing'], ['Rita Chan', 'Town hall', 'Transit']];
    const continuation = [['Noor Ali', 'Auditorium', 'Schools'], ['Sam Bell', 'Sports hall', 'Energy']];
    const [table] = await tableOnSecondPage(firstRows, continuation, 'Public meetings (continued)');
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

  it('reads every citation form', async () => {
    const { citedNumbers } = await import('../src/chat/agent.js');
    assert.deepEqual(citedNumbers('A [1]. B [2, 4]. C [3][5]. Year [2026] too.').sort((a, b) => a - b), [1, 2, 3, 4, 5, 2026]);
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
