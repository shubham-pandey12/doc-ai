import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createApiSuite } from '../helpers.js';

describe('auth API (end to end)', () => {
  const { baseUrl, createClient } = createApiSuite();
  const alice = createClient();

  before(async () => {
    await alice.signup('alice');
  });

  it('auth does not reveal accounts and refuses cross-site writes (Phase 3)', async () => {
    assert.equal((await createClient().json('GET', '/api/auth/dev-credentials')).status, 404, 'dev login off unless enabled');
    const email = `dup-${Date.now()}@example.test`;
    const first = createClient();
    assert.equal((await first.json('POST', '/api/auth/signup', { email, password: 'test-password-1' })).status, 201);
    const again = await createClient().json('POST', '/api/auth/signup', { email, password: 'other-password-2' });
    assert.equal(again.status, 409);
    assert.doesNotMatch(again.body.error, /exists/i, 'the reply must not confirm the email is registered');
    const tooLong = await createClient().json('POST', '/api/auth/signup', { email: `x${email}`, password: 'é'.repeat(40) });
    assert.equal(tooLong.status, 400, '80 bytes is over bcrypt\'s 72-byte limit');
    const cross = await fetch(`${baseUrl}/api/chat/history`, { method: 'DELETE', headers: { cookie: alice.cookie, origin: 'https://evil.example' } });
    assert.equal(cross.status, 403);
    const twin = await fetch(`${baseUrl}/api/chat/history`, { headers: { cookie: alice.cookie, origin: 'http://127.0.0.1:3000' } });
    assert.equal(twin.status, 200);
    const twinWrite = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { origin: 'http://127.0.0.1:3000' } });
    assert.equal(twinWrite.status, 200, '127.0.0.1 and localhost are the same page');
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.match((await health.json()).status, /^(ready|starting|degraded)$/);
  });

  it('reports the local models in the health check', async () => {
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.equal(health.reranker.ready, true);
  });
});
