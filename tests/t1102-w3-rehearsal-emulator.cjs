'use strict';
// T1102 — ENSAYO GENERAL de W3 (emulador, datos sintéticos, reloj real), con la forma de cohort-03: 5 miembros, un atleta que entrena, el resto sin actividad.
// Cubre: ventana temporal, liberación, activación, entrenamiento dentro de la ventana, materialización histórica vs. de la sesión, petición duplicada,
// respuesta perdida, sesión posterior SIN observador (no llega ninguna petición), expiración efectiva, STOP persistido sin proceso local, recuperación de vigencia.
// Sin red externa: cualquier fetch falla la prueba.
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
const coachId = 'w-coach', cohortId = 'cohort-03', runtime = { sha: 'b'.repeat(40), deploymentId: 'dpl_ApprovedShadow' };
const RC = 'releaseControl/', PILOT = RC + 'numericPilot/';
const members = Array.from({ length: 5 }, (_, i) => 'w-member-' + String(i + 1).padStart(2, '0'));
const athlete = members[0];
const planIdOf = uid => 'w-plan-' + uid.slice(-2);
const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const sleepUntil = ms => new Promise(r => setTimeout(r, Math.max(0, ms - Date.now())));
const strengthPids = plan => [...new Set(plan.days.flatMap(d => d.exercises).filter(e => e.exerciseType !== 'cardio').map(e => e.prescriptionExerciseId))];

function planFor(uid, index) {
  if (uid === athlete) return { ...structuredClone(scenario.plan), clientId: uid, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z' };
  const count = 8;
  const exercises = Array.from({ length: count }, (_, i) => ({ prescriptionExerciseId: `pid-${uid.slice(-2)}-${i}`, exerciseId: 'w-ex',
    sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 90 }] }));
  if (index === 1) exercises.push({ prescriptionExerciseId: `pid-${uid.slice(-2)}-cardio`, exerciseId: 'w-cardio', exerciseType: 'cardio', sets: [] });
  return { clientId: uid, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z', weeks: 4, days: [{ dayIndex: 0, exercises }] };
}

