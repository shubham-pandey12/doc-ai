import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { createApiSuite, samplesDir, sleep, uploadSampleDocuments } from '../helpers.js';

describe('documents API (end to end)', () => {
  const { createClient, dataDir, getLog } = createApiSuite();
  const alice = createClient();
  const bob = createClient();
  let docIds: Record<string, string>;

  before(async () => {
    await alice.signup('alice');
    await bob.signup('bob');
    docIds = await uploadSampleDocuments(alice);
  });

  it('keeps documents private to their owner', async () => {
    assert.equal((await bob.json('GET', '/api/documents')).body.documents.length, 0);
    const leak = await bob.ask('What is the Q1 budget for Datadog?');
    assert.match(leak.body.message.content, /Upload a document/);
    assert.equal(leak.body.message.sources.length, 0);
    assert.equal((await bob.ask('What is the Q1 budget for Datadog?', [docIds['sample-table.pdf']!])).status, 400);
    assert.equal((await bob.json('DELETE', `/api/documents/${docIds['sample-table.pdf']}`)).status, 404);
    assert.equal((await bob.json('POST', `/api/documents/${docIds['sample-table.pdf']}/retry`)).status, 404);
  });


  it('a re-uploaded file replaces the old version', async () => {
    const v1 = Buffer.from('Pricing Sheet\nThe Enterprise plan costs $4,800 per year.\n');
    const v2 = Buffer.from('Pricing Sheet\nThe Enterprise plan costs $6,250 per year.\n');
    assert.equal((await alice.upload('pricing.txt', v1)).status, 201);
    await alice.waitReady();
    const same = await alice.upload('pricing.txt', v1);
    assert.equal(same.body.unchanged, true, 'identical bytes are a no-op');
    const replaced = await alice.upload('pricing.txt', v2);
    assert.equal(replaced.body.replaced, true);
    const docs = await alice.waitReady();
    assert.equal(docs.filter((d) => d.filename === 'pricing.txt').length, 1);

    const r = await alice.ask('How much does the Enterprise plan cost per year?');
    const excerpts = r.body.message.sources.map((s: { excerpt: string }) => s.excerpt).join(' ');
    assert.match(excerpts, /6,250/);
    assert.doesNotMatch(excerpts + r.body.message.content, /4,800/);
  });

  it('re-uploading the live file discards a different version staged meanwhile', async () => {
    const good = fs.readFileSync(path.join(samplesDir, 'sample-policy.pdf'));
    assert.equal((await alice.upload('keep.pdf', good)).status, 201);
    const live = (await alice.waitReady()).find((d) => d.filename === 'keep.pdf') !;
    const staged = await alice.upload('keep.pdf', Buffer.from('%PDF-1.7\nnot really a pdf\n'));
    assert.equal(staged.body.staged, true);
    const again = await alice.upload('keep.pdf', good);
    assert.equal(again.status, 200);
    assert.equal(again.body.unchanged, true);
    const docs = (await alice.json('GET', '/api/documents')).body.documents.filter((d: { filename: string }) => d.filename === 'keep.pdf');
    assert.deepEqual(docs.map((d: { id: string }) => d.id), [live.id], 'only the live version is left');
    assert.equal((await alice.json('DELETE', `/api/documents/${live.id}`)).status, 200);
  });

  it('a deleted document can no longer be retrieved', async () => {
    assert.equal((await alice.json('DELETE', `/api/documents/${docIds['sample-table.pdf']}`)).status, 200);
    const r = await alice.ask('What is the Q1 budget for Datadog?');
    const files = r.body.message.sources.map((s: { filename: string }) => s.filename);
    assert.ok(!files.includes('sample-table.pdf'));
    // Answers that used the deleted document are gone from history, not just stripped of excerpts.
    const history = (await alice.json('GET', '/api/chat/history')).body.messages;
    for (const m of history) {
      for (const s of m.sources) assert.notEqual(s.documentId, docIds['sample-table.pdf']);
      assert.doesNotMatch(m.content, /Datadog Monitoring/);
    }
  });

  it('deletes saved answers and library overviews across all versions of a document', async () => {
    const owner = createClient();
    await owner.signup('version-deletion');
    const filename = 'Versioned Contacts.txt';
    const question = 'Who is the escalation contact?';
    const storedFiles = (dir: string) => fs.readdirSync(dir, { recursive: true }).filter((p) => p.endsWith('.txt'));
    const uploads = path.join(dataDir(), 'uploads');
    const before = storedFiles(uploads);
    for (const marker of ['Hawthorn Wrenbridge', 'Nightjar Foxgrove', 'Goldcrest Mirewood']) {
      const upload = await owner.upload(filename, Buffer.from(`Contacts\nThe escalation contact is ${marker}.\n`));
      assert.equal(upload.status, 201);
      await owner.waitReady();
      const r = await owner.ask(question, [upload.body.document.id]);
      assert.equal(r.status, 200);
      assert.ok(r.body.message.content.includes(marker));
    }
    assert.equal((await bob.upload(filename, Buffer.from('Contacts\nThe escalation contact is Bob.\n'))).status, 201);
    await bob.waitReady();
    const overview = await owner.ask('What documents do I have?');
    assert.match(overview.body.message.content, /Versioned Contacts\.txt/);
    const keep = await owner.ask('hello');
    const historyBefore = (await owner.json('GET', '/api/chat/history')).body.messages;
    assert.equal(historyBefore.filter((m: { sources: { outdated?: boolean }[] }) => m.sources.some((s) => s.outdated)).length, 2);
    const docs = (await owner.json('GET', '/api/documents')).body.documents;
    const [live] = docs;
    const discard = await owner.json('DELETE', `/api/documents/${live.id}?staged=true`);
    assert.equal(discard.status, 409, 'a stale discard cannot delete the active document');
    const filesBeforeDelete = storedFiles(uploads);

    const deleted = await owner.json('DELETE', `/api/documents/${live.id}`);
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.removedMessages, 8);
    assert.deepEqual(deleted.body.deletedDocumentIds, [live.id]);
    assert.deepEqual((await owner.json('GET', '/api/documents')).body.documents, []);
    const history = (await owner.json('GET', '/api/chat/history')).body.messages;
    assert.deepEqual(history.map((m: { content: string }) => m.content), ['hello', keep.body.message.content]);
    const filesAfterDelete = storedFiles(uploads);
    assert.equal(filesBeforeDelete.length - filesAfterDelete.length, 1);
    assert.equal(filesAfterDelete.length - before.length, 1, 'the other account still has its file');
    assert.ok((await bob.json('GET', '/api/documents')).body.documents.some((d: { filename: string }) => d.filename === filename));
    for (const name of ['app.db', 'app.db-wal']) {
      const file = path.join(dataDir(), name);
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      for (const marker of ['Hawthorn', 'Nightjar', 'Goldcrest']) {
        assert.equal(bytes.includes(Buffer.from(marker)), false, `${marker} remained in ${name}`);
      }
    }
  });

  it('a new version that fails keeps the previous version live', async () => {
    const good = fs.readFileSync(path.join(samplesDir, 'sample-policy.pdf'));
    assert.equal((await alice.upload('handbook.pdf', good)).status, 201);
    await alice.waitReady();
    const staged = await alice.upload('handbook.pdf', Buffer.from('%PDF-1.7\nthis is not really a pdf\n'));
    assert.equal(staged.status, 201);
    assert.equal(staged.body.staged, true);
    type Doc = { id: string; filename: string; status: string; error: string | null; replacesId: string | null };
    let docs: Doc[] = [];
    for (let i = 0; i < 100; i++) {
      docs = (await alice.json('GET', '/api/documents')).body.documents.filter((d: Doc) => d.filename === 'handbook.pdf');
      if (docs.some((d) => d.status === 'failed')) break;
      await sleep(150);
    }
    const live = docs.find((d) => !d.replacesId)!;
    const failed = docs.find((d) => d.status === 'failed')!;
    assert.equal(live.status, 'ready', 'the working version is still there');
    assert.equal(failed.replacesId, live.id);
    assert.match(failed.error ?? '', /previous version is still in use/);
    const r = await alice.ask('How much is the home office stipend for new employees?', [live.id]);
    assert.equal(r.status, 200);
    assert.equal(r.body.message.sources[0]?.documentId, live.id);
    // Clean up the failed candidate; the live document is unaffected.
    const discard = await alice.json('DELETE', `/api/documents/${failed.id}?staged=true`);
    assert.equal(discard.status, 200);
    assert.deepEqual(discard.body.deletedDocumentIds, [failed.id]);

    const replacement = await alice.upload('handbook.pdf', Buffer.from('%PDF-1.7\nthis is still not a pdf\n'));
    assert.equal(replacement.body.staged, true);
    const deletion = await alice.json('DELETE', `/api/documents/${live.id}`);
    assert.equal(deletion.status, 200);
    assert.deepEqual(deletion.body.deletedDocumentIds, [live.id, replacement.body.document.id]);
    const remaining = (await alice.json('GET', '/api/documents')).body.documents as Doc[];
    assert.equal(remaining.some((d) => d.filename === 'handbook.pdf'), false);
  });

  it('deleted text is gone from the database file and the WAL', async () => {
    const marker = 'Quillfeather Vandermolen';
    const up = await alice.upload('marker.txt', Buffer.from(`Contacts\nThe escalation contact is ${marker}.\n`));
    await alice.waitReady();
    const r = await alice.ask('Who is the escalation contact?');
    assert.match(r.body.message.content, /Quillfeather/);
    assert.equal((await alice.json('DELETE', `/api/documents/${up.body.document.id}`)).status, 200);
    const dir = dataDir();
    for (const f of ['app.db', 'app.db-wal']) {
      const file = path.join(dir, f);
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.includes(Buffer.from('Quillfeather')), false, `marker found in ${f}`);
    }
  });

  it('an answer whose document is deleted while it is written is not saved', async () => {
    const up = await alice.upload('codeword.txt', Buffer.from('Project Note\nThe temporary code word is zebra forty two.\n'));
    await alice.waitReady();
    let deletion: Promise<unknown> | null = null;
    const r = await alice.askStream('What is the temporary code word?', undefined, (e) => {
      if (e === 'delta' && !deletion) deletion = alice.json('DELETE', `/api/documents/${up.body.document.id}`);
    });
    await deletion;
    assert.equal(r.events.at(-1)!.event, 'error');
    assert.equal(r.events.at(-1)!.data.code, 'stale_sources');
    const history = (await alice.json('GET', '/api/chat/history')).body.messages;
    assert.ok(history.every((m: { content: string }) => !/zebra/.test(m.content)));
  });

  it('rejects unsupported and disguised files', async () => {
    assert.equal((await alice.upload('evil.pdf', Buffer.from('not a pdf'))).status, 400);
    assert.equal((await alice.upload('image.png', Buffer.from('\x89PNG'))).status, 400);
    assert.equal((await alice.upload('binary.txt', Buffer.from([0x41, 0x00, 0x42]))).status, 400);
  });

  it('server logs carry no document text, answer sentences or filenames (Phase 3)', () => {
    for (const secret of ['Quillfeather', 'zebra forty', 'sample-policy.pdf', 'sample-table.pdf', 'pricing.txt', '6,250', 'Datadog']) {
      assert.equal(getLog().includes(secret), false, `"${secret}" appeared in the server log`);
    }
  });
});
