'use strict';
// T896: the phone index is not readable without a session. The server answers with the account e-mail only after the password is proven.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHandler } = require('../api/phone-login.js');
const { attemptKey, createCounter, countAttempt, createMemoryThrottle, createRemoteCounter, createLayeredThrottle, WINDOW_MS } = require('../api/_loginThrottle.js');
const { createOperationalExecutorServer } = require('../services/operational-executor/server.cjs');

// Minimal Firestore double: transactions run one at a time, which is what Firestore guarantees for one document.
function fakeDb() {
  const docs = new Map(); let chain = Promise.resolve(); let writes = 0;
  const tx = { get: async ref => ({ exists: docs.has(ref.id), data: () => ({ ...docs.get(ref.id) }) }),
    set: (ref, v) => { writes++; docs.set(ref.id, { ...v }); }, update: (ref, v) => { writes++; docs.set(ref.id, { ...docs.get(ref.id), ...v }); } };
  return { docs, writes: () => writes, collection: () => ({ doc: id => ({ id }) }), runTransaction: fn => (chain = chain.then(() => fn(tx))) };
}
const SECRET = 'synthetic-secret';
const keysOf = attempt => ({ address: attemptKey(SECRET, 'address', attempt.address), phone: attemptKey(SECRET, 'phone', attempt.phone) });
const shared = (db, now) => { const count = createCounter({ db, now }); return attempt => countAttempt(count, keysOf(attempt)); };

