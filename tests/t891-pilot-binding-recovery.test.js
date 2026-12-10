'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../scripts/pilot/pilot-binding-recovery.cjs');
const F = require('./helpers/t891-pilot-binding-fixture.js');

const SHA = 'a'.repeat(40);
const OP = 'pbr-test-operation-01';
const sealed = () => ({ schema: 'vdsen-pilot-binding-custody-v1', status: 'ENCRYPTED' });

async function dryRun(db) {
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.equal(r.status, 'READY', JSON.stringify(r.blockers));
  return r;
}
function baseOpts(req, opts = {}) {
  return { custody: sealed, now: () => 1765400000000, barrierProbe: F.OFF, runId: '777', codeSha: SHA,
    requestDigest: M.computeRequestDigest(M.ACTIONS.RECOVER, OP, req), verifyCustody: async () => ({ status: 'PUBLISHED' }), ...opts };
}
// Protected two-phase commit: PREPARE seals custody (read-only), COMMIT runs only after custody is published.
async function commitFrom(db, dry, opts = {}, expected = F.expectedFrom(dry.observed)) {
  const req = M.parseRecoveryRequest(F.request('commit', expected));
  const prep = await M.prepareRecovery(db, req, baseOpts(req, opts));
  if (prep.status !== 'CUSTODY_SEALED') return prep;
  const r = await M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, ...opts }));
  return Object.assign(r, { precommit: prep.precommit });
}
const rollbackReq = (mode, rec, extra = {}) => M.parseRollbackRequest({ schema: M.ROLLBACK_SCHEMA, mode, clientId: F.UID, coachId: F.COACH, newPlanId: F.NEW,
  archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: rec.rollbackMaterialSha256 || rec.precommit.rollbackMaterialSha256, ...extra });
const fieldsOf = (db, p) => db.store.get(p) && db.store.get(p).fields;
const pathsUntouchedByRecovery = (db) => [...db.store.keys()].filter(p => ![
  'clients/' + F.UID, 'logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW].includes(p));

function governanceEnv(overrides = {}) {
  return {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_WORKFLOW_REF: 'vdsenasesoria-svg/vdsen-ecosistema/.github/workflows/vdsen-numeric-pilot.yml@refs/heads/codex/client-app-next',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '777', GITHUB_SHA: SHA, INPUT_RUNTIME: SHA,
    GITHUB_ENVIRONMENT: 'Production', GCP_RELEASE_SERVICE_ACCOUNT: 'vdsen-release-bot@vdsen-ecosistema.iam.gserviceaccount.com',
    INPUT_OPERATION: OP, INPUT_COACH: F.COACH, VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false', GITHUB_ACTOR: 'vdsenasesoria-svg', GITHUB_TRIGGERING_ACTOR: 'vdsenasesoria-svg', GITHUB_ACTOR_ID: '258960859',
    ...overrides,
  };
}
function token(request, fields = {}) {
  return M.formatApprovalToken({ runtimeSha: SHA, action: M.ACTIONS.RECOVER, operationId: OP,
    payloadDigest: M.computeRequestDigest(M.ACTIONS.RECOVER, OP, request), nonce: 'nonce-0001',
    expiresAt: new Date(Date.parse('2026-12-10T12:00:00Z') + 3600e3).toISOString(), ...fields });
}

test('T891.1 valid recovery: one atomic commit binds the plan, empties only the new logbook and preserves everything else', async () => {
  const db = F.createMemoryDb();
  const before = db.snapshot();
  const dry = await dryRun(db);
  assert.equal(db.commits, 0, 'dry-run never writes');
  assert.deepEqual(db.snapshot(), before);
  assert.equal(dry.preservation.recordsInRoot, 7);
  assert.equal(dry.preservation.missingFromArchive, 0);
  assert.deepEqual(dry.preservation.archiveRicherKeys, ['done_2_1']);
  assert.deepEqual(dry.preservation.archivePartialSessions, ['done_2_1']);
  assert.equal(dry.preservation.newPlanPidRecords, 0);
  assert.equal(dry.preservation.otherMesocycles, 3);
  assert.deepEqual(dry.preservation.rootPreservedFields, ['clientId', 'seguimientoRequests', 'seguimientoSummary']);
  let custodyPreImage = null;
  const r = await commitFrom(db, dry, { custody: (pre) => { custodyPreImage = pre; return sealed(); } });
  assert.equal(r.status, 'RECOVERED');
  assert.equal(r.post.status, 'VERIFIED', JSON.stringify(r.post.checks));
  assert.equal(r.writesCommitted, 3);
  assert.equal(db.commits, 1);
  assert.deepEqual(Object.keys(custodyPreImage).sort(), ['client', 'newMeso', 'root']);
  const client = M.decodeFields(fieldsOf(db, 'clients/' + F.UID)), root = M.decodeFields(fieldsOf(db, 'logs/' + F.UID));
  const meso = M.decodeFields(fieldsOf(db, 'logs/' + F.UID + '/mesos/' + F.NEW));
  assert.equal(client.activePlanId, F.NEW);
  assert.equal(client.nombre, 'Ficticio');
  for (const d of [root, meso]) {
    assert.equal(d.planId, F.NEW);
    assert.equal(d.currentWeek, 1);
    assert.deepEqual(d.entries, {});
    assert.equal(d.updatedAt, 1765400000000);
    assert.deepEqual(d.exerciseUnits, {});
  }
  assert.deepEqual(root.exerciseHistory, meso.exerciseHistory);
  assert.deepEqual(root.seguimientoRequests, { r1: { estado: 'abierta' } });
  assert.deepEqual(root.seguimientoSummary, { abiertas: 1 });
  // T891.12 every other document (plans, archive, other mesocycles, cohort authorizations, coach canary) is byte-identical.
  const prev = new Map(before);
  for (const p of pathsUntouchedByRecovery(db)) assert.deepEqual(db.store.get(p), prev.get(p), p);
  // The rollback material is digest-sealed and carries the commit versions.
  assert.equal(r.rollbackMaterialSha256, M.digest(r.rollbackMaterial));
  assert.equal(r.rollbackMaterialSha256, r.precommit.rollbackMaterialSha256, 'the material committed is the one sealed in custody before the write');
  assert.equal(r.postVersions.rootUpdateTime, db.store.get('logs/' + F.UID).updateTime);
});

test('T891.2 a document modified after the approved dry-run is refused without writing', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  db.patch('clients/' + F.UID, { nombre: 'Editado' });
  const before = db.snapshot();
  const r = await commitFrom(db, dry);
  assert.equal(r.status, 'BLOCKED');
  assert.ok(r.blockers.includes('PBR_STATE_CHANGED_SINCE_DRY_RUN'));
  assert.deepEqual(r.versionMismatches, ['clientUpdateTime']);
  assert.equal(r.writesCommitted, 0);
  assert.deepEqual(db.snapshot(), before);
});

test('T891.3 a plan replaced before or during the recovery is never overwritten', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  // During: a concurrent assignment lands between the transactional reads and the commit.
  const before = db.snapshot();
  await assert.rejects(commitFrom(db, dry, { beforeCommit: async () => { db.patch('clients/' + F.UID, { activePlanId: 'fictional-other-plan' }); } }),
    /FAILED_PRECONDITION/);
  assert.equal(M.decodeFields(fieldsOf(db, 'clients/' + F.UID)).activePlanId, 'fictional-other-plan');
  assert.deepEqual(fieldsOf(db, 'logs/' + F.UID), new Map(before).get('logs/' + F.UID).fields);
  // Before: the new plan was superseded by a later legitimate assignment.
  const db2 = F.createMemoryDb();
  db2.patch('plans/' + F.NEW, { status: 'superseded', supersededBy: 'fictional-later-plan' });
  const r = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.equal(r.status, 'BLOCKED');
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_INVALID_OR_REPLACED'));
  const db3 = F.createMemoryDb();
  db3.patch('clients/' + F.UID, { activePlanId: 'fictional-later-plan' });
  const r3 = await M.runRecovery(db3, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r3.blockers.includes('PBR_CLIENT_BOUND_TO_OTHER_PLAN'));
});

