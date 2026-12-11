/**
 * Unit tests for the pure parts of the RAG pipeline. No server, no network, no API keys.
 * Run: npm test (from the repo root) or npm run test -w backend.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { enforceGrounding, splitSentences } from '../src/chat/answer.js';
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
  ];

  it('keeps a count that matches the listed items and drops one that does not', () => {
    const ok = enforceGrounding('- Moresand Technologies [1]\n- MAQ Software [2]\n\nThat is 2 companies [1][2].', resume);
    assert.match(ok.content, /2 companies/);
    const bad = enforceGrounding('- Moresand Technologies [1]\n- MAQ Software [2]\n\nThat is 7 companies [1][2].', resume);
    assert.doesNotMatch(bad.content, /7 companies/);
  });

  it('accepts a count of items named in the same sentence', () => {
    const r = enforceGrounding('He worked at 2 companies: Moresand Technologies and MAQ Software [1][2].', resume);
    assert.match(r.content, /2 companies/);
  });

  it('accepts sums and year differences of cited figures', () => {
    const p = [passage('Hardware: $1,200. Software: $300. Joined in 2020, left in 2024.')];
    assert.match(enforceGrounding('The total is $1,500 [1].', p).content, /1,500/);
    assert.match(enforceGrounding('That is 4 years [1].', p).content, /4 years/);
    assert.doesNotMatch(enforceGrounding('The total is $9,999 [1].', p).content, /9,999/);
  });

  it('lets list items inherit the citation their list closes with', () => {
    const r = enforceGrounding('Employers:\n- Moresand Technologies\n- MAQ Software [1][2]', resume);
    assert.match(r.content, /Moresand Technologies/);
    assert.match(r.content, /MAQ Software/);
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
