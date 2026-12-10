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
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.equal(r.status, 'READY', JSON.stringify(r.blockers));
  return r;
}
async function commitFrom(db, dry, opts = {}) {
  return M.runRecovery(db, M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed))), { custody: sealed, now: () => 1765400000000, ...opts });
}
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
  assert.equal(r.rollbackMaterial.post.rootUpdateTime, db.store.get('logs/' + F.UID).updateTime);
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
  const r = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')));
  assert.equal(r.status, 'BLOCKED');
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_INVALID_OR_REPLACED'));
  const db3 = F.createMemoryDb();
  db3.patch('clients/' + F.UID, { activePlanId: 'fictional-later-plan' });
  const r3 = await M.runRecovery(db3, M.parseRecoveryRequest(F.request('dry-run')));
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
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_TRAINING_EVIDENCE'));
  assert.ok(r.blockers.includes('PBR_ARCHIVE_INCOMPLETE') || r.blockers.includes('PBR_ROOT_AND_MESO_DIVERGE'));
});

test('T891.5 an incomplete or conflicting archive blocks the recovery', async () => {
  const db = F.createMemoryDb();
  const a = M.decodeFields(fieldsOf(db, 'logs/' + F.UID + '/mesos/' + F.OLD));
  delete a.entries.log_2_0_0_s1;
  db.put('logs/' + F.UID + '/mesos/' + F.OLD, a);
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.ok(r.blockers.includes('PBR_ARCHIVE_INCOMPLETE'));
  assert.equal(r.preservation.missingFromArchive, 1);
  assert.equal(r.rollbackMaterial, null);
  const db2 = F.createMemoryDb();
  const b = M.decodeFields(fieldsOf(db2, 'logs/' + F.UID + '/mesos/' + F.OLD));
  b.entries.log_1_0_0_s1.carga = 49;
  db2.put('logs/' + F.UID + '/mesos/' + F.OLD, b);
  const r2 = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')));
  assert.ok(r2.blockers.includes('PBR_ARCHIVE_INCOMPLETE'));
  assert.equal(r2.preservation.conflictingWithArchive, 1);
  const db3 = F.createMemoryDb();
  db3.store.delete('logs/' + F.UID + '/mesos/' + F.OLD);
  const r3 = await M.runRecovery(db3, M.parseRecoveryRequest(F.request('dry-run')));
  assert.ok(r3.blockers.includes('PBR_ARCHIVE_MISSING_OR_FOREIGN'));
});

test('T891.6 a wrong digest in the approved request is refused', async () => {
  const db = F.createMemoryDb();
  const dry = await dryRun(db);
  for (const key of ['archiveEntriesSha256', 'rootEntriesSha256', 'otherMesosSha256', 'releaseControlSha256']) {
    const expected = F.expectedFrom(dry.observed);
    expected[key] = '0'.repeat(64);
    const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('commit', expected)), { custody: sealed });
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
  const r = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.ok(r.blockers.includes('PBR_NEW_PLAN_HISTORY_PRESENT'));
  assert.equal(r.history.pidKeyedForNewPlan, 1);
  const db2 = F.createMemoryDb();
  db2.patch('logs/' + F.UID, { progressionApplications: { x: 1 } });
  const r2 = await M.runRecovery(db2, M.parseRecoveryRequest(F.request('dry-run')));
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
  const rb = (mode, material = rec.rollbackMaterial, sha = rec.rollbackMaterialSha256) => M.runRollback(db, M.parseRollbackRequest({
    schema: M.ROLLBACK_SCHEMA, mode, clientId: F.UID, coachId: F.COACH, newPlanId: F.NEW, archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: sha }), material);
  const tampered = JSON.parse(JSON.stringify(rec.rollbackMaterial));
  tampered.preImage.client.activePlanId = { stringValue: 'x' };
  await assert.rejects(rb('commit', tampered), /PBR_ROLLBACK_MATERIAL_DIGEST_MISMATCH/);
  assert.equal((await rb('dry-run')).status, 'READY');
  const done = await rb('commit');
  assert.equal(done.status, 'ROLLED_BACK');
  for (const p of ['clients/' + F.UID, 'logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW]) {
    assert.deepEqual(fieldsOf(db, p), original.get(p).fields, 'byte-exact pre-image: ' + p);
  }
  // New activity after a recovery makes the rollback refuse.
  const db2 = F.createMemoryDb();
  const rec2 = await commitFrom(db2, await dryRun(db2));
  db2.patch('logs/' + F.UID, { entries: { log_1_0_0_s1: { carga: 41, prescriptionExerciseId: 'new-pid-1' } } });
  const refused = await M.runRollback(db2, M.parseRollbackRequest({ schema: M.ROLLBACK_SCHEMA, mode: 'commit', clientId: F.UID, coachId: F.COACH,
    newPlanId: F.NEW, archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: rec2.rollbackMaterialSha256 }), rec2.rollbackMaterial);
  assert.equal(refused.status, 'BLOCKED');
  assert.ok(refused.blockers.includes('PBR_ROLLBACK_NEW_ACTIVITY_IN_ROOT'));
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
    archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: '6'.repeat(64) });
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
});
