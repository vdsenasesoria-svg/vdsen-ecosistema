'use strict';
// T894 línea D — realign-cohort-operational: rebinding protegido de una cohorte marcada y cerrada (datos sintéticos, sin red).
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const M = require('../scripts/pilot/operational-source-migration.cjs');
const G = require('../scripts/pilot/operational-governance.cjs');
const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
const { seed, runtime, coachId } = require('./helpers/operational-writer.cjs');
const { paths, uid, cohortId } = require('./helpers/operational-shadow.cjs');
const { createMemoryDb } = require('./helpers/memory-firestore.cjs');

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const HISTORIC = 'a'.repeat(40);

function closed(now, mutate) {
  const docs = seed(now);
  const a = iso(now - 5 * 86400000), b = iso(now + 25 * 86400000);
  for (const h of [docs[paths.num], docs[paths.rel], docs[paths.coach].autoApplyCanary.cohorts[cohortId], ...Object.values(docs[paths.num].windows)]) { h.startsAt = a; h.expiresAt = b; }
  docs[paths.num].runtimeSha = HISTORIC; // estilo cohort-01: ventanas con un runtime anterior
  for (const w of Object.values(docs[paths.num].windows)) w.runtimeSha = HISTORIC;
  docs[paths.stop] = { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: 2 };
  docs[paths.global].enabled = false;
  docs[paths.coach].autoApplyCanary.enabled = false;
  for (const k of ['entries', 'exerciseHistory', 'exerciseUnits']) docs[paths.meso][k] = structuredClone(docs[paths.root][k]);
  if (mutate) mutate(docs);
  return docs;
}
// reemplazo legítimo de plan (estilo cohort-03): plan nuevo activo y bitácora del mesociclo nuevo
function replacePlan(docs) {
  const plan = structuredClone(docs[paths.plan]);
  plan.days[0].exercises[0].prescriptionExerciseId = 'replaced-pid-1';
  docs['plans/replacement-plan'] = plan;
  docs[paths.client].activePlanId = 'replacement-plan';
  const log = { planId: 'replacement-plan', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
  docs[paths.root] = log; docs['logs/' + uid + '/mesos/replacement-plan'] = structuredClone(log);
}
const rig = mutate => { const now = Date.now(); const docs = closed(now, mutate); return { now, docs, db: createMemoryDb(docs) }; };
const args = (r, extra = {}) => ({ db: r.db, coachId, cohortId, operationId: r.docs[paths.num].operationId, newOperationId: 'realign-op-1',
  generation: r.docs[paths.num].fenceGeneration, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, approvedBy: 'trusted-test-approver',
  operationalRealignment: true, clock: () => r.now, allowEmulator: true, ...extra });
const realign = (r, extra) => M.alignClosedCohortWindowsTransaction(args(r, extra));
async function rejectsClean(r, re, extra) {
  const before = r.db.dump(), c = r.db.commits;
  await assert.rejects(realign(r, extra), re);
  assert.equal(r.db.commits, c); assert.equal(r.db.dump(), before);
}

test('runtime histórico: rebinding al runtime verificado sin tocar fechas, membresía, PID, plan ni bitácoras', async () => {
  const r = rig(); const prev = structuredClone(r.docs[paths.num]);
  assert.equal((await realign(r)).status, 'ALIGNED_CLOSED');
  const num = r.db.raw(paths.num), w = num.windows[uid];
  assert.equal(num.runtimeSha, runtime.sha); assert.equal(w.runtimeSha, runtime.sha);
  assert.equal(num.startsAt, prev.startsAt); assert.equal(num.expiresAt, prev.expiresAt); assert.equal(w.expiresAt, prev.expiresAt);
  assert.equal(num.enabled, false); assert.equal(w.enabled, false);
  assert.deepEqual(num.operationalSource, prev.operationalSource);
  for (const k of ['planId', 'planContentHash', 'pidsHash']) assert.deepEqual(w[k], prev.windows[uid][k], k);
  for (const k of [paths.client, paths.plan, paths.root, paths.meso]) assert.deepEqual(r.db.raw(k), r.docs[k], 'sin escrituras en ' + k);
  const oldOp = 'releaseControl/numericPilot/operations/' + prev.operationId;
  assert.deepEqual(r.db.raw(oldOp), r.docs[oldOp], 'historial intacto');
  const op = r.db.raw('releaseControl/numericPilot/operations/realign-op-1');
  assert.equal(op.operationalAlignment.previousRuntimeSha, HISTORIC); assert.equal(op.operationalAlignment.operationalRealignment, true);
  assert.notEqual(op.renewalStatus, 'RENEWED_VERIFIED', 'no concede autoridad de escritura');
});

test('plan reemplazado: la ventana temporal se niega hasta reconstruirla desde el plan activo', async () => {
  const r = rig(replacePlan);
  const temporary = (operationId, newOperationId, generation, num) => ({ db: r.db, coachId, cohortId, operationId, newOperationId, generation,
    stopEpoch: 2, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, startsAt: iso(r.now + 600000), expiresAt: iso(r.now + 7800000),
    windowKind: 'TEMPORARY', envelopeStartsAt: num.startsAt, envelopeExpiresAt: num.expiresAt, inventoryDigest: num.windowInventory.digest,
    windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)), approvedBy: 'trusted-test-approver', clock: () => r.now, allowEmulator: true });
  const before = r.docs[paths.num];
  await assert.rejects(M.shortenClosedCohortWindowsTransaction(temporary(before.operationId, 'shorten-op-0', before.fenceGeneration, before)), /SHORTEN_/);
  const aligned = await realign(r);
  const num = r.db.raw(paths.num);
  assert.equal(num.windows[uid].planId, 'replacement-plan');
  assert.equal(r.db.raw('releaseControl/numericPilot/operations/realign-op-1').operationalAlignment.previousPlanIds[uid], before.windows[uid].planId);
  assert.equal((await M.shortenClosedCohortWindowsTransaction(temporary('realign-op-1', 'shorten-op-1', aligned.generation, num))).status, 'SHORTENED_CLOSED');
});

