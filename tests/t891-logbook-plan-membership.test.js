'use strict';
// T891 prevention: a plan-bound logbook may only hold that plan's execution records. Applies to every client (no UID exceptions):
// App Coach never declares READY for a mirror of another mesocycle's records, App Cliente never saves in-memory LOGS of one plan
// under another plan's id, and the engine mirror contract checks plan membership whenever the plan is known.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const C = require('../api/_numericPilotContract.js');
const { isValidLogMirrorPair, classifyClosedAlignmentLogState } = require('../scripts/pilot/operational-source-migration.cjs');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

const ROOT = path.join(__dirname, '..');
const CLIENT_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
const COACH_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');

function clientFn(name) {
  let idx = CLIENT_HTML.indexOf('async function ' + name + '(');
  if (idx < 0) idx = CLIENT_HTML.indexOf('function ' + name + '(');
  assert.ok(idx >= 0, 'missing ' + name);
  let depth = 0;
  for (let i = CLIENT_HTML.indexOf('{', idx); i < CLIENT_HTML.length; i++) {
    if (CLIENT_HTML[i] === '{') depth++;
    else if (CLIENT_HTML[i] === '}' && --depth === 0) return CLIENT_HTML.slice(idx, i + 1);
  }
  throw new Error('unterminated ' + name);
}

const NEW = 'fictional-new-plan', OLD = 'fictional-old-plan';
const planDoc = (pids) => ({ clientId: 'fictional-client', coachId: 'coach-1', status: 'active',
  days: [{ dayIndex: 0, exercises: pids.map(pid => ({ exerciseName: 'E ' + pid, prescriptionExerciseId: pid })) }] });
const foreignEntries = () => ({
  log_2_0_0_s1: { carga: 50, reps: 8, done: true, prescriptionExerciseId: 'old-pid-1' },
  done_2_0: true,
  progrec_2_0: { recommendations: [{ prescriptionExerciseId: 'old-pid-1' }] },
});
const mirror = (entries, week = 2) => ({ planId: NEW, currentWeek: week, entries, exerciseHistory: { '__pid__old-pid-1': { load: '50' } }, exerciseUnits: {} });

test('T891-P.1 contract: foreign execution records are detected by PID; legacy PID-less records are not judged', () => {
  const entries = Object.assign(foreignEntries(), { log_1_0_0_s1: { reps: 10 }, log_1_0_1_s1: { prescriptionExerciseId: 'new-pid-1' },
    log_1_0_2_s1: { prescriptionExerciseId: 'new-pid-1', executionExerciseId: 'other-pid' } });
  assert.deepEqual(C.foreignExecutionEntries(entries, ['new-pid-1']), ['log_1_0_2_s1', 'log_2_0_0_s1', 'progrec_2_0']);
  assert.deepEqual(C.foreignExecutionEntries(entries, new Set(['new-pid-1', 'old-pid-1', 'other-pid'])), []);
  assert.deepEqual(C.foreignExecutionEntries(null, ['x']), []);
});

test('T891-P.2 contract: a structurally valid mirror of another mesocycle is invalid once the plan PIDs are known', () => {
  const root = mirror(foreignEntries()), meso = mirror(foreignEntries());
  assert.equal(isValidLogMirrorPair(NEW, root, meso), true, 'structure alone (legacy callers) is unchanged');
  assert.equal(isValidLogMirrorPair(NEW, root, meso, ['new-pid-1']), false);
  assert.equal(isValidLogMirrorPair(NEW, root, meso, ['new-pid-1', 'old-pid-1']), true);
  assert.equal(isValidLogMirrorPair(NEW, mirror({}, 1), mirror({}, 1), ['new-pid-1']), true, 'an empty week-1 logbook is always valid');
  assert.equal(classifyClosedAlignmentLogState({ activePlanId: NEW, root, meso, planPids: ['new-pid-1'] }).status === 'CONFIRMED_MIRROR', false);
  assert.equal(classifyClosedAlignmentLogState({ activePlanId: NEW, root, meso, planPids: ['old-pid-1'] }).status, 'CONFIRMED_MIRROR');
});