const EXECUTOR_URL = 'https://executor.synthetic.invalid';
const CALLER = 'web-invoker@synthetic.iam.gserviceaccount.com';
// A real executor on a local port; only the Google token check is replaced.
async function executor(t, db, now = () => 1000, config = {}) {
  const server = createOperationalExecutorServer({
    db, clock: now, log: () => {},
    config: { enabled: true, emergencyKill: false, expectedServiceAudience: EXECUTOR_URL, allowedCallerServiceAccounts: new Set([CALLER]), requestTimeoutMs: 5000, ...config },
    verifyServiceOidcToken: async token => ({ iss: 'https://accounts.google.com', aud: EXECUTOR_URL, exp: Math.floor(now() / 1000) + 600,
      email: token === 'web-token' ? CALLER : 'someone-else@synthetic.invalid', email_verified: true, sub: 's' }),
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  return { base, fetch: (url, init) => fetch(url.replace(EXECUTOR_URL, base), init) };
}
const post = (base, body, token = 'web-token', method = 'POST') =>
  fetch(base + '/v1/login-attempt', { method, headers: token ? { Authorization: 'Bearer ' + token } : {}, body: method === 'POST' ? body : undefined });

const PHONE = '520000000001';
const SYNTHETIC = PHONE + '@phone.vdsen.invalid';
const OLDER = PHONE + '@phone.vdsen.app';
const REAL = 'synthetic-athlete@example.com';

function call(handler, body, extra = {}) {
  const res = { headers: {}, statusCode: 0, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(v) { this.body = v; return this; } };
  return handler({ method: 'POST', headers: { 'x-real-ip': '203.0.113.7' }, body, ...extra }, res).then(() => res);
}
// accounts: { email: password }; index: { phone: email }
function setup({ accounts = {}, index = {}, now } = {}) {
  const checked = [];
  const handler = createHandler({ allow: shared(fakeDb(), now),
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

test('T898: accounts from before and after the move to the reserved domain both sign in', async () => {
  const before = setup({ accounts: { [OLDER]: 'correct-pass' }, index: { [PHONE]: OLDER } });
  assert.deepEqual((await call(before.handler, { phone: PHONE, password: 'correct-pass' })).body, { email: OLDER });
  const unindexed = setup({ accounts: { [OLDER]: 'correct-pass' } });
  assert.deepEqual((await call(unindexed.handler, { phone: PHONE, password: 'correct-pass' })).body, { email: OLDER });
  // A moved account whose address carries an earlier number is found through the index.
  const moved = '520000000009@phone.vdsen.invalid';
  const after = setup({ accounts: { [moved]: 'correct-pass' }, index: { [PHONE]: moved } });
  assert.deepEqual((await call(after.handler, { phone: PHONE, password: 'correct-pass' })).body, { email: moved });
});

test('one request never checks the same account twice', async () => {
  for (const index of [{}, { [PHONE]: SYNTHETIC }, { [PHONE]: REAL }]) {
    const s = setup({ index });
    assert.equal((await call(s.handler, { phone: PHONE, password: 'wrong-pass' })).statusCode, 401);
    assert.equal(s.checked.length, 3);
    assert.equal(new Set(s.checked).size, 3);
    assert.deepEqual(s.checked.slice(1), [SYNTHETIC, OLDER]);
  }
});

test('invalid requests never reach the index or Auth', async () => {
  let touched = 0;
  const handler = createHandler({ allow: async () => { touched++; return true; }, lookupEmail: async () => { touched++; }, checkPassword: async () => { touched++; return { ok: true }; } });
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

test('the limit holds across web instances through the executor, under concurrency, and stores no phone or address', async t => {
  const db = fakeDb(); let now = 1000; let checks = 0;
  const service = await executor(t, db, () => now);
  const instance = () => createHandler({
    // A generous local floor, so only the shared count can be what blocks.
    allow: createLayeredThrottle({ now: () => now, local: () => true, shared: createRemoteCounter({ env: { VDSEN_OPERATIONAL_EXECUTOR_URL: EXECUTOR_URL }, secret: () => SECRET,
      getToken: async () => 'web-token', fetch: service.fetch, timeoutMs: 10000 }), onUnavailable: reason => assert.fail(reason) }),
    lookupEmail: async () => null,
    checkPassword: async () => { checks++; return { ok: false, code: 'INVALID_LOGIN_CREDENTIALS' }; } });
  const instances = [instance(), instance(), instance()];
  const results = await Promise.all(Array.from({ length: 24 }, (_, i) => call(instances[i % 3], { phone: PHONE, password: 'wrong-pass' })));
  // T903: a parallel burst is cut at the in-flight cap of each instance (3 x 3), so it can only pass fewer than the limit.
  const passed = results.filter(r => r.statusCode === 401).length;
  assert.ok(passed <= 10 && passed >= 9, 'passed ' + passed);
  assert.equal(results.filter(r => r.statusCode === 429).length, 24 - passed);
  assert.equal(checks, passed * 3);
  // The rest of the allowance is still available in turn, and the limit is exact when the count is healthy.
  for (let i = 0; i < 6; i++) await call(instances[i % 3], { phone: PHONE, password: 'wrong-pass' });
  assert.equal(checks, 30);
  assert.equal(db.docs.size, 2);
  for (const [id, data] of db.docs) {
    assert.match(id, /^(address|phone)_[0-9a-f]{4}$/);
    assert.ok(!JSON.stringify(data).includes(PHONE) && !JSON.stringify(data).includes('203.0.113'));
  }
  const before = db.writes();
  for (let i = 0; i < 40; i++) await call(instances[0], { phone: PHONE, password: 'wrong-pass' });
  assert.ok(db.writes() - before <= 20, 'a blocked caller stops causing writes');
  now += WINDOW_MS;
  assert.equal((await call(instances[1], { phone: PHONE, password: 'wrong-pass' })).statusCode, 401);
});

test('the counting route answers only the web identity and only two keyed hashes', async t => {
  const db = fakeDb();
  const { base } = await executor(t, db);
  const good = JSON.stringify(keysOf({ address: '203.0.113.7', phone: PHONE }));
  assert.equal((await post(base, good, '')).status, 401);
  assert.equal((await post(base, good, 'stranger')).status, 403);
  assert.equal((await post(base, good, 'web-token', 'GET')).status, 405);
  for (const body of ['{', '[]', '{}', JSON.stringify({ address: '203.0.113.7', phone: PHONE }),
    JSON.stringify({ ...JSON.parse(good), limit: 1000 }), JSON.stringify({ phone: JSON.parse(good).phone })]) {
    assert.equal((await post(base, body)).status, 400, body);
  }
  assert.equal(db.writes(), 0);
  assert.deepEqual(await (await post(base, good)).json(), { ok: true, allowed: true });
  const off = await executor(t, fakeDb(), () => 1000, { enabled: false });
  assert.equal((await post(off.base, good)).status, 503);
});

test('the web sends only keyed hashes to the executor', async () => {
  const sent = [];
  const remote = createRemoteCounter({ env: { VDSEN_OPERATIONAL_EXECUTOR_URL: EXECUTOR_URL + '/' }, secret: () => SECRET,
    getToken: async (audience, requestToken) => { sent.push({ audience, requestToken }); return 'web-token'; },
    fetch: async (url, init) => { sent.push({ url, init }); return { ok: true, json: async () => ({ ok: true, allowed: false }) }; } });
  assert.equal(await remote({ address: '203.0.113.7', phone: PHONE, requestToken: 'vercel-request-token' }), false);
  assert.deepEqual(sent[0], { audience: EXECUTOR_URL, requestToken: 'vercel-request-token' });
  assert.equal(sent[1].url, EXECUTOR_URL + '/v1/login-attempt');
  assert.ok(!sent[1].init.body.includes(PHONE) && !sent[1].init.body.includes('203.0.113'));
});

test('when the shared count is unavailable, sign-in continues on the per-instance limit', async () => {
  const env = { VDSEN_OPERATIONAL_EXECUTOR_URL: EXECUTOR_URL };
  const failing = {
    NOT_CONFIGURED: { env: {}, getToken: async () => 'web-token' },
    NO_SERVICE_IDENTITY: { env, getToken: async () => { throw new Error('no oidc'); } },
    HTTP_503: { env, getToken: async () => 'web-token', fetch: async () => ({ ok: false, status: 503 }) },
    BAD_ANSWER: { env, getToken: async () => 'web-token', fetch: async () => ({ ok: true, json: async () => ({}) }) },
    TIMEOUT: { env, getToken: () => new Promise(() => {}), timeoutMs: 20 },
    ERROR: { env, getToken: async () => 'web-token', fetch: async () => { throw new Error('offline'); } },
  };
  for (const [reason, options] of Object.entries(failing)) {
    const seen = [];
    const allow = createLayeredThrottle({ local: createMemoryThrottle(), shared: createRemoteCounter({ secret: () => SECRET, ...options }), onUnavailable: r => seen.push(r) });
    const handler = createHandler({ allow, lookupEmail: async () => REAL,
      checkPassword: async (email, password) => (email === REAL && password === 'correct-pass' ? { ok: true } : { ok: false, code: 'INVALID_LOGIN_CREDENTIALS' }) });
    assert.deepEqual((await call(handler, { phone: PHONE, password: 'correct-pass' })).body, { email: REAL }, reason);
    assert.equal(seen[0], reason);
  }
});

test('without the shared count an instance admits only the degraded allowance, and the floor keeps its memory bounded', async () => {
  // T903 (contract v1, was: ten attempts admitted on the floor alone). Evidence: a burst through a slow counter let each
  // instance admit the whole floor of ten; the degraded allowance of five halves what a counter outage can hand out.
  let t = 0;
  const allow = createLayeredThrottle({ now: () => t, local: createMemoryThrottle({ now: () => t }), shared: async () => { throw new Error('down'); } });
  const attempt = { address: '203.0.113.7', phone: PHONE };
  for (let i = 0; i < 5; i++) assert.equal(await allow(attempt), true);
  assert.equal(await allow(attempt), false);
  t += WINDOW_MS;
  assert.equal(await allow(attempt), true);
  const memory = createMemoryThrottle({ max: 2 });
  for (let i = 0; i < 10; i++) assert.equal(memory('phone', 'a'), true);
  assert.equal(memory('phone', 'a'), false);
  memory('phone', 'b'); memory('phone', 'c');
  assert.equal(memory('phone', 'a'), true, 'the oldest key was dropped');
});

test('no rule gives a client access to the counters or lists the phone index', () => {
  const rules = fs.readFileSync(path.resolve(__dirname, '../firestore.rules'), 'utf8');
  assert.ok(!rules.includes('loginThrottle'));
  assert.ok(!/match\s+\/\{\w+=\*\*\}/.test(rules), 'no recursive wildcard may open unnamed collections');
});

test('server or provider failures are reported as unavailable, never as a wrong password, and leak nothing', async () => {
  const open = async () => true;
  const down = createHandler({ allow: open, lookupEmail: async () => { throw new Error('boom ' + REAL); }, checkPassword: async () => ({ ok: true }) });
  const a = await call(down, { phone: PHONE, password: 'correct-pass' });
  assert.equal(a.statusCode, 503); assert.ok(!JSON.stringify(a.body).includes('@'));
  const odd = createHandler({ allow: open, lookupEmail: async () => null, checkPassword: async () => ({ ok: false, code: 'API_KEY_HTTP_REFERRER_BLOCKED' }) });
  assert.equal((await call(odd, { phone: PHONE, password: 'correct-pass' })).statusCode, 503);
  const throttled = createHandler({ allow: open, lookupEmail: async () => null, checkPassword: async () => ({ ok: false, code: 'TOO_MANY_ATTEMPTS_TRY_LATER : wait' }) });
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
  // Only the real endpoints become functions: libraries are named with a leading underscore.
  assert.deepEqual(functions.map(f => f.slice(0, -3)).sort(), ['autonomous-progression-trigger', 'generate-plan', 'phone-login', 'vdsen-generate']);
});

test('a lagging root never removes a set, and a real deletion still propagates', () => {
  const source = slice('var _rootSeenKeys = null;', 'function _adoptRemoteLogs');
  const ctx = { Object, _logsBaseline: { log_1_0_0_s0: 1, log_1_0_0_s1: 2 }, _hasKey: (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k) };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  const keys = remote => Object.keys(vm.runInContext('_withUnmirrored(' + JSON.stringify(remote) + ')', ctx)).sort();
  assert.deepEqual(keys({ log_1_0_0_s0: 1 }), ['log_1_0_0_s0'], 'nothing is assumed before the root has been observed');
  vm.runInContext('_noteRootKeys({ log_1_0_0_s0: 1 })', ctx);
  assert.deepEqual(keys({ log_1_0_0_s0: 1 }), ['log_1_0_0_s0', 'log_1_0_0_s1'], 'the set the root never had is kept');
  vm.runInContext('_noteRootKeys({ log_1_0_0_s1: 2 })', ctx);
  assert.deepEqual(keys({ log_1_0_0_s0: 1 }), ['log_1_0_0_s0'], 'once the root had it, its absence is a deletion');
});

test('the root is only reported as lagging for the same plan', () => {
  const source = slice('function _rootLagsMeso', 'function _resetLogsConcurrencyState');
  const ctx = { Object, _hasKey: (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k) };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  const lags = (m, r) => ctx._rootLagsMeso(m, r, 'plan-a');
  assert.equal(lags({ planId: 'plan-a', entries: { a: 1 } }, { planId: 'plan-a', entries: {} }), true);
  assert.equal(lags({ planId: 'plan-a', entries: { a: 1 } }, null), true);
  assert.equal(lags({ planId: 'plan-a', entries: { a: 1 } }, { planId: 'plan-a', entries: { a: 1, b: 2 } }), false);
  assert.equal(lags({ planId: 'plan-a', entries: { a: 1 } }, { planId: 'plan-b', entries: {} }), false);
  assert.equal(lags({ planId: 'plan-b', entries: { a: 1 } }, { planId: 'plan-a', entries: {} }), false);
});

test('the web sign-in route never writes to Firestore itself: its server identity is read-only', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../api/phone-login.js'), 'utf8');
  assert.ok(!/\.(set|update|create|delete)\(|runTransaction|\.batch\(|createCounter\(/.test(source));
});

test('a release fails when phone sign-in does not refuse an impossible number', async () => {
  const { verifyPhoneLogin } = require('../scripts/release/app-live.cjs');
  const s = { production_origin: 'https://app.synthetic.invalid' };
  const answering = list => { const seen = []; return { seen, fetch: async url => { seen.push(url); const v = list[Math.min(seen.length - 1, list.length - 1)]; if (v === 0) throw new Error('net'); return { status: v }; } }; };
  const none = async () => {};
  assert.equal(await verifyPhoneLogin(s, answering([401]).fetch, none), 401);
  assert.equal(await verifyPhoneLogin(s, answering([0, 503, 429]).fetch, none), 429);
  for (const bad of [503, 500, 404, 200]) await assert.rejects(verifyPhoneLogin(s, answering([bad]).fetch, none), /Phone sign-in check failed/);
});


// T927: sign-in traffic also persists the STOP of a window that already ended; it never opens or rewrites anything else.
test('a sign-in attempt persists the STOP of a lapsed window and leaves a running one alone', async t => {
  const release = expiresAt => ({ enabled: true, stopped: false, stopEpoch: 7,
    releaseScope: { cohortId: 'cohort-03', windowOperationId: 'synthetic-window', startsAt: '1970-01-01T00:00:00.000Z', expiresAt } });
  const body = JSON.stringify({ address: attemptKey(SECRET, 'address', '203.0.113.9'), phone: attemptKey(SECRET, 'phone', PHONE) });
  for (const [expiresAt, stopped] of [['1970-01-01T00:00:00.500Z', true], ['1970-01-01T01:00:00.000Z', false]]) {
    const db = fakeDb();
    // This fake also answers a direct document read, which the closure uses.
    db.collection = () => ({ doc: id => ({ id, get: async () => ({ exists: db.docs.has(id), data: () => ({ ...db.docs.get(id) }) }) }) });
    const ref = db.collection('releaseControl').doc('autoCohortRenewalControl');
    await db.runTransaction(async tx => tx.set(ref, release(expiresAt)));
    const { base } = await executor(t, db);
    assert.equal((await post(base, body)).status, 200);
    assert.equal((await ref.get()).data().stopped, stopped, expiresAt);
  }
});
