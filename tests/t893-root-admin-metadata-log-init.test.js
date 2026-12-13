'use strict';
// T893: automatic engine integration after importing a plan must not be blocked by ADMINISTRATIVE fields of the root logbook
// (identity `clientId`, coach `seguimientoRequests`). Contract:
//   - administrative fields are validated and PRESERVED VERBATIM in the root (never deleted, never rewritten, never copied away);
//   - real history (entries, exerciseHistory, exerciseUnits, canonical progression fields, unknown keys) stays fail-closed;
//   - the REAL _assignPlanTxn + _recoverAmbiguousLogInitialization run end to end against an in-memory Firestore with transactions
//     and mergeFields semantics; only the HTTP motor synchronization is scripted.
// Ayrton / Cliente D are reproduced as ANONYMIZED regression shapes (opaque ids, no real data).
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc, makeStore, harness } = require('./helpers/coach-assign-harness.js');
const { isValidLogMirrorPair } = require('../scripts/pilot/operational-source-migration.cjs');

const REAL = ['_matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_recoverAmbiguousLogInitialization', '_initNewPlanWeekOne'];
const clone = (v) => JSON.parse(JSON.stringify(v));

// ── store: transactions with mergeFields, join-path doc(), optimistic versions, commit counter per path ───────────────
function integrated(init) {
  const st = makeStore(init), ver = {}, writesLog = [];
  st.doc = (first, ...p) => {
    if (first && first.__coll) { const id = 'auto' + (++st._auto || (st._auto = 1)); return { path: first.__coll + '/' + id, id, __coll: first.__coll }; }
    return { path: p.join('/'), id: p[p.length - 1], __coll: p[0] };
  };
  st.runTransaction = async (_db, fn) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reads = {}, writes = [];
      const tx = {
        get: async (ref) => { reads[ref.path] = ver[ref.path] || 0; const v = st.data[ref.path]; return { exists: () => v !== undefined, data: () => clone(v), ref }; },
        set: (ref, v, o) => writes.push(['set', ref.path, clone(v), o]),
        update: (ref, v) => { if (st.data[ref.path] === undefined) throw new Error('update of a missing document'); writes.push(['update', ref.path, clone(v)]); }
      };
      const out = await fn(tx);
      if (st.hooks.beforeCommit) await st.hooks.beforeCommit();
      if (st.hooks.failCommit && !st.hooks.applyThenFail) { st.log.failures++; throw st.hooks.failCommit; }
      if (Object.keys(reads).some((p) => (ver[p] || 0) !== reads[p])) continue;
      for (const [op, p, v, o] of writes) {
        if (op === 'update') Object.assign(st.data[p], v);
        else if (o && o.mergeFields) { st.data[p] = st.data[p] || {}; for (const f of o.mergeFields) { assert.ok(!f.includes('.'), 'fixed top-level mergeFields only'); if (v[f] !== undefined) st.data[p][f] = v[f]; } }
        else st.data[p] = v;
        ver[p] = (ver[p] || 0) + 1; writesLog.push(p);
      }
      if (writes.length) st.log.commits++;
      return out;
    }
    throw new Error('aborted');
  };
  const h = harness(null, { st });
  vm.runInContext(REAL.map(fnSrc).join('\n') + '\nthis._initNewPlanWeekOne=_initNewPlanWeekOne;this._recoverAmbiguousLogInitialization=_recoverAmbiguousLogInitialization;', h.ctx);
  h.writesLog = writesLog;
  return h;
}
const E_OLD = { log_1_0_0_s0: { carga: 50, reps: 8, done: true, prescriptionExerciseId: 'pidA' }, log_1_0_1_s0: { carga: 30, reps: 10, done: true, prescriptionExerciseId: 'pidB' } };
const HIST = { Press: [{ load: 50 }], Remo: [{ load: 30 }] }, UNITS = { Press: 'kg', Remo: 'kg' };
const REQS = [{ id: 'req1', status: 'pending', planId: 'OLD', createdAt: '2026-11-28T02:51:39Z' }];
const planDoc = (pids) => ({ clientId: 'cl1', coachId: 'c1', status: 'active', weeks: 4,
  days: [{ dayIndex: 0, label: 'D1', exercises: pids.map((p) => ({ exerciseName: p, prescriptionExerciseId: p, sets: [{ setIndex: 0, repsTarget: 8, rirTarget: 2, load: 0, restSeconds: 90 }] })) }] });
