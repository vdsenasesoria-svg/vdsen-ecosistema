'use strict';
// T858 — Cross-plan log isolation & Week-1 activation regression suite
// Reproduces Ayrton's exact real transition (D5fVjlS3NysTD6Yg2ZpW Sem 3 -> ucwGfeXn2NGPhnY6CZjb 13-week virgin -> Sem 1 D1 19 sets).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CLIENT_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
const COACH_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
const shadow = require(path.join(ROOT, 'assets/progression-auto-apply-shadow.js'));
const eligibility = require(path.join(ROOT, 'api/_clientEligibility.js'));

const OLD_PLAN = 'D5fVjlS3NysTD6Yg2ZpW';
const NEW_PLAN = 'ucwGfeXn2NGPhnY6CZjb';
const OLD_PID = '49211d1e-1223-42f5-b679-92fe1ccdb6a1';
const NEW_D1_PIDS = [
  'c1755fad-dcd4-4a66-bb7c-e688df1ba641',
  '336e5f35-2e57-479f-9bce-380b1844f732',
  '8821a34a-3474-4c13-a6c9-6246f92ed438',
  '36cbdd0f-aa80-4ff9-9e0d-75419ee5ae20',
  '25745638-3c92-415a-854b-00cafa88e130',
  '0f4ced2a-f875-4ae4-8f45-7f3ff3bb90b0',
  'b1819cdd-abaa-4fd9-be7f-88580bb0258e',
  '21ed2c3b-218b-49dc-b944-acf2a0f71030',
];

function extractFn(src, name) {
  if (name === '_initNewPlanWeekOne' || name === '_recoverAmbiguousLogInitialization') {
    return extractFunctionBody(src, '_matchingInitializedLogs') + '\n' + extractFunctionBody(src, '_hasVerifiedLogPredecessor') + '\n' +
      extractFunctionBody(src, '_recoverAmbiguousLogInitialization') + '\n' + extractFunctionBody(src, '_initNewPlanWeekOne');
  }
  return extractFunctionBody(src, name);
}

function extractFunctionBody(src, name) {
  let idx = src.indexOf('async function ' + name + '(');
  if (idx < 0) idx = src.indexOf('function ' + name + '(');
  assert.ok(idx >= 0, 'Missing function: ' + name);
  let depth = 0, quote = null, esc = false;
  for (let i = src.indexOf('{', idx); i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return src.slice(idx, i + 1);
  }
  throw new Error('Unbalanced braces for ' + name);
}

function makeOldPlanRootLog() {
  return {
    planId: OLD_PLAN,
    currentWeek: 3,
    updatedAt: Date.parse('2026-11-20T03:00:00.000Z'),
    exerciseHistory: { 'Press Convergente Inclinado': [{ carga: 30, reps: 8, date: '2026-11-20' }] },
    seguimientoSummary: { pendingCount: 0 },
    entries: {
      log_3_0_0_s0: { done: true, carga: 80, reps: 6, rir: 3, ics: 10, planId: OLD_PLAN, prescriptionExerciseId: OLD_PID, ts: Date.parse('2026-11-20T03:00:00.000Z') },
      log_3_0_0_s1: { done: true, carga: 80, reps: 6, rir: 3, ics: 10, planId: OLD_PLAN, prescriptionExerciseId: OLD_PID, ts: Date.parse('2026-11-20T03:01:00.000Z') },
      log_3_0_0_s2: { done: true, carga: 80, reps: 6, rir: 3, ics: 10, planId: OLD_PLAN, prescriptionExerciseId: OLD_PID, ts: Date.parse('2026-11-20T03:02:00.000Z') },
      log_3_0_0_s3: { done: true, carga: 80, reps: 6, rir: 3, ics: 10, planId: OLD_PLAN, prescriptionExerciseId: OLD_PID, ts: Date.parse('2026-11-20T03:03:00.000Z') },
      done_3_0: { ts: Date.parse('2026-11-20T03:05:00.000Z') },
      progrec_3_0: { calculatedAt: '2026-11-20T03:05:00.000Z', recommendations: [{ prescriptionExerciseId: OLD_PID, action: 'increase_load', newLoad: 82.5 }] },
    },
  };
}