test('T1102 ensayo general W3: cohorte de 5 miembros — ventana, activación, sesión del atleta, duplicado, respuesta perdida, sin observador, expiración, STOP y recuperación de vigencia',
  { timeout: 180000 }, async t => {
    const projectId = process.env.GCLOUD_PROJECT;
    assert.match(projectId || '', /^demo-/);
    assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
    const app = initializeApp({ projectId: projectId + '-t1102-w3' }, 'fictional-t1102-w3');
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
    for (const other of ['cohort-01', 'cohort-02']) {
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
    const CAUSE_HIST = '11111111-2222-4333-8444-555555555551', CAUSE_SESSION = '11111111-2222-4333-8444-555555555552';
    const materialize = async causeRef => (await executor({ verb: 'materialize-progression', idToken: 'athlete-tok', clientId: athlete, planId: planIdOf(athlete), ...(causeRef ? { causeRef } : {}) })).result;
    const meso = () => read(`logs/${athlete}/mesos/${planIdOf(athlete)}`);
    const closeCohortAndStop = async () => { // mismas tres escrituras (máscara de campos) que stopCohorts(ALL) y re-enganche del STOP lógico
      const at = new Date().toISOString();
      await db.doc(RC + 'autonomousProgression_cohort_' + cohortId).update({ enabled: false, stoppedAt: at, stopReason: 'OPERATOR_COHORT_STOP' });
      await db.doc(RC + 'numericPilot_cohort_' + cohortId).update({ enabled: false, stoppedAt: at, stopReason: 'OPERATOR_COHORT_STOP' });
      await db.doc('coaches/' + coachId).update({ [`autoApplyCanary.cohorts.${cohortId}.enabled`]: false, 'autoApplyCanary.enabled': false });
      return engageOperationalStop({ db, reason: 'FLEET_STOP_T894_ACCEPTANCE', allowEmulator: true });
    };

    // ── 2-3. ventana temporal (como W3: dentro del envelope; en producción <= 120 min, aquí segundos) ────────────────────────────────
    const s1 = Math.ceil(Date.now() / 1000) * 1000 + 4000, e1 = s1 + 40000;
    const args1 = await approve({ newOperationId: 'w-window-1', startsAt: iso(s1), expiresAt: iso(e1), nonce: 'nonce-t1102-w1', stopEpoch: 2 });
    const w1 = await shortenClosedCohortWindowsTransaction(args1);
    assert.equal(w1.status, 'SHORTENED_CLOSED'); assert.equal(w1.clientCount, 5);
    assert.equal((await shortenClosedCohortWindowsTransaction(args1)).status, 'ALREADY_SHORTENED', 'la misma aprobación no se aplica dos veces');
    const B_PRE = { others: await Promise.all(members.slice(1).map(uid => read('logs/' + uid))) };

    // ── 4. antes de startsAt nada se libera ni se activa y el motor no escribe ───────────────────────────────────────────────────
    await assert.rejects(release(2, 'w-window-1'), /STOP_RELEASE_BEFORE_AUTHORIZED_START/);
    await assert.rejects(activate(athlete), /V2_STOP_ACTIVE|OPERATIONAL_STOP_ACTIVE/);
    assert.notEqual((await materialize()).status, 'MATERIALIZED', 'con STOP activo el motor no escribe');
    assert.equal((await meso()).progressionApplications, undefined);
    // T1115: la intención de activación se registra con la sesión viva del Coach aunque STOP esté activo; no escribe fences ni activa nada.
    const Intent = require('../scripts/pilot/activation-intent.cjs');
    const verifyCoach = async token => { if (token === 'coach-tok') return { uid: coachId }; throw new Error('INVALID_TOKEN'); };
    const intentArgs = { db, verifyIdToken: verifyCoach, idToken: 'coach-tok', coachId, cohortId, activation: activationOf(athlete), runtime };
    assert.equal((await Intent.recordActivationIntent(intentArgs)).status, 'RECORDED');
    assert.equal((await Intent.recordActivationIntent(intentArgs)).status, 'ALREADY_RECORDED', 'idempotente por revisión de plan');
    await assert.rejects(Intent.recordActivationIntent({ ...intentArgs, idToken: 'athlete-tok' }), /INVALID_TOKEN|INTENT_ACTOR_INVALID/, 'solo con la sesión del Coach');
    await assert.rejects(Intent.recordActivationIntent({ ...intentArgs, activation: { ...activationOf(athlete), planContentHash: 'f'.repeat(64) } }), /INTENT_ACTIVATION_NOT_CURRENT/, 'una activación que no es la vigente no se registra');
    assert.deepEqual(await Intent.consumeActivationIntent({ db, clientId: athlete, runtime }), { status: 'NOT_NOW', reason: 'STOP_ACTIVE_OR_OUT_OF_RELEASE_SCOPE' }, 'con STOP activo la intención no consume');
    assert.equal((await read(RC + 'numericPilot_cohort_' + cohortId)).enabled, false, 'registrar la intención no activa nada');
    assert.equal((await require('../scripts/pilot/evidence-catchup.cjs').catchUpCohortEvidence({ db, cohortId, runtime })).status, 'NOT_ACTIVE', 'sin integración activa el barrido no evalúa nada');
    assert.equal((await meso()).progressionApplications, undefined, 'y no escribe');

    // ── 5. liberación ligada a la ventana y activación ──────────────────────────────────────────────────────────────────────────
    await sleepUntil(s1 + 200);
    await assert.rejects(release(2), /STOP_RELEASE_WINDOW_BINDING_REQUIRED/);
    await release(2, 'w-window-1');
    // T1112: lo ocurrido en W3. STOP liberado con la ventana acortada NO es una ventana observable: la integración sigue sin activar.
    { const L = require('../scripts/pilot/window-lifecycle.cjs');
      const live = async () => [await read(RC + 'numericPilot_cohort_' + cohortId), await read(RC + 'autonomousProgression_cohort_' + cohortId)];
      const [n0, g0] = await live();
      assert.equal(L.integrationActive(n0, g0), false, 'liberada pero sin activar: INTEGRATION_PENDING, no observable');
      assert.equal(L.deriveState({ stopStopped: false, windowShortened: true, integrationChecked: true, integrationActive: L.integrationActive(n0, g0), closeArmed: true, triggerPathVerified: true }), 'INTEGRATION_PENDING'); }
    // T1115: la activación llega por la intención registrada, SIN sesión de Coach, y produce la misma operación que la vía manual.
    const consumed = await Intent.consumeActivationIntent({ db, clientId: athlete, runtime });
    assert.equal(consumed.status, 'ACTIVATED', JSON.stringify(consumed));
    const a1 = consumed.result;
    assert.equal((await Intent.consumeActivationIntent({ db, clientId: athlete, runtime })).status, 'ALREADY_CONSUMED', 'una intención se consume una sola vez');
    { const L = require('../scripts/pilot/window-lifecycle.cjs');
      assert.equal(L.integrationActive(await read(RC + 'numericPilot_cohort_' + cohortId), await read(RC + 'autonomousProgression_cohort_' + cohortId)), true, 'tras la activación real la integración está efectivamente activa'); }
    assert.equal(a1.status, 'COMMITTED', JSON.stringify(a1));
    assert.equal((await activate(athlete)).operationId, a1.operationId, 'reintento de activación idempotente');
    await unchangedPlans();
    const B0 = await meso();

    // ── 6. materialización HISTÓRICA: recomendaciones de sesiones anteriores a la ventana ─────────────────────────────────────────────
    // T1119: ya sin petición del cliente: el servidor evalúa la evidencia YA persistida en cuanto la autoridad está abierta (navegador cerrado / sesión previa).
    const CatchUp = require('../scripts/pilot/evidence-catchup.cjs');
    // T1143: THREE passes at once — this process and two separate OS processes — must create each decision exactly once.
    const { spawn } = require('node:child_process');
    const CAUSE_C1 = '11111111-2222-4333-8444-555555555561', CAUSE_C2 = '11111111-2222-4333-8444-555555555562';
    const child = causeRef => new Promise((resolve, reject) => {
      const p = spawn(process.execPath, [require('node:path').join(__dirname, 'helpers', 'catchup-child.cjs'), JSON.stringify({ projectId: projectId + '-t1102-w3', cohortId, runtime, causeRef })], { env: process.env });
      let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
      p.on('close', code => { const m = /CHILD_RESULT (.*)/.exec(out); code === 0 && m ? resolve(JSON.parse(m[1])) : reject(new Error('child failed: ' + out.slice(0, 300))); });
    });
    const runs = await Promise.all([CatchUp.catchUpCohortEvidence({ db, cohortId, runtime, causeRef: CAUSE_HIST }), child(CAUSE_C1), child(CAUSE_C2)]);
    for (const r of runs) assert.equal(r.status, 'DONE', JSON.stringify(r));
    const sweep = runs[0];
    const totalCreated = runs.reduce((n, r) => n + r.members[athlete].created, 0);
    const m1 = { status: 'MATERIALIZED', created: totalCreated };
    assert.ok(totalCreated > 0, JSON.stringify(runs.map(r => r.members[athlete])));
    assert.ok(runs.every(r => r.members[athlete].evidence && r.members[athlete].evidence.RECOMMENDATION_AVAILABLE > 0), 'cada pasada informa del estado de la evidencia persistida');
    for (const uid of members.slice(1)) assert.notEqual(sweep.members[uid].status, 'MATERIALIZED', 'miembros sin evidencia: nada que evaluar (' + uid + ')');
    const afterHist = await meso();
    const H = Object.keys(afterHist.progressionApplications);
    assert.ok(H.length > 0 && H.every(k => afterHist.progressionApplications[k].state === 'PENDING'), 'histórico: todo PENDING');
    assert.ok(H.every(k => afterHist.progressionApplications[k].source.week <= 2), 'histórico: la fuente es anterior a la sesión de la ventana');
    assert.equal(afterHist.nextExposureOverlays, undefined, 'sin aplicación numérica');

    // ── 7. petición DUPLICADA y respuesta PERDIDA: el motor no duplica ni reescribe ──────────────────────────────────────────────────
    const dup = await materialize();
    assert.notEqual(dup.status, 'MATERIALIZED', 'el duplicado no crea registros: ' + JSON.stringify(dup));
    assert.deepEqual(await meso(), afterHist, 'duplicado: documento idéntico');
    await materialize().catch(() => null); // la respuesta se pierde y el cliente reintenta
    assert.deepEqual(await meso(), afterHist, 'respuesta perdida + reintento: documento idéntico');

    // ── 8. entrenamiento DENTRO de la ventana (sesión de la semana 3) con su marcador de inicio del servidor ────────────────────────
    const sessionKeys = Object.keys(scenario.entriesThroughW3).filter(k => !(k in scenario.entriesThroughW2));
    const sessionEntries = Object.fromEntries(sessionKeys.map(k => [k, scenario.entriesThroughW3[k]]));
    for (const p of ['logs/' + athlete, `logs/${athlete}/mesos/${planIdOf(athlete)}`]) await db.doc(p).set({ entries: sessionEntries, currentWeek: 3 }, { merge: true });
    await db.doc(`logs/${athlete}/starts/${planIdOf(athlete)}_3_0_0`).set({ planId: planIdOf(athlete), week: 3, dayIndex: 0, exerciseIndex: 0, setKey: 'log_3_0_0_s0', at: iso(Date.now() - 1000) });
    const m2 = await materialize(CAUSE_SESSION);
    assert.equal(m2.status, 'MATERIALIZED', 'la sesión de la ventana produce una decisión nueva: ' + JSON.stringify(m2));
    const afterSession = await meso();
    const N = Object.keys(afterSession.progressionApplications).filter(k => !H.includes(k));
    assert.ok(N.length > 0, 'registros nuevos de la sesión');
    assert.ok(N.every(k => afterSession.progressionApplications[k].source.week === 3), 'trazabilidad: cada registro nuevo cita la sesión (semana 3), no una anterior');
    assert.ok(N.every(k => ['PENDING', 'STALE'].includes(afterSession.progressionApplications[k].state)), 'sin aplicación');
    for (const k of H) assert.deepEqual(afterSession.progressionApplications[k].events.slice(0, afterHist.progressionApplications[k].events.length), afterHist.progressionApplications[k].events, 'historial de eventos intacto');
    assert.equal(afterSession.nextExposureOverlays, undefined);
    assert.ok(Object.keys(afterSession.entries).length >= Object.keys(B0.entries).length, 'el entrenamiento solo agrega');
    assert.equal(H.length, totalCreated, 'exactamente una vez: la suma de lo creado por los tres procesos es lo que existe');
    assert.ok(H.every(k => [CAUSE_HIST, CAUSE_C1, CAUSE_C2].includes(afterHist.progressionApplications[k].causeRef)), 'traza causal: los históricos citan la petición del proceso que los creó');
    assert.ok(N.every(k => afterSession.progressionApplications[k].causeRef === CAUSE_SESSION), 'traza causal: los de la sesión citan SU petición, distinta de la anterior');
    assert.notEqual(CAUSE_HIST, CAUSE_SESSION);
    t.diagnostic('histórico=' + H.length + ' nuevos de la sesión=' + N.length);

    // ── 9. el observador DESAPARECE: otra sesión se guarda y no llega ninguna petición al ejecutor ───────────────────────────────────
    const w4 = Object.fromEntries(sessionKeys.map(k => [k.replace(/_3_/, '_4_').replace(/_3$/, '_4'), scenario.entriesThroughW3[k]]));
    for (const p of ['logs/' + athlete, `logs/${athlete}/mesos/${planIdOf(athlete)}`]) await db.doc(p).set({ entries: w4, currentWeek: 4 }, { merge: true });
    const unobserved = await meso();
    assert.deepEqual(Object.keys(unobserved.progressionApplications).sort(), Object.keys(afterSession.progressionApplications).sort(), 'sin petición no hay decisión: la evidencia queda persistida y sin procesar');
    await sleepUntil(e1 + 500);
    const frozen = await meso();
    const late = await materialize();
    assert.notEqual(late.status, 'MATERIALIZED', 'expirada: el motor no actúa aunque llegue la petición tarde: ' + JSON.stringify(late));
    assert.deepEqual(await meso(), frozen, 'sin escrituras tras expirar');
    const lockBefore = await read(RC + 'numericPilotGlobalLock');
    await assert.rejects(activate(members[1]), /V2_STOP_RELEASE_SCOPE_VIOLATION/);
    assert.deepEqual(await read(RC + 'numericPilotGlobalLock'), lockBefore, 'una activación tardía no reserva el lock');

    // ── 10. cierre persistido por un proceso que SOLO tiene la base de datos (como close-window-stop) ─────────────────────────────────
    const stopped = await closeCohortAndStop();
    const ctl = await read(RC + 'autoCohortRenewalControl');
    assert.equal(ctl.stopped, true); assert.ok(ctl.stopEpoch > 2, 'nuevo stopEpoch ' + JSON.stringify(stopped));
    await assert.rejects(activate(athlete), /V2_STOP_ACTIVE|OPERATIONAL_STOP_ACTIVE|V2_STOP_RELEASE_SCOPE_VIOLATION/, 'cerrado: no se activa');
    assert.equal((await CatchUp.catchUpCohortEvidence({ db, cohortId, runtime })).status, 'NOT_ACTIVE', 'cerrada la cohorte, el barrido no evalúa');

    // ── 11. recuperación de vigencia: la cohorte vuelve a su envelope original, cerrada ───────────────────────────────────────────────
    const restoreArgs = await approve({ newOperationId: 'w-restore-1', startsAt: envelope.startsAt, expiresAt: envelope.expiresAt, nonce: 'nonce-t1102-r1', stopEpoch: ctl.stopEpoch, windowKind: 'RESTORE' });
    assert.equal((await shortenClosedCohortWindowsTransaction(restoreArgs)).status, 'SHORTENED_CLOSED');
    const numR = await read(RC + 'numericPilot_cohort_' + cohortId);
    assert.equal(numR.expiresAt, envelope.expiresAt, 'vigencia original recuperada'); assert.equal(numR.enabled, false, 'la cohorte sigue cerrada');
    for (const w of Object.values(numR.windows)) assert.equal(w.expiresAt, envelope.expiresAt);

    // ── 12. auditoría final: planes, ajenos, autoridad ─────────────────────────────────────────────────────────────────────────────
    await unchangedPlans();
    assert.deepEqual(await Promise.all(members.slice(1).map(uid => read('logs/' + uid))), B_PRE.others, 'bitácoras ajenas intactas (aislamiento)');
    const fin = await meso();
    assert.ok(Object.values(fin.progressionApplications).every(r => !['APPLIED', 'CONSUMED'].includes(r.state)), 'APPLIED 0');
    assert.equal(fin.nextExposureOverlays, undefined, 'overlays 0');
    assert.equal((await read(RC + 'autonomousProgression')).enabled, false, 'Numeric Apply global OFF');
    assert.deepEqual(external, [], 'sin llamadas externas');
  });