test('T891.4 concurrent new records abort the recovery and are preserved', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  const fresh = { carga: 40, reps: 10, done: true, prescriptionExerciseId: 'new-pid-1' };
  await assert.rejects(commitFrom(db, dry, { beforeCommit: async () => {
    const root = M.decodeFields(fieldsOf(db, 'logs/' + F.UID));
    db.patch('logs/' + F.UID, { entries: Object.assign({}, root.entries, { log_1_0_0_s2: fresh }) });
  } }), /FAILED_PRECONDITION/);
  const root = M.decodeFields(fieldsOf(db, 'logs/' + F.UID));
  assert.deepEqual(root.entries.log_1_0_0_s2, fresh);
  assert.equal(M.decodeFields(fieldsOf(db, 'clients/' + F.UID)).activePlanId, null);
  // A later dry-run sees the training evidence and refuses to rebuild over it.
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_TRAINING_EVIDENCE'));
  assert.ok(r.blockers.includes('PBR_ARCHIVE_INCOMPLETE') || r.blockers.includes('PBR_ROOT_AND_MESO_DIVERGE'));
});

test('T891.5 an incomplete or conflicting archive blocks the recovery', async () => {
  const db = F.createMemoryDb();
  const a = M.decodeFields(fieldsOf(db, 'logs/' + F.UID + '/mesos/' + F.OLD));
  delete a.entries.log_2_0_0_s1;
  db.put('logs/' + F.UID + '/mesos/' + F.OLD, a);
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r.blockers.includes('PBR_ARCHIVE_INCOMPLETE'));
  assert.equal(r.preservation.missingFromArchive, 1);
  assert.equal(r.rollbackMaterial, null);
  const db2 = F.createMemoryDb();
  const b = M.decodeFields(fieldsOf(db2, 'logs/' + F.UID + '/mesos/' + F.OLD));
  b.entries.log_1_0_0_s1.carga = 49;
  db2.put('logs/' + F.UID + '/mesos/' + F.OLD, b);
  const r2 = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r2.blockers.includes('PBR_ARCHIVE_INCOMPLETE'));
  assert.equal(r2.preservation.conflictingWithArchive, 1);
  const db3 = F.createMemoryDb();
  db3.store.delete('logs/' + F.UID + '/mesos/' + F.OLD);
  const r3 = await M.runRecovery(db3, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r3.blockers.includes('PBR_ARCHIVE_MISSING_OR_FOREIGN'));
});

test('T891.6 a wrong digest in the approved request is refused', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  for (const key of ['archiveEntriesSha256', 'rootEntriesSha256', 'otherMesosSha256', 'releaseControlSha256']) {
    const expected = F.expectedFrom(dry.observed);
    expected[key] = '0'.repeat(64);
    const r = await commitFrom(db, dry, {}, expected);
    assert.equal(r.status, 'BLOCKED');
    assert.deepEqual(r.versionMismatches, [key]);
  }
  assert.equal(db.commits, 0);
  assert.throws(() => M.parseRecoveryRequest(F.request('commit', Object.assign(F.expectedFrom(dry.observed), { archiveEntriesSha256: 'abc' }))), /PBR_REQUEST_archiveEntriesSha256_INVALID/);
  assert.throws(() => M.parseRecoveryRequest(F.request('commit')), /PBR_REQUEST_EXPECTED_REQUIRED/);
});

test('T891.7 inherited history incompatible with an untrained new plan blocks the recovery', async () => {
  const db = F.createMemoryDb();
  const root = M.decodeFields(fieldsOf(db, 'logs/' + F.UID));
  root.exerciseHistory = Object.assign({}, root.exerciseHistory, { '__pid__new-pid-2': { load: '60' } });
  db.put('logs/' + F.UID, root);
  const meso = M.decodeFields(fieldsOf(db, 'logs/' + F.UID + '/mesos/' + F.NEW));
  meso.exerciseHistory = root.exerciseHistory;
  db.put('logs/' + F.UID + '/mesos/' + F.NEW, meso);
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_HISTORY_PRESENT'));
  assert.equal(r.history.pidKeyedForNewPlan, 1);
  const db2 = F.createMemoryDb();
  db2.patch('logs/' + F.UID, { progressionApplications: { x: 1 } });
  const r2 = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r2.blockers.includes('PBR_FOREIGN_PROGRESSION_STATE_PRESENT'));
});