const rootOld = (x) => Object.assign({ planId: 'p0', currentWeek: 3, entries: E_OLD, exerciseHistory: HIST, exerciseUnits: UNITS, updatedAt: 1 }, x);
const world = (logs, client) => Object.assign({
  'clients/cl1': Object.assign({ coachId: 'c1', displayName: 'Cliente', activePlanId: 'p0' }, client || {}),
  'plans/p0': { coachId: 'c1', clientId: 'cl1', status: 'active', weeks: 4, days: planDoc(['pidA', 'pidB']).days, updatedAt: '2026-11-01T00:00:00.000Z' }
}, logs || {});
const verified = { status: 'AUTHORIZED_VERIFIED', numericApplyAuthorized: true };
const reqFor = (key, pids, prev) => ({ kind: 'import', sourceKey: key, clientId: 'cl1', expectedPrevPlanId: prev === undefined ? 'p0' : prev, buildPlanDoc: () => planDoc(pids || ['pidC', 'pidD']) });
const planKeys = (h) => Object.keys(h.st.data).filter((k) => /^plans\/auto/.test(k));

// ── A. log-initialization level ───────────────────────────────────────────────────────────────────────────────────────
const init = (h, plan) => h.ctx._recoverAmbiguousLogInitialization('cl1', plan || 'NEW');
const setup = (logs, extra) => { const h = integrated(Object.assign(world(logs, { activePlanId: 'NEW' }), { 'plans/NEW': planDoc(['pidC', 'pidD']), 'plans/p0': { coachId: 'c1', clientId: 'cl1', status: 'superseded', supersededBy: 'NEW', days: [] } }, extra || {})); return h; };
const diag = (h) => (vm.runInContext('globalThis._lastLogInitDiagnostic', h.ctx) || {}).code || null;
const noWrite = async (h, code) => { const before = JSON.stringify(h.st.data); assert.equal(await init(h), 'PENDING'); assert.equal(diag(h), code); assert.equal(JSON.stringify(h.st.data), before); assert.equal(h.writesLog.length, 0, 'PENDING prepares zero writes'); };

test('A1 root with clientId + seguimientoRequests and an archive that lacks them: READY, administrative fields preserved verbatim in the root, history carried, mirror valid', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS, seguimientoSummary: { n: 1 } });
  const archive = rootOld({});
  const h = setup({ 'logs/cl1': root, 'logs/cl1/mesos/p0': archive });
  assert.equal(await init(h), 'READY');
  const r = h.st.data['logs/cl1'];
  assert.equal(r.clientId, 'cl1'); assert.deepEqual(r.seguimientoRequests, REQS); assert.deepEqual(r.seguimientoSummary, { n: 1 });
  assert.equal(r.planId, 'NEW'); assert.equal(r.currentWeek, 1); assert.deepEqual(r.entries, {});
  assert.deepEqual(r.exerciseHistory, HIST, 'history of the predecessor is carried into the new mirror');
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'], archive, 'the predecessor archive is untouched (nothing additive to merge)');
  assert.equal(isValidLogMirrorPair('NEW', r, h.st.data['logs/cl1/mesos/NEW']), true);
});

test('A2 root-only predecessor (no archive) with administrative fields is archived verbatim, administrative fields included, and also stay in the root', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS });
  const h = setup({ 'logs/cl1': root });
  assert.equal(await init(h), 'READY');
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'], root);
  assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS); assert.equal(h.st.data['logs/cl1'].clientId, 'cl1');
});

test('A3 additive ENTRIES plus administrative fields: entries merged into the archive, administrative fields never copied into it and never lost from the root', async () => {
  const E2 = Object.assign({}, E_OLD, { log_2_0_0_s0: { carga: 55, reps: 8, done: true, prescriptionExerciseId: 'pidA' } });
  const h = setup({ 'logs/cl1': rootOld({ entries: E2, clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({}) });
  assert.equal(await init(h), 'READY');
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'].entries, E2); assert.equal(h.st.data['logs/cl1/mesos/p0'].seguimientoRequests, undefined);
  assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS);
});

test('A4 an older seguimientoRequests snapshot in the archive is NOT a conflict (the root is the live copy); both survive as they were', async () => {
  const older = [{ id: 'req0', status: 'resolved' }];
  const h = setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({ seguimientoRequests: older }) });
  assert.equal(await init(h), 'READY');
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'].seguimientoRequests, older); assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS);
});

test('A5 identity mismatch or malformed administrative field fails closed with zero writes (nothing is deleted to get past it)', async () => {
  await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'someone-else' }), 'logs/cl1/mesos/p0': rootOld({}) }), 'ROOT_IDENTITY_MISMATCH');
  // seguimientoRequests is an ARRAY (Coach/Client use Array.isArray; every production logbook read-only scanned holds an array): maps and scalars are not legitimate.
  for (const bad of [null, 'text', 7, true, {}, { req1: { status: 'pending' } }]) await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: bad }), 'logs/cl1/mesos/p0': rootOld({}) }), 'INVALID_ROOT_ADMIN_FIELD');
});

