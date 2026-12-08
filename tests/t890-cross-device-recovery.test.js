'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc } = require('./helpers/coach-assign-harness.js');
const { makeStatusHandler, validateNewPlanForEngine } = require('../api/_planActivationSync.js');

function createSharedBackend(initialDocs = {}) {
  const docs = structuredClone(initialDocs);
  const ops = {};
  const snap = (id, val, refPath) => ({
    id,
    exists: val !== undefined,
    ...(refPath ? { ref: { path: refPath } } : {}),
    data: () => (val === undefined ? undefined : structuredClone(val)),
  });
  const db = {
    collection(name) {
      if (name === 'releaseControl') {
        return {
          doc: () => ({
            collection: () => ({
              where(field, op, value) {
                return {
                  limit(n) {
                    return {
                      async get() {
                        const rows = Object.entries(ops).filter(([, d]) => {
                          if (field === 'clientId') return op === '==' && d.clientId === value;
                          if (field === 'scope.clientIds') return op === 'array-contains' && d.scope && Array.isArray(d.scope.clientIds) && d.scope.clientIds.includes(value);
                          return false;
                        }).slice(0, n).map(([id, d]) => snap(id, d));
                        return { size: rows.length, docs: rows };
                      },
                    };
                  },
                };
              },
              doc: (id) => ({ get: async () => snap(id, ops[id]) }),
            }),
          }),
        };
      }
      return {
        doc: (id) => ({
          get: async () => snap(name + '/' + id, docs[name + '/' + id], name + '/' + id),
          collection: (sub) => ({
            doc: (subId) => ({
              get: async () => snap(subId, docs[name + '/' + id + '/' + sub + '/' + subId]),
            }),
          }),
        }),
      };
    },
  };
  return { docs, ops, db };
}

function createIndependentBrowser(backend, opts = {}) {
  const ls = { ...(opts.initialStorage || {}) };
  const storage = {
    getItem: (k) => (k in ls ? ls[k] : null),
    setItem: (k, v) => { ls[k] = String(v); },
    removeItem: (k) => { delete ls[k]; },
  };
  const target = { textContent: '' };
  const btn = {
    hidden: true,
    disabled: true,
    _hiddenClass: true,
    classList: { toggle: (cls, force) => { if (cls === 'hidden') btn._hiddenClass = !!force; } },
  };
  const syncCalls = [];
  const statusHandler = makeStatusHandler({
    db: backend.db,
    verifyIdToken: async () => ({ uid: opts.coachUid || 'coach' }),
    ...(opts.handlerDeps || {}),
  });
  const fetch = async (url) => {
    const parsed = new URL('https://vdsen.local' + url);
    const query = Object.fromEntries(parsed.searchParams.entries());
    const res = {
      statusCode: 200,
      body: null,
      setHeader() {},
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    await statusHandler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query }, res);
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      json: async () => structuredClone(res.body),
    };
  };
  const ctx = {
    Date, Object, Array, Number, String, Boolean, JSON, Promise, console, encodeURIComponent,
    localStorage: storage,
    currentCoach: { uid: opts.coachUid || 'coach' },
    _detailClientId: opts.clientId || 'client',
    _detailClientData: { activePlanId: opts.planId || 'plan-new' },
    auth: { currentUser: { uid: opts.coachUid || 'coach', getIdToken: async () => 'synthetic' } },
    db: {},
    doc: (_db, ...segs) => segs.join('/'),
    runTransaction: async (_db, fn) => fn({
      get: async (ref) => ({
        exists: () => backend.docs[ref] !== undefined,
        data: () => structuredClone(backend.docs[ref]),
      }),
      set: (ref, value) => { backend.docs[ref] = structuredClone(value); },
    }),
    fetch: opts.fetch || fetch,
    document: {
      getElementById: (id) => {
        if (id === 'clientIntegrationState') return target;
        if (id === 'clientIntegrationRecoverBtn') return btn;
        return null;
      },
    },
    _syncPlanEngineAfterActivation: async (clientId, planId) => {
      syncCalls.push([clientId, planId]);
      return opts.onSync ? opts.onSync(clientId, planId) : { status: 'QUEUED', engineState: 'AUTHORIZATION_PREPARING', numericApplyAuthorized: false, operationId: 'op-sync-1' };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(
    [
      'const _ASSIGN_JOURNAL = "vdsen_assign_journal_v1";',
      'let _recoveringIntegrationKey = null;',
      fnSrc('_journalRead'),
      fnSrc('_journalWrite'),
      fnSrc('_assignJournalClearByPlan'),
      fnSrc('_matchingInitializedLogs'),
      fnSrc('_hasVerifiedLogPredecessor'),
      fnSrc('_recoverAmbiguousLogInitialization'),
      fnSrc('_showActivePlanIntegrationState'),
      fnSrc('_recoverActivePlanIntegration'),
    ].join('\n'),
    ctx
  );
  return { ctx, ls, target, btn, syncCalls };
}

const samplePlan = {
  coachId: 'coach',
  clientId: 'client',
  status: 'active',
  updatedAt: '2026-01-01T00:00:00.000Z',
  days: [{ exercises: [{ prescriptionExerciseId: 'pid-1', sets: [{}] }] }],
};
const planCheck = validateNewPlanForEngine(samplePlan);

test('cross-device recovery after lost ACK on virgin client initializes logs and dispatches sync once', async () => {
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
  });
  const browserA = createIndependentBrowser(backend);
  browserA.ls.vdsen_assign_journal_v1 = JSON.stringify({
    'import:client:abc': { coach: 'coach', planId: 'plan-new', at: Date.now(), logInitializationPending: true },
  });

  // Browser B has completely empty localStorage.
  const browserB = createIndependentBrowser(backend, {
    onSync: () => ({ status: 'AUTHORIZED_VERIFIED', engineState: 'MOTOR_INTEGRATED_AUTHORIZED', numericApplyAuthorized: true }),
  });
  await browserB.ctx._showActivePlanIntegrationState('client', 'plan-new', 'coach');
  assert.equal(browserB.target.textContent, 'Integración sin estado verificable.');
  assert.equal(browserB.btn.hidden, false);

  const res = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(res.ok, true);
  assert.equal(res.stage, 'RECOVERED_VERIFIED');
  assert.equal(res.dispatched, true);
  assert.deepEqual(browserB.syncCalls, [['client', 'plan-new']]);
  assert.equal(backend.docs['logs/client'].planId, 'plan-new');
  assert.equal(backend.docs['logs/client/mesos/plan-new'].planId, 'plan-new');
  assert.equal(browserB.target.textContent, 'Plan activo · motor integrado.');
  assert.equal(browserB.btn.hidden, true);
});

