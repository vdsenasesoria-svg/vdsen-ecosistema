'use strict';
// T896: the phone index is not readable without a session. The server answers with the account e-mail only after the password is proven.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHandler } = require('../api/phone-login.js');

const PHONE = '520000000001';
const SYNTHETIC = PHONE + '@phone.vdsen.app';
const REAL = 'synthetic-athlete@example.com';

function call(handler, body, extra = {}) {
  const res = { headers: {}, statusCode: 0, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return this; } };
  return handler({ method: 'POST', headers: { 'x-real-ip': '203.0.113.7' }, body, ...extra }, res).then(() => res);
}
// accounts: { email: password }; index: { phone: email }
function setup({ accounts = {}, index = {}, now } = {}) {
  const checked = [];
  const handler = createHandler({ now,
    lookupEmail: async phone => index[phone] || null,
    checkPassword: async (email, password) => { checked.push(email); return accounts[email] === password ? { ok: true } : { ok: false, code: 'INVALID_LOGIN_CREDENTIALS' }; } });
  return { handler, checked };
}

test('the e-mail is answered only with the right password', async () => {
  const { handler } = setup({ accounts: { [REAL]: 'correct-pass' }, index: { [PHONE]: REAL } });
  const ok = await call(handler, { phone: PHONE, password: 'correct-pass' });
  assert.equal(ok.statusCode, 200); assert.deepEqual(ok.body, { email: REAL }); assert.equal(ok.headers['cache-control'], 'no-store');
  const bad = await call(handler, { phone: PHONE, password: 'wrong-pass' });
  assert.equal(bad.statusCode, 401); assert.ok(!JSON.stringify(bad.body).includes('@'));
});

test('a number in the index and an unknown number are indistinguishable without the password', async () => {
  const known = setup({ accounts: { [REAL]: 'correct-pass' }, index: { [PHONE]: REAL } });
  const unknown = setup();
  const a = await call(known.handler, { phone: PHONE, password: 'wrong-pass' });
  const b = await call(unknown.handler, { phone: PHONE, password: 'wrong-pass' });
  assert.deepEqual([a.statusCode, a.body], [b.statusCode, b.body]);
  assert.equal(known.checked.length, unknown.checked.length);
});

test('existing accounts keep working: synthetic account without an index entry, and a stale index entry', async () => {
  const plain = setup({ accounts: { [SYNTHETIC]: 'correct-pass' } });
  assert.deepEqual((await call(plain.handler, { phone: PHONE, password: 'correct-pass' })).body, { email: SYNTHETIC });
  const stale = setup({ accounts: { [SYNTHETIC]: 'correct-pass' }, index: { [PHONE]: REAL } });
  assert.deepEqual((await call(stale.handler, { phone: PHONE, password: 'correct-pass' })).body, { email: SYNTHETIC });
});

test('invalid requests never reach the index or Auth', async () => {
  let touched = 0;
  const handler = createHandler({ lookupEmail: async () => { touched++; }, checkPassword: async () => { touched++; return { ok: true }; } });
  for (const body of [undefined, {}, { phone: '52abc', password: 'correct-pass' }, { phone: PHONE, password: '123' }, { phone: [PHONE], password: 'correct-pass' }, { phone: PHONE + '/x', password: 'correct-pass' }]) {
    assert.equal((await call(handler, body)).statusCode, 400);
  }
  assert.equal((await call(handler, { phone: PHONE, password: 'correct-pass' }, { method: 'GET' })).statusCode, 405);
  assert.equal(touched, 0);
});

test('attempts are limited per phone and the window expires', async () => {
  let t = 0;
  const { handler } = setup({ accounts: { [REAL]: 'correct-pass' }, index: { [PHONE]: REAL }, now: () => t });
  for (let i = 0; i < 10; i++) assert.equal((await call(handler, { phone: PHONE, password: 'wrong-pass' })).statusCode, 401);
  assert.equal((await call(handler, { phone: PHONE, password: 'correct-pass' })).statusCode, 429);
  t += 5 * 60 * 1000;
  assert.equal((await call(handler, { phone: PHONE, password: 'correct-pass' })).statusCode, 200);
});

