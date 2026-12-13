'use strict';
// T891: log initialization after assigning a plan. Contract under test:
//   READY   => root and mesocycle satisfy the ENGINE mirror contract (scripts/pilot isValidLogMirrorPair), nothing was lost.
//   PENDING => decided BEFORE the first write is prepared (zero tx.set calls) with a specific diagnostic code.
// The real functions of vdsen-coach.html run against an in-memory Firestore with optimistic transactions. Firestore Rules are NOT
// exercised here (CI emulator job / t890-log-init-emulator.cjs do that).
const test = require('node:test');
const assert = require('node:assert/strict');
const { fnSrc, harness, base: assignBase, planObjFor, newPlans } = require('./helpers/coach-assign-harness.js');
const { isValidLogMirrorPair } = require('../scripts/pilot/operational-source-migration.cjs');

function makeDb(init) {
  const data = JSON.parse(JSON.stringify(init)), ver = {}; let commits = 0, prepared = 0;
  const doc = (_d, ...p) => ({ path: p.join('/') });
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const runTransaction = async (_d, fn) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reads = {}, writes = [];
      const tx = { get: async r => { reads[r.path] = ver[r.path] || 0; return { exists: () => data[r.path] !== undefined, data: () => clone(data[r.path]) }; },
        set: (r, v, o) => { prepared++; writes.push([r.path, clone(v), o]); } };
      const out = await fn(tx);
      await Promise.resolve();
      if (Object.keys(reads).some(p => (ver[p] || 0) !== reads[p])) continue;   // concurrent commit: retry like the SDK
      for (const [p, v, o] of writes) {
        if (o && o.mergeFields) { data[p] = data[p] || {}; for (const f of o.mergeFields) { assert.ok(!f.includes('.'), 'mergeFields are fixed top-level names, never user-key paths'); data[p][f] = v[f]; } }
        else data[p] = v;
        ver[p] = (ver[p] || 0) + 1;
      }
      if (writes.length) commits++;
      return out;
    }
    throw new Error('aborted');
  };
  const src = ['_matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_recoverAmbiguousLogInitialization', '_initNewPlanWeekOne'].map(fnSrc).join('\n') +
    '\nreturn {_initNewPlanWeekOne,_recoverAmbiguousLogInitialization};';
  const f = new Function('db', 'doc', 'runTransaction', 'currentCoach', src)({}, doc, runTransaction, { uid: 'c1' });
  const diag = () => (globalThis._lastLogInitDiagnostic || {}).code || null;
  return { data, f, commits: () => commits, prepared: () => prepared, diag };
}
const client = { coachId: 'c1', activePlanId: 'NEW' };
const chain = { 'plans/OLD': { coachId: 'c1', clientId: 'cl', status: 'superseded', supersededBy: 'NEW' }, 'plans/NEW': { coachId: 'c1', clientId: 'cl', status: 'active' } };
const E = { log_1_0_0_s0: { carga: 50, reps: 8, done: true } }, E2 = Object.assign({}, E, { log_2_0_0_s0: { carga: 55, reps: 8, done: true } });
const root = (x) => Object.assign({ planId: 'OLD', currentWeek: 3, entries: E, exerciseHistory: { Press: [1] }, exerciseUnits: { Press: 'kg' } }, x);
const base = (extra) => Object.assign({ 'clients/cl': client }, chain, extra);
const mirrorOk = (m) => assert.equal(isValidLogMirrorPair('NEW', m.data['logs/cl'], m.data['logs/cl/mesos/NEW']), true, 'READY implies a valid engine mirror pair');
const pendingNoWrites = async (m, run, code) => {
  const before = JSON.stringify(m.data);
  assert.equal(await run(m), 'PENDING'); assert.equal(m.diag(), code);
  assert.equal(m.prepared(), 0, 'PENDING by validation prepares ZERO writes'); assert.equal(JSON.stringify(m.data), before);
};