test('T891.8 retrying a completed recovery is recognised and writes nothing', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  assert.equal((await commitFrom(db, dry)).status, 'RECOVERED');
  const after = db.snapshot();
  const retry = await commitFrom(db, dry);
  assert.equal(retry.status, 'ALREADY_RECOVERED');
  assert.equal(retry.writesCommitted, 0);
  assert.equal(db.commits, 1);
  assert.deepEqual(db.snapshot(), after);
  // Once the client trains the recovered plan a retry is refused, never rewritten.
  db.patch('logs/' + F.UID, { entries: { log_1_0_0_s1: { carga: 41, prescriptionExerciseId: 'new-pid-1' } } });
  const trained = await commitFrom(db, dry);
  assert.equal(trained.status, 'BLOCKED');
  assert.ok(trained.blockers.includes('PBR_CLIENT_BOUND_BUT_LOGBOOK_NOT_RECOVERED'));
});

test('T891.9 a failed commit or unsealed custody leaves every document unchanged', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  const before = db.snapshot();
  db.failNextCommit = 'PBR_FIRESTORE_COMMIT_FAILED_503:UNAVAILABLE';
  await assert.rejects(commitFrom(db, dry), /UNAVAILABLE/);
  assert.deepEqual(db.snapshot(), before);
  await assert.rejects(commitFrom(db, dry, { custody: () => ({ status: 'FAILED' }) }), /PBR_CUSTODY_NOT_SEALED/);
  await assert.rejects(commitFrom(db, dry, { custody: undefined }), /PBR_CUSTODY_REQUIRED/);
  await assert.rejects(commitFrom(db, dry, { custody: () => { throw new Error('PBR_ENCRYPTION_FAILED'); } }), /PBR_ENCRYPTION_FAILED/);
  assert.deepEqual(db.snapshot(), before);
  assert.equal(db.commits, 0);
});

test('T891.10 protected rollback restores the exact pre-image only while nothing new was written', async () => {
  const db = F.createMemoryDb();
  const original = new Map(db.snapshot());
  const dry = await dryRun(db);
  const rec = await commitFrom(db, dry);
  const rb = (mode, material = rec.rollbackMaterial, extra = {}) => M.runRollback(db, rollbackReq(mode, rec, extra), material, { barrierProbe: F.OFF });
  const tampered = JSON.parse(JSON.stringify(rec.rollbackMaterial));
  tampered.preImage.client.activePlanId = { stringValue: 'x' };
  const dryRb = await rb('dry-run');
  assert.equal(dryRb.status, 'READY', JSON.stringify(dryRb.blockers));
  await assert.rejects(rb('commit', tampered, { expectedPost: dryRb.observedPost }), /PBR_ROLLBACK_MATERIAL_DIGEST_MISMATCH/);
  assert.throws(() => rollbackReq('commit', rec), /PBR_ROLLBACK_EXPECTED_POST_REQUIRED/);
  const done = await rb('commit', rec.rollbackMaterial, { expectedPost: dryRb.observedPost });
  assert.equal(done.status, 'ROLLED_BACK');
  for (const p of ['clients/' + F.UID, 'logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW]) {
    assert.deepEqual(fieldsOf(db, p), original.get(p).fields, 'byte-exact pre-image: ' + p);
  }
  // New activity after a recovery makes the rollback refuse.
  const db2 = F.createMemoryDb();
  const rec2 = await commitFrom(db2, await dryRun(db2));
  db2.patch('logs/' + F.UID, { entries: { log_1_0_0_s1: { carga: 41, prescriptionExerciseId: 'new-pid-1' } } });
  const refused = await M.runRollback(db2, rollbackReq('dry-run', rec2), rec2.rollbackMaterial, { barrierProbe: F.OFF });
  assert.equal(refused.status, 'BLOCKED');
  assert.ok(refused.blockers.includes('PBR_ROLLBACK_ACTIVITY_SINCE_RECOVERY'));
  assert.ok(refused.blockers.includes('PBR_ROLLBACK_LOGBOOK_NOT_EMPTY'));
});

test('T891.11 governance: dry-run needs the protected channel; commit needs the exact owner approval', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const dry = M.parseRecoveryRequest(F.request('dry-run'));
  assert.equal(M.resolveGovernance(governanceEnv(), M.ACTIONS.RECOVER, dry, { now }).approval, null);
  const commit = M.parseRecoveryRequest(F.request('commit', {
    clientUpdateTime: '2026-12-09T20:06:53.739968Z', newPlanUpdateTime: '2026-12-09T20:01:44.632213Z',
    chainUpdateTimes: { [F.OLD]: '2026-12-09T19:57:21.583809Z', [F.MID]: '2026-12-09T20:01:44.632213Z' },
    rootUpdateTime: '2026-12-09T20:05:03.844344Z', newMesoUpdateTime: '2026-12-09T20:05:02.321904Z', archiveUpdateTime: '2026-12-07T20:26:20.803361Z',
    rootEntriesSha256: '1'.repeat(64), newMesoEntriesSha256: '2'.repeat(64), archiveEntriesSha256: '3'.repeat(64), otherMesosSha256: '4'.repeat(64), releaseControlSha256: '5'.repeat(64) }));
  const ok = M.resolveGovernance(governanceEnv({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit) }), M.ACTIONS.RECOVER, commit, { now });
  assert.equal(ok.mode, 'commit');
  assert.equal(ok.approval.nonce, 'nonce-0001');
  const reject = (env, re, req = commit, action = M.ACTIONS.RECOVER) => assert.throws(() => M.resolveGovernance(governanceEnv(env), action, req, { now }), re);
  reject({}, /PBR_NOT_APPROVED/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { runtimeSha: 'b'.repeat(40) }) }, /PBR_APPROVAL_SHA_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { operationId: 'pbr-other-operation' }) }, /PBR_APPROVAL_OPERATION_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { payloadDigest: 'f'.repeat(64) }) }, /PBR_APPROVAL_PAYLOAD_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { action: M.ACTIONS.ROLLBACK }) }, /PBR_APPROVAL_ACTION_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { approvedBy: 'someone-else' }) }, /PBR_APPROVAL_APPROVER_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { expiresAt: '2026-12-10T11:00:00.000Z' }) }, /PBR_APPROVAL_EXPIRED/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit, { expiresAt: '2026-12-12T12:00:00.000Z' }) }, /PBR_APPROVAL_TTL_EXCEEDED/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit) + '\n' }, /PBR_APPROVAL_MULTILINE_FORBIDDEN/);
  // The recovery approval cannot authorise a rollback (independent approval).
  const rbReq = M.parseRollbackRequest({ schema: M.ROLLBACK_SCHEMA, mode: 'commit', clientId: F.UID, coachId: F.COACH, newPlanId: F.NEW,
    archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: '6'.repeat(64),
    expectedPost: { clientUpdateTime: '2026-12-10T00:00:01.000001Z', rootUpdateTime: '2026-12-10T00:00:01.000001Z', newMesoUpdateTime: '2026-12-10T00:00:01.000001Z' } });
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: token(commit) }, /PBR_NOT_APPROVED/, rbReq, M.ACTIONS.ROLLBACK);
  const tok = token(commit);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, GITHUB_ACTOR: 'intruder', GITHUB_TRIGGERING_ACTOR: 'intruder' }, /PBR_OWNER_IDENTITY_UNVERIFIED/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }, /PBR_REQUIRES_NUMERIC_AND_RENEWAL_OFF/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true' }, /PBR_REQUIRES_NUMERIC_AND_RENEWAL_OFF/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, GITHUB_REF: 'refs/heads/main' }, /PBR_BRANCH_UNAUTHORIZED/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, GITHUB_RUN_ATTEMPT: '2' }, /NO_JOB_RERUNS/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, INPUT_RUNTIME: 'c'.repeat(40) }, /PBR_SHA_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, GITHUB_ENVIRONMENT: 'Preview' }, /PBR_ENVIRONMENT_INCOMPATIBLE/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, INPUT_COACH: 'other-coach' }, /PBR_COACH_INPUT_MISMATCH/);
  reject({ VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: tok, GITHUB_ACTIONS: '' }, /PBR_WORKFLOW_REQUIRED/);
  // The invocation gate delegates to the same governance.
  const ops = require('../scripts/pilot/numeric-pilot-ops.cjs');
  assert.throws(() => ops.invocation(governanceEnv({ INPUT_CONTROL_PAYLOAD_JSON: JSON.stringify(commit) }), M.ACTIONS.RECOVER), /PBR_NOT_APPROVED/);
  assert.equal(ops.invocation(governanceEnv({ INPUT_CONTROL_PAYLOAD_JSON: JSON.stringify(dry) }), M.ACTIONS.RECOVER).mode, 'dry-run');
});