test('A10 an archive of the predecessor that belongs to ANOTHER client (clientId) is never a valid predecessor: zero writes, nothing rotated or merged', async () => {
  await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({ clientId: 'someone-else' }) }), 'ARCHIVE_IDENTITY_MISMATCH');
  // also when the root holds additive entries the archive lacks (the path that would otherwise merge into the archive)
  const E2 = Object.assign({}, E_OLD, { log_2_0_0_s0: { carga: 55, reps: 8, done: true, prescriptionExerciseId: 'pidA' } });
  await noWrite(setup({ 'logs/cl1': rootOld({ entries: E2, clientId: 'cl1' }), 'logs/cl1/mesos/p0': rootOld({ clientId: 'someone-else' }) }), 'ARCHIVE_IDENTITY_MISMATCH');
  // an unreadable identity (non-string, non-matching) is equally rejected
  for (const bad of [7, null, {}, ['cl1']]) await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'cl1' }), 'logs/cl1/mesos/p0': rootOld({ clientId: bad }) }), 'ARCHIVE_IDENTITY_MISMATCH');
});

test('A11 a malformed administrative field inside the archive (seguimientoRequests not an array) fails closed; a matching archive with a legitimate array is accepted and kept verbatim', async () => {
  for (const bad of [{}, 'text', 7, null]) await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({ seguimientoRequests: bad }) }), 'INVALID_ARCHIVE_ADMIN_FIELD');
  const older = [{ id: 'req0', status: 'resolved' }];
  const h = setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({ clientId: 'cl1', seguimientoRequests: older }) });
  assert.equal(await init(h), 'READY');
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'].seguimientoRequests, older); assert.equal(h.st.data['logs/cl1/mesos/p0'].clientId, 'cl1');
  assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS);
});

test('A12 an already-initialized mirror (new mesocycle) carrying ANOTHER client identity is never READY', async () => {
  const mirror = { planId: 'NEW', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  const ok = setup({ 'logs/cl1': Object.assign({ clientId: 'cl1' }, mirror), 'logs/cl1/mesos/NEW': Object.assign({ clientId: 'cl1' }, mirror) });
  assert.equal(await init(ok), 'READY');
  await noWrite(setup({ 'logs/cl1': Object.assign({ clientId: 'cl1' }, mirror), 'logs/cl1/mesos/NEW': Object.assign({ clientId: 'someone-else' }, mirror) }), 'MIRROR_IDENTITY_MISMATCH');
});

test('A6 REAL history still fails closed even when administrative fields are present (units, history, canonical progression, unknown keys)', async () => {
  for (const x of [{ exerciseUnits: { Press: 'kg', Remo: 'kg', Curl: 'lb' } }, { exerciseHistory: Object.assign({}, HIST, { Curl: [1] }) },
    { progressionApplications: { k: { state: 'APPLIED' } } }, { ciWeekly: { a: 1 } }]) {
    await noWrite(setup({ 'logs/cl1': rootOld(Object.assign({ clientId: 'cl1', seguimientoRequests: REQS }, x)), 'logs/cl1/mesos/p0': rootOld({}) }), 'ADDITIVE_NON_ENTRY_DIFFERENCE');
  }
  await noWrite(setup({ 'logs/cl1': rootOld({ clientId: 'cl1' }), 'logs/cl1/mesos/p0': rootOld({ entries: { log_1_0_0_s0: { carga: 40, reps: 8, done: true, prescriptionExerciseId: 'pidA' } } }) }), 'HISTORICAL_CONFLICT');
});

test('A7 a legacy UNBOUND root with real history is still never rotated; an unbound root holding ONLY administrative fields initializes and keeps them', async () => {
  await noWrite(setup({ 'logs/cl1': { clientId: 'cl1', currentWeek: 2, entries: E_OLD, exerciseHistory: {}, exerciseUnits: {} } }), 'LEGACY_UNBOUND_ROOT');
  const h = setup({ 'logs/cl1': { clientId: 'cl1', seguimientoRequests: REQS, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} } });
  assert.equal(await init(h), 'READY');
  assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS); assert.equal(h.st.data['logs/cl1'].planId, 'NEW');
});

test('A8 idempotent retry: a second and a concurrent run commit nothing new and change nothing', async () => {
  const h = setup({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({}) });
  assert.deepEqual(await Promise.all([init(h), init(h), init(h)]), ['READY', 'READY', 'READY']);
  const snap = JSON.stringify(h.st.data), c = h.st.log.commits;
  assert.equal(await init(h), 'READY'); assert.equal(JSON.stringify(h.st.data), snap); assert.equal(h.st.log.commits, c);
});