test('T858.1 selectLogAuthority rejects previous-plan root when new meso doc does not exist yet (parity shadow === client)', () => {
  const ctx = {};
  vm.createContext(ctx);
  ['_logDocHasEvidence', '_isLegacyUnboundLog', '_selectLogAuthority'].forEach(n => vm.runInContext(extractFn(CLIENT_HTML, n), ctx));

  const oldRoot = makeOldPlanRootLog();
  assert.equal(shadow.selectLogAuthority(null, oldRoot, NEW_PLAN), null, 'shadow must return null, never old plan root');
  assert.equal(ctx._selectLogAuthority(null, oldRoot, NEW_PLAN), null, 'client must return null, never old plan root');
  assert.equal(shadow.selectLogAuthority(oldRoot, null, NEW_PLAN), null, 'shadow must reject mismatched meso');
  assert.equal(ctx._selectLogAuthority(oldRoot, null, NEW_PLAN), null, 'client must reject mismatched meso');

  // Same-plan control still resolves normally
  assert.equal(shadow.selectLogAuthority(null, oldRoot, OLD_PLAN), oldRoot);
  assert.equal(ctx._selectLogAuthority(null, oldRoot, OLD_PLAN), oldRoot);

  // New meso alongside stale old root selects new meso
  const newMeso = { planId: NEW_PLAN, currentWeek: 1, updatedAt: Date.parse('2026-11-21T18:00:00.000Z'), entries: {} };
  assert.equal(shadow.selectLogAuthority(newMeso, oldRoot, NEW_PLAN), newMeso);
  assert.equal(ctx._selectLogAuthority(newMeso, oldRoot, NEW_PLAN), newMeso);
});

test('T858.2 App Coach _selectCoachLogForActivePlan isolates Dashboard & Monitor from previous plan carryover', () => {
  const ctx = { window: { VDSEN_AUTO_APPLY_SHADOW: shadow }, Object };
  vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_selectCoachLogForActivePlan'), ctx);

  const oldRoot = makeOldPlanRootLog();
  const isolated = JSON.parse(JSON.stringify(ctx._selectCoachLogForActivePlan(oldRoot, NEW_PLAN, null)));
  assert.equal(isolated.planId, NEW_PLAN);
  assert.equal(isolated.currentWeek, 1, 'must start at Week 1, never inherit Sem 3');
  assert.deepEqual(isolated.entries, {}, 'must not leak old sets or progrec_3_0 / old PIDs');
  assert.deepEqual(isolated.seguimientoSummary, { pendingCount: 0 }, 'preserves plan-independent seguimientoSummary');

  // Once new plan has real Week 1 Day 1 entries, Coach reads them cleanly
  const newRoot = { planId: NEW_PLAN, currentWeek: 1, updatedAt: Date.now(), entries: { log_1_0_0_s0: { done: true, carga: 4.5, reps: 15 } } };
  const live = ctx._selectCoachLogForActivePlan(newRoot, NEW_PLAN, null);
  assert.equal(live, newRoot);
  assert.equal(live.currentWeek, 1);
  assert.equal(live.entries.log_1_0_0_s0.carga, 4.5);
  assert.equal(ctx._selectCoachLogForActivePlan(oldRoot, NEW_PLAN, newRoot), newRoot);
  assert.equal(ctx._selectCoachLogForActivePlan(null, NEW_PLAN, newRoot), newRoot);
});

