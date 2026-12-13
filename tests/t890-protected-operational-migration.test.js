'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');
const migration = require('../scripts/pilot/operational-source-migration.cjs');
const {
  APPROVAL_MODELS,
  ACCREDITED_OWNER,
  CANONICAL_REPO,
  CANONICAL_BRANCH,
  CANONICAL_WORKFLOW_PATH,
  CANONICAL_ENVIRONMENT,
  CANONICAL_WIF_SA,
  computeActionPayloadDigest,
  formatOperationalApprovalToken,
} = require('../scripts/pilot/operational-governance.cjs');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

const ROOT = path.resolve(__dirname, '..');
const SHA = '3ddc1aa845e231c902e2610d3b8c299467c11b40';
const DPL = 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr';

function baseEnv(action, overrides = {}) {
  const op = 'prot-op-20261208-01';
  const uid = overrides.INPUT_UID !== undefined ? overrides.INPUT_UID : 'COHORT:cohort-02';
  const scope = action === 'provision-operational-controls' ? 'FLEET:CONTROL-PLANE' : uid;
  const genRaw = overrides.INPUT_TARGET_GENERATION !== undefined ? overrides.INPUT_TARGET_GENERATION : '6';
  const generation = action === 'provision-operational-controls' ? 0 : Number(genRaw || 0);
  const migId = overrides.INPUT_MIGRATION_ID !== undefined ? overrides.INPUT_MIGRATION_ID : 'mig-20261208-01';
  const ctrlJson = overrides.INPUT_CONTROL_PAYLOAD_JSON !== undefined ? overrides.INPUT_CONTROL_PAYLOAD_JSON : '';
  const payloadDigest = Number.isSafeInteger(generation) && generation >= 0 &&
    (scope === 'FLEET:CONTROL-PLANE' || /^COHORT:cohort-(0[1-9]|10)$/.test(scope))
    ? computeActionPayloadDigest(action, {
        controlPayloadJson: ctrlJson,
        cohortScope: scope,
        operationId: overrides.INPUT_OPERATION || op,
        migrationId: migId,
        generation,
      })
    : '0'.repeat(64);
  const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString();
  const approval = formatOperationalApprovalToken({
    runtimeSha: overrides.GITHUB_SHA || SHA,
    deploymentId: DPL,
    action,
    operationId: overrides.INPUT_OPERATION || op,
    scope: scope === 'FLEET:CONTROL-PLANE' || /^COHORT:cohort-(0[1-9]|10)$/.test(scope) ? scope : 'COHORT:cohort-02',
    generation: Number.isSafeInteger(generation) && generation >= 0 ? generation : 0,
    payloadDigest,
    approvedBy: ACCREDITED_OWNER.derivedApprovedBy,
    nonce: 'nonce-prot-20261208-01',
    expiresAt,
  });
  return {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: CANONICAL_REPO,
    GITHUB_REF: CANONICAL_BRANCH,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_RUN_ID: '48090852871',
    GITHUB_WORKFLOW_REF: `${CANONICAL_REPO}/${CANONICAL_WORKFLOW_PATH}@${CANONICAL_BRANCH}`,
    GITHUB_ENVIRONMENT: CANONICAL_ENVIRONMENT,
    GCP_RELEASE_SERVICE_ACCOUNT: CANONICAL_WIF_SA,
    GITHUB_ACTOR: ACCREDITED_OWNER.githubLogin,
    GITHUB_ACTOR_ID: ACCREDITED_OWNER.githubActorId,
    GITHUB_TRIGGERING_ACTOR: ACCREDITED_OWNER.githubLogin,
    GITHUB_SHA: SHA,
    INPUT_ACTION: action,
    INPUT_RUNTIME: SHA,
    INPUT_OPERATION: op,
    INPUT_UID: uid,
    INPUT_COACH: ACCREDITED_OWNER.coachId,
    INPUT_MIGRATION_ID: migId,
    INPUT_TARGET_GENERATION: genRaw,
    INPUT_CONTROL_PAYLOAD_JSON: ctrlJson,
    INPUT_APPROVAL_MODEL: APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL,
    INPUT_APPROVED_BY: '',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
    VDSEN_OPERATIONAL_MIGRATION_APPROVAL: approval,
    ...overrides,
  };
}

