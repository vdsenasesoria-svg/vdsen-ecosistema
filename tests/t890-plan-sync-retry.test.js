'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./helpers/coach-assign-harness.js');

test('confirmed plan with failed log initialization remains pending and cannot duplicate on retry', async () => {
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
    'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' } });
  h.ctx._initNewPlanWeekOne = async () => 'PENDING';
  h.ctx._recoverAmbiguousLogInitialization = async () => 'PENDING';
  let syncCalls = 0;
  h.ctx._syncPlanEngineAfterActivation = async () => { syncCalls++; return { engineState: 'AUTHORIZATION_PENDING' }; };
  const req = { kind: 'import', sourceKey: 'same', clientId: 'cl1', expectedPrevPlanId: 'old-plan',
    explicitPlanId: 't883-abcdefgh', buildPlanDoc: () => ({ clientId: 'cl1', coachId: 'c1', status: 'active' }) };
  await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  const snapshot = structuredClone(h.st.data);
  await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.deepEqual(h.st.data, snapshot);
  assert.equal(syncCalls, 0, 'pending log initialization must not dispatch motor synchronization');
});

test('unknown or unavailable initialization never dispatches engine synchronization', async () => {
  for (const init of [undefined, async () => undefined, async () => null, async () => 'UNKNOWN']) {
    const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
      'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' } });
    h.ctx._initNewPlanWeekOne = init;
    let syncCalls = 0; h.ctx._syncPlanEngineAfterActivation = async () => { syncCalls++; };
    await assert.rejects(h.ctx._assignPlanTxn({ kind: 'import', sourceKey: 'synthetic', clientId: 'cl1',
      expectedPrevPlanId: 'old-plan', buildPlanDoc: () => ({ clientId: 'cl1', coachId: 'c1', status: 'active' }) }),
    e => e.assignCode === 'LOG_INIT_PENDING');
    assert.equal(syncCalls, 0);
  }
});

test('reconciles an already assigned plan after an ambiguous activation without rewriting it', async () => {
  const planId = 't883-abcdefgh';
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: planId },
    ['plans/' + planId]: { coachId: 'c1', clientId: 'cl1', status: 'active', marker: 'preserved' } });
  const before = structuredClone(h.st.data), calls = [];
  h.ctx._syncPlanEngineAfterActivation = async (uid, pid) => { calls.push([uid, pid]); return { engineState: 'AUTHORIZATION_PENDING' }; };
  h.ctx._initNewPlanWeekOne = async () => { throw new Error('must not initialize on retry'); };
  h.ctx._recoverAmbiguousLogInitialization = async () => 'READY';
  const result = await h.ctx._assignPlanTxn({ kind: 'import', sourceKey: 'same', clientId: 'cl1', explicitPlanId: planId,
    buildPlanDoc() { throw new Error('must not rewrite plan'); } });
  assert.equal(result.outcome, 'ALREADY_ASSIGNED');
  assert.deepEqual(calls, [['cl1', planId]]);
  assert.deepEqual(h.st.data, before);
});

test('lost activation acknowledgement can leave log initialization pending; retry preserves existing records', async () => {
  const oldLog = { planId: 'old-plan', entries: { log_1: { reps: 8 } } };
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
    'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' }, 'logs/cl1': oldLog });
  const sync = [], init = [];
  h.ctx._initNewPlanWeekOne = async (...args) => { init.push(args); return 'READY'; };
  h.ctx._recoverAmbiguousLogInitialization = async () => 'PENDING';
  h.ctx._syncPlanEngineAfterActivation = async (...args) => { sync.push(args); };
  const req = { kind: 'import', sourceKey: 'same', clientId: 'cl1', expectedPrevPlanId: 'old-plan',
    explicitPlanId: 't883-abcdefgh', buildPlanDoc: () => ({ clientId: 'cl1', coachId: 'c1', status: 'active' }) };
  h.st.hooks.failCommit = new Error('ack lost'); h.st.hooks.applyThenFail = true;
  await assert.rejects(h.ctx._assignPlanTxn(req), /ack lost/);
  assert.equal(init.length, 0, 'post-commit initializer did not run after lost acknowledgement');
  h.st.hooks.failCommit = null;
  await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.equal(init.length, 0, 'existing behavior leaves initialization unresolved');
  const afterRetry = structuredClone(h.st.data);
  await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.deepEqual(h.st.data, afterRetry, 'third attempt does not create another plan or rewrite the log');
  assert.deepEqual(sync, [], 'pending initialization does not dispatch synchronization');
  assert.deepEqual(h.st.data['logs/cl1'], oldLog, 'retry must not alter historical evidence');
  const saved = JSON.parse(h.ls.vdsen_assign_journal_v1);
  assert.ok(Object.values(saved).some(x => x.planId === 't883-abcdefgh' && x.logInitializationPending === true));
  for (const value of Object.values(saved)) value.at = 0;
  h.ls.vdsen_assign_journal_v1 = JSON.stringify(saved);
  await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.deepEqual(h.st.data, afterRetry, 'pending entry must not expire into a duplicate plan');
  h.ctx._recoverAmbiguousLogInitialization = async () => 'READY';
  h.ctx._syncPlanEngineAfterActivation = async () => ({ status: 'AUTHORIZED_VERIFIED', numericApplyAuthorized: true });
  const resolved = await h.ctx._assignPlanTxn(req);
  assert.equal(resolved.logInitialization, 'READY');
  const next = await h.ctx._assignPlanTxn({ ...req, explicitPlanId: null, expectedPrevPlanId: 't883-abcdefgh' });
  assert.notEqual(next.planId, 't883-abcdefgh', 'after resolution an intentional renewal remains possible');
});