function coachCtx(store) {
  let writes = 0;
  const runTransaction = async (_db, fn) => fn({
    get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
    set: () => { writes++; },
  });
  const src = ['_matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_recoverAmbiguousLogInitialization'].map(fnSrc).join('\n') +
    '\nreturn { _recoverAmbiguousLogInitialization };';
  const f = new Function('db', 'doc', 'runTransaction', 'currentCoach', src)({}, (_d, ...p) => p.join('/'), runTransaction, { uid: 'coach-1' });
  return { f, writes: () => writes, diag: () => (globalThis._lastLogInitDiagnostic || {}).code || null };
}

test('T891-P.3 App Coach: READY requires plan membership, for any client, with zero writes when refused', async () => {
  for (const uid of ['fictional-client', 'another-client', 'third-client']) {
    const base = [['clients/' + uid, { coachId: 'coach-1', activePlanId: NEW }],
      ['logs/' + uid, mirror(foreignEntries())], ['logs/' + uid + '/mesos/' + NEW, mirror(foreignEntries())]];
    const foreign = coachCtx(new Map([...base, ['plans/' + NEW, planDoc(['new-pid-1', 'new-pid-2'])]]));
    assert.equal(await foreign.f._recoverAmbiguousLogInitialization(uid, NEW), 'PENDING');
    assert.equal(foreign.diag(), 'FOREIGN_PLAN_EXECUTION_IN_LOGBOOK');
    assert.equal(foreign.writes(), 0);
    const missing = coachCtx(new Map(base));
    assert.equal(await missing.f._recoverAmbiguousLogInitialization(uid, NEW), 'PENDING');
    assert.equal(missing.diag(), 'ACTIVE_PLAN_MISSING');
    const own = coachCtx(new Map([...base, ['plans/' + NEW, planDoc(['new-pid-1', 'old-pid-1'])]]));
    assert.equal(await own.f._recoverAmbiguousLogInitialization(uid, NEW), 'READY', 'records of the plan itself stay READY');
    assert.equal(own.writes(), 0);
  }
});

test('T891-P.4 App Cliente: LOGS bound to another plan are never saved under the active plan', async () => {
  const warnings = [];
  const ctx = { console: { warn: (...a) => warnings.push(a.join(' ')) }, USER: { uid: 'fictional-client' }, FB: {}, LOGS: foreignEntries(),
    LOGS_PLAN_ID: OLD, ACTIVE_PLAN_ID: NEW, _effSesCache: null };
  vm.createContext(ctx);
  vm.runInContext(clientFn('_doSaveLogs'), ctx);
  assert.equal(await ctx._doSaveLogs(), false);
  assert.ok(warnings.some(w => w.includes('LOGS_PLAN_BINDING_MISMATCH')));
  // The on-device backup keeps the records under the plan they belong to.
  const stored = {};
  const bctx = { localStorage: { setItem: (k, v) => { stored[k] = JSON.parse(v); } }, LOGS: foreignEntries(), REAL_WEEK: 2, LOGS_PLAN_ID: OLD, ACTIVE_PLAN_ID: NEW,
    EXERCISE_UNITS: {}, EXERCISE_HISTORY: {}, Date, JSON };
  vm.createContext(bctx);
  vm.runInContext(clientFn('_writeLocalBackup'), bctx);
  bctx._writeLocalBackup();
  assert.equal(stored.vdsen_logs_backup.planId, OLD);
});

