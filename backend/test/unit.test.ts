/**
 * Unit tests for the pure parts of the RAG pipeline. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { enforceGrounding, extractFollowUps, splitSentences } from '../src/chat/answer.js';
import { buildSearchQueries, toFtsQuery, trimOverlap, type RetrievedPassage } from '../src/chat/retrieve.js';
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

// ---------------------------------------------------------------------------------------------
// Added with intent routing, layout-aware chunking, enrichment, quota handling and the verifier.
// ---------------------------------------------------------------------------------------------
import { classifyIntent } from '../src/chat/intent.js';
import { citedClaims } from '../src/chat/answer.js';
import { cleanQuestions, extractJson } from '../src/ingest/enrich.js';
import { rateLimitWaitMs } from '../src/ingest/embed.js';
import { quotaWaitMs } from '../src/ingest/worker.js';
import { AiServiceError } from '../src/llm.js';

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

describe('enrichment output handling', () => {
  it('reads JSON wrapped in code fences or prose', () => {
    assert.deepEqual(extractJson('Here you go:\n```json\n{"chunks": []}\n```'), { chunks: [] });
    assert.throws(() => extractJson('no json here'));
  });

  it('keeps only real, distinct questions, at most four', () => {
    const qs = cleanQuestions(['What is X?', 'what is x?', 'not a question', 'Hi?', ...['A?', 'B?', 'C?', 'D?', 'E?'].map((l) => `What about ${l}`)]);
    assert.deepEqual(qs, ['What is X?', 'What about A?', 'What about B?', 'What about C?']);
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
    assert.equal(quotaWaitMs(new AiServiceError('quota', 'used up')), 60 * 60_000);
    assert.equal(quotaWaitMs(apiError('quota exceeded PerDay "retryDelay":"120s"')), 120_000);
    assert.equal(quotaWaitMs(new AiServiceError('busy', 'overloaded')), null);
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
  ];
  const q = 'How many annual leaves do I get?';

  it('splits suggestions off the answer and keeps grounded ones', () => {
    const r = extractFollowUps('You get 18 days [1].\n\nFollow-up questions:\n- Can I carry forward unused leave?\n- Is leave encashment allowed?', docs, q);
    assert.equal(r.answer.trim(), 'You get 18 days [1].');
    assert.deepEqual(r.followUps, ['Can I carry forward unused leave?', 'Is leave encashment allowed?']);
  });
  it('drops suggestions about things the documents never mention', () => {
    const r = extractFollowUps('You get 18 days [1].\nFollow-up questions:\n- What is the stock option vesting schedule?', docs, q);
    assert.deepEqual(r.followUps, []);
  });
  it('drops suggestions that carry a figure, a citation or markup', () => {
    const r = extractFollowUps(
      'You get 18 days [1].\n**You could also ask:**\n- Can I carry forward 30 days of leave?\n- Is leave encashment allowed [1]?\n- Can I [carry forward](http://x) leave?\n- Unused leave carried forward',
      docs,
      q,
    );
    assert.deepEqual(r.followUps, []);
  });
  it('never repeats the question, and keeps at most three', () => {
    const r = extractFollowUps(
      'A [1].\nFollow-up questions:\n- How many annual leaves do I get?\n- Can I carry forward unused leave?\n- Is leave encashment allowed?\n- When is leave encashment allowed?\n- Can unused annual leave be carried forward?',
      docs,
      q,
    );
    assert.equal(r.followUps.length, 3);
    assert.ok(!r.followUps.includes(q));
  });
  it('rejects questions that assert a premise', () => {
    const r = extractFollowUps('A [1].\nFollow-up questions:\n- Why is leave encashment allowed on resignation?\n- Since unused leave is carried forward, is encashment allowed?', docs, q);
    assert.deepEqual(r.followUps, []);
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
