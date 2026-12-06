'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('vdsen-cliente.html', 'utf8');
const start = html.indexOf('function _scheduleTrustedProgression(');
const source = html.slice(start, html.indexOf('// T570-R: the athlete app never creates canonical records.', start));
const requestId = '11111111-1111-4111-8111-111111111111';
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
function client(options = {}) {
  const calls = [], warnings = [];
  const box = { USER: { uid: 'synthetic-athlete', getIdToken: options.token || (async () => 'synthetic-credential') }, ACTIVE_PLAN_ID: 'synthetic-plan',
    FB: { db: {}, waitForPendingWrites: options.wait || (async () => {}) },
    _trustedProgressionPending: Object.create(null),
    console: { warn: (...args) => warnings.push(args) }, Date, Promise,
    fetch: async (url, init) => { calls.push({ url, init }); if (options.network) throw Error('sensitive-network-detail');
      return { status: options.status || 200, ok: (options.status || 200) < 400,
        headers: { get: () => options.requestId || requestId },
        json: options.json || (async () => ({ status: options.engineStatus || 'NO_CHANGE', created: [], applied: [], consumed: [], privateData: 'must-not-be-recorded' })) }; } };
  vm.createContext(box); vm.runInContext(source, box);
  return { box, calls, warnings, run: async () => { box._scheduleTrustedProgression('synthetic-athlete', 'synthetic-plan'); await tick(); },
    events: () => JSON.parse(JSON.stringify(box._trustedProgressionDiagnostics || [])) };
}
for (const [status, category] of [[401, 'AUTH'], [403, 'AUTH'], [500, 'SERVER'], [503, 'RUNTIME']]) {
  test('T671 Client observes HTTP ' + status + ' without leaking the response or credentials', async () => {
    const c = client({ status }); await c.run();
    const event = c.events().at(-1);
    assert.equal(event.httpStatus, status); assert.equal(event.category, category); assert.equal(event.requestId, requestId);
    assert.ok(!JSON.stringify(c.events()).includes('synthetic-credential'));
    assert.ok(!JSON.stringify(c.events()).includes('must-not-be-recorded'));
    assert.equal(c.calls.length, 1, 'no automatic retry of a rejected operation');
  });
}
test('T671 network, token and write-sync failures are distinct, redacted and recover on a later genuine notification', async () => {
  for (const [options, category, calls] of [[{ network: true }, 'NETWORK', 1], [{ token: async () => { throw Error('private-token-detail'); } }, 'TOKEN', 0],
    [{ wait: async () => { throw Error('private-write-detail'); } }, 'WRITE_SYNC', 0]]) {
    const c = client(options); await c.run(); assert.equal(c.events().at(-1).category, category); assert.equal(c.calls.length, calls);
    assert.deepEqual(Object.keys(c.box._trustedProgressionPending), []);
    assert.ok(!JSON.stringify(c.events()).includes('detail'));
    await c.run(); assert.equal(c.events().length, 2, 'a failure does not latch the notification busy');
  }
});
test('T671 successful HTTP distinguishes disarmed/closed gates from processed results', async () => {
  for (const status of ['DISARMED', 'OUT_OF_ALLOWLIST', 'OUT_OF_CANARY', 'PLAN_MISMATCH', 'SOURCE_INVALID', 'NO_CHANGE', 'MATERIALIZED']) {
    const c = client({ engineStatus: status }); await c.run();
    assert.equal(c.events().at(-1).engineStatus, status);
    assert.equal(c.events().at(-1).category, ['NO_CHANGE', 'MATERIALIZED'].includes(status) ? 'OK' : 'ENGINE_BLOCKED');
  }
});
test('T671 invalid responses and untrusted request IDs are not accepted as a healthy engine', async () => {
  const c = client({ json: async () => { throw Error('private-body'); }, requestId: 'Bearer private-header' }); await c.run();
  assert.equal(c.events().at(-1).category, 'RESPONSE_INVALID'); assert.equal(c.events().at(-1).requestId, null);
  assert.ok(!JSON.stringify(c.events()).includes('private-'));
});
test('T671 account switch while obtaining the token sends no stale request', async () => {
  let release;
  const c = client({ token: () => new Promise(resolve => { release = resolve; }) });
  c.box._scheduleTrustedProgression('synthetic-athlete', 'synthetic-plan'); await tick();
  c.box.USER = { uid: 'another-synthetic-athlete' }; release('synthetic-credential'); await tick();
  assert.equal(c.calls.length, 0);
});
test('T671 a later genuine save recovers from a failed HTTP response; diagnostic history stays bounded', async () => {
  const c = client({ status: 500 }); await c.run();
  c.box.fetch = async () => ({ ok: true, status: 200, headers: { get: () => requestId }, json: async () => ({ status: 'NO_CHANGE' }) });
  await c.run(); assert.equal(c.events().at(-1).category, 'OK');
  for (let i = 0; i < 21; i++) await c.run();
  assert.equal(c.events().length, 20);
});