test('T858.3 App Cliente & App Coach wire cross-plan isolation into loadPlan, Dashboard, Monitor, and plan activation', () => {
  // App Cliente handles !logData by preserving EXERCISE_HISTORY and resetting to Week 1
  assert.ok(CLIENT_HTML.includes('T858: virgin plan or cross-plan root rejected by _selectLogAuthority'));
  assert.ok(CLIENT_HTML.includes('if (_rootDataRaw && _rootDataRaw.exerciseHistory) EXERCISE_HISTORY = _rootDataRaw.exerciseHistory;'));
  // App Coach Client List, Inicio, and Modal Monitor use _selectCoachLogForActivePlan + _resolveCoachClientLogAuthority (paridad PR #254)
  assert.ok(COACH_HTML.includes('const logAuth = _resolveCoachClientLogAuthority(_settledLogs[0], _settledLogs[1], c.activePlanId);'));
  assert.ok(COACH_HTML.includes('window._selectCoachLogForActivePlan(logsSnap.data(), _monitorActivePlanId, null)'));
  assert.ok(COACH_HTML.includes('window._selectCoachLogForActivePlan(_rawLogsData, activePlanId, activeMesoData)'));
  // Plan activation invokes _initNewPlanWeekOne
  assert.match(COACH_HTML, /if \(outcome === 'COMMITTED' && typeof _initNewPlanWeekOne === 'function'\)\s*\{\s*logInitialization = await _initNewPlanWeekOne\(o\.clientId, planId, prevId\);/);
  assert.ok(COACH_HTML.includes('await _initNewPlanWeekOne(clientId, planId, _prevActivePlanId)'));
});

test('T858.4 _initNewPlanWeekOne initializes Week 1 on new plan while preserving previous meso & exerciseHistory, and never overwrites existing sets', async () => {
  const store = new Map();
  store.set('clients/ayrton', { coachId: 'coach-1', activePlanId: NEW_PLAN });
  const oldRoot = makeOldPlanRootLog();
  store.set('logs/ayrton', structuredClone(oldRoot));
  store.set('logs/ayrton/mesos/' + OLD_PLAN, structuredClone(oldRoot));

  const ctx = {
    Date, Object, Promise, console, currentCoach: { uid: 'coach-1' },
    doc: (_db, ...segs) => segs.join('/'),
    db: {},
    runTransaction: async (_db, fn) => {
      const writes = [];
      const tx = {
        get: async (ref) => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
        set: (ref, payload) => { writes.push([ref, structuredClone(payload)]); },
      };
      await fn(tx);
      for (const [ref, payload] of writes) store.set(ref, payload);
    },
  };
  vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);

  // 1) Activate new virgin plan -> initializes Week 1 on root + new meso, leaves old meso untouched
  await ctx._initNewPlanWeekOne('ayrton', NEW_PLAN, OLD_PLAN);
  const newMeso = store.get('logs/ayrton/mesos/' + NEW_PLAN);
  const newRoot = store.get('logs/ayrton');
  const oldMesoAfter = store.get('logs/ayrton/mesos/' + OLD_PLAN);

  assert.equal(newMeso.planId, NEW_PLAN);
  assert.equal(newMeso.currentWeek, 1);
  assert.deepEqual(newMeso.entries, {});
  assert.deepEqual(newMeso.exerciseHistory, oldRoot.exerciseHistory, 'exerciseHistory preserved');
  assert.equal(newRoot.planId, NEW_PLAN);
  assert.equal(newRoot.currentWeek, 1);
  assert.deepEqual(newRoot.entries, {});
  assert.equal(Object.keys(oldMesoAfter.entries).filter(k => k.startsWith('log_')).length, 4, 'previous plan 4 sets preserved untouched');

  // 2) After Ayrton logs real Week 1 Day 1 sets on NEW_PLAN, re-running _initNewPlanWeekOne MUST NOT overwrite them
  newMeso.entries = { log_1_0_0_s0: { done: true, carga: 4.5, reps: 15, rir: 3, ics: 10, prescriptionExerciseId: NEW_D1_PIDS[0] } };
  store.set('logs/ayrton/mesos/' + NEW_PLAN, structuredClone(newMeso));
  await ctx._initNewPlanWeekOne('ayrton', NEW_PLAN, OLD_PLAN);
  assert.equal(store.get('logs/ayrton/mesos/' + NEW_PLAN).entries.log_1_0_0_s0.carga, 4.5, 'existing real workout sets never overwritten');
});

test('T858: delayed initialization never overwrites a newer active plan or a different coach', async () => {
  for (const client of [{ coachId: 'coach-1', activePlanId: 'newer-plan' }, { coachId: 'other-coach', activePlanId: NEW_PLAN }, null]) {
    const store = new Map([['logs/ayrton', { planId: 'newer-plan', entries: { log_1: { reps: 8 } } }]]);
    if (client) store.set('clients/ayrton', client);
    const before = structuredClone([...store]);
    let writeCount = 0;
    const ctx = { Date, Object, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
        set: () => { writeCount++; } }) };
    vm.createContext(ctx);
    vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
    await ctx._initNewPlanWeekOne('ayrton', NEW_PLAN, OLD_PLAN);
    assert.equal(writeCount, 0, 'stale initialization must not write');
    assert.deepEqual([...store], before);
  }
});

test('log initializer reports PENDING when the transaction fails', async () => {
  const ctx = { Date, Object, Promise, console: { warn() {} }, currentCoach: { uid: 'coach-1' }, db: {},
    doc: (_db, ...p) => p.join('/'), runTransaction: async () => { throw new Error('permission-denied'); } };
  vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
});

test('previous-plan root evidence remains untouched even if its archive is absent', async () => {
  const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', { planId: OLD_PLAN, entries: { log_1: { reps: 8 } } }]]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('non-set historical entries are preserved when their archive is absent', async () => {
  for (const key of ['ci_sem_1', 'postsession_1', 'exnote_1', 'progrec_1']) {
    const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
      ['logs/fictional-client', { planId: OLD_PLAN, entries: { [key]: { value: 1 } } }]]);
    let writes = 0;
    const ctx = { Date, Object, Number, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
    vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
    assert.equal(writes, 0);
  }
});