test('T891-P.5 App Cliente: an in-page plan switch flushes under the old plan before switching and rebinds after loading', () => {
  const load = clientFn('loadPlan');
  const fence = load.indexOf('if (ACTIVE_PLAN_ID && ACTIVE_PLAN_ID !== activePlanId) {');
  const switchAt = load.indexOf('ACTIVE_PLAN_ID = activePlanId; // registrar plan activo actual');
  assert.ok(fence > 0 && switchAt > fence, 'fence runs before ACTIVE_PLAN_ID moves');
  const fenceBody = load.slice(fence, switchAt);
  assert.ok(fenceBody.indexOf('LOGS_PLAN_ID = ACTIVE_PLAN_ID') < fenceBody.indexOf('await _doSaveLogs()'), 'pending save flushed while bound to its own plan');
  assert.ok(load.includes('LOGS_PLAN_ID   = activePlanId;   // T891'), 'clean week-1 state is bound to the new plan before it is saved');
  assert.ok(load.includes('if (_mySeq === _loadPlanSeq) LOGS_PLAN_ID = activePlanId;'), 'every load path rebinds LOGS to the loaded plan');
});

test('T891-P.6 prevention has no owner/UID-specific exceptions', () => {
  for (const src of [CLIENT_HTML, COACH_HTML, fs.readFileSync(path.join(ROOT, 'api/_numericPilotContract.js'), 'utf8')]) {
    const t891 = src.split('\n').filter(l => /T891/.test(l)).join('\n');
    assert.ok(t891.length > 0);
    assert.ok(!/z82EDPvsCaabfMN3eGAP3rpxeMt1|ACCREDITED_OWNER|githubActorId/.test(t891));
  }
});

// ── T891-P.7 cross-device isolation of the shared root log (real _doSaveLogs, in-memory Firestore with transactions) ─────────────
const { MERGE_HELPERS_SRC, withMergeSdk } = require('./helpers/client-log-merge.js');
function saveHarness({ rootPlanId, devicePlan, activePlanId = rootPlanId, txError = null, mesoRejects = false, noTransactions = false }) {
  const store = { 'clients/c1': { activePlanId }, 'logs/c1': { planId: rootPlanId, entries: { log_1_0_0_s1: { done: true, prescriptionExerciseId: 'new-pid-1', reps: 9 } } } };
  const setCalls = [], txSets = [], toasts = [];
  const setDoc = (ref, data) => { setCalls.push(ref); if (mesoRejects && ref.includes('/mesos/')) return Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    store[ref] = Object.assign({}, store[ref] || {}, { planId: data.planId }); return Promise.resolve(); };
  // T1077: the plan-bound mesocycle copy now commits inside the same transaction as the root. The harness keeps the two contracts apart: `txSets` = ROOT documents written by the
  // transaction, `setCalls` = every write of a mesocycle document (standalone or inside the transaction), so each assertion keeps its original meaning.
  const runTransaction = async (_db, fn) => {
    if (txError) throw Object.assign(new Error(txError), { code: txError });
    let deniedMeso = false;
    const r = await fn({ get: async (ref) => ({ exists: () => !!store[ref], data: () => structuredClone(store[ref]) }),
      set: (ref, data) => { if (ref.includes('/mesos/')) { setCalls.push(ref); if (mesoRejects) deniedMeso = true; } else txSets.push(ref); store[ref] = Object.assign({}, store[ref] || {}, { planId: data.planId }); } });
    if (deniedMeso) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
    return r;
  };
  const box = { USER: { uid: 'c1' }, ACTIVE_PLAN_ID: devicePlan, LOGS_PLAN_ID: devicePlan, LOGS: { log_1_0_0_s1: { done: true, prescriptionExerciseId: 'old-pid-1', reps: 12 } },
    REAL_WEEK: 2, EXERCISE_UNITS: {}, EXERCISE_HISTORY: {}, _saveLogsTimer: null, _logsReqSeq: 0, _logsAckedSeq: 0, _logsWriteInFlight: 0, _logsAuthorityUpdatedAt: 0,
    _rootLogUnbound: false, _sraSaveGeneration: 0, _sraPersisted: { version: 0, entries: {} }, console: { warn() {}, error() {} },
    document: { getElementById: () => ({ style: {} }), createElement: () => ({ style: {}, addEventListener() {} }), body: { appendChild() {} } },
    showToast: (m) => toasts.push(m), _showSaveOk() {}, _maybeConsumeOverlays() {}, _scheduleTrustedProgression() {}, _syncPending: 0, _WRITE_GRACE_MS: 500,
    _renderSyncBadge() {}, _deferredWriteFailed() {}, localStorage: { setItem() {} }, navigator: { onLine: true }, setTimeout, clearTimeout,
    FB: Object.assign({ db: {}, doc: (...a) => a.slice(1).join('/'), setDoc, FieldPath: withMergeSdk({}).FieldPath, deleteField: withMergeSdk({}).deleteField },
      noTransactions ? {} : { runTransaction }) };
  vm.createContext(box);
  vm.runInContext([MERGE_HELPERS_SRC, clientFn('_acceptSraPersisted'), clientFn('_guardedRootWrite'), clientFn('_fbWriteOrQueue'), clientFn('_writeLocalBackup'), clientFn('_doSaveLogs')].join('\n'), box);
  return { box, store, setCalls, txSets, toasts };
}

