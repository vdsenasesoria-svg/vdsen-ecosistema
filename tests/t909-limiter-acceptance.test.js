'use strict';
// T908 acceptance in controlled conditions: late answers, partial failure, restart, parallel attempts and what the
// athlete is told. Simulated counters, instances and Firebase only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const T = require('../api/_loginThrottle');
const { createHandler } = require('../api/phone-login');

const attempt = { address: '203.0.113.30', phone: '00000000030' };
const throwing = (reason) => async () => { throw Object.assign(new Error(reason), { reason }); };
const instance = (shared, clock = { at: 1_000_000 }) => T.createLayeredThrottle({ now: () => clock.at,
  local: T.createMemoryThrottle({ now: () => clock.at }), shared, whenUnavailable: 'refuse' });
async function call(handler, body) {
  const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(s) { this.statusCode = s; return this; }, json(b) { this.body = b; return this; },
    end(b) { if (b) this.body = JSON.parse(b); return this; } };
  await handler({ method: 'POST', headers: { 'x-real-ip': attempt.address }, body }, res);
  return res;
}

test('LA01 an answer that arrives after the deadline is not used, whatever it says', async () => {
  let answered = false;
  const counter = T.createRemoteCounter({ timeoutMs: 20, secret: () => 'synthetic-secret', getToken: async () => 'token',
    env: { VDSEN_OPERATIONAL_EXECUTOR_URL: 'https://executor.invalid' },
    fetch: async () => { await new Promise((r) => setTimeout(r, 60)); answered = true; return { ok: true, json: async () => ({ ok: true, allowed: true }) }; } });
  await assert.rejects(instance(counter)(attempt), { code: 'COUNTER_UNAVAILABLE' });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(answered, true, 'the late answer did arrive and changed nothing');
});

test('LA02 half a count is no count: the address counts and the phone counter fails', async () => {
  let checked = 0;
  const partial = () => T.countAttempt(async (kind) => { if (kind === 'phone') throw Object.assign(new Error('x'), { reason: 'ERROR' }); return true; },
    { address: 'a'.repeat(64), phone: 'b'.repeat(64) });
  const res = await call(createHandler({ allow: instance(partial), lookupEmail: async () => null, checkPassword: async () => { checked++; return { ok: true }; }, sendReset: async () => {} }),
    { phone: attempt.phone, password: 'synthetic-pass' });
  assert.equal(res.statusCode, 503);
  assert.equal(checked, 0);
});

test('LA03 a restarted instance starts closed to a counter that is still down', async () => {
  for (let restart = 0; restart < 4; restart++) await assert.rejects(instance(throwing('HTTP_500'))(attempt), { code: 'COUNTER_UNAVAILABLE' });
});

test('LA04 parallel attempts on one phone are bounded before the counter is asked', async () => {
  let asked = 0, open;
  const wait = new Promise((r) => { open = r; });
  const allow = instance(async () => { asked++; await wait; return true; });
  const all = Array.from({ length: T.MAX_IN_FLIGHT + 4 }, () => allow(attempt));
  open();
  const out = await Promise.all(all);
  assert.equal(out.filter(Boolean).length, T.MAX_IN_FLIGHT);
  assert.equal(asked, T.MAX_IN_FLIGHT);
});

test('LA05 the limit of Firebase Auth is passed on, and any other provider fault is not read as a wrong password', async () => {
  for (const [code, status] of [['TOO_MANY_ATTEMPTS_TRY_LATER : synthetic', 429], ['INTERNAL_ERROR', 503], ['INVALID_PASSWORD', 401]]) {
    const res = await call(createHandler({ allow: async () => true, lookupEmail: async () => null, checkPassword: async () => ({ ok: false, code }), sendReset: async () => {} }),
      { phone: attempt.phone, password: 'synthetic-pass' });
    assert.equal(res.statusCode, status, code);
  }
});

// The sign-in functions of the app, run as they are against a simulated server and Firebase Auth.
async function signIn(status) {
  const html = fs.readFileSync(require.resolve('../vdsen-cliente.html'), 'utf8');
  const source = html.slice(html.indexOf('async function _resolvePhoneEmail('), html.indexOf('async function doLogout('));
  const fields = { liEmail: { value: '5500000030' }, liPass: { value: 'synthetic-pass' }, liErr: { textContent: '' } };
  const used = [];
  const context = { window: {}, console: { error() {} }, setInterval, clearInterval,
    document: { getElementById: (id) => fields[id], querySelector: () => null },
    _normalizeLoginId: () => ({ kind: 'phone', email: '525500000030@phone.vdsen.invalid', phone: '+525500000030' }),
    fetch: async () => ({ status, ok: status === 200, json: async () => ({ email: 'synthetic@example.invalid' }) }),
    FB: { auth: {}, signInWithEmailAndPassword: async (_, email) => { used.push(email); throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' }); } } };
  vm.createContext(context);
  await vm.runInContext(source + '\ndoLogin();', context);
  return { message: fields.liErr.textContent, used };
}

test('LA06 the athlete is told the phone could not be verified, not that the password is wrong', async () => {
  const down = await signIn(503);
  assert.match(down.message, /No pudimos verificar tu celular/);
  assert.match(down.message, /no quiere decir que tu contraseña esté mal/);
  const wrong = await signIn(401);
  assert.match(wrong.message, /Correo o contraseña incorrectos/);
  assert.equal(wrong.used.length, 0, 'a refusal from the server is not retried against Firebase');
  assert.match((await signIn(429)).message, /Demasiados intentos/);
});