for (const route of ['_initNewPlanWeekOne', '_recoverAmbiguousLogInitialization']) {
  const run = (m) => route === '_initNewPlanWeekOne' ? m.f._initNewPlanWeekOne('cl', 'NEW', 'OLD') : m.f._recoverAmbiguousLogInitialization('cl', 'NEW');
  const T = (n, fn) => test(route + ': ' + n, fn);

  T('omitted map field is not invalid: root archived verbatim, valid mirror, idempotent', async () => {
    const m = makeDb(base({ 'logs/cl': { planId: 'OLD', currentWeek: 2, entries: E } }));
    assert.equal(await run(m), 'READY'); mirrorOk(m);
    assert.deepEqual(m.data['logs/cl/mesos/OLD'], { planId: 'OLD', currentWeek: 2, entries: E });
    const before = JSON.stringify(m.data), c = m.commits(); assert.equal(await run(m), 'READY'); assert.equal(JSON.stringify(m.data), before); assert.equal(m.commits(), c);
  });

  T('ADDITIVE difference in plan-bound entries (root holds records the archive lacks; independent metadata differs) is merged; nothing existing changes; mirror valid', async () => {
    const arch = root({ entries: E }), r = root({ entries: E2, seguimientoSummary: { x: 1 }, updatedAt: 99 });
    const m = makeDb(base({ 'logs/cl': r, 'logs/cl/mesos/OLD': Object.assign({ updatedAt: 1 }, arch) }));
    assert.equal(await run(m), 'READY'); mirrorOk(m);
    const a = m.data['logs/cl/mesos/OLD'];
    assert.deepEqual(a.entries, E2); assert.equal(a.seguimientoSummary, undefined); assert.deepEqual(a.exerciseHistory, arch.exerciseHistory); assert.equal(a.updatedAt, 1);
    assert.equal(Object.keys(m.data).some(k => k.startsWith('plans_backup/')), false, 'no plans_backup usage');
  });

  T('additive difference OUTSIDE entries (units, history, canonical or extra keys) fails closed with zero writes, even with a verified chain', async () => {
    for (const [label, r] of [['units', root({ exerciseUnits: { Press: 'kg', Remo: 'lb' } })], ['history', root({ exerciseHistory: { Press: [1], Remo: [2] } })],
      ['canonical', root({ progressionApplications: { k: { state: 'APPLIED' } } })], ['extra', root({ ciWeekly: { a: 1 } })]]) {
      const m = makeDb(base({ 'logs/cl': r, 'logs/cl/mesos/OLD': root({ exerciseUnits: { Press: 'kg' }, exerciseHistory: { Press: [1] } }) }));
      await pendingNoWrites(m, run, 'ADDITIVE_NON_ENTRY_DIFFERENCE'); assert.ok(label);
    }
    await pendingNoWrites(makeDb(base({ 'logs/cl': root({ exerciseUnits: { ex1: 'lb' } }), 'logs/cl/mesos/OLD': { planId: 'OLD', currentWeek: 3, entries: E } })), run, 'ADDITIVE_NON_ENTRY_DIFFERENCE');
  });

  T('archive that is a SUPERSET of the root is accepted as is', async () => {
    const m = makeDb(base({ 'logs/cl': root({ entries: E }), 'logs/cl/mesos/OLD': root({ entries: E2 }) }));
    assert.equal(await run(m), 'READY'); mirrorOk(m); assert.deepEqual(m.data['logs/cl/mesos/OLD'].entries, E2);
  });

  T('MATERIAL CONFLICT on one record (archive carga 40 vs root 50): PENDING HISTORICAL_CONFLICT, both versions untouched, zero writes', async () => {
    const m = makeDb(base({ 'logs/cl': root(), 'logs/cl/mesos/OLD': root({ entries: { log_1_0_0_s0: { carga: 40, reps: 8, done: true } } }) }));
    await pendingNoWrites(m, run, 'HISTORICAL_CONFLICT');
    assert.equal(m.data['logs/cl'].entries.log_1_0_0_s0.carga, 50); assert.equal(m.data['logs/cl/mesos/OLD'].entries.log_1_0_0_s0.carga, 40);
    for (const [k, mut] of [['history', { exerciseHistory: { Press: [2] } }], ['units', { exerciseUnits: { Press: 'lb' } }], ['week', { currentWeek: 2 }]]) {
      const n = makeDb(base({ 'logs/cl': root(), 'logs/cl/mesos/OLD': root(mut) })); await pendingNoWrites(n, run, 'HISTORICAL_CONFLICT'); assert.ok(k);
    }
  });

  T('archive belonging to ANOTHER plan never counts as the predecessor archive', async () => {
    const m = makeDb(base({ 'logs/cl': root(), 'logs/cl/mesos/OLD': root({ planId: 'OTHER' }) }));
    await pendingNoWrites(m, run, 'ARCHIVE_BELONGS_TO_OTHER_PLAN');
  });

  T('additive/root-only rotation WITHOUT a verified predecessor chain: PENDING, zero writes (wrong coach, wrong client, missing plan)', async () => {
    for (const bad of [{ 'plans/OLD': { coachId: 'c2', clientId: 'cl', supersededBy: 'NEW' } }, { 'plans/OLD': { coachId: 'c1', clientId: 'other', supersededBy: 'NEW' } }, null]) {
      for (const logs of [{ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root() }, { 'logs/cl': root() }]) {
        const init = base(logs); if (bad) Object.assign(init, bad); else delete init['plans/OLD'];
        await pendingNoWrites(makeDb(init), run, 'PREDECESSOR_UNVERIFIED');
      }
    }
  });

  T('LEGACY_UNBOUND root with evidence is NEVER rewritten and NEVER READY (a new mesocycle alone is not a mirror); empty unbound root initializes', async () => {
    const legacy = { currentWeek: 2, entries: E, exerciseHistory: {}, exerciseUnits: {} };
    await pendingNoWrites(makeDb(base({ 'logs/cl': legacy })), run, 'LEGACY_UNBOUND_ROOT');
    const withMeso = makeDb(base({ 'logs/cl': legacy, 'logs/cl/mesos/NEW': { planId: 'NEW', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} } }));
    await pendingNoWrites(withMeso, run, 'LEGACY_UNBOUND_ROOT');
    const empty = makeDb(base({ 'logs/cl': { currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} } }));
    assert.equal(await run(empty), 'READY'); mirrorOk(empty);
  });

  T('validation failures prepare ZERO writes: unsupported map keys (__x__, empty) and non-map values in root or archive', async () => {
    await pendingNoWrites(makeDb(base({ 'logs/cl': root({ exerciseHistory: { __bad__: [1] } }) })), run, 'INVALID_LOG_MAP');
    await pendingNoWrites(makeDb(base({ 'logs/cl': root({ exerciseUnits: { '': 'kg' } }), 'logs/cl/mesos/OLD': root() })), run, 'INVALID_LOG_MAP');
    await pendingNoWrites(makeDb(base({ 'logs/cl': root({ entries: [1] }) })), run, 'INVALID_LOG_MAP');
    // additive root that WOULD have required a write, but the archive map is invalid: still nothing prepared
    await pendingNoWrites(makeDb(base({ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root({ exerciseHistory: { __bad__: 1 } }) })), run, 'INVALID_ARCHIVE');
  });

  T('legitimate exercise keys (spaces, dots, accents, slashes, parentheses) are preserved verbatim; no field path is built from them', async () => {
    const keys = ['Curl 21.5 (mancuernas)', 'Sentadilla búlgara', 'Press a/b', 'Remo.v2 ñ', 'a b.c.d'];
    const hist = Object.fromEntries(keys.map(k => [k, [{ load: 10 }]])), units = Object.fromEntries(keys.map(k => [k, 'kg']));
    const m = makeDb(base({ 'logs/cl': root({ entries: E2, exerciseHistory: hist, exerciseUnits: units }), 'logs/cl/mesos/OLD': root({ exerciseHistory: hist, exerciseUnits: units }) }));
    assert.equal(await run(m), 'READY'); mirrorOk(m);
    assert.deepEqual(m.data['logs/cl/mesos/OLD'].exerciseHistory, hist); assert.deepEqual(m.data['logs/cl/mesos/NEW'].exerciseHistory, hist);
  });

  T('client without history, active plan changed meanwhile, other coach, other client: isolation', async () => {
    const m = makeDb(base({})); assert.equal(await run(m), 'READY'); mirrorOk(m);
    await pendingNoWrites(makeDb(base({ 'clients/cl': { coachId: 'c1', activePlanId: 'NEWER' } })), run, 'CLIENT_ACTIVE_PLAN_CHANGED_OR_NOT_OWNED');
    await pendingNoWrites(makeDb(base({ 'clients/cl': { coachId: 'c2', activePlanId: 'NEW' } })), run, 'CLIENT_ACTIVE_PLAN_CHANGED_OR_NOT_OWNED');
    const other = { planId: 'OLD', currentWeek: 5, entries: { z: { done: true } }, exerciseHistory: {}, exerciseUnits: {} };
    const x = makeDb(base({ 'logs/cl': root(), 'logs/cl2': other, 'logs/cl2/mesos/OLD': other, 'clients/cl2': { coachId: 'c1', activePlanId: 'OLD' } }));
    assert.equal(await run(x), 'READY'); assert.deepEqual(x.data['logs/cl2'], other); assert.deepEqual(x.data['logs/cl2/mesos/OLD'], other);
  });

  T('populated logs of the new plan are never replaced; READY only when root and mesocycle agree', async () => {
    const mine = { planId: 'NEW', currentWeek: 2, entries: E, exerciseHistory: {}, exerciseUnits: {} };
    const m = makeDb(base({ 'logs/cl': mine, 'logs/cl/mesos/NEW': mine })); assert.equal(await run(m), 'READY'); assert.equal(m.commits(), 0);
    await pendingNoWrites(makeDb(base({ 'logs/cl': mine })), run, 'ROOT_BOUND_WITHOUT_MESO');
    await pendingNoWrites(makeDb(base({ 'logs/cl': mine, 'logs/cl/mesos/NEW': Object.assign({}, mine, { entries: E2 }) })), run, 'MIRROR_MISMATCH');
    await pendingNoWrites(makeDb(base({ 'logs/cl': root(), 'logs/cl/mesos/NEW': mine })), run, 'NEW_MESO_EXISTS_ROOT_NOT_ROTATED');
  });

  // T894: the Client trained the new plan before the Coach integrated it.
  const OWN = { log_1_1_0_s0: { carga: 60, reps: 8, done: true, ts: 5 }, done_1_1: true };
  const newPlan = { coachId: 'c1', clientId: 'cl', status: 'active', days: [{ exercises: [{ prescriptionExerciseId: 'pid-new' }] }] };
  const trained = (x) => Object.assign({ planId: 'NEW', currentWeek: 1, entries: OWN, exerciseHistory: { Remo: [9] }, updatedAt: 7 }, x);
  const world = (extra) => base(Object.assign({ 'plans/NEW': newPlan, 'logs/cl': root(), 'logs/cl/mesos/NEW': trained() }, extra));

  T('trained new mesocycle is adopted: predecessor preserved, Client records untouched, valid mirror, idempotent', async () => {
    const m = makeDb(world({}));
    assert.equal(await run(m), 'READY'); mirrorOk(m);
    assert.deepEqual(m.data['logs/cl/mesos/OLD'], root(), 'root-only predecessor archived verbatim');
    assert.deepEqual(m.data['logs/cl'].entries, OWN); assert.equal(m.data['logs/cl'].currentWeek, 1);
    assert.deepEqual(m.data['logs/cl/mesos/NEW'].entries, OWN);
    assert.deepEqual(m.data['logs/cl'].exerciseHistory, { Press: [1], Remo: [9] });
    const before = JSON.stringify(m.data), c = m.commits();
    assert.equal(await run(m), 'READY'); assert.equal(JSON.stringify(m.data), before); assert.equal(m.commits(), c);
  });

  T('an existing archive is kept and the same exercise history key takes the newer value of the new mesocycle', async () => {
    const m = makeDb(world({ 'logs/cl/mesos/OLD': root(), 'logs/cl/mesos/NEW': trained({ exerciseHistory: { Press: [2] } }) }));
    assert.equal(await run(m), 'READY'); mirrorOk(m);
    assert.deepEqual(m.data['logs/cl/mesos/OLD'], root());
    assert.deepEqual(m.data['logs/cl'].exerciseHistory, { Press: [2] });
  });

  T('copies of predecessor records in the new mesocycle are never adopted', async () => {
    const copy = { log_1_0_0_s0: E.log_1_0_0_s0 };
    await pendingNoWrites(makeDb(world({ 'logs/cl/mesos/NEW': trained({ entries: Object.assign({}, OWN, copy) }) })), run, 'NEW_MESO_EXISTS_ROOT_NOT_ROTATED');
    const marked = root({ entries: Object.assign({ done_2_0: true }, E) });
    await pendingNoWrites(makeDb(world({ 'logs/cl': marked, 'logs/cl/mesos/NEW': trained({ entries: Object.assign({ done_2_0: true }, OWN) }) })), run,
      'NEW_MESO_EXISTS_ROOT_NOT_ROTATED');
    const ownSession = root({ entries: Object.assign({ done_1_1: true }, E) });   // same mark, but the new plan trained that session itself
    const m = makeDb(world({ 'logs/cl': ownSession })); assert.equal(await run(m), 'READY'); mirrorOk(m);
  });

  T('foreign records, unverified predecessor, conflicting archive or unreadable week stay PENDING with zero writes', async () => {
    const foreign = { log_1_0_0_s1: { prescriptionExerciseId: 'pid-old', carga: 1, ts: 9 } };
    await pendingNoWrites(makeDb(world({ 'logs/cl/mesos/NEW': trained({ entries: Object.assign({}, OWN, foreign) }) })), run, 'FOREIGN_PLAN_EXECUTION_IN_LOGBOOK');
    await pendingNoWrites(makeDb(world({ 'plans/OLD': { coachId: 'c1', clientId: 'cl', status: 'active' } })), run, 'PREDECESSOR_UNVERIFIED');
    await pendingNoWrites(makeDb(world({ 'logs/cl/mesos/OLD': root({ entries: { log_1_0_0_s0: { carga: 1 } } }) })), run, 'HISTORICAL_CONFLICT');
    await pendingNoWrites(makeDb(world({ 'logs/cl/mesos/NEW': trained({ currentWeek: undefined }) })), run, 'NEW_MESO_EXISTS_ROOT_NOT_ROTATED');
  });

  T('concurrent adoptions commit once and end consistent', async () => {
    const m = makeDb(world({}));
    assert.deepEqual(await Promise.all([run(m), run(m), run(m)]), ['READY', 'READY', 'READY']);
    assert.equal(m.commits(), 1); mirrorOk(m); assert.deepEqual(m.data['logs/cl/mesos/OLD'], root());
  });

  T('concurrent recoveries commit once and end consistent (valid mirror, archive intact)', async () => {
    const m = makeDb(base({ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root() }));
    assert.deepEqual(await Promise.all([run(m), run(m), run(m)]), ['READY', 'READY', 'READY']);
    assert.equal(m.commits(), 1); mirrorOk(m); assert.deepEqual(m.data['logs/cl/mesos/OLD'].entries, E2);
  });
}