test('ventana ya vencida (estado tras una autorización temporal): se realinea conservando las fechas vencidas', async () => {
  const past = [iso(Date.now() - 2 * 3600000), iso(Date.now() - 3600000)];
  const r = rig(d => { for (const h of [d[paths.num], d[paths.rel], d[paths.coach].autoApplyCanary.cohorts[cohortId], ...Object.values(d[paths.num].windows)]) { h.startsAt = past[0]; h.expiresAt = past[1]; } });
  assert.equal((await realign(r)).status, 'ALIGNED_CLOSED');
  const num = r.db.raw(paths.num);
  assert.deepEqual([num.startsAt, num.expiresAt, num.windows[uid].expiresAt], [past[0], past[1], past[1]]);
  assert.equal(num.enabled, false); assert.equal(num.windows[uid].enabled, false);
});

// T954: plan nuevo asignado y aún sin entrenar (la bitácora raíz sigue siendo la del plan anterior, ya archivada)
function newPlanNotStarted(docs) {
  const plan = structuredClone(docs[paths.plan]);
  plan.days[0].exercises[0].prescriptionExerciseId = 'next-pid-1';
  docs['plans/next-plan'] = plan;
  docs[paths.client].activePlanId = 'next-plan';
}

test('T954 · plan nuevo sin entrenar: se realinea cerrado, queda declarado y no se escribe ningún dato del cliente', async () => {
  const r = rig(newPlanNotStarted); const before = r.docs[paths.num];
  const out = await realign(r);
  assert.equal(out.status, 'ALIGNED_CLOSED');
  const num = r.db.raw(paths.num), w = num.windows[uid];
  assert.equal(w.planId, 'next-plan'); assert.equal(w.enabled, false); assert.equal(num.enabled, false);
  assert.deepEqual(r.db.raw('releaseControl/numericPilot/operations/realign-op-1').operationalAlignment.unstartedMesocycleClients, [uid]);
  for (const k of [paths.client, paths.plan, paths.root, paths.meso, 'plans/next-plan']) assert.deepEqual(r.db.raw(k), r.docs[k], 'sin escrituras en ' + k);
  assert.equal(r.db.raw('logs/' + uid + '/mesos/next-plan') ?? null, null, 'no inventa una bitácora');
  assert.equal(before.windows[uid].planId === 'next-plan', false);
});