test('T891.13 recovered state separates current progression from the preserved history', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  assert.equal(dry.preservation.inheritedRecommendationRecords, 1);
  assert.equal(dry.history.nameKeyedMatchingNewPlanExercise, 1, 'legacy name key kept (no longer read by App Cliente, T553)');
  assert.equal(dry.history.pidKeyedForNewPlan, 0);
  await commitFrom(db, dry);
  const root = M.decodeFields(fieldsOf(db, 'logs/' + F.UID));
  const archive = M.decodeFields(fieldsOf(db, 'logs/' + F.UID + '/mesos/' + F.OLD));
  assert.equal(Object.keys(root.entries).filter(k => k.startsWith('progrec_')).length, 0, 'no inherited recommendation stays operational');
  assert.ok(archive.entries.progrec_1_0, 'the old recommendation remains in its own mesocycle');
  assert.deepEqual(archive.entries.done_2_1, { partial: true }, 'the partial session remains accessible');
  assert.deepEqual(root.exerciseHistory, F.HISTORY, 'history is never rewritten');
});

test('T891.14 request validation rejects malformed scopes', () => {
  assert.throws(() => M.parseRecoveryRequest('{'), /PBR_REQUEST_INVALID_JSON/);
  assert.throws(() => M.parseRecoveryRequest({ ...F.request(), schema: 'x' }), /PBR_REQUEST_SCHEMA_INVALID/);
  assert.throws(() => M.parseRecoveryRequest({ ...F.request(), mode: 'apply' }), /PBR_REQUEST_MODE_INVALID/);
  assert.throws(() => M.parseRecoveryRequest({ ...F.request(), supersessionChain: [F.NEW, F.OLD] }), /PBR_REQUEST_CHAIN_MUST_START_AT_ARCHIVE/);
  assert.throws(() => M.parseRecoveryRequest({ ...F.request(), supersessionChain: [F.OLD] }), /PBR_REQUEST_CHAIN_INVALID/);
  assert.throws(() => M.parseRecoveryRequest({ ...F.request(), clientId: '../x' }), /PBR_REQUEST_CLIENTID_INVALID/);
  assert.throws(() => M.createRawFirestore({ emulatorHost: 'example.com:8080', fetcher: () => {} }), /PBR_EMULATOR_HOST_INVALID/);
});

test('T891.15 custody encrypts the pre-image to the approved recipient before any write', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pbr-'));
  const calls = [];
  const spawn = (bin, args, opts) => { calls.push({ bin, args }); fs.writeFileSync(args[3], 'age-encrypted:' + opts.input.length); return { status: 0 }; };
  const c = M.encryptPreImage({ client: {} }, { directory: dir, runId: '777', codeSha: SHA, ageBinary: '/age', spawn });
  assert.equal(c.status, 'ENCRYPTED');
  assert.deepEqual(calls[0].args.slice(0, 2), ['-r', require('../scripts/pilot/drift-custody.cjs').RECIPIENT]);
  assert.throws(() => M.encryptPreImage({}, { directory: dir, runId: 'x', codeSha: SHA, ageBinary: '/age', spawn }), /PBR_CUSTODY_PROVENANCE_INVALID/);
  assert.throws(() => M.encryptPreImage({}, { directory: dir, runId: '777', codeSha: SHA, ageBinary: '/age', spawn: () => ({ status: 1 }) }), /PBR_ENCRYPTION_FAILED/);
});

