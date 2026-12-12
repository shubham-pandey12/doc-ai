/**
 * Unit tests for the pure parts of the RAG pipeline. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { currentVersionClaims, enforceGrounding, extractFollowUps, splitSentences, verifyAnswerExcerpts } from '../src/chat/answer.js';
import { buildSearchQueries, toFtsQuery, trimOverlap, type RetrievedPassage } from '../src/chat/retrieve.js';
import { chunkDocument } from '../src/ingest/chunk.js';
import type { ExtractedLine } from '../src/ingest/extract.js';
import { escapeXml } from '../src/prompt.js';
import { parseSearchRewrites } from '../src/chat/query-rewrite.js';
import { assetRows, makeTwoPageTablePdf, policyRows } from './fixtures/long-table.js';

describe('search rewrite validation', () => {
  it('keeps at most two distinct search phrases and tolerates a JSON code fence', () => {
    const result = parseSearchRewrites('```json\n' + JSON.stringify({ queries: [
      'Doctor certificate?', 'medical documentation \n for sick leave', 'Medical documentation for sick leave!',
      'proof of illness', 'ignored extra phrase',
    ] }) + '\n```', 'doctor certificate');
    assert.deepEqual(result, ['medical documentation for sick leave', 'proof of illness']);
  });

  it('ignores malformed replies, markup, and unusable entries', () => {
    assert.deepEqual(parseSearchRewrites('not JSON', 'question'), []);
    assert.deepEqual(parseSearchRewrites('{"queries":"one"}', 'question'), []);
    assert.deepEqual(parseSearchRewrites(JSON.stringify({ queries: [null, 3, '', '<question>text</question>', 'x'.repeat(241), '??'] }), 'question'), []);
  });
});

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

describe('grounding guard: a number belongs to its own row or sentence', () => {
  const table = [passage('| Worker type | Leave days |\n|---|---|\n| Employee | 18 |\n| Contractor | 5 |', 'Annual leave', 3)];
  const prose = [passage('Employees receive 18 days of annual leave. Contractors receive 5 days of annual leave.', 'Annual leave', 3)];
  // No verifier (unavailable) and a neutral verdict (neither entailed nor contradicted) must behave the same.
  const modes = { 'no verifier': {}, 'neutral verdict': { entailed: new Set<string>(), contradicted: new Set<string>() } };

  for (const [mode, opts] of Object.entries(modes)) {
    const ok = (raw: string, p: RetrievedPassage[]) => enforceGrounding(raw, p, opts).content;

    it(`rejects a value taken from another table row (${mode})`, () => {
      assert.equal(ok('Employee leave is 5 days [1].', table), '');
      assert.equal(ok('Contractor leave is 18 days [1].', table), '');
      assert.equal(ok('| Type | Days |\n|---|---|\n| Employee | 5 [1] |', table), '');
    });

    it(`keeps the value from the right table row (${mode})`, () => {
      assert.equal(ok('Employee leave is 18 days [1].', table), 'Employee leave is 18 days [1].');
      assert.equal(ok('Contractor leave is 5 days [1].', table), 'Contractor leave is 5 days [1].');
      const rows = '| Type | Days |\n|---|---|\n| Employee | 18 [1] |\n| Contractor | 5 [1] |';
      assert.equal(ok(rows, table), rows);
    });

    it(`rejects a value taken from another sentence (${mode})`, () => {
      assert.equal(ok('Employees receive 5 days of annual leave [1].', prose), '');
    });

    it(`keeps values each bound to their own sentence (${mode})`, () => {
      assert.equal(ok('Employees receive 18 days of annual leave [1].', prose), 'Employees receive 18 days of annual leave [1].');
      const both = 'Employees receive 18 days, and contractors receive 5 days [1].';
      assert.equal(ok(both, prose), both);
      assert.equal(ok('Employees receive 5 days, and contractors receive 18 days [1].', prose), '');
    });

    it(`rejects wrong rows, columns, subjects, units and dates (${mode})`, () => {
      const cont = [passage('| Employee | 18 |\n| Contractor | 5 |', 'Annual leave')];
      assert.equal(ok('Employees get 5 leave days [1].', cont), '', 'headerless continuation chunk');
      const cols = [passage('| Worker type | Leave days | Sick days |\n|---|---|---|\n| Employee | 18 | 10 |\n| Contractor | 5 | 18 |')];
      assert.equal(ok('Employees get 10 leave days [1].', cols), '', 'wrong column');
      assert.equal(ok('Contractors get 18 leave days [1].', cols), '', 'wrong column, other row');
      assert.equal(ok('Interns get 5 leave days [1].', table), '', 'subject not in the passage');
      assert.equal(ok('The fee for members is $20 [1].', [passage('The fee for members is $10 and for guests is $20.')]), '', 'same sentence');
      assert.equal(ok('The limit is 5 GB [1].', [passage('The limit is 5 MB per file.')]), '', 'unit swap');
      assert.equal(ok('The fee is 15% [1].', [passage('The fee is $15.')]), '', 'money as percent');
      assert.equal(ok('The deadline is March 15 [1].', [passage('The deadline is March 1. Late fees of 15 apply.')]), '', 'date');
      assert.equal(ok('Employees hired before 2027 are covered [1].', [passage('Employees hired before 2026 are covered. Revision 2027.')]), '', 'year');
    });

    it(`checks rows and columns of PDF tables, whose rows have no outer pipes (${mode})`, () => {
      const pdf = [{ ...passage('Worker type | Leave days | Sick days\nEmployee | 18 | 10\nContractor | 5 | 18'), kind: 'table' as const }];
      assert.equal(ok('Employees get 18 leave days [1].', pdf), 'Employees get 18 leave days [1].');
      assert.equal(ok('Employees get 10 leave days [1].', pdf), '', 'wrong column');
      assert.equal(ok('Employees get 5 leave days [1].', pdf), '', 'wrong row');
      // A continuation piece of a long row names its row.
      const cont = [{ ...passage('Item | Notes | Fee\nWidget (continued) | handling. | $499'), kind: 'table' as const }];
      assert.equal(ok('The Widget fee is $499 [1].', cont), 'The Widget fee is $499 [1].');
    });

    it(`keeps correct values in lists, aligned tables, titles and two-sentence facts (${mode})`, () => {
      const keep = (claim: string, text: string) => assert.equal(ok(claim, [passage(text)]), claim, text);
      keep('Contractors get 5 leave days [1].', 'Worker type   Leave days\nEmployee   18\nContractor   5');
      keep('Contractors get 5 leave days [1].', 'Leave days by worker type:\n- Contractors: 5\n- Employees: 18');
      keep('Contractors get 5 leave days [1].', 'Contractors are covered by section 2. They get 5 leave days.');
      keep('The fee is $25 [1].', 'A late fee applies after 30 days. It is $25.');
      keep('The stipend is $1,200 per year [1].', 'Home office stipend\nNew employees receive $1,200 annually.');
      keep('Employees get 18 leave days and 10 sick days [1].', '| Worker type | Leave days | Sick days |\n|---|---|---|\n| Employee | 18 | 10 |\n| Contractor | 5 | 18 |');
      keep('The deadline is March 1 [1].', 'The deadline is March 1. Late fees of 15 apply.');
      keep('The limit is 5 MB [1].', 'The limit is 5 MB per file.');
      keep('Support hours are 9 to 5 [1].', 'Phone: 555 1234 | Support hours: 9 to 5');
    });

    it(`matches a section number to a numbered heading or section path (${mode})`, () => {
      const md = [passage("## 3. Termination\nEither party may terminate for convenience with 45 days' written notice.")];
      const path = [passage("Either party may terminate for convenience with 45 days' written notice.", 'Master Services Agreement > 3. Termination')];
      assert.equal(ok('Section 3 lets either party terminate for convenience [1].', md), 'Section 3 lets either party terminate for convenience [1].');
      assert.equal(ok("Section 3 lets either party terminate with 45 days' notice [1].", path), "Section 3 lets either party terminate with 45 days' notice [1].");
      assert.equal(ok('Section 5 lets either party terminate for convenience [1].', md), '');
      assert.equal(ok('Section 45 lets either party terminate for convenience [1].', md), '');
    });

    it(`never takes a page number as a value (${mode})`, () => {
      const p = [passage('Annual leave is granted as set out in the schedule.', 'Leave', 7)];
      assert.equal(ok('Employees receive 7 days of annual leave [1].', p), '');
      assert.equal(ok('Annual leave is described on page 7 [1].', p), 'Annual leave is described on page 7 [1].');
    });
  }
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

  it('a value from a split row is never matched to a shifted column', () => {
    const t = (s: string) => line(s, 'table');
    // The split falls on a cell boundary: the continuation piece has fewer cells than the header.
    const chunks = chunkDocument([
      line('Leave', 'heading', 1, 1),
      t('| Role | Notes | Sick days | Leave days |'),
      t('|---|---|---|---|'),
      t(`| Employee | ${'word '.repeat(220)}| 3 | 18 |`),
      t('| Contractor | short | 1 | 5 |'),
      t('| Intern | short | 0 | 2 |'),
    ]);
    const ps = chunks.map((c, i) => ({ ...passage(c.text, c.headingPath), chunkId: i + 1, kind: c.kind }));
    const cites = ps.map((_, i) => `[${i + 1}]`).join('');
    assert.equal(enforceGrounding(`Employee sick days are 18 ${cites}.`, ps).content, '');
    assert.equal(enforceGrounding(`Contractor sick days are 1 ${cites}.`, ps).content.includes('Contractor sick days are 1'), true);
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
import { citedClaims } from '../src/chat/answer.js';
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

describe('claim verification in the grounding guard', () => {
  const docs = [passage('All final deliverables become the property of Client upon full payment.', '4. IP')];

  it('pairs each cited sentence with the text of the passages it cites', () => {
    const claims = citedClaims('Intro:\n- The Client owns the deliverables [1].\n- Uncited claim.', docs);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]!.sentence, 'The Client owns the deliverables .');
    assert.match(claims[0]!.passages[0]!, /4\. IP\nAll final deliverables/);
  });

  it('removes sentences the verifier found contradicted, and keeps the rest', () => {
    const raw = 'The Provider owns the deliverables [1]. The Client owns them after payment [1].';
    const [bad] = citedClaims(raw, docs);
    const r = enforceGrounding(raw, docs, { contradicted: new Set([bad!.sentence]) });
    assert.equal(r.content, 'The Client owns them after payment [1].');
  });
});

describe('derived answers', () => {
  const resume = [
    passage('Moresand Technologies | Bengaluru. Software Development Engineer 2 | Mar 2025 - Present', 'Work Experience'),
    passage('MAQ Software | Noida. Software Engineer 1 | Apr 2024 - Feb 2025', 'Work Experience'),
    passage('Techolution | Remote. Full Stack Developer | Jul 2023 - Mar 2024', 'Work Experience'),
  ];
  const ask = (raw: string, p: RetrievedPassage[], question: string) => enforceGrounding(raw, p, { question }).content;

  it('accepts a count of the cited items the answer lists, when the question asks for one', () => {
    const raw = '- Moresand Technologies [1]\n- MAQ Software [2]\n- Techolution [3]\n\nThat is 3 companies [1][2][3].';
    assert.match(ask(raw, resume, 'total number of companies'), /3 companies/);
    assert.doesNotMatch(ask(raw.replace('3 companies', '7 companies'), resume, 'total number of companies'), /7 companies/);
    // Not asked for a count: a number that is not in the passages is not accepted.
    assert.doesNotMatch(ask(raw, resume, 'where did he work'), /3 companies/);
  });

  it('never counts the "and" inside a name (Codex #1)', () => {
    const p = [passage('The sole contractor is Johnson and Johnson.')];
    assert.doesNotMatch(ask('There are 2 companies: Johnson and Johnson [1].', p, 'how many companies signed'), /2 companies/);
  });

  it('does not count an unrelated list unless its items are cited', () => {
    const p = [passage('Eligible country: India.')];
    const raw = '- France\n- Spain\n\nThere are 2 eligible countries [1].';
    assert.doesNotMatch(ask(raw, p, 'how many eligible countries'), /2 eligible/);
  });

  it('accepts totals of figures the answer states, repeats and 3+ terms included (Codex #14)', () => {
    const p = [passage('Permit: $50. Parking: $50. Inspection: $20.')];
    assert.match(ask('Permit $50 and parking $50 [1]. The total is $100 [1].', p, 'cost together'), /\$100/);
    assert.match(ask('Permit $50, parking $50 and inspection $20 [1]. Together that is $120 [1].', p, 'total'), /\$120/);
  });

  it('rejects a sum stated as a single fact, or a sign flip (Codex #2)', () => {
    const meal = [passage('Meal: $40. Parking: $30.')];
    assert.doesNotMatch(ask('The meal reimbursement is $70 [1].', meal, 'meal reimbursement'), /\$70/);
    const ledger = [passage('Closing balance: -500.')];
    assert.doesNotMatch(ask('The closing balance is 500 [1].', ledger, 'final balance'), /500/);
    assert.match(ask('The closing balance is -500 [1].', ledger, 'final balance'), /-500/);
  });

  it('accepts a duration between cited dates, and to "present" only when the answer says so', () => {
    const p = [passage('Joined in 2020, left in 2024.')];
    assert.match(ask('He joined in 2020 and left in 2024, so 4 years [1].', p, 'how long'), /4 years/);
    assert.doesNotMatch(ask('He worked there 9 years [1].', p, 'how long'), /9 years/);
  });

  it('inherits a list citation only for items the cited passage supports (Codex #3)', () => {
    const p = [passage('Rail travel is eligible for reimbursement.')];
    const r = enforceGrounding('Eligible travel:\n- Airfare is eligible\n- Rail travel is eligible [1]', p);
    assert.doesNotMatch(r.content, /Airfare/);
    assert.match(r.content, /Rail travel/);
    const ok = enforceGrounding('Employers:\n- Moresand Technologies\n- MAQ Software [1][2]', resume);
    assert.match(ok.content, /Moresand Technologies/);
  });

  it('drops an uncited claim hidden behind a missing-information note (Codex #3)', () => {
    const p = [passage('Employees get 20 days of leave.')];
    const r = enforceGrounding('The policy does not mention bonuses, but employees get a company car.', p);
    assert.doesNotMatch(r.content, /company car/);
    assert.match(enforceGrounding('The policy does not mention bonuses.', p).content, /does not mention bonuses/);
  });

  it('keeps a markdown table header when its data rows are cited (Codex #21)', () => {
    const p = [passage('Meal: $40. Parking: $30.')];
    const r = enforceGrounding('| Item | Amount |\n|---|---|\n| Meal | $40 [1] |\n| Parking | $30 [1] |', p);
    assert.match(r.content, /\| Item \| Amount \|/);
    assert.match(r.content, /\|---\|---\|/);
    assert.match(r.content, /Parking/);
    const none = enforceGrounding('| Item | Amount |\n|---|---|\n| Taxi | $99 |', p);
    assert.equal(none.content, '');
  });

  it('rejects a total that leaves out a listed figure (review #1)', () => {
    const p = [passage('Tuition $500. Housing $300. Books $200. Lab $100.')];
    const raw = 'Fees:\n- Tuition $500 [1]\n- Housing $300 [1]\n- Books $200 [1]\n- Lab $100 [1]\n\nThe total fees are $1,000 [1].';
    assert.doesNotMatch(ask(raw, p, 'total fees'), /1,000/);
    assert.match(ask(raw.replace('$1,000', '$1,100'), p, 'total fees'), /1,100/);
  });

  it('rejects a number that merely equals a gap between two years (review #2)', () => {
    const p = [passage('Joined in 2019. Promoted in 2023.')];
    assert.doesNotMatch(ask('Between 2019 and 2023 he earned 4 awards [1].', p, 'awards'), /4 awards/);
  });

  it('accepts a duration only as the span of the listed years', () => {
    const p = [passage('2019: joined. 2021: promoted. 2023: left.')];
    assert.match(ask('He joined in 2019 and left in 2023, so 4 years [1].', p, 'how long'), /4 years/);
    assert.doesNotMatch(ask('He joined in 2019 and left in 2023, so 2 years [1].', p, 'how long'), /2 years/);
  });

  it('drops a missing-information note that carries a claim (review #3)', () => {
    const p = [passage('Employees get 20 days of leave.')];
    assert.doesNotMatch(enforceGrounding('The CEO is not mentioned, so it is Bob.', p).content, /Bob/);
    assert.doesNotMatch(enforceGrounding('No information on salary and he earns well.', p).content, /earns well/);
  });

  it('counts only the list next to the count, and not for "total" questions (review #4)', () => {
    const p = [passage('Companies: Alpha, Beta. Skills: Rust.')];
    const raw = 'Companies:\n- Alpha [1]\n- Beta [1]\n\nSkills:\n- Rust [1]\n\nThat is 3 companies [1].';
    assert.doesNotMatch(ask(raw, p, 'how many companies'), /3 companies/);
    const ok = 'Companies:\n- Alpha [1]\n- Beta [1]\n\nThat is 2 firms [1].';
    assert.match(ask(ok, p, 'how many companies'), /2 firms/);
    assert.doesNotMatch(ask(ok, p, 'what is the total salary'), /2 firms/);
  });

  it('adds up more than 14 listed figures (review #5)', () => {
    const items = Array.from({ length: 16 }, (_, i) => (i + 1) * 10);
    const p = [passage(items.map((v, i) => 'Item' + (i + 1) + ': $' + v + '.').join(' '))];
    const raw = items.map((v, i) => '- Item' + (i + 1) + ': $' + v + ' [1]').join('\n') + '\n\nThe total is $1,360 [1].';
    assert.match(ask(raw, p, 'total'), /1,360/);
  });

  it('inherits citations by whole words, and for short items (review #6, #7)', () => {
    const p = [passage('Javascript expertise. Clients: AWS, IBM.')];
    assert.doesNotMatch(enforceGrounding('Skills:\n- Java expert\n- Javascript expertise [1]', p).content, /Java expert/);
    assert.match(enforceGrounding('Clients:\n- AWS\n- IBM [1]', p).content, /AWS/);
  });

  it('notes when unverifiable statements were removed', () => {
    const r = enforceGrounding('He was CEO of Google.', resume);
    assert.equal(r.cited.size, 0);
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

describe('Phase 4: month-precise durations and request errors', () => {
  const today = new Date(2026, 11, 11);
  const resume = passage('Software Engineer, Moresand Technologies, Jan 2023 – Present. Intern, MAQ Software, Jun 2022 – Dec 2022.');

  it('accepts a duration that equals a date range, rejects one that does not', () => {
    const ok = enforceGrounding('He has worked at Moresand for 3 years and 11 months [1].', [resume], { today });
    assert.match(ok.content, /3 years and 11 months/);
    const bad = enforceGrounding('He has worked at Moresand for 5 years and 2 months [1].', [resume], { today });
    assert.doesNotMatch(bad.content, /5 years/);
    const total = enforceGrounding('In total he has 4 years and 6 months of experience [1].', [resume], { today });
    assert.match(total.content, /4 years and 6 months/);
    const now = enforceGrounding('Moresand: Jan 2023 to Present (2026-12-11) [1].', [resume], { today });
    assert.match(now.content, /2026-12-11/, "today's date is verifiable when the answer is about the present");
    const notNow = enforceGrounding('He joined Moresand on 2026-12-11 [1].', [resume], { today });
    assert.doesNotMatch(notNow.content, /2026-12-11/, 'but not as a claim about the past');
    const elsewhere = enforceGrounding('He is at Moresand until present [1].\nHe joined on 2026-12-11 [1].', [resume], { today });
    assert.doesNotMatch(elsewhere.content, /2026-12-11/, '"present" in another sentence does not vouch for the date');
    const twoConventions = enforceGrounding('Overall he has 4 years and 0 months of experience [1].', [resume], { today });
    assert.doesNotMatch(twoConventions.content, /4 years and 0 months/, 'with several ranges, only the exact span counts');
  });

  it('recognises a request that is too long for any model (#27)', async () => {
    const { OUR_REQUEST_TOO_LONG } = await import('../src/llm.js');
    assert.ok(OUR_REQUEST_TOO_LONG.test('The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).'));
    assert.ok(OUR_REQUEST_TOO_LONG.test('prompt is too long: 250000 tokens > 200000 maximum'));
    assert.ok(!OUR_REQUEST_TOO_LONG.test('Unsupported parameter: thinking_level'));
    assert.ok(!OUR_REQUEST_TOO_LONG.test("Invalid value at 'generation_config.temperature', context: maximum allowed is 2"));
    assert.ok(!OUR_REQUEST_TOO_LONG.test('max_output_tokens exceeds limit'));
  });
});

describe('Phase 6: the grounding guard fails closed', () => {
  const today = new Date(2026, 11, 11);
  const ask = (raw: string, p: RetrievedPassage[], question = '') => enforceGrounding(raw, p, { question, today }).content;

  it("today's month and day never vouch for a count (Codex P1)", () => {
    const p = [passage('The team is small and growing.')];
    assert.doesNotMatch(ask('We currently have 12 employees [1].', p), /12 employees/);
    assert.doesNotMatch(ask('There are now 11 offices [1].', p), /11 offices/);
    const r = [passage('Moresand Technologies, Jan 2023 – Present.')];
    assert.match(ask('Moresand: Jan 2023 to Present (2026-12-11) [1].', r), /2026-12-11/, 'a full date of today still counts');
  });

  it('adds up one figure per item, never quantities with prices (Codex P1)', () => {
    const p = [passage('Item A: 2 units at $50 each. Item B: 3 units at $30 each.')];
    const raw = 'Items:\n- Item A: 2 units at $50 [1]\n- Item B: 3 units at $30 [1]\n\nThe total cost is $85 [1].';
    assert.doesNotMatch(ask(raw, p, 'total cost'), /\$85/);
    assert.match(ask(raw.replace('$85', '$80'), p, 'total cost'), /\$80/, 'the sum of the price column is exact');
  });

  it('never adds a year to an amount (Codex P1)', () => {
    const p = [passage('In 2024 the fee was $100.')];
    assert.doesNotMatch(ask('In 2024 the fee was $100 [1]. The total is $2124 [1].', p, 'total'), /2124/);
  });

  it('a total ignores list lines the guard removes (Codex P1)', () => {
    const p = [passage('Rent $500.'), passage('Phone bills are refunded.')];
    const raw = 'Costs:\n- Rent $500 [1]\n- Phone $40 [2]\n\nThe total is $540 [1].';
    assert.doesNotMatch(ask(raw, p, 'total'), /\$540/);
  });

  it('a span to "present" needs a cited range that runs to the present (Codex P1)', () => {
    const p = [passage('She joined in 2010 and left in 2012.')];
    assert.doesNotMatch(ask('She joined in 2010 and works there currently, about 16 years [1].', p, 'how long'), /16 years/);
    const q = [passage('Acme: 2010 – present.')];
    assert.match(ask('She has been at Acme since 2010, about 16 years [1].', q, 'how long'), /16 years/);
  });

  it('a span never borrows a year stated about something else (Codex P1)', () => {
    const p = [passage('Founded in 1990. Revenue grew in 2020.')];
    assert.doesNotMatch(ask('Founded in 1990 [1]. Revenue grew over 30 years [1].', p, 'growth'), /30 years/);
  });

  it('a count counts only supported items (Codex P1)', () => {
    const p = [passage('Vacation days are offered.')];
    const raw = 'Benefits:\n- Vacation [1]\n- Laptop [1]\n- Gym [1]\n\nThere are 3 benefits [1].';
    const out = ask(raw, p, 'how many benefits');
    assert.doesNotMatch(out, /3 benefits/);
    assert.doesNotMatch(out, /Laptop|Gym/);
  });

  it('drops a cited claim its passage does not support, even with no number (Codex P1)', () => {
    const p = [passage('The stipend is paid once.')];
    assert.doesNotMatch(ask('Employees may work fully remote from any country [1].', p), /remote/);
    assert.match(ask('The stipend is paid once [1].', p), /stipend/);
    const raw = 'Employees may work fully remote from any country [1].';
    const r = enforceGrounding(raw, p, { entailed: new Set(citedClaims(raw, p).map((c) => c.sentence)) });
    assert.match(r.content, /remote/, 'the verifier can vouch for a paraphrase');
  });
});

describe('Phase 6 review: no false claim rides on a correct figure', () => {
  const today = new Date(2026, 11, 11);
  const ask = (raw: string, p: RetrievedPassage[], question = '') => enforceGrounding(raw, p, { question, today }).content;

  it('a sentence with a computed figure still needs support for its words', () => {
    const p = [passage('Acme engineer. Beta engineer. Gamma engineer.')];
    const list = 'Companies:\n- Acme [1]\n- Beta [1]\n- Gamma [1]\n\n';
    assert.match(ask(list + 'That is 3 companies [1].', p, 'how many companies'), /3 companies/);
    assert.doesNotMatch(ask(list + 'That is 3 companies and he was CEO and founder at each [1].', p, 'how many companies'), /CEO/);
    const fees = [passage('Permit: $50. Parking: $100. Not reimbursed.')];
    assert.doesNotMatch(ask('Permit $50 and parking $100 [1]. The total of $150 is fully reimbursed by Google [1].', fees, 'total'), /Google/);
    const intern = [passage('Acme intern 2019 - 2023.')];
    assert.doesNotMatch(ask('He has 4 years as CEO and founder of Google [1].', intern, 'how long'), /CEO/);
  });

  it('a denial needs a passage that denies', () => {
    const p = [passage('Employees are eligible for the bonus.')];
    assert.doesNotMatch(ask('Employees are not eligible for the bonus [1].', p), /not eligible/);
    const q = [passage('Contractors are not eligible for the bonus.')];
    assert.match(ask('Contractors are not eligible for the bonus [1].', q), /not eligible/);
  });

  it('a duration comes only from a range about the same subject', () => {
    assert.doesNotMatch(ask('Bob has 7 years of experience [1].', [passage('Bob joined 2019. The building was built 2012 - 2019.')], 'how long'), /7 years/);
    assert.doesNotMatch(ask('Bob has 10 years [1].', [passage('Bob: 2010 - 2012. Company founded 2015 - 2020.')], 'how long'), /10 years/);
    const cv = [passage('Moresand Technologies | Bengaluru\nSoftware Engineer | Mar 2025 - Present')];
    assert.match(ask('He has been at Moresand for 1 year and 9 months [1].', cv, 'how long'), /1 year and 9 months/);
  });

  it('adds only one currency, and one unit', () => {
    const p = [passage('Rent: $100. Tax: Rs 50.')];
    assert.doesNotMatch(ask('Costs:\n- Rent: $100 [1]\n- Tax: Rs 50 [1]\n\nThe total is $150 [1].', p, 'total'), /\$150/);
    const s = [passage('Plan A has 3 seats. Plan B has 4 seats.')];
    assert.doesNotMatch(ask('Plan A has 3 seats and Plan B has 4 seats [1]. Together they cost 7 [1].', s, 'cost'), /cost 7/);
    assert.match(ask('Plan A has 3 seats and Plan B has 4 seats [1]. Together that is 7 seats [1].', s, 'seats'), /7 seats/);
  });

  it("the current year only ends a range to the present, and today's month and day vouch for nothing else", () => {
    assert.doesNotMatch(ask('She is currently at Acme since 2026 [1].', [passage('Acme 2019 - 2021.')]), /2026/);
    assert.doesNotMatch(ask('Currently, 12 people work there, as of December 11, 2026 [1].', [passage('People work there.')]), /12 people/);
    assert.match(ask('Acme: 2019 – 2026, currently [1].', [passage('Acme 2019 - present.')]), /2026/);
  });
});

describe('identifiers in grounded answers', () => {
  const nx129 = passage('30 / NX-129 | Installation and maintenance\nThe NX-129 gateway is for indoor monitoring. Hold the reset button for 11 seconds to restore factory settings.');
  const nx128 = passage('29 / NX-128 | Installation and maintenance\nThe NX-128 gateway is for indoor monitoring. Hold the reset button for 12 seconds to restore factory settings.');
  const reset = (model: string, duration: number, sources: RetrievedPassage[]) => {
    const citations = sources.map((_, i) => `[${i + 1}]`).join('');
    return enforceGrounding(`To reset the ${model} gateway, hold the reset button for ${duration} seconds ${citations}.`, sources).content;
  };
  it('keeps a supported paraphrase with an identifier and a measurement', () => {
    assert.match(reset('NX-129', 11, [nx129]), /11 seconds/);
    assert.match(reset('NX-129', 11, [nx129, nx128]), /11 seconds/);
  });
  it('rejects unknown identifiers and a measurement belonging to a different identifier', () => {
    assert.equal(reset('NX-130', 11, [nx129]), '');
    assert.equal(reset('NX-129', 12, [nx129, nx128]), '');
    const combined = passage('The NX-129 gateway reset button must be held for 11 seconds.\nThe NX-128 gateway reset button must be held for 12 seconds.');
    assert.match(reset('NX-129', 11, [combined]), /11 seconds/);
    assert.equal(reset('NX-129', 12, [combined]), '');
  });
});

describe('cited excerpt recovery', () => {
  const question = 'How do I reset NX–129?';
  const source = {
    ...passage('The NX-129 gateway.\nHold the reset button for 11 seconds\nto restore factory settings.', '', 30),
    filename: 'technical_manual.pdf',
  };
  const quote = 'Hold the reset button for 11 seconds to restore factory settings.';
  const recover = (value: string, p = source) => verifyAnswerExcerpts(
    JSON.stringify({ excerpts: [{ passage: 1, quote: value }] }), question, [p],
  );
  it('keeps a verbatim passage across PDF line wrapping with its exact page', () => {
    const answer = recover(quote);
    assert.match(answer?.content ?? '', /11 seconds.*\[1\]/);
    assert.deepEqual(answer?.sources.map((s) => [s.filename, s.page]), [['technical_manual.pdf', 30]]);
  });
  it('labels a verified excerpt that answers only part of the question', () => {
    const raw = JSON.stringify({ excerpts: [{ passage: 1, quote }], partial: true });
    const answer = verifyAnswerExcerpts(raw, question, [source]);
    assert.match(answer?.content ?? '', /does not specify the requested detail/);
    assert.equal(answer?.sources[0]?.page, 30);
    assert.equal(verifyAnswerExcerpts(JSON.stringify({ excerpts: [], partial: true }), question, [source]), null);
  });
  it('rejects invented text and identical procedures quoted from a different model', () => {
    assert.equal(recover(quote.replace('11', '12')), null);
    assert.equal(recover(quote, { ...source, text: source.text.replace('NX-129', 'NX-128') }), null);
  });
  it('requires an unambiguous excerpt when two similar models share a passage', () => {
    const mixed = { ...source, text: 'For NX-128, hold for 12 seconds. For NX-129, hold for 11 seconds.' };
    assert.equal(recover('For NX-128, hold for 12 seconds.', mixed), null);
    assert.equal(recover('hold for 12 seconds.', mixed), null);
    assert.match(recover('For NX-129, hold for 11 seconds.', mixed)?.content ?? '', /11 seconds/);
  });
  it('preserves identical excerpts from both explicitly compared files', () => {
    const quote = 'Annual leave is 18 days.';
    const first = { ...passage(quote), filename: 'employee_handbook_v1.pdf' };
    const other = { ...first, documentId: 'd2', filename: 'employee_handbook_v2.pdf' };
    const question = 'Compare annual leave in Employee Handbook V1 and Employee Handbook V2.';
    const raw = (numbers: number[]) => JSON.stringify({ excerpts: numbers.map((passage) => ({ passage, quote })) });
    assert.equal(verifyAnswerExcerpts(raw([1]), question, [first, other]), null);
    assert.deepEqual(verifyAnswerExcerpts(raw([1, 2]), question, [first, other])?.sources.map((s) => s.filename),
      ['employee_handbook_v1.pdf', 'employee_handbook_v2.pdf']);
  });
  it('labels future policy excerpts and keeps them out of current-policy answers', () => {
    const policy = passage('Effective January 1, 2027. Annual leave is 24 days.');
    const raw = JSON.stringify({ excerpts: [{ passage: 1, quote: 'Annual leave is 24 days.' }] });
    const today = new Date('2026-12-12T12:00:00Z');
    assert.match(verifyAnswerExcerpts(raw, 'What does V2 say?', [policy], today)?.content ?? '', /Effective January 1, 2027/);
    assert.equal(verifyAnswerExcerpts(raw, 'What is the current annual leave?', [policy], today), null);
  });
});

describe('required supporting documents', () => {
  const sickLeave = passage('Medical documentation is required after three consecutive working days of sick leave.', 'Sick leave', 2);
  const question = 'When do I need to provide a doctor’s certificate?';
  const check = (draft: string) => enforceGrounding(draft, [sickLeave], { question }).content;

  it('keeps the supported requirement and a separate note about the missing detail', () => {
    const draft = 'You need to provide medical documentation after three consecutive working days of sick leave [1]. The policy does not specify which forms are accepted.';
    assert.equal(check(draft), draft);
  });

  it('rejects a narrower requirement introduced by the draft', () => {
    assert.equal(check('You need to provide a doctor’s certificate after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('A doctor’s note is required after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('You must submit signed medical documentation after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('The policy requires a doctor’s certificate after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('Submit a doctor’s certificate after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('Doctor’s certificate: after three consecutive working days of sick leave [1].'), '');
    assert.equal(check('A doctor’s certificate must accompany the claim after three consecutive working days of sick leave [1].'), '');
  });
});

describe('grounding document comparisons', () => {
  it('requires evidence from both files for a claim about both versions', () => {
    const v1 = { ...passage('Employees get 10 days of sick leave.'), filename: 'employee_handbook_v1.pdf' };
    const v2 = { ...v1, documentId: 'd2', filename: 'employee_handbook_v2.pdf' };
    const question = 'Compare sick leave in Employee Handbook V1 and V2.';
    const compare = (draft: string) => enforceGrounding(draft, [v1, v2], { question }).content;
    assert.equal(compare('Employees get 10 days of sick leave in both versions [1].'), '');
    assert.match(compare('Employees get 10 days of sick leave in both versions [1][2].'), /10 days/);
    assert.match(compare('Under Employee Handbook V1, employees get 10 days of sick leave [1].'), /10 days/);
  });
});

describe('versions in effect', () => {
  const today = new Date('2026-12-11T12:00:00Z');
  const rev1 = passage('Employee Handbook Revision 1, effective January 1, 2026. Employees get 18 days of annual leave.');
  const rev2 = passage('Employee Handbook Revision 2, effective 1 January 2027. Employees get 24 days of annual leave.');
  const ask = (raw: string, p: RetrievedPassage[]) => enforceGrounding(raw, p, { today }).content;

  it('keeps "currently" for a version already in effect', () => {
    assert.match(ask('You currently get **18 days** of annual leave [1].', [rev1, rev2]), /18 days/);
  });
  it('rejects calling a version that takes effect later "current"', () => {
    assert.doesNotMatch(ask('You currently get **24 days** of annual leave [2].', [rev1, rev2]), /24 days/);
    assert.doesNotMatch(ask('Employees now get 24 days of annual leave [2].', [rev1, rev2]), /24 days/);
    assert.doesNotMatch(ask('The handbook in effect gives 24 days of annual leave [2].', [rev1, rev2]), /24 days/);
  });
  it('keeps a future version stated as future', () => {
    assert.match(ask('From 1 January 2027, employees get 24 days of annual leave [2].', [rev1, rev2]), /24 days/);
  });
  it('rejects a future version stated in the present tense without saying when it starts', () => {
    assert.doesNotMatch(ask('You get **24 days** of annual leave [2].', [rev1, rev2]), /24 days/);
    assert.match(ask('Under Revision 2, effective 1 January 2027, you will get 24 days of annual leave [2].', [rev1, rev2]), /24 days/);
  });
  it('accepts the present tense when the question asks about the updated version', () => {
    const notice = passage('Employee Handbook Revision 2, effective 1 January 2027. Confirmed employees must serve a notice period of 45 days.');
    const say = 'Confirmed employees must serve a notice period of **45 days** [1].';
    assert.match(enforceGrounding(say, [notice], { today, question: 'What is the notice period in the updated handbook?' }).content, /45 days/);
    assert.doesNotMatch(enforceGrounding(say, [notice], { today, question: 'What is the notice period?' }).content, /45 days/);
    assert.doesNotMatch(enforceGrounding('The notice period is currently 45 days [1].', [notice], { today, question: 'What is the notice period in the updated handbook?' }).content, /45 days/);
  });
  it('recognizes a future revision named with trailing punctuation', () => {
    const filename = 'employee_handbook_v2.pdf';
    const question = 'How many annual leaves are allowed according to Employee Handbook V2?';
    const sources = [{ ...rev2, filename }];
    const answer = (raw: string) => enforceGrounding(raw, sources, { today, question }).content;
    assert.deepEqual(classifyIntent(question, ['employee_handbook_v1.pdf', filename]).namedDocuments, [filename]);
    assert.deepEqual(classifyIntent('V2 Employee Handbook: paid time off allowance', ['employee_handbook_v1.pdf', filename]).namedDocuments, [filename]);
    assert.match(answer('Under Employee Handbook V2, you get 24 days of annual leave [1].'), /24 days/);
    assert.equal(answer('You currently get 24 days of annual leave [1].'), '');
  });
  it('a fact the current version also states keeps its citation to the current version only', () => {
    const r1 = passage('Revision 1, effective January 1, 2026. Disputed requests are reviewed by the People team within five working days.');
    const r2 = passage('Revision 2, effective January 1, 2027. Disputed requests are reviewed by the People team within five working days.');
    const out = ask('Disputed requests are reviewed by the People team within five working days [1][2].', [r1, r2]);
    assert.match(out, /People team/);
    assert.match(out, /\[1\]/);
    assert.doesNotMatch(out, /\[2\]/, 'the not-yet-effective version is not cited for a present-tense claim');
  });
  it('still rejects a future figure that only the future version backs, even when both are cited', () => {
    assert.doesNotMatch(ask('You get **24 days** of annual leave [1][2].', [rev1, rev2]), /24 days/);
  });
  it('a verifier vouching for the sentence through the future version does not make it current', () => {
    const r1 = passage('Revision 1, effective January 1, 2026. Disputed requests are reviewed by the People team.');
    const r2 = passage('Revision 2, effective January 1, 2027. Disputed requests are reviewed by the Director.');
    const say = 'Disputed requests are reviewed by the Director [1][2].';
    const out = enforceGrounding(say, [r1, r2], { today, entailed: new Set([say.replace(/\[\d\]/g, '').trim()]) }).content;
    assert.doesNotMatch(out, /Director/);
  });
  it('a sentence addressed to the reader ("you", "your") is still fully supported by the current version', () => {
    // Real case: the answer to "What must be submitted to the manager?" cited both handbooks.
    const n1 = passage('Revision 1. Effective January 1, 2026. Notice period is 60 days. Written notice must be submitted to the manager.');
    const n2 = passage('Revision 2. Effective January 1, 2027. Notice period is 45 days. Written notice must be submitted to the manager.');
    assert.match(ask('You must submit written notice to your manager [1][2].', [n1, n2]), /written notice/);
    assert.doesNotMatch(ask('You must submit written notice to your director [1][2].', [n1, n2]), /director/);
  });
  it('a paraphrase of a fact both versions share is kept when the verifier confirms it against the current version', () => {
    const m1 = passage('Revision 1. Effective January 1, 2026. The limit is 1800 INR per day. Itemized receipts are required for reimbursement.', '04 / Travel meals');
    const m2 = passage('Revision 2. Effective January 1, 2027. The limit is 1800 INR per day. Itemized receipts are required for reimbursement.', '04 / Travel meals');
    const say = 'For travel meals reimbursement, you need to provide itemized receipts [1][2].';
    const plain = say.replace(/\[\d\]/g, '').trim();
    // The verifier must judge it against the current version only (passage 1 here).
    const claims = currentVersionClaims(say, [m1, m2], '', today);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]!.sentence, plain);
    // Judged against the current version's sentence(s) most related to the claim, one at a time:
    // unrelated sentences make the small verifier report false contradictions.
    assert.deepEqual(claims[0]!.passages, ['Travel meals: Itemized receipts are required for reimbursement.']);
    const keep = enforceGrounding(say, [m1, m2], { today, entailedCurrent: new Set([plain]) }).content;
    assert.match(keep, /itemized receipts/);
    assert.doesNotMatch(keep, /\[2\]/);
    // Not confirmed (verifier off or unsure): words outside the current text fail closed.
    assert.doesNotMatch(ask(say, [m1, m2]), /itemized receipts/);
    // Contradicted by the current version: rejected even if entailed elsewhere.
    const both = { today, entailedCurrent: new Set([plain]), contradictedCurrent: new Set([plain]) };
    assert.doesNotMatch(enforceGrounding(say, [m1, m2], both).content, /itemized receipts/);
  });
  it('"will" without a date does not mark a 2027-only fact as future', () => {
    const d1 = passage('Revision 1, effective January 1, 2026. Requests are reviewed by the People team.');
    const d2 = passage('Revision 2, effective January 1, 2027. Requests are reviewed by the Director.');
    assert.doesNotMatch(ask('Requests will be reviewed by the Director [1][2].', [d1, d2]), /Director/);
    assert.doesNotMatch(ask('Annual leave rises to 24 days [1][2].', [rev1, rev2]), /24 days/);
    assert.match(ask('From 1 January 2027, requests will be reviewed by the Director [2].', [d1, d2]), /Director/);
  });
  it('"new" or "next" in the question only means the newer version when it names the version', () => {
    const say = 'Employees get 24 days of annual leave [1][2].';
    assert.doesNotMatch(enforceGrounding(say, [rev1, rev2], { today, question: 'How many leave days do new employees get?' }).content, /24 days/);
    assert.doesNotMatch(enforceGrounding(say, [rev1, rev2], { today, question: 'What is the next step after a dispute?' }).content, /24 days/);
    assert.match(enforceGrounding('Employees get 24 days of annual leave [2].', [rev1, rev2], { today, question: 'How much annual leave in the new handbook?' }).content, /24 days/);
  });
  it('a year only marks the future inside a start phrase', () => {
    const c1 = passage('Revision 1, effective January 1, 2026. Unused days carried over: up to 3 days. Holidays are approved by the manager.');
    const c2 = passage('Revision 2, effective January 1, 2027. Unused days carried over: up to 5 days. Holidays are approved by the Director.');
    assert.doesNotMatch(ask('Unused days can be carried into 2027, up to 5 days [2].', [c1, c2]), /5 days/);
    assert.doesNotMatch(ask('Requests for 2027 holidays are approved by the Director [2].', [c1, c2]), /Director/);
    assert.match(ask('Starting January 2027, holidays are approved by the Director [2].', [c1, c2]), /Director/);
  });
  it('"new hire policy" is not a question about the newer version', () => {
    for (const question of ['What is the new hire policy?', 'What does the new employee guide say about leave?', 'new joiner handbook leave']) {
      assert.doesNotMatch(enforceGrounding('You get 24 days of annual leave [2].', [rev1, rev2], { today, question }).content, /24 days/, question);
    }
  });
  it('a list item with two sentences is judged by the current-version verdicts sentence by sentence', () => {
    const r1 = passage('Revision 1, effective January 1, 2026. The manager notifies the employee. Requests take five days.');
    const r2 = passage('Revision 2, effective January 1, 2027. The manager notifies the employee. Requests take five days.');
    const raw = '- The employee notifies the manager [1][2]. Requests take five days [1][2].';
    const claims = currentVersionClaims(raw, [r1, r2], '', today).map((c) => c.sentence);
    // The first sentence on its own is sent to the verifier, keyed as the guard will look it up.
    const first = claims.find((c) => c.startsWith('The employee notifies the manager') && !c.includes('Requests'));
    assert.ok(first, JSON.stringify(claims));
    const out = enforceGrounding(raw, [r1, r2], { today, contradictedCurrent: new Set([first!]) }).content;
    assert.doesNotMatch(out, /employee notifies the manager/);
  });
  it('a narrowed sentence with a computed figure still never admits a future-only word', () => {
    const t1 = passage('Revision 1, effective January 1, 2026. Allowances: meals 10, travel 20. Approved by the manager.');
    const t2 = passage('Revision 2, effective January 1, 2027. Allowances: meals 10, travel 20. Approved by the Director.');
    const out = enforceGrounding('Allowances:\n- Meals: 10 [1]\n- Travel: 20 [1]\n\nThe total of 30 is approved by the Director [1][2].', [t1, t2], { today, question: 'What is the total allowance?' }).content;
    assert.doesNotMatch(out, /Director/);
  });
  it('the verifier confirming a narrowed sentence never admits a word only the future version has', () => {
    const p1 = passage('Revision 1, effective January 1, 2026. Disputes are reviewed by the People team. Decisions are issued within five working days.');
    const p2 = passage('Revision 2, effective January 1, 2027. Disputes are reviewed by the Director within five working days.');
    const say = 'Disputes are reviewed by the Director within five working days [1][2].';
    const plain = say.replace(/\[\d\]/g, '').trim();
    assert.doesNotMatch(enforceGrounding(say, [p1, p2], { today, entailedCurrent: new Set([plain]) }).content, /Director/);
  });
  it('an ordinary "after" or an older year does not mark a sentence as future', () => {
    assert.doesNotMatch(ask('Annual leave is 24 days after probation [1][2].', [rev1, rev2]), /24 days/);
    assert.doesNotMatch(ask('Under the 2026 rules annual leave is 24 days [1][2].', [rev1, rev2]), /24 days/);
    assert.match(ask('From 2027 annual leave is 24 days [2].', [rev1, rev2]), /24 days/);
  });
  it('a total never counts a list item only the future version backs', () => {
    const a1 = passage('Revision 1, effective January 1, 2026. Allowances: meals, travel.');
    const a2 = passage('Revision 2, effective January 1, 2027. Allowances: meals, travel, phone.');
    const out = enforceGrounding('Allowances:\n- Meals [1]\n- Travel [1]\n- Phone [2]\n\nThat is 3 allowances [1][2].', [a1, a2], { today, question: 'How many allowances are there?' }).content;
    assert.doesNotMatch(out, /3 allowances/);
  });
  it('reads "with effect from" and "comes into force"', () => {
    const wef = passage('This policy applies with effect from 1 March 2027. Employees get 30 days of annual leave.');
    assert.doesNotMatch(ask('Employees get 30 days of annual leave [1].', [wef]), /30 days/);
  });
  it('reads ISO effective dates', () => {
    const iso = passage('Revision 3, effective from 2027-06-01. Employees get 30 days of annual leave.');
    assert.doesNotMatch(ask('Employees currently get 30 days of annual leave [1].', [iso]), /30 days/);
  });
});

describe('follow-up suggestions', () => {
  const docs = [
    passage('Employees get 18 days of annual leave. Unused leave may be carried forward to the next year. Leave encashment is allowed on resignation.'),
    passage(
      'Notice period: confirmed employees serve 45 days. Contractors are governed by their individual agreements. ' +
        'Exceptions require a written request describing the business reason. Disputed requests are reviewed by the People team within five working days.',
      '07 / Notice period',
    ),
  ];
  const q = 'How many annual leaves do I get?';
  const run = (lines: string[], question = q) => extractFollowUps(['You get 18 days [1].', '', 'Follow-up questions:', ...lines].join('\n'), docs, question);

  it('splits suggestions off the answer and keeps those an exact passage sentence answers', () => {
    const r = run([
      '- Can I carry forward unused leave? [1] "Unused leave may be carried forward to the next year."',
      '- Who reviews disputed notice period requests? [2] "Disputed requests are reviewed by the People team within five working days."',
    ]);
    assert.equal(r.answer.trim(), 'You get 18 days [1].');
    assert.deepEqual(r.followUps, ['Can I carry forward unused leave?', 'Who reviews disputed notice period requests?']);
  });

  it('suggests a practical next step for sick leave and skips unsolicited policy ownership', () => {
    const leave = passage(
      'Employees get 10 days of sick leave. A medical certificate is required for sick leave. The policy owner for sick leave is the People team.',
      'Sick Leave',
    );
    const raw = [
      'You get 10 days of sick leave [1].',
      '',
      'Follow-up questions:',
      '- What is the policy owner for sick leave? [1] "The policy owner for sick leave is the People team."',
      '- Who owns the sick leave policy? [1] "The policy owner for sick leave is the People team."',
      '- Is a medical certificate required for sick leave? [1] "A medical certificate is required for sick leave."',
    ].join('\n');
    assert.deepEqual(extractFollowUps(raw, [leave], 'sick leaves', new Set([1])).followUps, [
      'Is a medical certificate required for sick leave?',
    ]);
    assert.deepEqual(extractFollowUps(raw, [leave], 'Who owns the leave policies?', new Set([1])).followUps, [
      'What is the policy owner for sick leave?',
      'Who owns the sick leave policy?',
      'Is a medical certificate required for sick leave?',
    ]);
  });
  it('rejects a question stitched from words of different sentences (the sentence must answer it)', () => {
    // Real cases: "written" is in the exceptions sentence, "notice" only in the section; contractors have no notice rule.
    const r = run([
      '- How do I submit a written notice? [2] "Exceptions require a written request describing the business reason."',
      '- What is the policy for contractors regarding notice periods? [2] "Contractors are governed by their individual agreements."',
    ]);
    assert.deepEqual(r.followUps, []);
  });
  it('rejects evidence that is not in the passage, or a passage that does not exist', () => {
    const r = run([
      '- Can I carry forward unused leave? [1] "Unused leave may be carried forward for two years."',
      '- Can I carry forward unused leave? [7] "Unused leave may be carried forward to the next year."',
      '- Can I carry forward unused leave?',
    ]);
    assert.deepEqual(r.followUps, []);
  });
  it('only accepts evidence from the passages the answer cites', () => {
    const raw = 'You get 18 days [1].\nFollow-up questions:\n- Who reviews disputed notice period requests? [2] "Disputed requests are reviewed by the People team within five working days."';
    assert.deepEqual(extractFollowUps(raw, docs, q, new Set([1])).followUps, []);
    assert.deepEqual(extractFollowUps(raw, docs, q, new Set([1, 2])).followUps, ['Who reviews disputed notice period requests?']);
  });
  it('evidence must lie inside one sentence, not span two', () => {
    const r = run(['- When is a written request notice period? [2] "written request describing the business reason Disputed requests are"']);
    assert.deepEqual(r.followUps, []);
  });
  it('accepts a bold question as the model often writes it', () => {
    const r = run(['- **Who reviews disputed notice period requests?** [2] "Disputed requests are reviewed by the People team within five working days."']);
    assert.deepEqual(r.followUps, ['Who reviews disputed notice period requests?']);
  });
  it('a suggestion must name the topic of its section, so it still makes sense when clicked', () => {
    const r = run([
      '- Who is the policy owner? [2] "Notice period: confirmed employees serve 45 days."',
      '- How long is the notice period for confirmed employees? [2] "Notice period: confirmed employees serve 45 days."',
    ]);
    assert.deepEqual(r.followUps, ['How long is the notice period for confirmed employees?']);
  });
  it('drops suggestions that carry a figure or markup', () => {
    const r = run([
      '- Can I carry forward 30 days of leave? [1] "Unused leave may be carried forward to the next year."',
      '- Can I [carry forward](http://x) leave? [1] "Unused leave may be carried forward to the next year."',
    ]);
    assert.deepEqual(r.followUps, []);
  });
  it('rejects questions that assert a premise', () => {
    const r = run([
      '- Why is leave encashment allowed on resignation? [1] "Leave encashment is allowed on resignation."',
      '- Since unused leave is carried forward, is encashment allowed? [1] "Leave encashment is allowed on resignation."',
    ]);
    assert.deepEqual(r.followUps, []);
  });
  it('never repeats the question, and keeps at most three', () => {
    const ev = '[1] "Unused leave may be carried forward to the next year."';
    const r = run([
      `- How many annual leaves do I get? [1] "Employees get 18 days of annual leave."`,
      `- Can I carry forward unused leave? ${ev}`,
      '- Is leave encashment allowed on resignation? [1] "Leave encashment is allowed on resignation."',
      '- Who reviews disputed notice period requests? [2] "Disputed requests are reviewed by the People team within five working days."',
      `- Can unused leave be carried forward? ${ev}`,
    ]);
    assert.equal(r.followUps.length, 3);
    assert.ok(!r.followUps.includes(q));
  });
  it('ignores a heading that is not followed only by a list of questions', () => {
    const raw = 'You get 18 days [1].\nFollow-up questions:\nUnused leave may be carried forward [1].';
    const r = extractFollowUps(raw, docs, q);
    assert.equal(r.answer, raw);
    assert.deepEqual(r.followUps, []);
  });
  it('leaves an answer without suggestions untouched', () => {
    const r = extractFollowUps('You get 18 days [1].', docs, q);
    assert.equal(r.answer, 'You get 18 days [1].');
    assert.deepEqual(r.followUps, []);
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