test('T671 the real session save remains successful when the real notification gets HTTP rejection or a network failure', async () => {
  const { MERGE_HELPERS_SRC, withMergeSdk } = require('./helpers/client-log-merge');
  function fn(decl) {
    const i = html.indexOf(decl), b = html.indexOf('{', i); let depth = 0;
    assert.ok(i >= 0);
    for (let k = b; k < html.length; k++) { depth += (html[k] === '{') - (html[k] === '}'); if (!depth) return html.slice(i, k + 1); }
    throw Error('function not found');
  }
  for (const status of [401, 403, 500, 'network']) {
    const writes = [], entry = { done: true, prescriptionExerciseId: 'synthetic-pid', carga: '10', reps: '8' };
    const box = { USER: { uid: 'synthetic-athlete', getIdToken: async () => 'synthetic-credential' }, ACTIVE_PLAN_ID: 'synthetic-plan', LOGS: { log_1_0_0_s0: entry }, REAL_WEEK: 1,
      EXERCISE_UNITS: {}, EXERCISE_HISTORY: {}, _saveLogsTimer: null, _logsReqSeq: 0, _logsAckedSeq: 0, _logsWriteInFlight: 0, _logsAuthorityUpdatedAt: 0,
      _rootLogUnbound: false, _sraSaveGeneration: 0, _sraPersisted: { version: 0, entries: {} }, _syncPending: 0, _WRITE_GRACE_MS: 100,
      _trustedProgressionPending: Object.create(null), console: { warn() {}, error() {} }, document: { getElementById: () => ({ style: {} }) },
      localStorage: { setItem() {} }, navigator: { onLine: true }, setTimeout, clearTimeout, Date, Promise,
      showToast() {}, _showSaveOk() {}, _maybeConsumeOverlays() {}, _renderSyncBadge() {}, _deferredWriteFailed() {},
      FB: withMergeSdk({ db: {}, doc: (_db, ...parts) => parts.join('/'), waitForPendingWrites: async () => {}, setDoc: async (ref, payload) => { writes.push({ ref, payload }); } }),
      fetch: async () => { if (status === 'network') throw Error('private-detail'); return { ok: false, status, headers: { get: () => requestId } }; } };
    vm.createContext(box);
    vm.runInContext([MERGE_HELPERS_SRC, fn('function _acceptSraPersisted('), fn('function _fbWriteOrQueue('), fn('function _writeLocalBackup('), fn('async function _doSaveLogs('), source].join('\n'), box);
    assert.equal(await box._doSaveLogs(), true); await tick();
    assert.equal(writes.length, 2, 'root and mesocycle persisted');
    assert.ok(writes.every(w => w.payload.entries.log_1_0_0_s0.reps === '8'));
    assert.equal(box._trustedProgressionDiagnostics.at(-1).category, status === 'network' ? 'NETWORK' : status === 500 ? 'SERVER' : 'AUTH');
    assert.equal(entry.reps, '8');
    clearTimeout(box._trustedProgressionRetryTimer); // T676: background recovery is now bounded and covered with a deterministic clock separately.
  }
});