test('existing active plan retry: PENDING keeps the attempt and its plan id; the retry confirms, creates no second plan and clears the journal only after verified sync', async () => {
  const h = harness(assignBase()); h.ctx.window._importedPlan = planObjFor();
  let syncCalls = 0;
  h.ctx._initNewPlanWeekOne = async () => 'PENDING';
  h.ctx._recoverAmbiguousLogInitialization = async () => 'READY';
  h.ctx._syncPlanEngineAfterActivation = async () => { syncCalls++; return { status: 'AUTHORIZED_VERIFIED', numericApplyAuthorized: true }; };
  assert.equal(await h.ctx.saveImportedPlan('cl1'), false);
  assert.equal(newPlans(h).length, 1); assert.equal(syncCalls, 0, 'no sync while the logbook is unconfirmed');
  assert.ok(Object.values(h.ls).join('').includes('logInitializationPending'), 'journal keeps the attempt');
  const planId = newPlans(h)[0].split('/')[1];
  assert.equal(await h.ctx.saveImportedPlan('cl1'), true);
  assert.equal(newPlans(h).length, 1, 'no duplicate plan'); assert.equal(h.st.data['clients/cl1'].activePlanId, planId); assert.equal(syncCalls, 1);
  assert.equal(Object.values(h.ls).join('').includes(planId), false, 'journal confirmed (cleared) after verified integration');
});

