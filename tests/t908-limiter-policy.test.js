'use strict';
// T908: without the shared count, production verifies nothing. Simulated instances and counters only.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../api/_loginThrottle');
const { createHandler } = require('../api/phone-login');

const attempt = { address: '203.0.113.20', phone: '00000000020' };
const fail = (reason) => async () => { throw Object.assign(new Error(reason), { reason }); };
function instance(shared, clock, over) {
  return T.createLayeredThrottle(Object.assign({ now: () => clock.at, local: T.createMemoryThrottle({ now: () => clock.at }), shared, whenUnavailable: 'refuse' }, over));
}
async function call(handler, body) {
  const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(s) { this.statusCode = s; return this; }, json(b) { this.body = b; return this; },
    end(b) { if (b) this.body = JSON.parse(b); return this; } };
  await handler({ method: 'POST', headers: { 'x-real-ip': attempt.address }, body }, res);
  return res;
}

test('LP01 with the counter down no instance admits anything, whatever the number of instances', async () => {
  const clock = { at: 1_000_000 };
  for (const reason of ['TIMEOUT', 'HTTP_503', 'NO_SERVICE_IDENTITY', 'BAD_ANSWER', 'ERROR']) {
    const fleet = Array.from({ length: 6 }, () => instance(fail(reason), clock));
    for (let i = 0; i < 60; i++) await assert.rejects(fleet[i % 6](attempt), { code: 'COUNTER_UNAVAILABLE' }, reason);
  }
});

test('LP02 the handler answers 503 before looking anything up or checking a credential', async () => {
  let touched = 0;
  const handler = createHandler({ allow: instance(fail('TIMEOUT'), { at: 1 }), lookupEmail: async () => { touched++; return 'synthetic@example.invalid'; },
    checkPassword: async () => { touched++; return { ok: true }; }, sendReset: async () => { touched++; } });
  for (const body of [{ phone: attempt.phone, password: 'synthetic-pass' }, { phone: attempt.phone, recover: true }]) {
    const res = await call(handler, body);
    assert.deepEqual([res.statusCode, res.body, res.headers['Retry-After']], [503, { error: 'UNAVAILABLE' }, '10']);
  }
  assert.equal(touched, 0);
});

test('LP03 after repeated failures the counter is left alone, then one probe restores service', async () => {
  const clock = { at: 1_000_000 };
  let calls = 0, down = true, release;
  const gate = () => new Promise((r) => { release = r; });
  let pending = null;
  const allow = instance(async () => { calls++; if (down) throw Object.assign(new Error('x'), { reason: 'TIMEOUT' }); if (pending) await pending; return true; }, clock);
  for (let i = 0; i < T.BREAKER_FAILURES + 5; i++) await assert.rejects(allow(attempt), { code: 'COUNTER_UNAVAILABLE' });
  assert.equal(calls, T.BREAKER_FAILURES, 'the open breaker does not call');
  clock.at += T.BREAKER_OPEN_MS + 1;
  down = false;
  pending = gate();
  const probe = allow({ address: 'a', phone: 'p1' });
  await assert.rejects(allow({ address: 'a', phone: 'p2' }), { code: 'COUNTER_UNAVAILABLE' }, 'only one probe at a time');
  release(); pending = null;
  assert.equal(await probe, true);
  assert.equal(await allow({ address: 'a', phone: 'p3' }), true, 'recovered');
});

test('LP04 a healthy counter decides exactly, with no retry that would count twice', async () => {
  const clock = { at: 1_000_000 };
  let counted = 0;
  const allow = instance(async () => ++counted <= T.LIMITS.phone, clock);
  const out = [];
  for (let i = 0; i < 13; i++) out.push(await allow({ address: 'b', phone: 'q' }));
  assert.equal(out.filter(Boolean).length, T.LIMITS.phone);
  assert.ok(counted <= 13);
});

test('LP05 production refuses, previews and local keep the degraded allowance, and the deadline covers a cold start', () => {
  const source = require('node:fs').readFileSync(require.resolve('../api/phone-login.js'), 'utf8');
  assert.match(source, /VERCEL_ENV === 'production' && process\.env\.VDSEN_LOGIN_COUNTER_POLICY !== 'degrade' \? 'refuse' : 'degrade'/);
  assert.ok(T.SHARED_DEADLINE_MS >= 5000);
});

test('LP06 the app tells apart "we could not verify your phone" from a plain wrong password', () => {
  const html = require('node:fs').readFileSync(require.resolve('../vdsen-cliente.html'), 'utf8');
  assert.match(html, /phoneUnresolved = norm\.kind === 'phone' && !resolved;/);
  assert.match(html, /No pudimos verificar tu celular/);
});