const trigger = require('../api/autonomous-progression-trigger');
function response() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; return this; } };
}
test('T671 server correlates authentication rejection and disarmed flags without reading training evidence', async () => {
  const logs = [];
  const db = { runTransaction: async () => { throw Error('must not read'); } };
  const req = { method: 'POST', headers: { authorization: 'Bearer synthetic-credential' }, body: { planId: 'synthetic-plan' } };
  for (const rejected of [true, false]) {
    const res = response();
    await trigger.makeHandler({ db, verifyIdToken: async () => { if (rejected) throw Error('private-auth-detail'); return { uid: 'synthetic-athlete' }; },
      log: line => logs.push(JSON.parse(line)) })(req, res);
    const event = logs.at(-1);
    assert.equal(res.statusCode, rejected ? 401 : 202);
    assert.equal(event.authentication, rejected ? 'REJECTED' : 'VERIFIED');
    assert.equal(event.requestId, res.headers['x-vdsen-progression-request-id']);
    assert.match(event.requestId, /^[a-f0-9-]{36}$/);
    assert.equal(event.processingEnabled, false); assert.equal(event.numericApplyEnabled, false);
    assert.ok(!JSON.stringify(event).includes('synthetic-')); assert.ok(!JSON.stringify(event).includes('private-'));
  }
  assert.notEqual(logs[0].requestId, logs[1].requestId);
});
test('T671 processing exceptions are categorized and redacted; later authentic calls are still handled', async () => {
  for (const [code, category] of [[10, 'CONTENTION'], [14, 'UNAVAILABLE'], [4, 'DEADLINE'], [7, 'PERMISSION_DENIED'], ['permission-denied', 'PERMISSION_DENIED'], [3, 'INVALID_ARGUMENT'], [5, 'NOT_FOUND'], [9, 'FAILED_PRECONDITION'], [16, 'UNAUTHENTICATED'], ['constructor', 'PROCESSING'], ['__proto__', 'PROCESSING'], [undefined, 'PROCESSING']]) {
    const logs = [], db = { runTransaction: async () => { throw Object.assign(Error('private-training-and-token-detail'), { code }); } };
    const handler = trigger.makeHandler({ db, enabled: true, numericApplyEnabled: true, verifyIdToken: async () => ({ uid: 'synthetic-athlete' }), log: line => logs.push(JSON.parse(line)) });
    for (let i = 0; i < 2; i++) {
      const res = response(); await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic-credential' }, body: { planId: 'synthetic-plan' } }, res);
      assert.equal(res.statusCode, 500); assert.equal(logs.at(-1).errorCategory, category);
      assert.equal(logs.at(-1).failureStage, 'MATERIALIZATION');
      assert.deepEqual(res.body, { error: 'PROGRESSION_PROCESSING_FAILED' });
      assert.equal(logs.at(-1).requestId, res.headers['x-vdsen-progression-request-id']);
      assert.ok(!JSON.stringify(logs).includes('private-')); assert.ok(!JSON.stringify(logs).includes('synthetic-'));
    }
  }
});
test('T671 diagnostic sink failure does not alter the closed gate or response', async () => {
  const res = response();
  await trigger.makeHandler({ verifyIdToken: async () => ({ uid: 'synthetic-athlete' }), log: () => { throw Error('sink failed'); } })(
    { method: 'POST', headers: { authorization: 'Bearer synthetic-credential' }, body: { planId: 'synthetic-plan' } }, res);
  assert.equal(res.statusCode, 202); assert.equal(res.body.status, 'DISARMED');
});

