'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../api/_numericPilotContract.js');
// Historical v1 implementation from canonical commit 6a0c7cab9168092014d05506f99900ba3991aef2.
const legacyContract = require('./fixtures/t890-numeric-contract-legacy.cjs');

const pids = ['pid_a', 'pid_b'];
const w = { schema: contract.COHORT_SCHEMA, pidsHash: contract.computePidsHash(pids), pidCount: 2 };
const plan = () => ({ days: [{ exercises: [{ prescriptionExerciseId: 'pid_a' },
  { prescriptionExerciseId: 'pid_b' }, { exerciseType: 'cardio' }] }] });

test('numeric cohort binds the entire live PID set, independent of order', () => {
  assert.equal(contract.livePlanPidsMatch(w, plan()), true);
  const p = plan(); p.days[0].exercises.reverse();
  assert.equal(contract.livePlanPidsMatch(w, p), true);
});

test('cardio variants follow the canonical exercise type normalizer', () => {
  for (const cardio of [{ exerciseType: 'CARDIO' }, { tipo: 'cardio' }, { exerciseType: ' cardio ' }]) {
    const p = plan(); p.days[0].exercises[2] = cardio;
    assert.equal(contract.livePlanPidsMatch(w, p), true);
  }
});

test('cardio PID collisions and malformed cardio IDs fail closed', () => {
  for (const cardio of [{ tipo: 'cardio', prescriptionExerciseId: 'pid_a' },
    { tipo: 'cardio', prescriptionExerciseId: ' bad ' }, { tipo: 'cardio', prescriptionExerciseId: 7 }]) {
    const p = plan(); p.days[0].exercises[2] = cardio;
    assert.equal(contract.livePlanPidsMatch(w, p), false);
  }
});

test('one prescription identity may recur on another day but not twice in one day', () => {
  const repeated = plan(); repeated.days.push({ exercises: [{ prescriptionExerciseId: 'pid_a' }] });
  assert.equal(contract.livePlanPidsMatch(w, repeated), true);
  repeated.days[0].exercises.push({ prescriptionExerciseId: 'pid_a' });
  assert.equal(contract.livePlanPidsMatch(w, repeated), false);
});
test('changed, added, removed, invalid or duplicate PID fails closed', () => {
  for (const change of [
    p => { p.days[0].exercises[1].prescriptionExerciseId = 'other'; },
    p => { p.days[0].exercises.push({ prescriptionExerciseId: 'other' }); },
    p => { p.days[0].exercises.splice(1, 1); },
    p => { delete p.days[0].exercises[1].prescriptionExerciseId; },
    p => { p.days[0].exercises[1].prescriptionExerciseId = 'pid_a'; },
    p => { delete p.days[0].exercises; },
  ]) { const p = plan(); change(p); assert.equal(contract.livePlanPidsMatch(w, p), false); }
});
test('legacy single-PID contract retains its existing targeted checks', () => {
  assert.equal(contract.livePlanPidsMatch({ schema: contract.PILOT_SCHEMA, pid: 'legacy' }, plan()), true);
});

test('proposed plan content digest is stable across key ordering and sensitive to prescription changes', () => {
  const a = { updatedAt: '2026-01-01T00:00:00Z', days: [{ exercises: [{ prescriptionExerciseId: 'p1', sets: [{ reps: 8 }] }] }] };
  const b = { days: [{ exercises: [{ sets: [{ reps: 8 }], prescriptionExerciseId: 'p1' }] }], updatedAt: a.updatedAt };
  const digest = contract.computePlanContentHash(a);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(contract.computePlanContentHash(b), digest);
  b.days[0].exercises[0].sets[0].reps = 9;
  assert.notEqual(contract.computePlanContentHash(b), digest);
});

test('proposed plan content digest rejects non-JSON values rather than coercing them', () => {
  const sparse = []; sparse.length = 1;
  for (const value of [undefined, NaN, Infinity, -0, 9007199254740992, sparse, new Date()]) {
    assert.equal(contract.computePlanContentHash({ value }), null);
  }
});

test('draft training digest ignores unrelated administrative metadata but detects training edits', () => {
  const p = { ...plan(), weeks: 6, daysPerWeek: 1, updatedAt: '2026-01-01', status: 'active', coachId: 'coach' };
  const digest = contract.computeTrainingPrescriptionHash(p);
  assert.match(digest, /^[a-f0-9]{64}$/);
  const adminChange = { ...p, updatedAt: '2026-02-01', status: 'draft_approved', displayName: 'fictional' };
  assert.equal(contract.computeTrainingPrescriptionHash(adminChange), digest);
  const trainingChange = structuredClone(p); trainingChange.days[0].exercises[0].sets = [{ reps: 8 }];
  assert.notEqual(contract.computeTrainingPrescriptionHash(trainingChange), digest);
  const rirChange = { ...p, rirByWeek: { '1': 3 } };
  assert.notEqual(contract.computeTrainingPrescriptionHash(rirChange), digest);
  assert.equal(contract.computeTrainingPrescriptionHash({ ...p, futureTrainingControl: true }), null);
  assert.equal(contract.computeTrainingPrescriptionHash({ days: [] }), null);
});