test('cross-device recovery on renewal preserves verified archive and carries exerciseHistory forward', async () => {
  const oldLog = {
    planId: 'plan-old',
    currentWeek: 4,
    entries: { log_1: { reps: 10, carga: 80 } },
    exerciseHistory: { 'pid-1': [{ load: 80, reps: 10 }] },
    exerciseUnits: { 'pid-1': 'kg' },
  };
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
    'logs/client': oldLog,
    'logs/client/mesos/plan-old': structuredClone(oldLog),
  });
  const browserB = createIndependentBrowser(backend);
  const res = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(res.ok, true);
  assert.equal(res.dispatched, true);
  assert.deepEqual(backend.docs['logs/client/mesos/plan-old'], oldLog);
  assert.equal(backend.docs['logs/client'].planId, 'plan-new');
  assert.equal(backend.docs['logs/client/mesos/plan-new'].planId, 'plan-new');
  assert.deepEqual(backend.docs['logs/client'].exerciseHistory, oldLog.exerciseHistory);
});

test('cross-device recovery refuses to overwrite unarchived root log and dispatches zero syncs', async () => {
  const unarchived = {
    planId: 'plan-old',
    currentWeek: 2,
    entries: { log_1: { reps: 8 } },
    exerciseHistory: {},
    exerciseUnits: {},
  };
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
    'logs/client': unarchived,
  });
  const browserB = createIndependentBrowser(backend);
  const res = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(res.ok, false);
  assert.equal(res.stage, 'LOG_INIT_PENDING');
  assert.equal(res.dispatched, false);
  assert.deepEqual(browserB.syncCalls, []);
  assert.deepEqual(backend.docs['logs/client'], unarchived);
  assert.equal(backend.docs['logs/client/mesos/plan-new'], undefined);
});