test('A9 a logbook relabelled with PIDs the plan does not prescribe is never READY (PID replacement)', async () => {
  const mine = { planId: 'NEW', currentWeek: 2, entries: { log_1_0_0_s0: { done: true, prescriptionExerciseId: 'pidA' } }, exerciseHistory: {}, exerciseUnits: {}, clientId: 'cl1' };
  await noWrite(setup({ 'logs/cl1': mine, 'logs/cl1/mesos/NEW': mine }), 'FOREIGN_PLAN_EXECUTION_IN_LOGBOOK');
});

// ── B. end to end: real activation + real log initialization + scripted motor synchronization ─────────────────────────
const e2e = async (logs, syncAnswer, client) => {
  const h = integrated(world(logs, client)); const calls = [];
  h.ctx._syncPlanEngineAfterActivation = async (uid, pid) => { calls.push([uid, pid]); return typeof syncAnswer === 'function' ? syncAnswer(calls.length) : syncAnswer; };
  return { h, calls };
};

test('B1 new client (no active plan, no logbook): activation initializes week 1 and synchronizes the engine once', async () => {
  const { h, calls } = await e2e({}, verified, { activePlanId: null });
  const r = await h.ctx._assignPlanTxn(reqFor('k1', undefined, null));
  assert.equal(r.outcome, 'COMMITTED'); assert.equal(r.logInitialization, 'READY'); assert.equal(r.integrationVerified, true);
  assert.deepEqual(calls, [['cl1', r.planId]]); assert.equal(isValidLogMirrorPair(r.planId, h.st.data['logs/cl1'], h.st.data['logs/cl1/mesos/' + r.planId]), true);
  assert.deepEqual(h.ctx._journalRead(), {}, 'verified integration clears the attempt journal');
});

test('B2 renewal of an existing client with history + seguimientoRequests: one import completes the integration with no Coach intervention; history, archive and requests preserved', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS });
  const { h, calls } = await e2e({ 'logs/cl1': root, 'logs/cl1/mesos/p0': rootOld({}) }, verified);
  const r = await h.ctx._assignPlanTxn(reqFor('k1'));
  assert.equal(r.logInitialization, 'READY'); assert.equal(r.integrationVerified, true); assert.equal(calls.length, 1);
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'], rootOld({}), 'archive of the previous mesocycle intact');
  assert.deepEqual(h.st.data['logs/cl1'].exerciseHistory, HIST); assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, REQS);
  assert.equal(h.st.data['logs/cl1'].planId, r.planId); assert.equal(isValidLogMirrorPair(r.planId, h.st.data['logs/cl1'], h.st.data['logs/cl1/mesos/' + r.planId]), true);
  // previous plan retired, backed up; new plan carries the new PIDs only
  assert.equal(h.st.data['plans/p0'].status, 'superseded'); assert.equal(h.st.data['plans/p0'].supersededBy, r.planId);
  assert.ok(Object.keys(h.st.data).some((k) => k.startsWith('plans_backup/p0__replaced_by__')), 'previous plan backed up');
  const pids = h.st.data['plans/' + r.planId].days[0].exercises.map((e) => e.prescriptionExerciseId);
  assert.deepEqual(pids, ['pidC', 'pidD']); assert.equal(pids.includes('pidA'), false, 'obsolete PIDs are not reused');
});

test('B3 anonymized regression "Ayrton": previous plan superseded after a root bound to it, archive without clientId/seguimientoRequests -> integrates without "Recuperar integración"', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS, seguimientoSummary: { s: 1 }, entries: Object.assign({}, E_OLD, { log_3_0_0_s0: { carga: 60, reps: 6, done: true, prescriptionExerciseId: 'pidA' } }) });
  const { h } = await e2e({ 'logs/cl1': root, 'logs/cl1/mesos/p0': rootOld({ entries: E_OLD }) }, verified);
  const r = await h.ctx._assignPlanTxn(reqFor('k1'));
  assert.equal(r.logInitialization, 'READY'); assert.equal(r.integrationVerified, true);
  assert.deepEqual(h.st.data['logs/cl1/mesos/p0'].entries, root.entries, 'the additive record was merged into the archive: nothing lost');
});

