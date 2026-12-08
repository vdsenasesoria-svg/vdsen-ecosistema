'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');
const migration = require('../scripts/pilot/operational-source-migration.cjs');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

const ROOT = path.resolve(__dirname, '..');
const SHA = '3ddc1aa845e231c902e2610d3b8c299467c11b40';

function baseEnv(action, overrides = {}) {
  const op = 'prot-op-20261208-01';
  return {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema',
    GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_SHA: SHA,
    INPUT_ACTION: action,
    INPUT_RUNTIME: SHA,
    INPUT_OPERATION: op,
    INPUT_UID: 'COHORT:cohort-02',
    INPUT_COACH: 'coach-vdsen-test',
    INPUT_MIGRATION_ID: 'mig-20261208-01',
    INPUT_APPROVED_BY: 'owner-vdsen-test',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
    VDSEN_OPERATIONAL_MIGRATION_APPROVAL: `${SHA}:${action}:${op}`,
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
    assert.deepEqual(invocation(baseEnv(action), action), { authorized: true, action });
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
  assert.throws(() => invocation(baseEnv('provision-operational-controls', { INPUT_APPROVED_BY: 'coach-vdsen-test' }), 'provision-operational-controls'),
    /OPERATIONAL_MIGRATION_APPROVER_INVALID/);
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