test('previous-plan units are preserved when no full archive exists', async () => {
  const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', { planId: OLD_PLAN, entries: {}, exerciseUnits: { fictional: 'kg' } }]]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Number, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('existing new-plan mesocycle history is never overwritten when root is absent', async () => {
  const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client/mesos/' + NEW_PLAN, { planId: NEW_PLAN, entries: {}, exerciseHistory: { x: { load: 30 } }, exerciseUnits: { x: 'kg' } }]]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Number, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('existing new-plan root is preserved when its mesocycle is absent', async () => {
  const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', { planId: NEW_PLAN, entries: {}, exerciseUnits: { x: 'kg' } }]]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Number, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('previous-plan root evidence is not replaced for mismatched or non-finite archived entries', async () => {
  for (const kind of ['different', 'non-finite', 'negative-zero', 'unsafe-integer']) {
    const entries = { log_1: { reps: kind === 'non-finite' ? NaN : kind === 'negative-zero' ? -0 : kind === 'unsafe-integer' ? 9007199254740992 : 8 } };
    const archive = { log_1: { reps: kind === 'non-finite' ? null : kind === 'negative-zero' ? 0 : kind === 'unsafe-integer' ? 9007199254740992 : 9 } };
    const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
      ['logs/fictional-client', { planId: OLD_PLAN, entries }],
      ['logs/fictional-client/mesos/' + OLD_PLAN, { planId: OLD_PLAN, entries: archive }]]);
    let writes = 0;
    const ctx = { Date, Object, Number, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
    vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
    assert.equal(writes, 0);
  }
});