test('a failed or queued sync retains the same assignment across browser reload and retry', async () => {
  for (const syncResult of [null, { status: 'RENEWAL_FAILED' }, { status: 'QUEUED', operationId: 'synthetic' }]) {
    const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
      'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' } });
    h.ctx._syncPlanEngineAfterActivation = async () => syncResult;
    const req = { kind: 'import', sourceKey: 'synthetic', clientId: 'cl1', expectedPrevPlanId: 'old-plan',
      buildPlanDoc: () => ({ coachId: 'c1', clientId: 'cl1', status: 'active' }) };
    const first = await h.ctx._assignPlanTxn(req);
    assert.equal(first.integrationVerified, false);
    assert.ok(Object.values(JSON.parse(h.ls.vdsen_assign_journal_v1)).some(e => e.planId === first.planId));
    const reloaded = harness({}, { st: h.st, ls: h.ls });
    reloaded.ctx._syncPlanEngineAfterActivation = async () => syncResult;
    const retry = await reloaded.ctx._assignPlanTxn(req);
    assert.equal(retry.planId, first.planId);
    assert.equal(retry.outcome, 'ALREADY_ASSIGNED');
    assert.equal(Object.keys(h.st.data).filter(k => k.startsWith('plans/auto')).length, 1);
  }
});

test('unavailable journal rejects activation before writing any plan or client', async () => {
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
    'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' } });
  h.ctx.localStorage.setItem = () => { throw new Error('storage denied'); };
  const before = structuredClone(h.st.data);
  await assert.rejects(h.ctx._assignPlanTxn({ kind: 'import', sourceKey: 'source', clientId: 'cl1',
    expectedPrevPlanId: 'old-plan', buildPlanDoc: () => ({ status: 'active' }) }), e => e.assignCode === 'JOURNAL_UNAVAILABLE');
  assert.deepEqual(h.st.data, before);
  assert.equal(h.st.log.commits, 0);
});

test('intermittent journal write failure after lost ACK retains precommitted block', async () => {
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: 'old-plan' },
    'plans/old-plan': { coachId: 'c1', clientId: 'cl1', status: 'active' },
    'logs/cl1': { planId: 'old-plan', entries: { log_1: { reps: 8 } } } });
  h.ctx._recoverAmbiguousLogInitialization = async () => 'PENDING';
  h.ctx._syncPlanEngineAfterActivation = async () => {};
  const req = { kind: 'import', sourceKey: 'same', clientId: 'cl1', expectedPrevPlanId: 'old-plan',
    explicitPlanId: 't883-abcdefgh', buildPlanDoc: () => ({ clientId: 'cl1', coachId: 'c1', status: 'active' }) };
  h.st.hooks.failCommit = new Error('ack lost'); h.st.hooks.applyThenFail = true;
  await assert.rejects(h.ctx._assignPlanTxn(req), /ack lost/);
  h.st.hooks.failCommit = null;
  h.ctx.localStorage.setItem = () => { throw new Error('intermittent storage denial'); };
  const afterAck = structuredClone(h.st.data);
  for (let i = 0; i < 2; i++) await assert.rejects(h.ctx._assignPlanTxn(req), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.deepEqual(h.st.data, afterAck, 'no extra plan or overwritten history');
  const saved = JSON.parse(h.ls.vdsen_assign_journal_v1);
  assert.ok(Object.values(saved).some(x => x.logInitializationPending === true && x.planId === 't883-abcdefgh'));
});

test('legacy unmarked journal cannot proceed if safety marker cannot be persisted', async () => {
  const planId = 't883-abcdefgh';
  const h = harness({ 'clients/cl1': { coachId: 'c1', activePlanId: planId },
    ['plans/' + planId]: { coachId: 'c1', clientId: 'cl1', status: 'active' } });
  const key = h.ctx._assignOpKey('import', 'same', 'cl1');
  h.ls.vdsen_assign_journal_v1 = JSON.stringify({ [key]: { coach: 'c1', planId, at: Date.now() } });
  h.ctx.localStorage.setItem = () => { throw new Error('intermittent storage denial'); };
  const before = structuredClone(h.st.data);
  await assert.rejects(h.ctx._assignPlanTxn({ kind: 'import', sourceKey: 'same', clientId: 'cl1',
    explicitPlanId: planId, buildPlanDoc: () => ({ status: 'active' }) }), e => e.assignCode === 'JOURNAL_UNAVAILABLE');
  assert.deepEqual(h.st.data, before);
  assert.equal(h.st.log.commits, 0);
});