test('T891-P.7a a stale device (old plan) never relabels or overwrites the root the new plan owns; its records land in their own mesocycle', async () => {
  const h = saveHarness({ rootPlanId: NEW, devicePlan: OLD });
  assert.equal(await h.box._doSaveLogs(), true, 'the save is durable in the plan-bound mesocycle');
  assert.deepEqual(h.setCalls, ['logs/c1/mesos/' + OLD], 'only the old plan\'s own mesocycle is written');
  assert.deepEqual(h.txSets, [], 'the root is never written');
  assert.equal(h.store['logs/c1'].planId, NEW, 'root stays bound to the new plan');
  assert.equal(h.store['logs/c1'].entries.log_1_0_0_s1.prescriptionExerciseId, 'new-pid-1', 'the new plan\'s record is intact');
  assert.equal(vm.runInContext('_logsHeal', h.box), true, 'the root is healed later, only if the binding is confirmed');
});

test('T891-P.8 the root is written when the server confirms it belongs to this save\'s plan', async () => {
  const h = saveHarness({ rootPlanId: OLD, devicePlan: OLD });
  assert.equal(await h.box._doSaveLogs(), true);
  assert.deepEqual(h.txSets, ['logs/c1']);
  assert.ok(h.setCalls.includes('logs/c1/mesos/' + OLD));
});

test('T891-P.9 offline (no server transaction possible): the meso copy is the durable save, the root is deferred and healed on the next save', async () => {
  const h = saveHarness({ rootPlanId: NEW, devicePlan: OLD, txError: 'unavailable' });
  assert.equal(await h.box._doSaveLogs(), true);
  assert.deepEqual(h.txSets, []);
  assert.equal(h.store['logs/c1'].planId, NEW);
  assert.equal(vm.runInContext('_logsHeal', h.box), true);
  // Without the plan-bound copy nothing durable exists: the save is reported as failed, never as success.
  const f = saveHarness({ rootPlanId: NEW, devicePlan: OLD, mesoRejects: true });
  assert.equal(await f.box._doSaveLogs(), false);
  assert.ok(f.toasts.length > 0);
  assert.equal(f.store['logs/c1'].planId, NEW);
});