test('automatic recovery on login completes the whole attempt through the integration routine, once per client/plan, never for foreign or superseded attempts', async () => {
  const journal = { 'import:cl:a': { planId: 'NEW', coach: 'c1', logInitializationPending: true }, 'manual:cl:b': { planId: 'NEW', coach: 'c1', logInitializationPending: true },
    'import:cl:old': { planId: 'OLD', coach: 'c1', logInitializationPending: true }, 'import:cl:foreign': { planId: 'NEW', coach: 'c2', logInitializationPending: true },
    'import:cl:clean': { planId: 'NEW', coach: 'c1', logInitializationPending: false } };
  const calls = [];
  const getDoc = async () => ({ exists: () => true, data: () => ({ coachId: 'c1', activePlanId: 'NEW' }) });
  const run = new Function('db', 'currentCoach', '_journalRead', 'getDoc', 'doc', '_recoverActivePlanIntegration', fnSrc('_recoverPendingLogInitializations') + '\nreturn _recoverPendingLogInitializations;')(
    {}, { uid: 'c1' }, () => journal, getDoc, () => ({}), async (c, p, u) => { calls.push([c, p, u]); return { ok: true, stage: 'RECOVERED_VERIFIED' }; });
  const r = await run();
  assert.deepEqual(calls, [['cl', 'NEW', 'c1']]); assert.equal(r.length, 1);
});