test('B4 anonymized regression "Cliente D": summaries plus administrative fields, with and without an archive', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS, seguimientoSummary: { s: 2 }, progressionApplicationSummary: { a: 1 } });
  const noArchive = (await e2e({ 'logs/cl1': root }, verified)).h;
  assert.equal((await noArchive.ctx._assignPlanTxn(reqFor('k1'))).integrationVerified, true); assert.deepEqual(noArchive.st.data['logs/cl1/mesos/p0'], root, 'root archived verbatim');
  const archived = (await e2e({ 'logs/cl1': root, 'logs/cl1/mesos/p0': rootOld({}) }, verified)).h;
  assert.equal((await archived.ctx._assignPlanTxn(reqFor('k1'))).integrationVerified, true); assert.deepEqual(archived.st.data['logs/cl1/mesos/p0'], rootOld({}), 'archive intact');
});

test('B5 partial synchronization failure: plan active and logbook READY; retry reuses the SAME plan, rewrites nothing, and only then clears the journal', async () => {
  const { h, calls } = await e2e({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({}) },
    (n) => (n === 1 ? { status: 'RENEWAL_FAILED', engineState: 'COACH_INTERVENTION_REQUIRED', numericApplyAuthorized: false, retryable: true } : verified));
  const req = reqFor('k1');
  const first = await h.ctx._assignPlanTxn(req);
  assert.equal(first.integrationVerified, false); assert.equal(first.logInitialization, 'READY');
  assert.equal(Object.keys(h.ctx._journalRead()).length, 1, 'journal kept while the motor is not verified');
  const plansBefore = planKeys(h).length, snap = JSON.stringify(h.st.data['logs/cl1']), c = h.st.log.commits;
  const second = await h.ctx._assignPlanTxn(req);
  assert.equal(second.outcome, 'ALREADY_ASSIGNED'); assert.equal(second.integrationVerified, true); assert.equal(calls.length, 2);
  assert.equal(planKeys(h).length, plansBefore, 'no second plan');
  assert.equal(JSON.stringify(h.st.data['logs/cl1']), snap, 'logbook not rewritten on retry'); assert.equal(h.st.log.commits, c, 'retry commits nothing');
  assert.deepEqual(h.ctx._journalRead(), {});
});

test('B6 STOP active: the import still activates plan and logbook, the engine is NOT authorized, nothing claims integration, and the retry after the release is idempotent', async () => {
  const stopped = { status: 'AUTHORIZATION_PENDING', engineState: 'AUTHORIZATION_PENDING', numericApplyAuthorized: false, renewed: false };
  const { h, calls } = await e2e({ 'logs/cl1': rootOld({ clientId: 'cl1', seguimientoRequests: REQS }), 'logs/cl1/mesos/p0': rootOld({}) }, (n) => (n === 1 ? stopped : verified));
  const req = reqFor('k1');
  const r1 = await h.ctx._assignPlanTxn(req);
  assert.equal(r1.integrationVerified, false); assert.equal(r1.engineSync.numericApplyAuthorized, false);
  assert.equal(h.st.data['clients/cl1'].activePlanId, r1.planId); assert.equal(h.st.data['logs/cl1'].planId, r1.planId);
  const r2 = await h.ctx._assignPlanTxn(req);
  assert.equal(r2.outcome, 'ALREADY_ASSIGNED'); assert.equal(r2.integrationVerified, true); assert.equal(calls.length, 2);
});

test('B7 real history that cannot be rotated safely still blocks BEFORE any engine call (no artificial pass)', async () => {
  const { h, calls } = await e2e({ 'logs/cl1': rootOld({ clientId: 'cl1', exerciseUnits: Object.assign({}, UNITS, { Curl: 'lb' }) }), 'logs/cl1/mesos/p0': rootOld({}) }, verified);
  await assert.rejects(h.ctx._assignPlanTxn(reqFor('k1')), (e) => e.assignCode === 'LOG_INIT_PENDING');
  assert.equal(calls.length, 0); assert.equal(h.st.data['logs/cl1'].planId, 'p0', 'root untouched'); assert.deepEqual(h.st.data['logs/cl1'].seguimientoRequests, undefined);
});

test('B8 the rotation never writes fields outside the six log fields: clientId/seguimientoRequests/seguimientoSummary of the root survive byte for byte', async () => {
  const root = rootOld({ clientId: 'cl1', seguimientoRequests: REQS, seguimientoSummary: { s: 3 }, progressionApplicationSummary: { p: 1 } });
  const { h } = await e2e({ 'logs/cl1': root, 'logs/cl1/mesos/p0': rootOld({}) }, verified);
  await h.ctx._assignPlanTxn(reqFor('k1'));
  for (const k of ['clientId', 'seguimientoRequests', 'seguimientoSummary', 'progressionApplicationSummary']) assert.deepEqual(h.st.data['logs/cl1'][k], root[k], k);
});