test('log initializer keeps an incomplete root and mesocycle binding pending without writes', async () => {
  const store = new Map([
    ['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', { planId: OLD_PLAN, entries: {} }],
    ['logs/fictional-client/mesos/' + NEW_PLAN, { planId: NEW_PLAN, entries: { log_1: { reps: 8 } } }],
  ]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('log initializer does not call divergent root and mesocycle records ready', async () => {
  for (const reverse of [false, true]) {
    const withRecord = { planId: NEW_PLAN, entries: { log_1: { reps: 8 } } };
    const empty = { planId: NEW_PLAN, entries: {} };
    const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
      ['logs/fictional-client', reverse ? empty : withRecord], ['logs/fictional-client/mesos/' + NEW_PLAN, reverse ? withRecord : empty]]);
    let writes = 0;
    const ctx = { Date, Object, JSON, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
    vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
    assert.equal(await ctx._recoverAmbiguousLogInitialization('fictional-client', NEW_PLAN), 'PENDING');
    assert.equal(writes, 0);
  }
});

test('ambiguous or malformed mirrors never become READY by JSON coercion or missing metadata', async () => {
  const blank = () => ({ planId: NEW_PLAN, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
  for (const mutate of [
    (r, m) => { r.entries = null; delete m.entries; },
    (r, m) => { r.entries = { log_1: { reps: NaN } }; m.entries = { log_1: { reps: null } }; },
    (r, m) => { r.currentWeek = 4; },
  ]) {
    const root = blank(), meso = blank(); mutate(root, meso);
    const store = new Map([['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
      ['logs/fictional-client', root], ['logs/fictional-client/mesos/' + NEW_PLAN, meso]]);
    let writes = 0;
    const ctx = { Date, Object, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
    vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
    assert.equal(await ctx._recoverAmbiguousLogInitialization('fictional-client', NEW_PLAN), 'PENDING');
    assert.equal(writes, 0);
  }
});

test('ambiguous activation recovery initializes only empty logs and preserves existing evidence', async () => {
  for (const existing of [false, true]) {
    const store = new Map([['clients/ayrton', { coachId: 'coach-1', activePlanId: NEW_PLAN }], ['plans/' + NEW_PLAN, { clientId: 'ayrton', coachId: 'coach-1', status: 'active', days: [] }]]);
    if (existing) store.set('logs/ayrton', { planId: OLD_PLAN, entries: { log_1: { reps: 8 } } });
    const before = structuredClone([...store]);
    const ctx = { Date, Object, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
        set: (ref, value) => store.set(ref, structuredClone(value)) }) };
    vm.createContext(ctx);
    vm.runInContext(extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
    assert.equal(await ctx._recoverAmbiguousLogInitialization('ayrton', NEW_PLAN), existing ? 'PENDING' : 'READY');
    if (existing) assert.deepEqual([...store], before);
    else {
      assert.equal(store.get('logs/ayrton').planId, NEW_PLAN);
      assert.equal(store.get('logs/ayrton/mesos/' + NEW_PLAN).planId, NEW_PLAN);
      const initialized = structuredClone([...store]);
      assert.equal(await ctx._recoverAmbiguousLogInitialization('ayrton', NEW_PLAN), 'READY');
      assert.deepEqual([...store], initialized);
    }
  }
});

test('ambiguous recovery refuses stale, foreign, denied or partially initialized evidence', async () => {
  for (const scenario of ['stale', 'foreign', 'denied', 'root-only', 'meso-only']) {
    const store = new Map([['clients/ayrton', { coachId: scenario === 'foreign' ? 'other' : 'coach-1',
      activePlanId: scenario === 'stale' ? 'newer-plan' : NEW_PLAN }]]);
    if (scenario === 'root-only') store.set('logs/ayrton', { planId: NEW_PLAN, entries: {} });
    if (scenario === 'meso-only') store.set('logs/ayrton/mesos/' + NEW_PLAN, { planId: NEW_PLAN, entries: {} });
    const before = structuredClone([...store]); let writes = 0;
    const ctx = { Date, Object, Promise, console: { warn() {} }, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => scenario === 'denied' ? Promise.reject(new Error('permission-denied')) : fn({
        get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
        set: () => { writes++; } }) };
    vm.createContext(ctx);
    vm.runInContext(extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
    assert.equal(await ctx._recoverAmbiguousLogInitialization('ayrton', NEW_PLAN), 'PENDING', scenario);
    assert.equal(writes, 0, scenario);
    assert.deepEqual([...store], before, scenario);
  }
});

test('ambiguous recovery recognizes matching populated later-week logs without writes', async () => {
  for (const incompatible of [false, true]) {
    const log = { planId: NEW_PLAN, currentWeek: 3, entries: { set: { reps: 8, note: 'synthetic' } },
      exerciseHistory: { exercise: [{ load: 20 }] }, exerciseUnits: { exercise: 'kg' } };
    const mirror = structuredClone(log);
    if (incompatible) mirror.entries.set.reps = 9;
    const store = new Map([['clients/ayrton', { coachId: 'coach-1', activePlanId: NEW_PLAN }], ['plans/' + NEW_PLAN, { clientId: 'ayrton', coachId: 'coach-1', status: 'active', days: [] }],
      ['logs/ayrton', log], ['logs/ayrton/mesos/' + NEW_PLAN, mirror]]);
    const before = structuredClone([...store]); let writes = 0;
    const ctx = { Date, Object, Number, Array, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
    vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization') + '\n' + extractFn(COACH_HTML, '_initNewPlanWeekOne'), ctx);
    assert.equal(await ctx._recoverAmbiguousLogInitialization('ayrton', NEW_PLAN), incompatible ? 'PENDING' : 'READY');
    assert.equal(await ctx._initNewPlanWeekOne('ayrton', NEW_PLAN, OLD_PLAN), incompatible ? 'PENDING' : 'READY');
    assert.equal(writes, 0); assert.deepEqual([...store], before);
  }
});

test('matching initialized log mirrors tolerate unrelated root-only metadata without writes', async () => {
  const root = { planId: NEW_PLAN, currentWeek: 2, entries: { set: { reps: 8 } }, exerciseHistory: {}, exerciseUnits: {},
    seguimientoSummary: { pendingReviewCount: 1 }, updatedAt: 1 };
  const meso = { planId: NEW_PLAN, currentWeek: 2, entries: { set: { reps: 8 } }, exerciseHistory: {}, exerciseUnits: {}, updatedAt: 2 };
  const store = new Map([['clients/ayrton', { coachId: 'coach-1', activePlanId: NEW_PLAN }], ['plans/' + NEW_PLAN, { clientId: 'ayrton', coachId: 'coach-1', status: 'active', days: [] }],
    ['logs/ayrton', root], ['logs/ayrton/mesos/' + NEW_PLAN, meso]]);
  const before = structuredClone([...store]); let writes = 0;
  const ctx = { Date, Object, Number, Array, Promise, console, currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }), set: () => { writes++; } }) };
  vm.createContext(ctx); vm.runInContext(extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
  assert.equal(await ctx._recoverAmbiguousLogInitialization('ayrton', NEW_PLAN), 'READY');
  assert.equal(writes, 0); assert.deepEqual([...store], before);
});

test('matching initialized log mirrors reject sparse arrays', () => {
  const sparse = new Array(1);
  const log = { planId: NEW_PLAN, currentWeek: 1, entries: { set: sparse }, exerciseHistory: {}, exerciseUnits: {} };
  const ctx = { Object, Array, Number }; vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs'), ctx);
  assert.equal(ctx._matchingInitializedLogs(log, structuredClone(log), NEW_PLAN), false);
});

test('matching initialized log mirrors reject unsafe integers', () => {
  const log = { planId: NEW_PLAN, currentWeek: 1, entries: { set: { value: Number.MAX_SAFE_INTEGER + 1 } }, exerciseHistory: {}, exerciseUnits: {} };
  const ctx = { Object, Array, Number }; vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs'), ctx);
  assert.equal(ctx._matchingInitializedLogs(log, structuredClone(log), NEW_PLAN), false);
});

test('T858.5 Eligibility on Ayrton scenario: 0 exposures on virgin plan -> 19 real sets Week 1 Day 1 (NEEDS_EVIDENCE, returning athlete)', () => {
  const nowIso = '2026-11-21T21:00:00.000Z';
  const planActivated = '2026-11-21T06:00:00.000Z';
  const client = { uid: 'ayrton', coachId: 'coach-1', activePlanId: NEW_PLAN, createdAt: '2026-09-05T00:00:00.000Z' };
  const setCounts = [3, 3, 3, 2, 2, 2, 2, 2]; // 19 sets total across 8 D1 exercises
  const plan = {
    id: NEW_PLAN, clientId: 'ayrton', coachId: 'coach-1', status: 'active', weeks: 13,
    createdAt: planActivated, activatedAt: planActivated, updatedAt: planActivated,
    days: [{
      dayIndex: 0,
      exercises: NEW_D1_PIDS.map((pid, ei) => ({
        exerciseIndex: ei, exerciseType: 'fuerza', prescriptionExerciseId: pid,
        sets: Array.from({ length: setCounts[ei] }, (_, si) => ({ setIndex: si, repsTarget: 10, rirTarget: 3 })),
      })),
    }],
  };

  // Before training: stale old root present, no new meso yet -> 0 sets, NEEDS_EVIDENCE, isNewClient=false
  const ev0 = eligibility.evaluateClientEligibility({
    clientId: 'ayrton', client, plan, meso: null, root: makeOldPlanRootLog(), starts: {}, now: nowIso,
  });
  assert.equal(ev0.technicalState, 'NEEDS_EVIDENCE');
  assert.equal(ev0.isNewClient, false);
  assert.equal(ev0.activity.realSetsCount, 0);

  // After Week 1 Day 1 (19 real sets + T603 start marker) -> 19 sets, 1 session, still NEEDS_EVIDENCE (needs 2 comparable exposures)
  const w1Ts = Date.parse('2026-11-21T19:30:00.000Z');
  const entries = { done_1_0: { ts: w1Ts + 4800000, planId: NEW_PLAN } };
  const starts = {};
  NEW_D1_PIDS.forEach((pid, ei) => {
    starts[`${NEW_PLAN}_1_0_${ei}`] = { planId: NEW_PLAN, week: 1, dayIndex: 0, exerciseIndex: ei, setKey: `log_1_0_${ei}_s0`, at: { toMillis: () => w1Ts + ei * 60000 } };
    for (let si = 0; si < setCounts[ei]; si++) {
      entries[`log_1_0_${ei}_s${si}`] = { done: true, carga: 30, reps: 10, rir: 2, ics: 10, ts: w1Ts + ei * 60000 + si * 1000, planId: NEW_PLAN, prescriptionExerciseId: pid };
    }
  });
  const mesoW1 = { planId: NEW_PLAN, currentWeek: 1, updatedAt: w1Ts + 4800000, entries };
  const ev1 = eligibility.evaluateClientEligibility({
    clientId: 'ayrton', client, plan, meso: mesoW1, root: mesoW1, starts, now: nowIso,
  });
  assert.equal(ev1.activity.realSetsCount, 19, 'all 19 real Week 1 Day 1 sets counted');
  assert.equal(ev1.activity.realSessionsCount, 1);
  assert.equal(ev1.activity.exercisesWithTwoExposures, 0);
  assert.equal(ev1.technicalState, 'NEEDS_EVIDENCE', 'no premature progression after 1 exposure');
  assert.equal(ev1.readyForMotorProgression, false);
  assert.equal(ev1.isNewClient, false);
});

test('T858.6 Renewal log init succeeds when previous mesocycle has motor-evaluated fields and preserves all exerciseHistory', async () => {
  const oldRoot = {
    updatedAt: 1700000005000,
    seguimientoSummary: { pendingReviewCount: 0 },
    progressionApplicationSummary: { total: 1, pending: 1 },
    exerciseUnits: { ex1: 'kg' },
    exerciseHistory: { 'sentadilla': [{ load: 100, reps: 8 }], 'ejercicio_removido': [{ load: 40, reps: 12 }] },
    entries: { log_1_0_0_s0: { done: true, carga: '100', reps: '8', rir_real: 2, ics: 8, sts: { seconds: 1700000005, nanoseconds: 300000000 } }, done_1_0: { ts: 1700000005000 } },
    currentWeek: 1,
    planId: OLD_PLAN,
  };
  const oldMeso = {
    planId: OLD_PLAN,
    currentWeek: 1,
    entries: { done_1_0: { ts: 1700000005000 }, log_1_0_0_s0: { ics: 8, rir_real: 2, reps: '8', carga: '100', done: true, sts: { seconds: 1700000005, nanoseconds: 200000000 } } },
    exerciseHistory: { 'sentadilla': [{ load: 100, reps: 8 }], 'ejercicio_removido': [{ load: 40, reps: 12 }] },
    exerciseUnits: { ex1: 'kg' },
    progressionApplications: { 'rec_1': { state: 'PENDING', prescriptionExerciseId: 'pid-1' } },
    nextExposureOverlays: {},
    consumptionReceipts: {},
    progressionApplicationSummary: { total: 1, pending: 1 },
    updatedAt: 1700000009999,
  };
  const store = new Map([
    ['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', oldRoot],
    ['logs/fictional-client/mesos/' + OLD_PLAN, oldMeso],
  ]);
  const ctx = {
    Date, Object, Number, Array, Promise, console,
    currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({
      get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
      set: (ref, value) => store.set(ref, structuredClone(value)),
    }),
  };
  vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs') + '\n' + extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);

  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'READY');
  // Previous mesocycle archive and all its motor/execution fields remain 100% untouched
  assert.deepEqual(store.get('logs/fictional-client/mesos/' + OLD_PLAN), oldMeso);
  // New root & meso preserve full exerciseHistory (including removed exercises) and start at week 1
  const newRoot = store.get('logs/fictional-client');
  const newMeso = store.get('logs/fictional-client/mesos/' + NEW_PLAN);
  assert.equal(newRoot.planId, NEW_PLAN);
  assert.equal(newMeso.planId, NEW_PLAN);
  assert.equal(newRoot.currentWeek, 1);
  assert.deepEqual(newRoot.entries, {});
  assert.deepEqual(newRoot.exerciseHistory, oldRoot.exerciseHistory);
  assert.deepEqual(newMeso.exerciseHistory, oldRoot.exerciseHistory);

  // Unarchived custom field on root must still fail closed with PENDING and 0 writes
  const storeBad = new Map([
    ['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', Object.assign({}, oldRoot, { unarchivedCustomField: 'secret' })],
    ['logs/fictional-client/mesos/' + OLD_PLAN, oldMeso],
  ]);
  let badWrites = 0;
  const ctxBad = {
    Date, Object, Number, Array, Promise, console,
    currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({
      get: async ref => ({ exists: () => storeBad.has(ref), data: () => structuredClone(storeBad.get(ref)) }),
      set: () => { badWrites++; },
    }),
  };
  vm.createContext(ctxBad);
  vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs') + '\n' + extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctxBad);
  assert.equal(await ctxBad._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(await ctxBad._recoverAmbiguousLogInitialization('fictional-client', NEW_PLAN), 'PENDING');
  assert.equal(badWrites, 0);
});

test('T858.7 _archivePreservesRoot rejects any mutated or missing execution field between root and old mesocycle', async () => {
  const baseDoc = () => ({
    planId: OLD_PLAN,
    currentWeek: 2,
    exerciseUnits: { ex1: 'kg' },
    exerciseHistory: { sentadilla: [{ load: 100, reps: 8 }] },
    entries: {
      log_1_0_0_s0: { done: true, carga: '100', reps: '8', rir: 2, rir_real: 2, ics: 8, ts: 1700000001000, sts: { seconds: 1700000001, nanoseconds: 100 } },
      postsession_1_0: { eimd: 2, sleepHours: 8, rpeAverage: 7, ts: 1700000002000 },
      cardio_1_0: { done: true, minutes: 20, kcal: 180, ts: 1700000003000 },
      done_1_0: { ts: 1700000004000 },
    },
  });
  const mutations = [
    ['carga', r => { r.entries.log_1_0_0_s0.carga = '95'; }],
    ['reps', r => { r.entries.log_1_0_0_s0.reps = '6'; }],
    ['deleted_set', (r, m) => { delete m.entries.log_1_0_0_s0; }],
    ['added_set_unarchived', r => { r.entries.log_1_0_0_s1 = { done: true, carga: '100', reps: '8' }; }],
    ['rir_real', r => { r.entries.log_1_0_0_s0.rir_real = 4; }],
    ['ics', r => { r.entries.log_1_0_0_s0.ics = 6; }],
    ['sensations', r => { r.entries.postsession_1_0.eimd = 4; }],
    ['cardio', r => { r.entries.cardio_1_0.minutes = 30; }],
    ['execution_date', r => { r.entries.log_1_0_0_s0.ts = 1700000099999; }],
    ['exerciseHistory', r => { r.exerciseHistory.sentadilla[0].load = 105; }],
    ['exerciseUnits', r => { r.exerciseUnits.ex1 = 'lb'; }],
    ['currentWeek', r => { r.currentWeek = 3; }],
    ['root_canonical_mismatch', r => { r.progressionApplications = { k1: { state: 'APPLIED' } }; }],
  ];
  for (const [label, mutate] of mutations) {
    const r = baseDoc();
    const m = baseDoc();
    m.entries.log_1_0_0_s0.sts = { seconds: 1700000001, nanoseconds: 999 };
    mutate(r, m);
    const store = new Map([
      ['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
      ['logs/fictional-client', r],
      ['logs/fictional-client/mesos/' + OLD_PLAN, m],
    ]);
    let writes = 0;
    const ctx = {
      Date, Object, Number, Array, Promise, console,
      currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
      runTransaction: async (_db, fn) => fn({
        get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
        set: () => { writes++; },
      }),
    };
    vm.createContext(ctx);
    vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs') + '\n' + extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);
    assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING', label + ' init');
    assert.equal(await ctx._recoverAmbiguousLogInitialization('fictional-client', NEW_PLAN), 'PENDING', label + ' recover');
    assert.equal(writes, 0, label + ' zero writes');
  }
});

test('T858.8 concurrent App Cliente save during Coach renewal never loses a committed session', async () => {
  const rootBeforeMeso = {
    planId: OLD_PLAN,
    currentWeek: 1,
    exerciseUnits: { ex1: 'kg' },
    exerciseHistory: { press: [{ load: 60, reps: 10 }], removed_ex: [{ load: 30, reps: 12 }] },
    entries: { log_1_0_0_s0: { done: true, carga: '60', reps: '10', ts: 1700000001000 }, log_1_0_0_s1: { done: true, carga: '60', reps: '10', ts: 1700000002000 } },
  };
  const mesoLagging = {
    planId: OLD_PLAN,
    currentWeek: 1,
    exerciseUnits: { ex1: 'kg' },
    exerciseHistory: { press: [{ load: 60, reps: 10 }], removed_ex: [{ load: 30, reps: 12 }] },
    entries: { log_1_0_0_s0: { done: true, carga: '60', reps: '10', ts: 1700000001000 } },
  };
  const store = new Map([
    ['clients/fictional-client', { coachId: 'coach-1', activePlanId: NEW_PLAN }],
    ['logs/fictional-client', structuredClone(rootBeforeMeso)],
    ['logs/fictional-client/mesos/' + OLD_PLAN, structuredClone(mesoLagging)],
  ]);
  let writes = 0;
  const ctx = {
    Date, Object, Number, Array, Promise, console,
    currentCoach: { uid: 'coach-1' }, db: {}, doc: (_db, ...p) => p.join('/'),
    runTransaction: async (_db, fn) => fn({
      get: async ref => ({ exists: () => store.has(ref), data: () => structuredClone(store.get(ref)) }),
      set: (ref, val) => { writes++; store.set(ref, structuredClone(val)); },
    }),
  };
  vm.createContext(ctx);
  vm.runInContext(extractFn(COACH_HTML, '_matchingInitializedLogs') + '\n' + extractFn(COACH_HTML, '_initNewPlanWeekOne') + '\n' + extractFn(COACH_HTML, '_recoverAmbiguousLogInitialization'), ctx);

  // While meso mirror is lagging behind concurrent client write, renewal stays PENDING and writes nothing
  assert.equal(await ctx._initNewPlanWeekOne('fictional-client', NEW_PLAN, OLD_PLAN), 'PENDING');
  assert.equal(writes, 0);

  // Once meso mirror commits the concurrent set + motor evaluation, recovery succeeds without losing any data
  store.set('logs/fictional-client/mesos/' + OLD_PLAN, Object.assign({}, rootBeforeMeso, {
    progressionApplications: { rec_1: { state: 'PENDING' } },
    progressionApplicationSummary: { total: 1, pending: 1 },
  }));
  assert.equal(await ctx._recoverAmbiguousLogInitialization('fictional-client', NEW_PLAN), 'READY');
  assert.equal(store.get('logs/fictional-client/mesos/' + OLD_PLAN).entries.log_1_0_0_s1.carga, '60');
  assert.ok(store.get('logs/fictional-client/mesos/' + NEW_PLAN).exerciseHistory.removed_ex);
});