test('activation 500 and 409 correlate only server-generated request IDs and fixed categories', async () => {
  const events = [];
  for (const failure of [true, false]) {
    const res = response();
    const doc = (data) => ({ get: async () => ({ exists: true, data: () => data }) });
    const docs = {
      coaches: { uid: 'private-coach' },
      clients: { coachId: 'private-coach', activePlanId: 'private-other-plan' },
      plans: { coachId: 'private-coach', clientId: 'private-client' },
    };
    const db = { collection: name => ({ doc: () => {
      if (failure) throw Object.assign(Error('private details'), { code: 7 });
      return doc(docs[name]);
    } }) };
    await trigger.makeHandler({ db, verifyIdToken: async () => ({ uid: 'private-coach' }),
      commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['private-client'], inactiveUids: [] },
      log: line => events.push(JSON.parse(line)),
    })({ method: 'POST', headers: { authorization: 'Bearer private-token', 'x-vdsen-progression-request-id': 'private-header' },
      query: { action: 'plan-activation-sync' }, body: { clientId: 'private-client', planId: 'private-requested-plan' } }, res);
    assert.deepEqual(events.at(-1), { event: 'VDSEN_PLAN_ACTIVATION_SYNC',
      requestId: res.headers['x-vdsen-progression-request-id'], httpStatus: failure ? 500 : 409,
      errorCategory: failure ? 'PERMISSION_DENIED' : 'ACTIVE_PLAN_MISMATCH' });
    assert.match(events.at(-1).requestId, /^[a-f0-9-]{36}$/);
  }
  assert.notEqual(events[0].requestId, events[1].requestId);
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test('activation status GET correlates 409 and runtime 500 without logging request data', async () => {
  for (const failed of [false, true]) {
    const res = response();
    const logs = [];
    const handler = trigger.makeHandler({
      verifyIdToken: async () => ({ uid: 'private-coach' }),
      db: { collection: () => ({ doc: () => ({ collection: () => ({}), get: async () => {
        if (failed) throw Object.assign(new Error('private exception'), { code: 7 });
        return { exists: true, data: () => ({ coachId: 'private-coach' }) };
      } }) }) },
      log: line => logs.push(JSON.parse(line)),
    });
    await handler({ method: 'GET', query: { check: 'plan-activation-status', clientId: 'private-client' },
      headers: { authorization: 'Bearer private-token' } }, res);
    assert.deepEqual(logs, [{ event: 'VDSEN_PLAN_ACTIVATION_STATUS', requestId: res.headers['x-vdsen-progression-request-id'],
      httpStatus: failed ? 500 : 409, errorCategory: failed ? 'PERMISSION_DENIED' : 'ACTIVE_PLAN_REQUIRED' }]);
    assert.match(logs[0].requestId, /^[a-f0-9-]{36}$/);
    const { summarizeRuntimeLogs } = require('../scripts/release/vercel-runtime-log-diag.cjs');
    const [evidence] = summarizeRuntimeLogs([{ requestPath: '/api/autonomous-progression-trigger?check=plan-activation-status',
      message: JSON.stringify(logs[0]) }]);
    assert.deepEqual(evidence.structuredTrigger, logs[0]);
    assert.doesNotMatch(JSON.stringify(logs), /private/);
  }
});


test('activation sync correlates real isolated V2 validation failures without changing public 409 codes', async () => {
  const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture');
  const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { summarizeRuntimeLogs } = require('../scripts/release/vercel-runtime-log-diag.cjs');
  const cases = [
    ['V2_REQUEST_CLIENT_INVALID', (docs, uid) => { docs['clients/' + uid].status = 'inactive'; }],
    ['V2_REQUEST_PLAN_INVALID', docs => { docs['plans/plan'].status = 'suspended'; }],
    ['V2_REQUEST_WINDOW_INVALID', docs => { docs['plans/plan'].weeks = 0; }],
    ['PERMISSION_DENIED', null],
  ];
  const ids = new Set();
  const clientId = 'synthetic-client';
  for (const [category, changeOnTransaction] of cases) {
    const { docs, input } = fixture();
    docs['clients/' + clientId] = docs['clients/client'];
    delete docs['clients/client'];
    docs['plans/plan'].clientId = clientId;
    docs['logs/' + clientId] = docs['logs/client'];
    docs['logs/' + clientId + '/mesos/plan'] = docs['logs/client/mesos/plan'];
    docs['plans/plan'].updatedAt = '2026-01-01T10:00:00Z';
    docs['releaseControl/autonomousProgression_cohort_cohort-01'].expiresAt = '2026-01-02T00:00:00Z';
    delete docs['releaseControl/numericPilotGlobalLock'];
    // Route reads use a valid snapshot; the V2 transaction sees the simulated dependency failure or divergent record.
    const transactionalDocs = structuredClone(docs);
    if (changeOnTransaction) changeOnTransaction(transactionalDocs, clientId);
    const db = fakeDb(transactionalDocs);
    const collection = path => ({ doc: id => {
      const fullPath = path + '/' + id;
      return { collection: name => collection(fullPath + '/' + name),
        get: async () => ({ exists: Object.hasOwn(docs, fullPath), data: () => structuredClone(docs[fullPath]) }) };
    } });
    if (!changeOnTransaction) db.runTransaction = async () => { throw Object.assign(new Error('private permission detail'), { code: 7 }); };
    const res = response(), logs = [];
    const handler = trigger.makeHandler({ db: { ...db, collection }, createV2Request,
      verifyIdToken: async () => ({ uid: 'coach' }),
      commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: [clientId], inactiveUids: [] },
      singleCoachDynamicOnboarding: true, autoRenewalEnabled: true, autoRenewalMode: 'general', runtimeSha: 'a'.repeat(40),
      dispatchRenewalWorkflow: () => assert.fail('A rejected transaction must never dispatch'),
      clock: () => new Date(input.clock()).toISOString(), log: raw => logs.push(raw),
    });
    await handler({ method: 'POST', query: { action: 'plan-activation-sync' },
      headers: { authorization: 'Bearer private-token', 'x-vdsen-progression-request-id': requestId },
      body: { clientId, planId: 'plan' } }, res);
    const [evidence] = summarizeRuntimeLogs([{ requestPath: '/api/autonomous-progression-trigger?action=plan-activation-sync', message: logs[0] }]);
    assert.equal(res.statusCode, 409, category + ": " + (res.body.errorCode || res.body.error || res.body.status));
    assert.equal(res.body.errorCode, changeOnTransaction ? 'V2_REQUEST_FAILED' : 'PERMISSION_DENIED');
    assert.equal(res.body.numericApplyAuthorized, false);
    assert.equal(evidence.structuredTrigger.errorCategory, category);
    assert.equal(evidence.structuredTrigger.requestId, res.headers['x-vdsen-progression-request-id']);
    assert.notEqual(evidence.structuredTrigger.requestId, requestId);
    ids.add(evidence.structuredTrigger.requestId);
    assert.doesNotMatch(JSON.stringify(logs), /private-token|private permission detail|clientId|planId|operationId/);
    assert.deepEqual(db.docs, transactionalDocs);
  }
  assert.equal(ids.size, cases.length);
});