test('protected operational migration actions enforce strict fail-closed workflow guards', () => {
  for (const action of [
    'provision-operational-controls',
    'reconcile-cohort-custody',
    'align-closed-cohort',
    'migrate-cohort-operational',
    'rollback-cohort-operational',
  ]) {
    const res = invocation(baseEnv(action), action);
    assert.equal(res.authorized, true);
    assert.equal(res.action, action);
    assert.equal(res.approvalModel, APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL);
    assert.equal(res.approvedBy, ACCREDITED_OWNER.derivedApprovedBy);
    assert.throws(() => invocation(baseEnv(action, { VDSEN_OPERATIONAL_MIGRATION_APPROVAL: '' }), action),
      /OPERATIONAL_MIGRATION_NOT_APPROVED/);
    assert.throws(() => invocation(baseEnv(action, { INPUT_RUNTIME: 'b'.repeat(40) }), action),
      /OPERATIONAL_MIGRATION_SHA_MISMATCH/);
    assert.throws(() => invocation(baseEnv(action, { GITHUB_RUN_ATTEMPT: '2' }), action),
      /NO_JOB_RERUNS/);
    assert.throws(() => invocation(baseEnv(action, { VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }), action),
      /OPERATIONAL_MIGRATION_REQUIRES_OFF/);
    assert.throws(() => invocation(baseEnv(action, { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true' }), action),
      /OPERATIONAL_MIGRATION_REQUIRES_OFF/);
  }
  assert.throws(() => invocation(baseEnv('reconcile-cohort-custody', { INPUT_UID: 'FLEET:ALL' }), 'reconcile-cohort-custody'),
    /OPERATIONAL_MIGRATION_COHORT_REQUIRED/);
  assert.throws(() => invocation(baseEnv('align-closed-cohort', { INPUT_MIGRATION_ID: '' }), 'align-closed-cohort'),
    /OPERATIONAL_MIGRATION_ID_REQUIRED/);
  assert.throws(() => invocation(baseEnv('migrate-cohort-operational', { INPUT_MIGRATION_ID: '' }), 'migrate-cohort-operational'),
    /OPERATIONAL_MIGRATION_ID_REQUIRED/);
  assert.throws(() => invocation(baseEnv('provision-operational-controls', { INPUT_APPROVED_BY: 'arbitrary-free-text' }), 'provision-operational-controls'),
    /OPERATIONAL_APPROVER_FREE_TEXT_FORBIDDEN/);
});

test('workflow YAML exposes the 5 protected migration actions in vdsen-production concurrency', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/vdsen-numeric-pilot.yml'), 'utf8');
  for (const action of [
    'provision-operational-controls',
    'reconcile-cohort-custody',
    'align-closed-cohort',
    'migrate-cohort-operational',
    'rollback-cohort-operational',
  ]) {
    assert.ok(wf.includes(`- ${action}`));
    assert.ok(wf.includes(`node scripts/pilot/numeric-cohort-ops.cjs ${action}`));
    assert.ok(wf.includes(`inputs.action == '${action}'`));
  }
  assert.ok(wf.includes('VDSEN_OPERATIONAL_MIGRATION_APPROVAL'));
  assert.ok(wf.includes('SINGLE_OWNER_PROTECTED_CHANNEL'));
  assert.ok(wf.includes('GITHUB_WORKFLOW_REF'));
  assert.ok(wf.includes('GITHUB_ACTOR_ID'));
});

test('verifyProtectedOperationalDeployment accepts pinned readerVersion>=1 and anchored CLOSED_V2 promoted HEAD only', () => {
  const { verifyProtectedOperationalDeployment, DEFAULT_PROJECT_ID, DEFAULT_TEAM_ID } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const { PROTECTED_RECOVERY_BASELINES } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const entry0 = PROTECTED_RECOVERY_BASELINES[0];
  const entry1 = PROTECTED_RECOVERY_BASELINES[1];
  const state = {
    production_project: DEFAULT_PROJECT_ID,
    vercel_team: DEFAULT_TEAM_ID,
    numeric_apply_enabled: false,
    production_deployment: entry1.previousDeployment,
  };
  const fakeRecovery = {
    findProtectedRecoveryBaseline: id => PROTECTED_RECOVERY_BASELINES.find(b => b.deployment === id) || null,
    readProtectedRecoveryBaseline: b => ({ status: 'VERIFIED_CLOSED_V2_PROVENANCE', ...b }),
    isBaselineChainAnchoredToState: (b, s) => b.deployment === entry1.deployment && s === entry1.previousDeployment,
  };
  const pinnedOut = verifyProtectedOperationalDeployment({
    id: entry1.deployment,
    projectId: DEFAULT_PROJECT_ID,
    teamId: DEFAULT_TEAM_ID,
    readyState: 'READY',
    target: 'production',
    meta: {
      githubCommitSha: entry1.runtimeSha,
      vdsenRecoveryMode: 'CLOSED_V2',
      vdsenBaselineDeployment: entry1.previousDeployment,
      vdsenPilotOperation: entry1.operationId,
      vdsenRecoverySeal: entry1.seal,
    },
  }, state, { githubSha: SHA, recovery: fakeRecovery });
  assert.equal(pinnedOut.provenanceMode, 'VERIFIED_PINNED_BASELINE');
  assert.equal(pinnedOut.deployment, entry1.deployment);

  const promotedHead = {
    id: 'dpl_PromotedHead01',
    projectId: DEFAULT_PROJECT_ID,
    teamId: DEFAULT_TEAM_ID,
    readyState: 'READY',
    target: 'production',
    meta: {
      githubCommitSha: SHA,
      vdsenRecoveryMode: 'CLOSED_V2',
      vdsenBaselineDeployment: entry1.deployment,
      vdsenPilotOperation: 'v2-closed-stage-consolidated-01',
      vdsenRecoverySeal: 'a'.repeat(64),
    },
  };
  const promotedOut = verifyProtectedOperationalDeployment(promotedHead, state, { githubSha: SHA, recovery: fakeRecovery });
  assert.equal(promotedOut.provenanceMode, 'VERIFIED_CLOSED_V2_PROMOTED_HEAD');
  assert.equal(promotedOut.deployment, 'dpl_PromotedHead01');
  assert.equal(promotedOut.runtimeSha, SHA);
  assert.equal(promotedOut.parentBaseline, entry1.deployment);

  assert.throws(() => verifyProtectedOperationalDeployment({ id: entry0.deployment }, state, { githubSha: SHA, recovery: fakeRecovery }),
    /OPERATIONAL_MIGRATION_BASELINE_INCOMPATIBLE/);
  assert.throws(() => verifyProtectedOperationalDeployment({
    ...promotedHead, meta: { ...promotedHead.meta, vdsenBaselineDeployment: 'dpl_Foreign' },
  }, state, { githubSha: SHA, recovery: fakeRecovery }), /OPERATIONAL_MIGRATION_BASELINE_UNANCHORED/);
  assert.throws(() => verifyProtectedOperationalDeployment({
    ...promotedHead, meta: { ...promotedHead.meta, githubCommitSha: 'b'.repeat(40) },
  }, state, { githubSha: SHA, recovery: fakeRecovery }), /OPERATIONAL_MIGRATION_BASELINE_INCOMPATIBLE/);
});

test('protected production migration entrypoints reject synthetic/non-production DBs without allowEmulator', async () => {
  const db = fakeDb({});
  db.projectId = 'demo-vdsen-synthetic';
  await assert.rejects(
    migration.executeProtectedOperationalControlProvision({
      db, coachId: 'coach-1', runtimeSha: SHA, deploymentId: 'dpl_Test123', approvedBy: 'owner-1',
    }),
    /MIGRATION_PROTECTED_PROJECT_REQUIRED/,
  );
  await assert.rejects(
    migration.reconcileClosedCohortCustodyTransaction({
      db, coachId: 'coach-1', cohortId: 'cohort-01', operationId: 'op-custody-01', generation: 5, approvedBy: 'owner-1',
    }),
    /MIGRATION_PROTECTED_PROJECT_REQUIRED/,
  );
  await assert.rejects(
    migration.executeProtectedClosedCohortMigration({
      db, migrationId: 'mig-test-01', coachId: 'coach-1', cohortId: 'cohort-02',
      operationId: 'op-mig-01', generation: 7, runtimeSha: SHA, deploymentId: 'dpl_Test123',
    }),
    /MIGRATION_PROTECTED_PROJECT_REQUIRED/,
  );
  await assert.rejects(
    migration.executeProtectedClosedCohortRollback({
      db, migrationId: 'mig-test-01', rollbackId: 'rb-test-01', coachId: 'coach-1', cohortId: 'cohort-02', generation: 7,
    }),
    /MIGRATION_PROTECTED_PROJECT_REQUIRED/,
  );
});

test('the protected CLI only reads fields that verifyProtectedOperationalDeployment returns (pinned and promoted head)', () => {
  const { verifyProtectedOperationalDeployment, DEFAULT_PROJECT_ID, DEFAULT_TEAM_ID } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const { PROTECTED_RECOVERY_BASELINES } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const known = PROTECTED_RECOVERY_BASELINES[1];
  const state = { production_project: DEFAULT_PROJECT_ID, vercel_team: DEFAULT_TEAM_ID, numeric_apply_enabled: false, production_deployment: known.previousDeployment };
  const recovery = {
    findProtectedRecoveryBaseline: id => PROTECTED_RECOVERY_BASELINES.find(b => b.deployment === id) || null,
    readProtectedRecoveryBaseline: b => ({ status: 'VERIFIED_CLOSED_V2_PROVENANCE', ...b }),
    isBaselineChainAnchoredToState: () => true,
  };
  const pinned = verifyProtectedOperationalDeployment({ id: known.deployment }, state, { githubSha: SHA, recovery, assertTarget: () => {} });
  const head = verifyProtectedOperationalDeployment({ id: 'dpl_PromotedHead02', projectId: DEFAULT_PROJECT_ID, teamId: DEFAULT_TEAM_ID, readyState: 'READY',
    target: 'production', meta: { githubCommitSha: SHA, vdsenRecoveryMode: 'CLOSED_V2', vdsenBaselineDeployment: known.deployment,
      vdsenPilotOperation: 'v2-closed-stage-consolidated-02', vdsenRecoverySeal: 'a'.repeat(64) } }, state, { githubSha: SHA, recovery });
  const source = require('node:fs').readFileSync(require.resolve('../scripts/pilot/numeric-cohort-ops.cjs'), 'utf8');
  const read = [...new Set([...source.matchAll(/verifiedRuntime\.([A-Za-z]+)/g)].map(match => match[1]))];
  assert.ok(read.includes('deployment') && read.includes('runtimeSha'));
  for (const result of [pinned, head]) {
    for (const field of read) assert.ok(typeof result[field] === 'string' || typeof result[field] === 'number', 'verifiedRuntime.' + field);
  }
});
