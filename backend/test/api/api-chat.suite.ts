import assert from 'node:assert/strict';
import fs from 'node:fs';
import { before, describe, it } from 'node:test';
import { assetsAndPoliciesPdf, procurementRegisterPdf } from '../fixtures/long-table.js';
import { createApiSuite, sleep, uploadSampleDocuments } from '../helpers.js';

describe('chat API (end to end)', () => {
  const { createClient, getLog } = createApiSuite();
  const alice = createClient();
  const bob = createClient();
  let docIds: Record<string, string>;

  before(async () => {
    await alice.signup('alice');
    await bob.signup('bob');
    docIds = await uploadSampleDocuments(alice);
  });

  it('rejects unauthenticated and invalid requests', async () => {
    assert.equal((await createClient().json('POST', '/api/chat', { question: 'hi' })).status, 401);
    assert.equal((await alice.ask('   ')).status, 400);
    assert.equal((await alice.ask('x'.repeat(2001))).status, 400);
    assert.equal((await alice.json('POST', '/api/chat', { question: 42 })).status, 400);
  });

  it('answers from the right document with a citation', async () => {
    const r = await alice.ask('What is the Q1 budget for Datadog?');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.message.sources[0].filename, 'sample-table.pdf');
    assert.match(r.body.message.sources[0].excerpt, /Datadog/);
    assert.match(r.body.message.content, /\[\d+\]/);
  });

  it('answers from continued PDF table rows and cites their exact pages', async () => {
    const reader = createClient();
    await reader.signup('table-citations');
    const filename = 'procurement-register.pdf';
    const { status, body } = await reader.upload(filename, fs.readFileSync(procurementRegisterPdf));
    assert.equal(status, 201);
    const [doc] = await reader.waitReady();
    assert.equal(doc?.pages, 13);

    const cases = [
      ['What is the yearly budget for Cedarpoint Transit?', '$72,600', 'Supplier | Service Description | Yearly Budget | Status', 2],
      ['What is the yearly budget for Sunbird Systems?', '$81,375', 'Supplier | Service Description | Yearly Budget | Status', 6],
      ['What is the yearly budget for Osprey Network?', '$93,750', 'Supplier | Service Description | Yearly Budget | Status', 12],
      ['What is the room number for the Heron Router?', '5721', 'Asset | Location | Room Number | Category', 13],
    ] as const;
    for (const [question, value, header, page] of cases) {
      const r = await reader.ask(question, [body.document.id]);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const { message } = r.body;
      assert.ok(message.content.includes(value), `${question}: ${message.content}`);
      assert.equal(message.sources.length, 1);
      const [source] = message.sources;
      assert.equal(source.filename, filename);
      assert.equal(source.page, page);
      assert.equal(source.pageEnd, page);
      assert.equal(source.excerpt.split('\n').filter((line: string) => line === header).length, 1);
      if (page === 12) assert.ok(source.excerpt.includes('Osprey Network |  | $93,750 | Active'));
    }
  });

  it('cites the new table with its own headers when a same-layout PDF page starts a different table', async () => {
    const reader = createClient();
    await reader.signup('separate-tables');
    const upload = await reader.upload('assets-and-policies.pdf', fs.readFileSync(assetsAndPoliciesPdf));
    assert.equal(upload.status, 201);
    await reader.waitReady();

    const result = await reader.ask('Where is the Heron Router located?', [upload.body.document.id]);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.match(result.body.message.content, /North office/);
    const [source] = result.body.message.sources;
    assert.equal(source.page, 2);
    assert.equal(source.pageEnd, 2);
    assert.equal(source.excerpt.split('\n')[0], 'Asset | Location | Category');
  });

  it('does not cite documents for questions they do not answer', async () => {
    for (const q of ['What is React?', 'What is the capital of France?', "What is the CEO's salary?"]) {
      const r = await alice.ask(q);
      assert.equal(r.status, 200);
      assert.equal(r.body.message.sources.length, 0, q);
    }
  });

  it('responds to small talk without looking up evidence or requiring an upload', async () => {
    const user = createClient();
    await user.signup('small-talk');
    const greeting = await user.ask('how are you?');
    assert.equal(greeting.status, 200);
    assert.match(greeting.body.message.content, /ready to help/);
    assert.deepEqual(greeting.body.message.sources, []);
  });

  it('keeps answer revisions on the conversation topic and cites the same evidence', async () => {
    const user = createClient();
    await user.signup('contextual-chat');
    await user.upload('leave.txt', Buffer.from('Annual leave allowance is 18 days.\n'));
    const other = await user.upload('travel.txt', Buffer.from('Travel meals are limited to 1800 INR per day.\n'));
    await user.waitReady();
    const initial = await user.ask('How much annual leave is available?');
    assert.match(initial.body.message.content, /18 days/);
    const greeting = await user.ask('how are you?');
    assert.match(greeting.body.message.content, /ready to help/);
    for (const question of ['explain in simple and easy way', 'summarize them']) {
      const followUp = await user.ask(question);
      assert.match(followUp.body.message.content, /18 days/);
      assert.doesNotMatch(followUp.body.message.content, /travel meals|1800/i);
      assert.deepEqual(followUp.body.message.sources, initial.body.message.sources);
    }
    const scoped = await user.ask('Summarize the travel.txt', [other.body.document.id]);
    assert.match(scoped.body.message.content, /1800 INR/);
    assert.equal(scoped.body.message.sources[0].filename, 'travel.txt');
  });

  it('streams draft text, then the final message, then follow-up suggestions without delaying it', async () => {
    const r = await alice.askStream('How much is the home office stipend for new employees?');
    assert.equal(r.status, 200);
    const kinds = r.events.map((e) => e.event);
    assert.ok(kinds.filter((k) => k === 'delta').length > 1, 'expected several deltas');
    assert.deepEqual(kinds.slice(-2), ['final', 'followups'], 'suggestions come after the answer');
    const message = r.events.find((e) => e.event === 'final')!.data.message;
    assert.equal(message.sources[0].filename, 'sample-policy.pdf');
    assert.deepEqual(Object.keys(message).sort(), ['content', 'createdAt', 'id', 'role', 'sources']);
    const late = r.events.at(-1)!.data;
    assert.equal(late.messageId, message.id);
    assert.ok(late.followUps.length > 0 && late.followUps.every((q: string) => q.endsWith('?')));
    const { body: history } = await alice.json('GET', '/api/chat/history');
    assert.deepEqual(history.messages.find((m: { id: string }) => m.id === message.id)?.followUps, late.followUps);
    assert.equal(r.events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('').trim().length > 0, true);
  });

  it('returns JSON errors before the stream starts', async () => {
    const r = await alice.askStream('');
    assert.equal(r.status, 400);
    assert.equal(r.events.length, 0);
  });

  it('cancelling a stream saves nothing and frees the user for the next question', async () => {
    const before = (await alice.json('GET', '/api/chat/history')).body.messages.length;
    const controller = new AbortController();
    await alice
      .askStream('How many days of paid vacation do full-time employees get?', controller.signal, (e) => {
        if (e === 'delta') controller.abort();
      })
      .catch(() => {});
    await sleep(300);
    const afterCount = (await alice.json('GET', '/api/chat/history')).body.messages.length;
    assert.equal(afterCount, before, 'a cancelled answer must not be saved');
    assert.equal((await alice.ask('What VPN must be used on public Wi-Fi?')).status, 200);
  });

  it('allows one question at a time per user', async () => {
    const [a, b] = await Promise.all([alice.ask('What VPN must be used on public Wi-Fi?'), alice.ask('What VPN must be used on public Wi-Fi?')]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('scopes answers to selected documents', async () => {
    const r = await alice.ask('What is the Q1 budget for Datadog?', [docIds['sample-policy.pdf']!]);
    assert.equal(r.status, 200);
    for (const s of r.body.message.sources) assert.equal(s.filename, 'sample-policy.pdf');
  });

  it('rejects a streamed question if any selected document is no longer available', async () => {
    const history = await alice.json('GET', '/api/chat/history');
    const scope = [docIds['sample-policy.pdf']!, 'unavailable-document'];
    const result = await alice.askStream('What is the Q1 budget for Datadog?', undefined, undefined, scope);
    assert.deepEqual(result.events.map(({ event }) => event), ['error']);
    assert.equal(result.events[0]!.data.code, 'bad_selection');
    const after = await alice.json('GET', '/api/chat/history');
    assert.deepEqual(after.body.messages, history.body.messages);
  });

  it('removes an answer from history when its document is deleted', async () => {
    const doc = Buffer.from(
      'Leave Handbook\nEmployees get 18 days of annual leave each year.\nCan unused annual leave be carried forward?\n' +
        'Unused annual leave can be carried forward to the next year.\nWhat is the vesting schedule for stock options?\n',
    );
    const up = await alice.upload('leave-handbook.txt', doc);
    assert.equal(up.status, 201);
    await alice.waitReady();
    const r = await alice.ask('How many days of annual leave do employees get each year?');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.message.content, /18 days/);
    const hist = await alice.json('GET', '/api/chat/history');
    assert.ok(hist.body.messages.some((m: { id: string }) => m.id === r.body.message.id));

    assert.equal((await alice.json('DELETE', `/api/documents/${up.body.document.id}`)).status, 200);
    const after = await alice.json('GET', '/api/chat/history');
    assert.ok(!after.body.messages.some((m: { id: string }) => m.id === r.body.message.id), 'deleting the document removes the answer and its suggestions');
  });

  it('an answer still being written when history is cleared is not saved', async () => {
    let clearing: Promise<unknown> | null = null;
    const r = await alice.askStream('How much is the home office stipend for new employees?', undefined, (e) => {
      if (e === 'delta' && !clearing) clearing = alice.json('DELETE', '/api/chat/history');
    });
    await clearing;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    assert.equal((await alice.json('GET', '/api/chat/history')).body.messages.length, 0);
  });

  it('does not save an answer generated with chat history that was deleted mid-turn', async () => {
    const up = await alice.upload('retired-contact.txt', Buffer.from('Contacts\nThe escalation contact is Indigo Swift.\n'));
    await alice.waitReady();
    const previous = await alice.ask('Who is the escalation contact?', [up.body.document.id]);
    assert.match(previous.body.message.content, /Indigo Swift/);

    let deletion: Promise<unknown> | null = null;
    const r = await alice.askStream('How much is the home office stipend for new employees?', undefined, (event) => {
      if (event === 'delta' && !deletion) deletion = alice.json('DELETE', `/api/documents/${up.body.document.id}`);
    });
    await deletion;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    assert.match(r.events.at(-1)!.data.error, /history changed|deleted or replaced/);
  });

  it('answers greetings directly and library questions from the document list', async () => {
    const hi = await alice.ask('hello');
    assert.equal(hi.status, 200);
    assert.equal(hi.body.message.sources.length, 0);
    const lib = await alice.ask('What documents do I have?');
    assert.match(lib.body.message.content, /sample-policy\.pdf \(\d+ pages?\): ready/);
    assert.match(lib.body.message.content, /sample-notes\.txt \(\d+ pages?\): ready/);
    assert.match(getLog(), /tools=list_documents/);
    // Bob's library is his own.
    assert.doesNotMatch((await bob.ask('list my files')).body.message.content, /sample-policy/);
  });

  it('summarises a named document using only its own passages', async () => {
    const r = await alice.ask('Summarize the notes');
    assert.equal(r.status, 200);
    for (const s of r.body.message.sources) assert.equal(s.filename, 'sample-notes.txt');
    assert.match(getLog(), /tools=read_document/);
  });
});