test('T891.16 workflow exposes both actions in vdsen-production with independent approvals', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'vdsen-numeric-pilot.yml'), 'utf8');
  for (const action of [M.ACTIONS.RECOVER, M.ACTIONS.ROLLBACK]) {
    assert.ok(wf.includes('- ' + action));
    assert.ok(wf.includes(`inputs.action == '${action}'`));
    assert.ok(wf.includes('node scripts/pilot/numeric-cohort-ops.cjs ' + action));
  }
  const group = wf.split('\n').find(l => l.includes('group:'));
  assert.ok(group.includes("inputs.action == 'recover-pilot-plan-binding'") && group.includes("inputs.action == 'rollback-pilot-plan-binding'"));
  assert.ok(wf.includes('VDSEN_PILOT_BINDING_RECOVERY_APPROVAL: ${{ vars.VDSEN_PILOT_BINDING_RECOVERY_APPROVAL }}'));
  assert.ok(wf.includes('VDSEN_PILOT_BINDING_ROLLBACK_APPROVAL: ${{ vars.VDSEN_PILOT_BINDING_ROLLBACK_APPROVAL }}'));
  assert.ok(wf.includes('pilot-binding-custody-${{ github.run_id }}'));
  assert.ok(wf.includes('node --test tests/t891-pilot-binding-recovery.test.js'));
  // Custody is PUBLISHED before the step that writes, and that step requires the published artifact.
  const iPrepare = wf.indexOf('PBR_PHASE: prepare'), iPublish = wf.indexOf('name: pilot-binding-custody-${{ github.run_id }}'), iCommit = wf.indexOf('PBR_PHASE: commit');
  assert.ok(iPrepare > 0 && iPrepare < iPublish && iPublish < iCommit, 'prepare -> publish custody -> commit');
  assert.ok(wf.includes("if: success() && inputs.action == 'recover-pilot-plan-binding' && steps.pbr_custody.outputs.artifact-id != ''"));
  assert.ok(wf.includes('PBR_CUSTODY_ARTIFACT_DIGEST: ${{ steps.pbr_custody.outputs.artifact-digest }}'));
  assert.equal(wf.split('pilot-binding-custody-${{ github.run_id }}').length - 1, 1, 'one custody artifact, published before the write');
  // Rollback provenance: the custody of the source run; a commit receipt is optional; the source run need not have succeeded.
  assert.ok(wf.includes('--name "pilot-binding-custody-$RECOVERY_RUN_ID"'));
  const ops = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs'), 'utf8');
  const pbrBlock = ops.slice(ops.indexOf("if (cmd === 'recover-pilot-plan-binding'"), ops.indexOf("if (['provision-operational-controls'"));
  assert.ok(!/conclusion === 'success'/.test(pbrBlock), 'rollback does not require a successful source run');
  assert.ok(pbrBlock.includes("run.status === 'completed'"));
  assert.ok(pbrBlock.includes("art.digest === 'sha256:' + env.PBR_CUSTODY_ARTIFACT_DIGEST"));
  assert.ok(pbrBlock.includes('G.evaluateProductionEnv('), 'Numeric Guard DISARMED is probed for every phase');
});