test('V2 draft producer binds the snapshot prescription without creating authorization', () => {
  const p = { ...plan(), coachId: 'coach', clientId: 'client' };
  const snap = { exists: true, ref: { path: 'plans/plan' }, data: () => p, updateTime: { seconds: 100, nanoseconds: 1 } };
  const input = { planSnapshot: snap, coachId: 'coach', uid: 'client', planId: 'plan', cohortId: 'cohort-01',
    pids, fenceGeneration: 1, operationId: 'operation-1', runtimeSha: 'a'.repeat(40),
    startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z', now: Date.parse('2026-01-01T12:00:00Z') };
  const result = contract.buildV2Window(input);
  assert.equal(result.bindingVersion, 2);
  assert.equal(result.planContentHash, contract.computeTrainingPrescriptionHash(p));
  assert.equal(result.planVersion, 'training-sha256-v1:' + result.planContentHash);
  assert.equal(result.enabled, undefined);
  assert.equal(legacyContract.windowValid(result, input.now), false);
  assert.equal(legacyContract.windowFieldsMatch({ ...result, schema: legacyContract.COHORT_SCHEMA }, result), false);
  const legacyEnv = { AUTONOMOUS_PROGRESSION_ENABLED: 'true', AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_ENABLED: 'true', VDSEN_NUMERIC_PILOT_RUNTIME_SHA: input.runtimeSha,
    VDSEN_NUMERIC_COHORT_1: JSON.stringify([result]) };
  assert.equal(legacyContract.runtimeAuthorization(legacyEnv, input.now, input.uid), null);
  assert.equal(contract.buildV2Window({ ...input, pids: ['pid_a'] }), null);
  assert.equal(contract.buildV2Window({ ...input, coachId: 'other' }), null);
  assert.equal(contract.buildV2Window({ ...input, planSnapshot: { ...snap, updateTime: null } }), null);
  assert.equal(contract.buildV2Window({ ...input, planSnapshot: { ...snap, ref: { path: 'plans/other' } } }), null);
});

test('V2 proposal rejects stale plan, PID, logs, ledger and fence generation', () => {
  const p = { clientId: 'client', coachId: 'coach', updatedAt: '2026-01-01T00:00:00Z', ...plan() };
  const win = { schema: contract.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', uid: 'client', coachId: 'coach',
    planId: 'plan', planVersion: 'training-sha256-v1:' + contract.computeTrainingPrescriptionHash(p), planContentHash: contract.computeTrainingPrescriptionHash(p),
    pidsHash: w.pidsHash, pidCount: 2, pids, bindingVersion: 2, fenceGeneration: 7, cohortId: 'cohort-01',
    operationId: 'operation-1', runtimeSha: 'a'.repeat(40), startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
  const logs = { planId: 'plan', currentWeek: 2, entries: { s: { reps: 8 } }, exerciseHistory: {}, exerciseUnits: {} };
  const input = { now: Date.parse('2026-01-01T12:00:00Z'), window: win, fence: { ...win, enabled: true },
    client: { coachId: 'coach', activePlanId: 'plan' }, plan: p, planVersion: '100:123456789',
    root: structuredClone(logs), meso: structuredClone(logs),
    release: { enabled: true, bindingVersion: 2, operationId: win.operationId, cohortId: win.cohortId, expiresAt: win.expiresAt, fenceGeneration: 7, clientIds: ['client'] },
    operation: { schema: 'vdsen-numeric-operations-ledger-v1', status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', coachUid: 'coach', operationId: win.operationId,
      fenceGeneration: 7, windows: { client: { ...win } },
      runtimeAttestation: { schema: 'vdsen-v2-runtime-attestation-v1', deploymentId: 'dpl_prod1', productionAliasDeploymentId: 'dpl_prod1',
        promoted: true, verifiedPublicPaths: 46, runtimeSha: win.runtimeSha, cohortId: win.cohortId, operationId: win.operationId,
        bindingVersion: 2, fenceGeneration: 7, v2ContractConsistent: true, v2WindowsDigest: 'b'.repeat(64) } } };
  assert.deepEqual(contract.validateFencedBindingV2(input), { ok: true });
  assert.equal(contract.windowFieldsMatch(win, { ...win }), true);
  assert.equal(contract.windowFieldsMatch(win, { ...win, fenceGeneration: 8 }), false);
  assert.equal(contract.windowFieldsMatch(win, { ...win, planVersion: '100:123456790' }), false);
  assert.equal(contract.snapshotVersion({ updateTime: { seconds: 100, nanoseconds: 123456789 } }), input.planVersion);
  assert.equal(contract.snapshotVersion({}), null);
  const admin = structuredClone(input); admin.plan.updatedAt = '2026-02-01T00:00:00Z'; admin.planVersion = '101:000000000';
  assert.deepEqual(contract.validateFencedBindingV2(admin), { ok: true });
  for (const change of [
    x => { x.client.activePlanId = 'replacement'; },
    x => { x.window.planVersion = 'training-sha256-v1:invalid'; },
    x => { x.plan.days[0].exercises[0].prescriptionExerciseId = 'new_pid'; },
    x => { x.plan.days[0].exercises[0].sets = [{ reps: 9 }]; },
    x => { x.root.entries.s.reps = 9; },
    x => { x.operation.status = 'SUPERSEDED'; },
    x => { x.operation.renewalStatus = 'REARMED_UNVERIFIED'; },
    x => { delete x.operation.runtimeAttestation; },
    x => { x.operation.runtimeAttestation.promoted = false; },
    x => { x.operation.runtimeAttestation.productionAliasDeploymentId = 'dpl_other'; },
    x => { x.operation.runtimeAttestation.fenceGeneration = 6; },
    x => { x.fence.fenceGeneration++; },
    x => { x.release.fenceGeneration++; },
  ]) {
    const changed = structuredClone(input); change(changed);
    assert.equal(contract.validateFencedBindingV2(changed).ok, false);
  }
});

test('computeTrainingPrescriptionHash hashes every training-relevant field individually and stripEntryServerStamps strips only sts', () => {
  const base = {
    ...plan(),
    weeks: 6,
    daysPerWeek: 1,
    rirByWeek: { '1': 2 },
    carb_cycling_y3t: { mode: 'standard' },
    distribucion_zonas_carga: { primary: '6-10' },
    musclePriorities: ['cuadriceps'],
    cardio: { minutes: 20 },
    calentamiento: '5m',
    movilidad: 'cadera',
    periodizacion: 'ondulante',
    indicaciones: 'controlar excentrica',
    notas: 'nota 1',
    notes: 'note 1',
    coachNotes: 'coach 1',
    nutricion: { kcal: 2400 },
    suplementacion: { creatina: '5g' },
    name: 'Plan A',
    title: 'Bloque 1',
    updatedAt: '2026-12-01T00:00:00Z',
    status: 'active',
    displayName: 'Atleta',
  };
  const baseDigest = contract.computeTrainingPrescriptionHash(base);
  assert.match(baseDigest, /^[a-f0-9]{64}$/);

  const trainingFields = [
    ['weeks', 8],
    ['daysPerWeek', 2],
    ['days', [{ dayIndex: 0, exercises: [{ name: 'Sentadilla', prescriptionExerciseId: pids[0], sets: [{ reps: 10 }] }] }]],
    ['rirByWeek', { '1': 3 }],
    ['carb_cycling_y3t', { mode: 'high' }],
    ['distribucion_zonas_carga', { primary: '8-12' }],
    ['musclePriorities', ['isquios']],
    ['cardio', { minutes: 30 }],
    ['calentamiento', '10m'],
    ['movilidad', 'hombro'],
    ['periodizacion', 'lineal'],
    ['indicaciones', 'pausa 1s'],
    ['notas', 'nota 2'],
    ['notes', 'note 2'],
    ['coachNotes', 'coach 2'],
  ];
  for (const [k, v] of trainingFields) {
    const mutated = structuredClone(base);
    mutated[k] = v;
    assert.notEqual(contract.computeTrainingPrescriptionHash(mutated), baseDigest, `mutating ${k} must change digest`);
  }

  for (const [k, v] of [['nutricion', { kcal: 2800 }], ['suplementacion', { whey: '30g' }], ['name', 'Plan B'], ['title', 'Bloque 2'], ['updatedAt', '2026-12-02T00:00:00Z'], ['status', 'draft_approved'], ['displayName', 'Otro']]) {
    const adminMutated = structuredClone(base);
    adminMutated[k] = v;
    assert.equal(contract.computeTrainingPrescriptionHash(adminMutated), baseDigest, `mutating non-training ${k} must keep digest`);
  }

  for (const unknown of ['futureTrainingControl', 'descanso', 'frecuencia', 'entrenamiento']) {
    assert.equal(contract.computeTrainingPrescriptionHash({ ...base, [unknown]: 'x' }), null, `unknown ${unknown} must fail closed`);
  }

  const strippedA = contract.stripEntryServerStamps({ log_1: { carga: 100, reps: 8, rir: 2, unit: 'kg', done: true, ts: '2026-12-01T10:00:00Z', note: 'ok', sts: { seconds: 10, nanoseconds: 1 } } });
  const strippedB = contract.stripEntryServerStamps({ log_1: { carga: 100, reps: 8, rir: 2, unit: 'kg', done: true, ts: '2026-12-01T10:00:00Z', note: 'ok', sts: { seconds: 10, nanoseconds: 99 } } });
  assert.deepEqual(strippedA, strippedB);
  assert.equal('sts' in strippedA.log_1, false);
});

test('validateFencedBindingV2 and validateLogMirrors accept omitted empty log maps and reject malformed or mismatched maps', () => {
  const { validateLogMirrors } = require('../api/_planActivationSync.js');
  const p = { clientId: 'client', coachId: 'coach', updatedAt: '2026-01-01T00:00:00Z', ...plan() };
  const win = { schema: contract.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', uid: 'client', coachId: 'coach',
    planId: 'plan', planVersion: 'training-sha256-v1:' + contract.computeTrainingPrescriptionHash(p), planContentHash: contract.computeTrainingPrescriptionHash(p),
    pidsHash: w.pidsHash, pidCount: 2, pids, bindingVersion: 2, fenceGeneration: 7, cohortId: 'cohort-01',
    operationId: 'operation-1', runtimeSha: 'a'.repeat(40), startsAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' };
  const baseInput = {
    now: Date.parse('2026-01-01T12:00:00Z'), window: win, fence: { ...win, enabled: true },
    client: { coachId: 'coach', activePlanId: 'plan' }, plan: p, planVersion: '100:123456789',
    release: { enabled: true, bindingVersion: 2, operationId: win.operationId, cohortId: win.cohortId, expiresAt: win.expiresAt, fenceGeneration: 7, clientIds: ['client'] },
    operation: { schema: 'vdsen-numeric-operations-ledger-v1', status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', coachUid: 'coach', operationId: win.operationId,
      fenceGeneration: 7, windows: { client: { ...win } },
      runtimeAttestation: { schema: 'vdsen-v2-runtime-attestation-v1', deploymentId: 'dpl_prod1', productionAliasDeploymentId: 'dpl_prod1',
        promoted: true, verifiedPublicPaths: 46, runtimeSha: win.runtimeSha, cohortId: win.cohortId, operationId: win.operationId,
        bindingVersion: 2, fenceGeneration: 7, v2ContractConsistent: true, v2WindowsDigest: 'b'.repeat(64) } },
  };

  // Both omit exerciseUnits, one omits entries while other has {}
  const rootOmitted = { planId: 'plan', currentWeek: 1, exerciseHistory: {} };
  const mesoOmitted = { planId: 'plan', currentWeek: 1, entries: {}, exerciseHistory: {} };
  assert.deepEqual(contract.validateFencedBindingV2({ ...baseInput, root: rootOmitted, meso: mesoOmitted }), { ok: true });
  assert.equal(validateLogMirrors('plan', rootOmitted, mesoOmitted), true);

  // Entries with different serverTimestamp (sts) + omitted exerciseUnits
  const rootSts = { planId: 'plan', currentWeek: 2, entries: { log_1_0_0_s0: { carga: 80, reps: 8, done: true, sts: { seconds: 1, nanoseconds: 10 } } } };
  const mesoSts = { planId: 'plan', currentWeek: 2, entries: { log_1_0_0_s0: { carga: 80, reps: 8, done: true, sts: { seconds: 1, nanoseconds: 90 } } } };
  assert.deepEqual(contract.validateFencedBindingV2({ ...baseInput, root: rootSts, meso: mesoSts }), { ok: true });
  assert.equal(validateLogMirrors('plan', rootSts, mesoSts), true);

  // Negatives: null, array, primitive, or non-empty vs undefined MUST fail closed
  for (const [badRoot, badMeso] of [
    [{ ...rootOmitted, exerciseUnits: null }, mesoOmitted],
    [{ ...rootOmitted, exerciseUnits: [] }, mesoOmitted],
    [{ ...rootOmitted, exerciseUnits: 'kg' }, mesoOmitted],
    [{ ...rootOmitted, exerciseUnits: { '0_0': 'lb' } }, mesoOmitted],
  ]) {
    const res = contract.validateFencedBindingV2({ ...baseInput, root: badRoot, meso: badMeso });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'LOG_BINDING_MISMATCH');
    assert.equal(validateLogMirrors('plan', badRoot, badMeso), false);
  }
});
