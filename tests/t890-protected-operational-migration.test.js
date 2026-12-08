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
  assert.throws(() => invocation(baseEnv('migrate-cohort-operational', { INPUT_MIGRATION_ID: '' }), 'migrate-cohort-operational'),
    /OPERATIONAL_MIGRATION_ID_REQUIRED/);
  assert.throws(() => invocation(baseEnv('provision-operational-controls', { INPUT_APPROVED_BY: 'coach-vdsen-test' }), 'provision-operational-controls'),
    /OPERATIONAL_MIGRATION_APPROVER_INVALID/);
});

test('workflow YAML exposes the 4 protected migration actions in vdsen-production concurrency', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/vdsen-numeric-pilot.yml'), 'utf8');
  for (const action of [
    'provision-operational-controls',
    'reconcile-cohort-custody',
    'migrate-cohort-operational',
    'rollback-cohort-operational',
  ]) {
    assert.ok(wf.includes(`- ${action}`));
    assert.ok(wf.includes(`node scripts/pilot/numeric-cohort-ops.cjs ${action}`));
    assert.ok(wf.includes(`inputs.action == '${action}'`));
  }
  assert.ok(wf.includes('VDSEN_OPERATIONAL_MIGRATION_APPROVAL'));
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