// ── review findings: transactional production barriers ────────────────────────────────────────────
test('T891.17 every production barrier is read in the transaction: any barrier off blocks dry-run, prepare and commit without writing', async () => {
  const cases = [
    ['STOP inactive', (db) => db.patch('releaseControl/autoCohortRenewalControl', { stopped: false }), 'PBR_BARRIER_STOP_NOT_ACTIVE'],
    ['renewal on', (db) => db.patch('releaseControl/autoCohortRenewalControl', { enabled: true }), 'PBR_BARRIER_RENEWAL_NOT_OFF'],
    ['renewal control missing', (db) => db.store.delete('releaseControl/autoCohortRenewalControl'), 'PBR_BARRIER_STOP_NOT_ACTIVE'],
    ['global apply on', (db) => db.patch('releaseControl/autonomousProgression', { enabled: true }), 'PBR_BARRIER_NUMERIC_APPLY_NOT_OFF'],
    ['global control missing', (db) => db.store.delete('releaseControl/autonomousProgression'), 'PBR_BARRIER_NUMERIC_APPLY_NOT_OFF'],
    ['legacy pilot fence on', (db) => db.patch('releaseControl/numericPilot', { enabled: true }), 'PBR_BARRIER_NUMERIC_APPLY_NOT_OFF'],
    ['numeric cohort open', (db) => db.patch('releaseControl/numericPilot_cohort_cohort-02', { enabled: true }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['release cohort open', (db) => db.patch('releaseControl/autonomousProgression_cohort_cohort-01', { enabled: true }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['coach canary cohort open', (db) => { const c = M.decodeFields(fieldsOf(db, 'coaches/' + F.COACH)); c.autoApplyCanary.cohorts['cohort-03'].enabled = true; db.put('coaches/' + F.COACH, c); }, 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['coach canary on', (db) => { const c = M.decodeFields(fieldsOf(db, 'coaches/' + F.COACH)); c.autoApplyCanary.enabled = true; db.put('coaches/' + F.COACH, c); }, 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['cohort fence missing', (db) => db.store.delete('releaseControl/numericPilot_cohort_cohort-01'), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['fewer than three cohorts', (db) => { for (const id of ['cohort-01', 'cohort-02']) { db.store.delete('releaseControl/numericPilot_cohort_' + id); db.store.delete('releaseControl/autonomousProgression_cohort_' + id); }
      const c = M.decodeFields(fieldsOf(db, 'coaches/' + F.COACH)); delete c.autoApplyCanary.cohorts['cohort-01']; delete c.autoApplyCanary.cohorts['cohort-02']; db.put('coaches/' + F.COACH, c); }, 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['numeric operation in flight', (db) => db.patch('releaseControl/numericPilotGlobalLock', { activeOperationId: 'op-x' }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
  ];
  for (const [name, mutate, code] of cases) {
    const db = F.createMemoryDb();
    mutate(db);
    const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
    assert.equal(r.status, 'BLOCKED', name);
    assert.ok(r.blockers.includes(code), name + ': ' + JSON.stringify(r.blockers));
  }
  // External barriers: Numeric Guard (Vercel production env) and the release contract, probed inside the transaction window.
  for (const [probe, code] of [[undefined, 'PBR_BARRIER_NUMERIC_GUARD_NOT_DISARMED'], [() => ({ numericGuard: 'NOT_DISARMED:NUMERIC_APPLY_ACTIVE', releaseContractNumericApply: false }), 'PBR_BARRIER_NUMERIC_GUARD_NOT_DISARMED'],
    [() => ({ numericGuard: 'DISARMED', releaseContractNumericApply: true }), 'PBR_BARRIER_NUMERIC_APPLY_NOT_OFF']]) {
    const db = F.createMemoryDb();
    const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: probe });
    assert.ok(r.blockers.includes(code), code + ' ' + JSON.stringify(r.blockers));
  }
  // A barrier that flips after the approved dry-run blocks PREPARE (no custody) and the COMMIT phase (no write).
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  assert.deepEqual(dry.barriers.cohorts, ['cohort-01', 'cohort-02', 'cohort-03']);
  assert.ok(Object.values(dry.barriers.checks).every(Boolean));
  db.patch('releaseControl/autoCohortRenewalControl', { stopped: false });
  const prep = await commitFrom(db, dry);
  assert.equal(prep.status, 'BLOCKED');
  assert.ok(prep.blockers.includes('PBR_BARRIER_STOP_NOT_ACTIVE'));
  const db2 = F.createMemoryDb();
  const dry2 = await dryRun(db2);
  let guard = 'DISARMED';
  const r2 = await commitFrom(db2, dry2, { verifyCustody: async () => { guard = 'NOT_DISARMED:GLOBAL_PROGRESSION_ACTIVE'; return { status: 'PUBLISHED' }; },
    barrierProbe: () => ({ numericGuard: guard, releaseContractNumericApply: false }) });
  assert.equal(r2.status, 'BLOCKED');
  assert.ok(r2.blockers.includes('PBR_BARRIER_NUMERIC_GUARD_NOT_DISARMED'));
  assert.equal(db.commits + db2.commits, 0);
});

// ── review findings: recoverable custody BEFORE any write ─────────────────────────────────────────
test('T891.18 the commit runs only after the custody is published and only on the exact state whose pre-image is in custody', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  const req = M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed)));
  const before = db.snapshot();
  const prep = await M.prepareRecovery(db, req, baseOpts(req));
  assert.equal(prep.status, 'CUSTODY_SEALED');
  assert.equal(db.commits, 0, 'prepare never writes');
  assert.deepEqual(db.snapshot(), before);
  assert.equal(prep.precommit.rollbackMaterial.plannedUpdatedAt, 1765400000000);
  assert.equal(prep.precommit.custody.plaintextSha256, prep.precommit.preImageSha256);
  // No commit without the sealed precommit, without proof of publication, or with a publication that is not confirmed.
  await assert.rejects(M.runRecovery(db, req, baseOpts(req)), /PBR_PRECOMMIT_REQUIRED/);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, verifyCustody: undefined })), /PBR_CUSTODY_PUBLICATION_REQUIRED/);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, verifyCustody: async () => { throw new Error('PBR_CUSTODY_ARTIFACT_UNVERIFIED'); } })), /PBR_CUSTODY_ARTIFACT_UNVERIFIED/);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, verifyCustody: async () => ({ status: 'MISSING' }) })), /PBR_CUSTODY_NOT_PUBLISHED/);
  // A precommit from another run, code, request or with a tampered seal is refused.
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, runId: '778' })), /PBR_PRECOMMIT_PROVENANCE_MISMATCH/);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, codeSha: 'b'.repeat(40) })), /PBR_PRECOMMIT_PROVENANCE_MISMATCH/);
  const t1 = JSON.parse(JSON.stringify(prep.precommit)); t1.preImageSha256 = 'f'.repeat(64);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: t1 })), /PBR_PRECOMMIT_INVALID/);
  const t2 = JSON.parse(JSON.stringify(prep.precommit)); t2.rollbackMaterial.plannedUpdatedAt = 1;
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: t2 })), /PBR_PRECOMMIT_INVALID/);
  await assert.rejects(M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, precommitSha256: '0'.repeat(64) })), /PBR_PRECOMMIT_DIGEST_MISMATCH/);
  assert.equal(db.commits, 0);
  // The publication is verified BEFORE the write transaction begins.
  const order = [];
  const begin = db.beginTransaction.bind(db);
  db.beginTransaction = async (ro) => { order.push(ro ? 'begin-ro' : 'begin-rw'); return begin(ro); };
  const r = await M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit, verifyCustody: async () => { order.push('custody-published'); return { status: 'PUBLISHED' }; } }));
  assert.equal(r.status, 'RECOVERED');
  assert.deepEqual(order, ['custody-published', 'begin-rw']);
  assert.equal(r.rollbackMaterialSha256, prep.precommit.rollbackMaterialSha256);
  // A state that differs from the custody pre-image (same versions are impossible in Firestore; simulated here) is refused.
  const db2 = F.createMemoryDb();
  const dry2 = await dryRun(db2);
  const req2 = M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry2.observed)));
  const prep2 = await M.prepareRecovery(db2, req2, baseOpts(req2));
  const forged = JSON.parse(JSON.stringify(prep2.precommit)); forged.preImageSha256 = forged.custody.plaintextSha256 = 'e'.repeat(64);
  const r2 = await M.runRecovery(db2, req2, baseOpts(req2, { precommit: forged }));
  assert.equal(r2.status, 'BLOCKED');
  assert.ok(r2.blockers.includes('PBR_STATE_DIFFERS_FROM_CUSTODY'));
  assert.equal(db2.commits, 0);
});