test('T891-P.10 interval between the Coach activating the new plan and the rotation of the root: no device writes the root', async () => {
  // clients/{uid}.activePlanId is already NEW, logs/{uid} is still bound to OLD.
  const a = saveHarness({ rootPlanId: OLD, activePlanId: NEW, devicePlan: OLD });
  assert.equal(await a.box._doSaveLogs(), true, 'device A (previous plan) saves durably in its own mesocycle');
  assert.deepEqual(a.setCalls, ['logs/c1/mesos/' + OLD]);
  assert.deepEqual(a.txSets, [], 'fenced by the credited active plan read in the same transaction');
  assert.equal(a.store['logs/c1'].planId, OLD);
  const b = saveHarness({ rootPlanId: OLD, activePlanId: NEW, devicePlan: NEW });
  assert.equal(await b.box._doSaveLogs(), true, 'device B (new plan) saves durably in the new plan\'s mesocycle');
  assert.deepEqual(b.setCalls, ['logs/c1/mesos/' + NEW]);
  assert.deepEqual(b.txSets, [], 'never writes (or relabels) a root still bound to the previous plan');
  assert.equal(b.store['logs/c1'].planId, OLD);
  assert.equal(vm.runInContext('_logsHeal', b.box), true);
  // After the Coach rotates the root to NEW, the next save of B heals it; A stays fenced.
  b.store['logs/c1'] = { planId: NEW, entries: {} };
  assert.equal(await b.box._doSaveLogs(), true);
  assert.deepEqual(b.txSets, ['logs/c1']);
  assert.equal(b.store['logs/c1'].planId, NEW);
  a.store['logs/c1'] = { planId: NEW, entries: {} };
  assert.equal(await a.box._doSaveLogs(), true);
  assert.deepEqual(a.txSets, []);
});

test('T891-P.11 no unguarded fallback: without a server transaction the root is never written', async () => {
  const h = saveHarness({ rootPlanId: OLD, activePlanId: OLD, devicePlan: OLD, noTransactions: true });
  assert.equal(await h.box._doSaveLogs(), true, 'durable in the plan-bound meso');
  assert.deepEqual(h.setCalls, ['logs/c1/mesos/' + OLD], 'no direct root write');
  assert.equal(vm.runInContext('_logsHeal', h.box), true);
  const src = clientFn('_doSaveLogs');
  assert.ok(!/FB\.setDoc\(ref,/.test(src) && !/typeof _guardedRootWrite/.test(src), 'the save has no root write path other than the guarded transaction');
  const guard = clientFn('_guardedRootWrite');
  assert.ok(/tx\.get\(clientRef\)/.test(guard) && /bound !== planId/.test(guard), 'the credited active plan is read inside the same transaction');
});

test('T891-P.12 live listener: a root of another plan is ignored and an own unconfirmed root write is never read as a Coach rollback', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
  const listener = html.slice(html.indexOf("_liveUnsubLogs = FB.onSnapshot(FB.doc(FB.db, 'logs', user.uid)"), html.indexOf('} catch(snapErr)'));
  const foreign = listener.indexOf('d.planId !== ACTIVE_PLAN_ID) return;');
  assert.ok(foreign > 0 && foreign < listener.indexOf('_adoptRemoteLogs('), 'a foreign-plan root returns before any adoption');
  assert.ok(foreign < listener.indexOf('newWeek < REAL_WEEK'), 'a foreign-plan root week never triggers the rollback reload');
  assert.ok(listener.includes('newWeek < REAL_WEEK && !_ownRootWritePending()'), 'rollback reload waits for this device root write');
  const vm = require('vm'), box = {};
  vm.runInNewContext(html.match(/var _rootWriteUnconfirmed = false;[\s\S]*?function _ownRootWritePending\(\) \{[^\n]*\}/)[0] +
    '; var _logsWriteInFlight = 0, _saveLogsTimer = null; this.p = function(u, f, t) { _rootWriteUnconfirmed = u; _logsWriteInFlight = f; _saveLogsTimer = t; return _ownRootWritePending(); };', box);
  assert.equal(box.p(false, 0, null), false);
  assert.equal(box.p(true, 0, null), true);
  assert.equal(box.p(false, 1, null), true);
  assert.equal(box.p(false, 0, 7), true);
  assert.ok(/_rootWrite = await _rootP;\s*if \(USER && USER\.uid === _uidAtStart\) _rootWriteUnconfirmed = !!_rootOutcome\.deferred;/.test(html), 'each root outcome updates the flag');
});
