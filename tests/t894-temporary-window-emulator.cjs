'use strict';
// T894 — aceptación integral de la autoridad temporal (emulador, datos sintéticos, reloj real).
// Cohorte estilo cohort-02: 10 miembros, 348 PID, operationalSource v1, política estándar, coordinador y motor reales.
// Sin red externa: cualquier fetch falla la prueba.

const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const C = require('../api/_numericPilotContract.js');
const G = require('../scripts/pilot/operational-governance.cjs');
const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
const { proposeInventory } = require('../scripts/pilot/window-inventory-proposal.cjs');
const {
  shortenClosedCohortWindowsTransaction, executeProtectedOperationalStopRelease, engageOperationalStop, alignClosedCohortWindowsTransaction,
} = require('../scripts/pilot/operational-source-migration.cjs');
const { createIsolatedOperationalExecutor } = require('../scripts/pilot/isolated-operational-executor.cjs');
const { operationForActivation, operationalActivationIdentity } = require('../scripts/pilot/renewal-fence-v2.cjs');
const scenario = require('./fixtures/t583-real-client-capture.json').scenarios.A;

const ACTION = 'shorten-cohort-window-operational';
const coachId = 'w-coach', cohortId = 'cohort-02', runtime = { sha: 'b'.repeat(40), deploymentId: 'dpl_ApprovedShadow' };
const RC = 'releaseControl/', PILOT = RC + 'numericPilot/';
const members = Array.from({ length: 10 }, (_, i) => 'w-member-' + String(i + 1).padStart(2, '0'));
const athlete = members[0];
const planIdOf = uid => 'w-plan-' + uid.slice(-2);
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const sleepUntil = ms => new Promise(r => setTimeout(r, Math.max(0, ms - Date.now())));
const strengthPids = plan => [...new Set(plan.days.flatMap(d => d.exercises).filter(e => e.exerciseType !== 'cardio').map(e => e.prescriptionExerciseId))];

function planFor(uid, index) {
  if (uid === athlete) return { ...structuredClone(scenario.plan), clientId: uid, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z' };
  const count = index <= 4 ? 39 : 38; // 4×39 + 5×38 + 2 del atleta = 348 PID
  const exercises = Array.from({ length: count }, (_, i) => ({ prescriptionExerciseId: `pid-${uid.slice(-2)}-${i}`, exerciseId: 'w-ex',
    sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 90 }] }));
  if (index === 1) exercises.push({ prescriptionExerciseId: `pid-${uid.slice(-2)}-cardio`, exerciseId: 'w-cardio', exerciseType: 'cardio', sets: [] });
  return { clientId: uid, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z', weeks: 4, days: [{ dayIndex: 0, exercises }] };
}