// ── review findings: rollback of a credited commit whose post-verification failed ─────────────────
test('T891.19 rollback works from custody alone after a commit with failed post-verification, and only when the write is proven', async () => {
  // Commit lands, then post-verification fails (concurrent write to an unrelated document): the run ends as a failure.
  const db = F.createMemoryDb();
  const original = new Map(db.snapshot());
  const dry = await dryRun(db);
  const req = M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed)));
  const prep = await M.prepareRecovery(db, req, baseOpts(req));
  const commitOnce = db.commit.bind(db);
  db.commit = async (tx, writes) => { const res = await commitOnce(tx, writes); db.patch('logs/' + F.UID + '/mesos/fictional-older-1', { note: 'x' }); return res; };
  const rec = await M.runRecovery(db, req, baseOpts(req, { precommit: prep.precommit }));
  assert.equal(rec.status, 'RECOVERED_VERIFICATION_FAILED');
  db.commit = commitOnce;
  // Rollback with ONLY the custody material (no receipt, no successful run).
  const material = prep.precommit.rollbackMaterial;
  const rq = (mode, extra) => rollbackReq(mode, { rollbackMaterialSha256: prep.precommit.rollbackMaterialSha256 }, extra);
  const dryRb = await M.runRollback(db, rq('dry-run'), material, { barrierProbe: F.OFF });
  assert.equal(dryRb.status, 'READY', JSON.stringify(dryRb.blockers));
  assert.deepEqual(dryRb.writeProof, { oneCommit: true, marker: true });
  // A receipt, when present, must agree with the proven state; expected versions must still be live.
  const badReceipt = await M.runRollback(db, rq('dry-run'), material, { barrierProbe: F.OFF,
    receipt: { runId: '777', rollbackMaterialSha256: prep.precommit.rollbackMaterialSha256, post: { ...dryRb.observedPost, rootUpdateTime: '2026-12-10T00:00:00.000001Z' } } });
  assert.ok(badReceipt.blockers.includes('PBR_ROLLBACK_RECEIPT_MISMATCH'));
  const stale = await M.runRollback(db, rq('commit', { expectedPost: { ...dryRb.observedPost, clientUpdateTime: '2026-12-10T00:00:00.000001Z' } }), material, { barrierProbe: F.OFF });
  assert.ok(stale.blockers.includes('PBR_ROLLBACK_STATE_CHANGED_SINCE_DRY_RUN'));
  // Barriers apply to the rollback too.
  const noGuard = await M.runRollback(db, rq('dry-run'), material, {});
  assert.ok(noGuard.blockers.includes('PBR_BARRIER_NUMERIC_GUARD_NOT_DISARMED'));
  const good = await M.runRollback(db, rq('commit', { expectedPost: dryRb.observedPost }), material, { barrierProbe: F.OFF,
    receipt: { runId: '777', rollbackMaterialSha256: prep.precommit.rollbackMaterialSha256, post: rec.postVersions } });
  assert.equal(good.status, 'ROLLED_BACK');
  for (const p of ['clients/' + F.UID, 'logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW]) assert.deepEqual(fieldsOf(db, p), original.get(p).fields, p);

  // A recovery that never committed (custody published, commit failed) can never be "rolled back".
  const db2 = F.createMemoryDb();
  const dry2 = await dryRun(db2);
  const req2 = M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry2.observed)));
  const prep2 = await M.prepareRecovery(db2, req2, baseOpts(req2));
  db2.failNextCommit = 'PBR_FIRESTORE_COMMIT_FAILED_503:UNAVAILABLE';
  await assert.rejects(M.runRecovery(db2, req2, baseOpts(req2, { precommit: prep2.precommit })), /UNAVAILABLE/);
  const notWritten = await M.runRollback(db2, rollbackReq('dry-run', { rollbackMaterialSha256: prep2.precommit.rollbackMaterialSha256 }), prep2.precommit.rollbackMaterial, { barrierProbe: F.OFF });
  assert.equal(notWritten.status, 'BLOCKED');
  assert.ok(notWritten.blockers.includes('PBR_ROLLBACK_RECOVERY_WRITE_NOT_PROVEN'));
  assert.ok(notWritten.blockers.includes('PBR_ROLLBACK_CLIENT_NOT_IN_RECOVERED_STATE'));

  // Same plan bound later by someone else with an empty logbook: no single-commit signature + marker => not proven.
  const db3 = F.createMemoryDb();
  const dry3 = await dryRun(db3);
  const req3 = M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry3.observed)));
  const prep3 = await M.prepareRecovery(db3, req3, baseOpts(req3));
  db3.patch('clients/' + F.UID, { activePlanId: F.NEW });
  db3.patch('logs/' + F.UID, { entries: {}, currentWeek: 1, updatedAt: 1 });
  db3.patch('logs/' + F.UID + '/mesos/' + F.NEW, { entries: {}, currentWeek: 1, updatedAt: 1 });
  const foreign = await M.runRollback(db3, rollbackReq('dry-run', { rollbackMaterialSha256: prep3.precommit.rollbackMaterialSha256 }), prep3.precommit.rollbackMaterial, { barrierProbe: F.OFF });
  assert.ok(foreign.blockers.includes('PBR_ROLLBACK_RECOVERY_WRITE_NOT_PROVEN'), JSON.stringify(foreign.blockers));

  // Material from another run is refused.
  assert.throws(() => M.validateMaterial(prep3.precommit.rollbackMaterial, M.parseRollbackRequest({ schema: M.ROLLBACK_SCHEMA, mode: 'dry-run', clientId: F.UID,
    coachId: F.COACH, newPlanId: F.NEW, archivePlanId: F.OLD, recoveryRunId: '999', materialSha256: prep3.precommit.rollbackMaterialSha256 })), /PBR_ROLLBACK_SOURCE_RUN_MISMATCH/);
});