test('opening the dossier recovers WITHOUT any local journal (other device): server LOG_EVIDENCE_MISMATCH triggers exactly one automatic attempt', async () => {
  const target = { textContent: '' }, btn = { hidden: true, disabled: true, classList: { toggle() {} } }; const calls = [];
  const ctx = { currentCoach: { uid: 'coach' }, _detailClientId: 'client', _detailClientData: { activePlanId: 'plan' },
    auth: { currentUser: { uid: 'coach', getIdToken: async () => 't' } }, fetch: async () => ({ ok: false, status: 409, json: async () => ({ error: 'LOG_EVIDENCE_MISMATCH' }) }),
    document: { getElementById: (id) => (id === 'clientIntegrationState' ? target : id === 'clientIntegrationRecoverBtn' ? btn : null) },
    _recoverActivePlanIntegration: async (...a) => { calls.push(a); return { ok: true }; }, globalThis: {} };
  const vm = require('node:vm'); vm.createContext(ctx); vm.runInContext(fnSrc('_showActivePlanIntegrationState'), ctx);
  await ctx._showActivePlanIntegrationState('client', 'plan', 'coach'); await ctx._showActivePlanIntegrationState('client', 'plan', 'coach');
  assert.deepEqual(calls, [['client', 'plan', 'coach']]);
});