test('server or provider failures are reported as unavailable, never as a wrong password, and leak nothing', async () => {
  const down = createHandler({ lookupEmail: async () => { throw new Error('boom ' + REAL); }, checkPassword: async () => ({ ok: true }) });
  const a = await call(down, { phone: PHONE, password: 'correct-pass' });
  assert.equal(a.statusCode, 503); assert.ok(!JSON.stringify(a.body).includes('@'));
  const odd = createHandler({ lookupEmail: async () => null, checkPassword: async () => ({ ok: false, code: 'API_KEY_HTTP_REFERRER_BLOCKED' }) });
  assert.equal((await call(odd, { phone: PHONE, password: 'correct-pass' })).statusCode, 503);
  const throttled = createHandler({ lookupEmail: async () => null, checkPassword: async () => ({ ok: false, code: 'TOO_MANY_ATTEMPTS_TRY_LATER : wait' }) });
  assert.equal((await call(throttled, { phone: PHONE, password: 'correct-pass' })).statusCode, 429);
});

const html = fs.readFileSync(path.resolve(__dirname, '../vdsen-cliente.html'), 'utf8');
const slice = (from, to) => { const a = html.indexOf(from); const b = html.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return html.slice(a, b); };

test('the Client App never reads the index and resolves the phone through the server', async () => {
  assert.ok(!/['"]phone_index['"]/.test(html), 'the client must not read phone_index');
  const source = slice('async function _resolvePhoneEmail', 'async function doLogin');
  const run = response => {
    const ctx = { fetch: async (url, init) => { ctx.sent = { url, init }; if (response instanceof Error) throw response; return response; }, Object, Error, String, JSON };
    vm.createContext(ctx); vm.runInContext(source, ctx);
    return { ctx, result: ctx._resolvePhoneEmail('+' + PHONE, 'correct-pass') };
  };
  const ok = run({ ok: true, status: 200, json: async () => ({ email: REAL.toUpperCase() }) });
  assert.equal(await ok.result, REAL);
  assert.equal(ok.ctx.sent.url, '/api/phone-login'); assert.equal(ok.ctx.sent.init.method, 'POST');
  assert.deepEqual(JSON.parse(ok.ctx.sent.init.body), { phone: PHONE, password: 'correct-pass' });
  await assert.rejects(run({ ok: false, status: 401 }).result, e => e.code === 'auth/invalid-credential');
  await assert.rejects(run({ ok: false, status: 429 }).result, e => e.code === 'auth/too-many-requests');
  assert.equal(await run({ ok: false, status: 503 }).result, null);
  assert.equal(await run(new Error('offline')).result, null);
});

test('a deferred root write is retried when the connection returns, and only then', () => {
  const source = slice('function _retryDeferredRootWrite', 'function _cloneJ');
  const count = state => {
    let saves = 0;
    const ctx = { USER: { uid: 'synthetic' }, FB: {}, _saveLogsTimer: null, _logsWriteInFlight: 0, _rootWriteUnconfirmed: true, saveLogs: () => { saves++; }, ...state };
    vm.createContext(ctx); vm.runInContext(source + '\n_retryDeferredRootWrite();', ctx);
    return saves;
  };
  assert.equal(count({}), 1);
  assert.equal(count({ _rootWriteUnconfirmed: false }), 0);
  assert.equal(count({ USER: null }), 0);
  assert.equal(count({ _saveLogsTimer: 7 }), 0);
  assert.equal(count({ _logsWriteInFlight: 1 }), 0);
  assert.match(html, /addEventListener\('online', _retryDeferredRootWrite\)/);
});

test('the deployment stays within the 12 serverless functions of the hosting plan', () => {
  const ignore = fs.readFileSync(path.resolve(__dirname, '../.vercelignore'), 'utf8');
  assert.match(ignore, /^api\/\*\.test\.js$/m);
  const functions = fs.readdirSync(path.resolve(__dirname, '../api')).filter(f => f.endsWith('.js') && !f.startsWith('_') && !f.endsWith('.test.js'));
  assert.ok(functions.length <= 12, functions.join(','));
});