test('repeated recovery on populated active plan never reinitializes logs and skips duplicate dispatch when in-flight', async () => {
  const populated = {
    planId: 'plan-new',
    currentWeek: 2,
    entries: { log_1_0_0_s0: { reps: 12, carga: 50 } },
    exerciseHistory: { 'pid-1': [{ load: 50 }] },
    exerciseUnits: { 'pid-1': 'kg' },
  };
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
    'logs/client': populated,
    'logs/client/mesos/plan-new': structuredClone(populated),
  });
  backend.ops['op-inflight-1'] = {
    operationId: 'op-inflight-1',
    clientId: 'client',
    coachUid: 'coach',
    planId: 'plan-new',
    status: 'QUEUED',
    planUpdatedAt: samplePlan.updatedAt,
    pids: planCheck.pids,
    pidsHash: planCheck.pidsHash,
    pidCount: planCheck.pidCount,
  };
  const browserB = createIndependentBrowser(backend);
  const res = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(res.ok, true);
  assert.equal(res.stage, 'ALREADY_IN_FLIGHT');
  assert.equal(res.dispatched, false);
  assert.deepEqual(browserB.syncCalls, []);
  assert.deepEqual(backend.docs['logs/client'], populated);
  assert.deepEqual(backend.docs['logs/client/mesos/plan-new'], populated);
});

test('V2 DISCOVERED_UNVERIFIED never claims authorization and never dispatches duplicate sync', async () => {
  const log = { planId: 'plan-new', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
    'logs/client': log,
    'logs/client/mesos/plan-new': structuredClone(log),
  });
  backend.ops['v2-op-1'] = {
    operationId: 'v2-op-1',
    bindingVersion: 2,
    coachUid: 'coach',
    cohortId: 'cohort-01',
    status: 'RESERVED',
    renewalStatus: 'RENEWED_VERIFIED',
    scope: { clientIds: ['client'] },
    windows: { client: { planId: 'plan-new', pidCount: 1 } },
  };
  const browserB = createIndependentBrowser(backend, {
    handlerDeps: {
      resolveScopedV2Discovery: () => ({
        ok: true,
        state: 'DISCOVERED_UNVERIFIED',
        operationId: 'v2-op-1',
        operationStatus: 'RESERVED',
        renewalStatus: 'RENEWED_VERIFIED',
      }),
    },
  });
  const res = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(res.ok, true);
  assert.equal(res.stage, 'ALREADY_IN_FLIGHT');
  assert.equal(res.dispatched, false);
  assert.deepEqual(browserB.syncCalls, []);
  assert.equal(browserB.target.textContent, 'Plan activo · integración pendiente.');
});

test('ambiguous or rollback-required operations fail closed and switching client prevents UI leak', async () => {
  const log = { planId: 'plan-new', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const backend = createSharedBackend({
    'clients/client': { coachId: 'coach', activePlanId: 'plan-new' },
    'plans/plan-new': samplePlan,
    'logs/client': log,
    'logs/client/mesos/plan-new': structuredClone(log),
  });
  backend.ops['op-1'] = {
    operationId: 'op-1', clientId: 'client', coachUid: 'coach', planId: 'plan-new',
    status: 'QUEUED', planUpdatedAt: samplePlan.updatedAt, pids: planCheck.pids, pidsHash: planCheck.pidsHash, pidCount: planCheck.pidCount,
  };
  backend.ops['op-2'] = {
    operationId: 'op-2', clientId: 'client', coachUid: 'coach', planId: 'plan-new',
    status: 'QUEUED', planUpdatedAt: samplePlan.updatedAt, pids: planCheck.pids, pidsHash: planCheck.pidsHash, pidCount: planCheck.pidCount,
  };
  const browserB = createIndependentBrowser(backend);
  const amb = await browserB.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  assert.equal(amb.ok, false);
  assert.equal(amb.stage, 'BLOCKED_DISCOVERY');
  assert.equal(amb.dispatched, false);
  assert.deepEqual(browserB.syncCalls, []);

  // Client switch mid-flight must not overwrite the new client's UI status
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  const switched = createIndependentBrowser(backend, {
    fetch: () => new Promise(resolve => { release = resolve; started(); }),
  });
  const inflight = switched.ctx._recoverActivePlanIntegration('client', 'plan-new', 'coach');
  await ready;
  switched.ctx._detailClientId = 'another-client';
  switched.target.textContent = 'another client status';
  release({ ok: false, status: 404, json: async () => ({ error: 'OPERATION_NOT_FOUND' }) });
  await inflight;
  assert.equal(switched.target.textContent, 'another client status');
});