test('T954 · bitácoras perdidas, incompletas o incompatibles siguen rechazadas sin escrituras', async t => {
  const rejected = (name, mutate) => t.test(name, () => rejectsClean(rig(d => { newPlanNotStarted(d); mutate(d); }), /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/));
  await rejected('sin archivo del plan anterior', d => { delete d[paths.meso]; });
  await rejected('el archivo anterior no conserva la raíz', d => { d[paths.root].entries.log_9_0_0_s0 = { done: true }; });
  await rejected('semana distinta entre raíz y archivo', d => { d[paths.meso].currentWeek = d[paths.root].currentWeek + 1; });
  await rejected('sin bitácora raíz', d => { delete d[paths.root]; });
  await rejected('mesociclo del plan nuevo ligado a otro plan', d => { d['logs/' + uid + '/mesos/next-plan'] = structuredClone(d[paths.meso]); });
});

test('reintento idempotente', async () => {
  const r = rig(); await realign(r); const before = r.db.dump();
  assert.equal((await realign(r)).status, 'ALREADY_ALIGNED'); assert.equal(r.db.dump(), before);
});

test('rechazos sin escrituras', async t => {
  await t.test('no admite fechas (no puede ampliar)', () => rejectsClean(rig(), /ALIGN_OPERATIONAL_INPUT_FORBIDDEN/, { expiresAt: iso(Date.now() + 90 * 86400000) }));
  await t.test('no admite espejo relajado', () => rejectsClean(rig(), /ALIGN_OPERATIONAL_INPUT_FORBIDDEN/, { allowUnstartedMesocycle: true }));
  await t.test('runtime no verificado', () => rejectsClean(rig(), /ALIGN_OPERATIONAL_RUNTIME_MISMATCH/, { deploymentId: 'dpl_Otro' }));
  await t.test('STOP inactivo', () => rejectsClean(rig(d => { d[paths.stop].stopped = false; }), /ALIGN_CLOSED_FLEET_NOT_CLOSED/));
  await t.test('cohorte abierta', () => rejectsClean(rig(d => { d[paths.num].enabled = true; }), /ALIGN_CLOSED_COHORT_NOT_CLOSED/));
  await t.test('cohorte sin marca usa la acción histórica', () => rejectsClean(rig(d => { delete d[paths.num].operationalSource; }), /ALIGN_CLOSED_COHORT_NOT_CLOSED/));
  await t.test('plan nuevo sin espejo de bitácora', () => rejectsClean(rig(d => { replacePlan(d); delete d['logs/' + uid + '/mesos/replacement-plan']; }), /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/));
  await t.test('bitácora con PID ajeno al plan activo', () => rejectsClean(rig(d => { replacePlan(d);
    d[paths.root].entries.log_1_0_0_s0 = { done: true, prescriptionExerciseId: 'foreign-pid' };
    d['logs/' + uid + '/mesos/replacement-plan'] = structuredClone(d[paths.root]); }), /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/));
});

test('la acción protegida queda ligada a la aprobación por su nombre', () => {
  const inputs = { pilotUid: 'COHORT:cohort-03', generation: 7, operationId: 'op-prev-0001', migrationId: 'realign-0001' };
  const a = G.computeActionPayloadDigest('realign-cohort-operational', inputs);
  assert.notEqual(a, G.computeActionPayloadDigest('align-closed-cohort', inputs));
  assert.match(a, /^[0-9a-f]{64}$/);
});