test('T894 integral: ventana temporal sobre cohorte de 10 miembros/348 PID — activación, materialización, expiración efectiva y segunda ventana',
  { timeout: 180000 }, async t => {
    const projectId = process.env.GCLOUD_PROJECT;
    assert.match(projectId || '', /^demo-/);
    assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
    const app = initializeApp({ projectId: projectId + '-t894-window' }, 'fictional-t894-window');
    const db = getFirestore(app);
    const originalFetch = globalThis.fetch, external = [];
    globalThis.fetch = async url => { external.push(String(url)); throw new Error('UNEXPECTED_EXTERNAL_CALL'); };
    t.after(async () => { globalThis.fetch = originalFetch; await deleteApp(app); });
    const read = async path => (await db.doc(path).get()).data();
    const T0 = Date.now();
    const envelope = { startsAt: iso(T0 - 5 * 86400000), expiresAt: iso(T0 + 25 * 86400000) };

    // ── 1. cohorte operacional cerrada ─────────────────────────────────────────────────────────────────────────────────
    const plans = {};
    for (const [i, uid] of members.entries()) {
      plans[uid] = planFor(uid, i);
      await db.doc('plans/' + planIdOf(uid)).set(plans[uid]);
      await db.doc('clients/' + uid).set({ coachId, status: 'active', activePlanId: planIdOf(uid) });
      const log = uid === athlete
        ? { planId: planIdOf(uid), currentWeek: 2, entries: scenario.entriesThroughW2, exerciseHistory: { 'shadow-ex': [{ weight: 80, reps: 10 }] }, exerciseUnits: {} }
        : { planId: planIdOf(uid), currentWeek: 1, entries: {}, exerciseHistory: {}, ...(i === 2 ? {} : { exerciseUnits: {} }) };
      await db.doc('logs/' + uid).set(log);
      await db.doc(`logs/${uid}/mesos/${planIdOf(uid)}`).set(log);
    }
    await db.doc(`logs/${athlete}/starts/${planIdOf(athlete)}_1_0_0`).set({ planId: planIdOf(athlete), week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: iso(T0 - 60000) });
    const planSnaps = {};
    for (const uid of members) planSnaps[uid] = await db.doc('plans/' + planIdOf(uid)).get();
    const operationId = 'w-operation-base', generation = 11;
    const windows = Object.fromEntries(members.map(uid => [uid, { ...C.buildV2Window({ uid, coachId, cohortId, operationId, planId: planIdOf(uid),
      pids: strengthPids(plans[uid]), fenceGeneration: generation, now: T0, startsAt: envelope.startsAt, expiresAt: envelope.expiresAt,
      runtimeSha: runtime.sha, planSnapshot: planSnaps[uid] }), enabled: true }]));
    const allPids = members.flatMap(uid => strengthPids(plans[uid]));
    assert.equal(allPids.length, 348, '348 PID de progresión');
    const identity = { bindingVersion: 2, cohortId, operationId, fenceGeneration: generation };
    const inventory = proposeInventory({ ...identity, coachId }, members);
    const fence = { ...identity, enabled: false, startsAt: envelope.startsAt, expiresAt: envelope.expiresAt };
    const rel = { ...fence, schema: 'vdsen-autonomous-release-v1', clientIds: members };
    const batch = db.batch();
    batch.set(db.doc(RC + 'numericPilot_cohort_' + cohortId), { ...rel, schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', runtimeSha: runtime.sha,
      operationalSource: { schema: 'vdsen-operational-source-v1', readerVersion: 1 }, windows,
      windowInventory: { ...inventory, schema: 'vdsen-window-inventory-v1' } });
    batch.set(db.doc(RC + 'autonomousProgression_cohort_' + cohortId), rel);
    const scopes = { [cohortId]: { ...rel, prescriptionExerciseIds: allPids } };
    for (const other of ['cohort-01', 'cohort-03']) {
      batch.set(db.doc(RC + 'numericPilot_cohort_' + other), { enabled: false });
      batch.set(db.doc(RC + 'autonomousProgression_cohort_' + other), { enabled: false });
      scopes[other] = { enabled: false };
    }
    batch.set(db.doc('coaches/' + coachId), { autoApplyCanary: { enabled: false, clientIds: members, prescriptionExerciseIds: allPids, cohorts: scopes } });
    batch.set(db.doc(PILOT + 'operations/' + operationId), { ...identity, schema: 'vdsen-numeric-operations-ledger-v1', coachUid: coachId,
      runtimeSha: runtime.sha, status: 'RESERVED', renewalStatus: 'RENEWED_VERIFIED', coverageStatus: 'EXACT', exactCoverageVerified: true,
      coverageWindowsDigest: inventory.digest, scope: { enabled: false, clientIds: members, prescriptionExerciseIds: allPids }, windows });
    batch.set(db.doc(RC + 'numericPilotGlobalLock'), { schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', version: generation,
      activeOperationId: null, leaseExpiresAt: null, pendingQueue: [] });
    batch.set(db.doc(RC + 'autoCohortRenewalControl'), { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: 2 });
    batch.set(db.doc(RC + 'autonomousProgression'), { schema: 'vdsen-autonomous-release-v1', enabled: false });
    batch.set(db.doc(RC + 'numericOperationalRuntime'), { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true,
      runtimeSha: runtime.sha, deploymentId: runtime.deploymentId });
    // política estándar legítima (standing policy), sin sustituir su validación
    batch.set(db.doc(PILOT + 'operationalPolicies/' + coachId), { schema: 'vdsen-operational-policy-v1', status: 'APPROVED', revoked: false, coachId,
      approvedBy: 'synthetic-policy-approver', startsAt: envelope.startsAt, expiresAt: envelope.expiresAt,
      cohorts: { [cohortId]: { enabled: true, clientIds: members } } });
    await batch.commit();

    const unchangedPlans = async () => { for (const uid of members) assert.deepEqual((await db.doc('plans/' + planIdOf(uid)).get()).updateTime, planSnaps[uid].updateTime, 'plan sin cambios ' + uid); };

    // ── aprobación temporal por el canal protegido real ────────────────────────────────────────────────────────────────
    const approve = async ({ newOperationId, startsAt, expiresAt, nonce, stopEpoch, windowKind = 'TEMPORARY' }) => {
      const num = await read(RC + 'numericPilot_cohort_' + cohortId);
      const payload = JSON.stringify({ deploymentId: runtime.deploymentId, envelopeExpiresAt: envelope.expiresAt, envelopeStartsAt: envelope.startsAt,
        inventoryDigest: num.windowInventory.digest, productionRuntimeSha: runtime.sha, stopEpoch, windowKind,
        windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)) });
      const scope = 'COHORT:' + cohortId;
      const digestInput = { pilotUid: scope, cohortScope: scope, generation: num.fenceGeneration, coachId, operationId: num.operationId,
        migrationId: newOperationId, workflowSha: runtime.sha, startsAt, expiresAt, controlPayloadJson: payload };
      const token = G.formatOperationalApprovalToken({ runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, action: ACTION,
        operationId: num.operationId, scope, generation: num.fenceGeneration, payloadDigest: G.computeActionPayloadDigest(ACTION, digestInput),
        approvedBy: G.ACCREDITED_OWNER.derivedApprovedBy, nonce, expiresAt: iso(Date.now() + 3600000) });
      const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: G.CANONICAL_REPO, GITHUB_REF: G.CANONICAL_BRANCH, GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '48099999999', GITHUB_WORKFLOW_REF: `${G.CANONICAL_REPO}/${G.CANONICAL_WORKFLOW_PATH}@${G.CANONICAL_BRANCH}`,
        GITHUB_ENVIRONMENT: G.CANONICAL_ENVIRONMENT, GCP_RELEASE_SERVICE_ACCOUNT: G.CANONICAL_WIF_SA, GITHUB_ACTOR: G.ACCREDITED_OWNER.githubLogin,
        GITHUB_ACTOR_ID: G.ACCREDITED_OWNER.githubActorId, GITHUB_TRIGGERING_ACTOR: G.ACCREDITED_OWNER.githubLogin, GITHUB_SHA: runtime.sha,
        INPUT_ACTION: ACTION, INPUT_RUNTIME: runtime.sha, INPUT_OPERATION: num.operationId, INPUT_UID: scope, INPUT_COACH: coachId,
        INPUT_MIGRATION_ID: newOperationId, INPUT_TARGET_GENERATION: String(num.fenceGeneration), INPUT_CONTROL_PAYLOAD_JSON: payload,
        INPUT_STARTS: startsAt, INPUT_EXPIRES: expiresAt, INPUT_APPROVAL_MODEL: G.APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL, INPUT_APPROVED_BY: '',
        VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
        VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false', VDSEN_OPERATIONAL_MIGRATION_APPROVAL: token };
      const governance = G.resolveProtectedWorkflowGovernance(env, ACTION, { now: Date.now(), expectedDeploymentId: runtime.deploymentId });
      const bound = governance.operationScope.shortenWindow;
      return { db, coachId, cohortId, operationId: num.operationId, newOperationId, generation: num.fenceGeneration, stopEpoch: bound.stopEpoch,
        runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, startsAt: bound.startsAt, expiresAt: bound.expiresAt, windowKind: bound.windowKind,
        envelopeStartsAt: bound.envelopeStartsAt, envelopeExpiresAt: bound.envelopeExpiresAt, inventoryDigest: bound.inventoryDigest,
        windowsDigest: bound.windowsDigest, approvedBy: governance.approvedBy, approvalContext: governance, allowEmulator: true };
    };

    // realineación protegida (mismo canal de aprobación): rebinding al plan activo sin fechas ni payload
    const realign = async (newOperationId, nonce) => {
      const action = 'realign-cohort-operational', num = await read(RC + 'numericPilot_cohort_' + cohortId), scope = 'COHORT:' + cohortId;
      const token = G.formatOperationalApprovalToken({ runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, action, operationId: num.operationId,
        scope, generation: num.fenceGeneration, payloadDigest: G.computeActionPayloadDigest(action, { pilotUid: scope, cohortScope: scope,
          generation: num.fenceGeneration, operationId: num.operationId, migrationId: newOperationId }),
        approvedBy: G.ACCREDITED_OWNER.derivedApprovedBy, nonce, expiresAt: iso(Date.now() + 3600000) });
      const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: G.CANONICAL_REPO, GITHUB_REF: G.CANONICAL_BRANCH, GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '48099999998', GITHUB_WORKFLOW_REF: `${G.CANONICAL_REPO}/${G.CANONICAL_WORKFLOW_PATH}@${G.CANONICAL_BRANCH}`,
        GITHUB_ENVIRONMENT: G.CANONICAL_ENVIRONMENT, GCP_RELEASE_SERVICE_ACCOUNT: G.CANONICAL_WIF_SA, GITHUB_ACTOR: G.ACCREDITED_OWNER.githubLogin,
        GITHUB_ACTOR_ID: G.ACCREDITED_OWNER.githubActorId, GITHUB_TRIGGERING_ACTOR: G.ACCREDITED_OWNER.githubLogin, GITHUB_SHA: runtime.sha,
        INPUT_ACTION: action, INPUT_RUNTIME: runtime.sha, INPUT_OPERATION: num.operationId, INPUT_UID: scope, INPUT_COACH: coachId,
        INPUT_MIGRATION_ID: newOperationId, INPUT_TARGET_GENERATION: String(num.fenceGeneration), INPUT_CONTROL_PAYLOAD_JSON: '',
        INPUT_APPROVAL_MODEL: G.APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL, INPUT_APPROVED_BY: '',
        VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
        VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false', VDSEN_OPERATIONAL_MIGRATION_APPROVAL: token };
      const governance = G.resolveProtectedWorkflowGovernance(env, action, { now: Date.now(), expectedDeploymentId: runtime.deploymentId });
      return alignClosedCohortWindowsTransaction({ db, coachId, cohortId, operationId: num.operationId, newOperationId, generation: num.fenceGeneration,
        runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, approvedBy: governance.approvedBy, approvalContext: governance,
        operationalRealignment: true, allowEmulator: true });
    };

    const release = (stopEpoch, windowOperationId) => executeProtectedOperationalStopRelease({ db, coachId, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId,
      approvedBy: 'trusted-test-approver', releaseReason: 'T894_ACCEPTANCE_WINDOW', expectedStopEpoch: stopEpoch, windowOperationId, allowEmulator: true });
    const executor = createIsolatedOperationalExecutor({ db, runtime, clock: () => Date.now(), enabled: true,
      verifyIdToken: async token => { if (token === 'coach-tok') return { uid: coachId }; if (token === 'athlete-tok') return { uid: athlete }; throw new Error('INVALID_TOKEN'); } });
    const activationOf = uid => ({ clientId: uid, planId: planIdOf(uid), planRevision: C.snapshotVersion(planSnaps[uid]),
      planContentHash: C.computeTrainingPrescriptionHash(plans[uid]), pidsHash: C.computePidsHash(strengthPids(plans[uid])) });
    const activate = async uid => (await executor({ verb: 'activate-plan', idToken: 'coach-tok', coachId, cohortId, activation: activationOf(uid) })).result;
    const materialize = async () => (await executor({ verb: 'materialize-progression', idToken: 'athlete-tok', clientId: athlete, planId: planIdOf(athlete) })).result;
    const meso = () => read(`logs/${athlete}/mesos/${planIdOf(athlete)}`);
    const closeCohortAndStop = async () => { // mismas tres escrituras (máscara de campos) que stopCohorts(ALL) y re-enganche del STOP lógico
      const at = new Date().toISOString();
      await db.doc(RC + 'autonomousProgression_cohort_' + cohortId).update({ enabled: false, stoppedAt: at, stopReason: 'OPERATOR_COHORT_STOP' });
      await db.doc(RC + 'numericPilot_cohort_' + cohortId).update({ enabled: false, stoppedAt: at, stopReason: 'OPERATOR_COHORT_STOP' });
      await db.doc('coaches/' + coachId).update({ [`autoApplyCanary.cohorts.${cohortId}.enabled`]: false, 'autoApplyCanary.enabled': false });
      return engageOperationalStop({ db, reason: 'FLEET_STOP_T894_ACCEPTANCE', allowEmulator: true });
    };

    // ── 2-3. nueva autorización temporal y creación de la ventana 1 ────────────────────────────────────────────────────
    const s1 = Math.ceil(Date.now() / 1000) * 1000 + 4000, e1 = s1 + 30000;
    const args1 = await approve({ newOperationId: 'w-window-1', startsAt: iso(s1), expiresAt: iso(e1), nonce: 'nonce-t894-w1', stopEpoch: 2 });
    const w1 = await shortenClosedCohortWindowsTransaction(args1);
    assert.equal(w1.status, 'SHORTENED_CLOSED'); assert.equal(w1.clientCount, 10);
    assert.equal((await shortenClosedCohortWindowsTransaction(args1)).status, 'ALREADY_SHORTENED');

    // ── 4. rechazo antes de startsAt ───────────────────────────────────────────────────────────────────────────────────
    await assert.rejects(release(2, 'w-window-1'), /STOP_RELEASE_BEFORE_AUTHORIZED_START/);
    await assert.rejects(activate(athlete), /V2_STOP_ACTIVE|OPERATIONAL_STOP_ACTIVE/);

    // ── 5-6. liberación válida y activación del mismo plan sin cambiar su revisión ─────────────────────────────────────
    await sleepUntil(s1 + 200);
    await assert.rejects(release(2), /STOP_RELEASE_WINDOW_BINDING_REQUIRED/);
    await release(2, 'w-window-1');
    const a1 = await activate(athlete);
    assert.equal(a1.status, 'COMMITTED', JSON.stringify(a1));
    const boundW1 = operationForActivation(coachId, cohortId, operationalActivationIdentity({ ...activationOf(athlete), windowOperationId: 'w-window-1' }));
    assert.equal(a1.operationId, boundW1, 'operación ligada a la ventana 1');
    const retry = await activate(athlete);
    assert.equal(retry.operationId, a1.operationId, 'reintento idempotente'); assert.notEqual(retry.status, 'COMMITTED');
    const numW1 = await read(RC + 'numericPilot_cohort_' + cohortId);
    assert.equal(numW1.expiresAt, iso(e1), 'la activación no amplía la ventana');
    for (const w of Object.values(numW1.windows)) assert.equal(w.expiresAt, iso(e1));
    await unchangedPlans();

    // ── 7-9. materialización real, PENDING, sin aplicación numérica ────────────────────────────────────────────────────
    const m1 = await materialize();
    assert.equal(m1.status, 'MATERIALIZED', JSON.stringify(m1));
    const after1 = await meso();
    const records1 = Object.keys(after1.progressionApplications);
    assert.ok(records1.length > 0 && records1.every(k => after1.progressionApplications[k].state === 'PENDING'), 'todo PENDING');
    assert.equal(after1.nextExposureOverlays, undefined, 'sin aplicación numérica');

    // ── 10-11. expiración efectiva del servidor: con datos nuevos ya no materializa ni activa ──────────────────────────
    await sleepUntil(e1 + 500);
    await db.doc(`logs/${athlete}/mesos/${planIdOf(athlete)}`).set({ entries: scenario.entriesThroughW3, currentWeek: 3 }, { merge: true });
    await db.doc('logs/' + athlete).set({ entries: scenario.entriesThroughW3, currentWeek: 3 }, { merge: true });
    await db.doc(`logs/${athlete}/starts/${planIdOf(athlete)}_3_0_0`).set({ planId: planIdOf(athlete), week: 3, dayIndex: 0, exerciseIndex: 0, setKey: 'log_3_0_0_s0', at: iso(Date.now() - 1000) });
    const frozen = await meso();
    const expired = await materialize();
    assert.notEqual(expired.status, 'MATERIALIZED', 'ventana vencida: ' + JSON.stringify(expired));
    assert.deepEqual(await meso(), frozen, 'sin escrituras tras expirar');
    const lockBefore = await read(RC + 'numericPilotGlobalLock');
    await assert.rejects(activate(members[1]), /V2_STOP_RELEASE_SCOPE_VIOLATION/);
    assert.deepEqual(await read(RC + 'numericPilotGlobalLock'), lockBefore, 'una activación tardía no reserva el lock');

    // ── 12. STOP y cierre ──────────────────────────────────────────────────────────────────────────────────────────────
    const stopped = await closeCohortAndStop();
    const epoch = (await read(RC + 'autoCohortRenewalControl')).stopEpoch;
    assert.ok(epoch > 2, 'nuevo stopEpoch ' + JSON.stringify(stopped));

    // reemplazo legítimo del plan de otro miembro (estilo cohort-03): la ventana temporal se niega hasta realinear
    const changed = members[2], newPlanId = 'w-plan-03b';
    plans[changed] = planFor(changed, 2); plans[changed].days[0].exercises[0].prescriptionExerciseId = 'pid-03-replaced';
    await db.doc('plans/' + newPlanId).set(plans[changed]);
    await db.doc('clients/' + changed).update({ activePlanId: newPlanId });
    const freshLog = { planId: newPlanId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
    await db.doc('logs/' + changed).set(freshLog); await db.doc(`logs/${changed}/mesos/${newPlanId}`).set(freshLog);
    const sx = Math.ceil(Date.now() / 1000) * 1000 + 60000;
    await assert.rejects(shortenClosedCohortWindowsTransaction(await approve({ newOperationId: 'w-window-x', startsAt: iso(sx), expiresAt: iso(sx + 30000),
      nonce: 'nonce-t894-wx', stopEpoch: epoch })), /SHORTEN_PLAN_CHANGED/);
    assert.equal((await realign('w-realign-1', 'nonce-t894-r1')).status, 'ALIGNED_CLOSED');
    assert.equal((await read(RC + 'numericPilot_cohort_' + cohortId)).windows[changed].planId, newPlanId);

    // ── 13 y 15. la autoridad anterior no se reutiliza; nueva aprobación dentro del envelope ───────────────────────────
    const s2 = Math.ceil(Date.now() / 1000) * 1000 + 3000, e2 = s2 + 30000;
    const replay = await approve({ newOperationId: 'w-window-2', startsAt: iso(s2), expiresAt: iso(e2), nonce: 'nonce-t894-w1', stopEpoch: epoch });
    await assert.rejects(shortenClosedCohortWindowsTransaction(replay), /OPERATIONAL_APPROVAL_NONCE_REUSED|NONCE/);
    const beforeStale = await read(RC + 'numericPilot_cohort_' + cohortId);
    assert.equal((await shortenClosedCohortWindowsTransaction(args1)).status, 'ALREADY_SHORTENED', 'reintento obsoleto: solo informa');
    assert.deepEqual(await read(RC + 'numericPilot_cohort_' + cohortId), beforeStale, 'no restaura la ventana anterior');
    const args2 = await approve({ newOperationId: 'w-window-2', startsAt: iso(s2), expiresAt: iso(e2), nonce: 'nonce-t894-w2', stopEpoch: epoch });
    assert.equal((await shortenClosedCohortWindowsTransaction(args2)).status, 'SHORTENED_CLOSED');

    // ── 14. segunda activación legítima del MISMO plan y revisión ──────────────────────────────────────────────────────
    await sleepUntil(s2 + 200);
    await release(epoch, 'w-window-2');
    const a2 = await activate(athlete);
    assert.equal(a2.status, 'COMMITTED', JSON.stringify(a2));
    assert.notEqual(a2.operationId, a1.operationId, 'ventana nueva => operación nueva');
    assert.equal((await activate(athlete)).operationId, a2.operationId);
    const m2 = await materialize();
    const after2 = await meso();
    assert.ok(['MATERIALIZED', 'NO_CHANGE'].includes(m2.status), JSON.stringify(m2));
    t.diagnostic('segunda ventana: materialize=' + m2.status + ' registros=' + Object.keys(after2.progressionApplications).length);
    assert.equal(m2.status, 'MATERIALIZED', 'la misma evidencia que la ventana vencida rechazó sí materializa con autoridad vigente');
    // El historial solo se anexa: los PENDING de la ventana 1 siguen ahí; el motor puede cerrarlos como STALE (exposición pasada).
    for (const k of records1) {
      const before = after1.progressionApplications[k], now = after2.progressionApplications[k];
      assert.ok(now, 'registro conservado');
      assert.deepEqual(now.events.slice(0, before.events.length), before.events, 'eventos previos intactos');
      assert.equal(now.prescriptionExerciseId, before.prescriptionExerciseId);
      assert.ok(now.state === 'PENDING' || (now.state === 'STALE' && now.reasonCode === 'EXPOSURE_PASSED'), now.state + '/' + now.reasonCode);
      assert.ok(!['APPLIED', 'CONSUMED'].includes(now.state), 'sin aplicación numérica');
    }
    assert.equal(after2.nextExposureOverlays, undefined, 'sin overlays numéricos');

    const planActivation = { clientId: changed, planId: newPlanId, planRevision: C.snapshotVersion(await db.doc('plans/' + newPlanId).get()),
      planContentHash: C.computeTrainingPrescriptionHash(plans[changed]), pidsHash: C.computePidsHash(strengthPids(plans[changed])) };
    const a3 = (await executor({ verb: 'activate-plan', idToken: 'coach-tok', coachId, cohortId, activation: planActivation })).result;
    assert.equal(a3.status, 'COMMITTED', 'plan nuevo activado dentro de la ventana: ' + JSON.stringify(a3));
    const numW2 = await read(RC + 'numericPilot_cohort_' + cohortId);
    assert.equal(numW2.windows[changed].planId, newPlanId); assert.equal(numW2.expiresAt, iso(e2), 'sin ampliación');

    await closeCohortAndStop();
    assert.deepEqual((await read(`logs/${members[3]}`)).entries, {}, 'bitácoras ajenas intactas');
    assert.deepEqual(external, [], 'sin llamadas externas');
  });