// ── closing review: explicit controls only (absent != closed) ─────────────────────────────────────
test('T891.20 lock, cohorts and fences must exist and be explicitly closed; a missing control never counts as closed', async () => {
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  const replaceLock = (db, data) => db.put(lockPath, data);
  const editCoach = (db, fn) => { const c = M.decodeFields(fieldsOf(db, 'coaches/' + F.COACH)); fn(c); db.put('coaches/' + F.COACH, c); };
  const cases = [
    ['lock missing', (db) => db.store.delete(lockPath), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock not IDLE', (db) => db.patch(lockPath, { status: 'PROMOTING' }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock without status', (db) => replaceLock(db, { activeOperationId: null, pendingQueue: [], leaseExpiresAt: null }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock without activeOperationId field', (db) => replaceLock(db, { status: 'IDLE', pendingQueue: [], leaseExpiresAt: null }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock without pendingQueue field', (db) => replaceLock(db, { status: 'IDLE', activeOperationId: null, leaseExpiresAt: null }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock with a queued operation', (db) => db.patch(lockPath, { pendingQueue: ['op-y'] }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['lock with a live lease', (db) => db.patch(lockPath, { leaseExpiresAt: '2026-12-10T00:00:00Z' }), 'PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE'],
    ['unexpected fourth cohort (closed)', (db) => { db.put('releaseControl/numericPilot_cohort_cohort-04', { enabled: false }); db.put('releaseControl/autonomousProgression_cohort_cohort-04', { enabled: false });
      editCoach(db, (c) => { c.autoApplyCanary.cohorts['cohort-04'] = { enabled: false }; }); }, 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['an expected cohort renamed', (db) => { for (const pre of ['numericPilot_cohort_', 'autonomousProgression_cohort_']) { db.store.set('releaseControl/' + pre + 'cohort-09', db.store.get('releaseControl/' + pre + 'cohort-02')); db.store.delete('releaseControl/' + pre + 'cohort-02'); } }, 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['release fence without enabled field', (db) => db.put('releaseControl/autonomousProgression_cohort_cohort-02', { cohortId: 'cohort-02' }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['numeric fence without enabled field', (db) => db.put('releaseControl/numericPilot_cohort_cohort-03', { cohortId: 'cohort-03' }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['canary cohort missing', (db) => editCoach(db, (c) => { delete c.autoApplyCanary.cohorts['cohort-01']; }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['canary cohort without enabled field', (db) => editCoach(db, (c) => { delete c.autoApplyCanary.cohorts['cohort-01'].enabled; }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['canary without global enabled field', (db) => editCoach(db, (c) => { delete c.autoApplyCanary.enabled; }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['coach without canary', (db) => editCoach(db, (c) => { delete c.autoApplyCanary; }), 'PBR_BARRIER_COHORTS_NOT_CLOSED'],
    ['renewal control without stopped', (db) => db.put('releaseControl/autoCohortRenewalControl', { enabled: false }), 'PBR_BARRIER_STOP_NOT_ACTIVE'],
    ['renewal control without enabled', (db) => db.put('releaseControl/autoCohortRenewalControl', { stopped: true }), 'PBR_BARRIER_RENEWAL_NOT_OFF'],
    ['global control without enabled', (db) => db.put('releaseControl/autonomousProgression', { note: 'x' }), 'PBR_BARRIER_NUMERIC_APPLY_NOT_OFF'],
  ];
  for (const [name, mutate, code] of cases) {
    const db = F.createMemoryDb();
    mutate(db);
    const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
    assert.equal(r.status, 'BLOCKED', name);
    assert.ok(r.blockers.includes(code), name + ': ' + JSON.stringify(r.blockers));
    assert.equal(db.commits, 0);
  }
  // The release contract must say false explicitly.
  const db = F.createMemoryDb();
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: () => ({ numericGuard: 'DISARMED' }) });
  assert.ok(r.blockers.includes('PBR_BARRIER_NUMERIC_APPLY_NOT_OFF'));
  // The healthy fixture reports every fence of the three expected cohorts.
  const ok = await dryRun(F.createMemoryDb());
  assert.deepEqual(ok.barriers.expectedCohorts, ['cohort-01', 'cohort-02', 'cohort-03']);
  for (const id of ok.barriers.expectedCohorts) assert.deepEqual(ok.barriers.cohortFences[id], { release: true, numeric: true, canary: true });
});

test('T891.21 positional exerciseUnits of another plan block the recovery (they would apply to a different exercise of the new plan)', async () => {
  for (const [units, positional, matching] of [[{ '0_1': 'LB' }, 1, 1], [{ '7_9': 'LB' }, 1, 0], [{ press: 'LB' }, 0, 0]]) {
    const db = F.createMemoryDb();
    for (const p of ['logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW]) db.patch(p, { exerciseUnits: units });
    const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
    assert.equal(r.status, 'BLOCKED', JSON.stringify(units));
    assert.ok(r.blockers.includes('PBR_EXERCISE_UNITS_FOREIGN_POSITIONS'));
    assert.equal(r.exerciseUnits.positional, positional);
    assert.equal(r.exerciseUnits.positionalMatchingNewPlan, matching);
    assert.equal(r.checks.UNITS_COMPATIBLE_WITH_NEW_PLAN, false);
  }
  // Only in the new meso (root empty) also blocks: both copies are checked.
  const db = F.createMemoryDb();
  db.patch('logs/' + F.UID + '/mesos/' + F.NEW, { exerciseUnits: { '0_0': 'LB' } });
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')), { barrierProbe: F.OFF });
  assert.ok(r.blockers.includes('PBR_EXERCISE_UNITS_FOREIGN_POSITIONS'));
  const ok = await dryRun(F.createMemoryDb());
  assert.equal(ok.checks.UNITS_COMPATIBLE_WITH_NEW_PLAN, true);
  assert.equal(ok.exerciseUnits.keys, 0);
});
