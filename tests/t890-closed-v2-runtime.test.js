'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../scripts/release/app-live.cjs');
const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');

test('closed V2 dispatch is bound to the protected exact SHA while numeric release remains OFF', () => {
  const sha = 'a'.repeat(40);
  const approved = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha,
    INPUT_RECOVER_CLOSED_V2: 'true', INPUT_RUNTIME: sha, VDSEN_V2_RECOVERY_APPROVED_SHA: sha,
    INPUT_UID: 'FLEET:RECOVERY-STAGE', VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
  };
  assert.equal(invocation(approved, 'prepare-runtime').authorized, true);
  assert.throws(() => invocation(approved, 'arm-fences'), /RECOVERY_ACTION_INVALID/);
  assert.throws(() => invocation({ ...approved, VDSEN_V2_RECOVERY_APPROVED_SHA: '' }, 'prepare-runtime'), /RECOVERY_EXACT_SHA_NOT_APPROVED/);
  assert.throws(() => invocation({ ...approved, INPUT_RUNTIME: 'b'.repeat(40) }, 'prepare-runtime'), /RECOVERY_CANONICAL_SHA_MISMATCH/);
  assert.throws(() => invocation({ ...approved, VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }, 'prepare-runtime'), /NUMERIC_PILOT_MUST_REMAIN_DISABLED/);
  assert.throws(() => invocation({ ...approved, INPUT_UID: 'FLEET:RECOVERY-PROMOTE' }, 'prepare-runtime'), /RECOVERY_STAGE_RUN_REQUIRED/);
});

test('full package identity includes backend code and rejects additional files', () => {
  const runtimeSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-recovery-package-test-'));
  try {
    A.exportCandidateTree(runtimeSha, dir);
    const identity = A.completeExportIdentity(runtimeSha);
    assert.match(identity.packageTree, /^[a-f0-9]{40}$/);
    assert.ok(identity.verifiedExportFiles > A.servedSurface().length);
    assert.equal(A.verifyCompleteExport(runtimeSha, dir), identity.verifiedExportFiles);
    const backend = path.join(dir, 'api', 'autonomous-progression-trigger.js');
    const exact = fs.readFileSync(backend);
    fs.appendFileSync(backend, '\n// modified package');
    assert.throws(() => A.verifyCompleteExport(runtimeSha, dir), /Candidate export blob differs: api\/autonomous-progression-trigger.js/);
    fs.writeFileSync(backend, exact);
    fs.writeFileSync(path.join(dir, 'unexpected.txt'), 'unreviewed file');
    assert.throws(() => A.verifyCompleteExport(runtimeSha, dir), /file count differs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an already claimed STAGE is rejected even after the alias returns to baseline', () => {
  const { assertPromotionClaims } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const runtimeSha = 'a'.repeat(40);
  const claim = { id: 456, name: 'closed-v2-promotion-123', expired: false,
    workflow_run: { id: 789, head_branch: 'codex/client-app-next', head_sha: runtimeSha } };
  const expected = { stageRunId: '123', runId: '789', artifactId: '456', runtimeSha };
  assert.doesNotThrow(() => assertPromotionClaims({ total_count: 0, artifacts: [] }));
  assert.doesNotThrow(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }, expected));
  assert.throws(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }), /RECOVERY_STAGE_ALREADY_CONSUMED/);
  assert.throws(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }, { ...expected, runId: '999' }), /RECOVERY_PROMOTION_CLAIM_MISMATCH/);
  assert.throws(() => assertPromotionClaims({ total_count: 2, artifacts: [claim] }, expected), /RECOVERY_PROMOTION_CLAIMS_UNVERIFIED/);
});

test('protected recovery provenance binds exact package, one-use claim, alias and cohort evidence', () => {
  const { PROTECTED_RECOVERY_BASELINE: baseline, verifyProtectedRecoveryBaseline: verify } =
    require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const cohorts = [9, 10, 5].map((windowCount, i) => ({ cohortId: 'cohort-0' + (i + 1),
    shardSetDigest: 'a'.repeat(64), windowsDigest: 'b'.repeat(64), windowCount }));
  const shared = { runtimeSha: baseline.runtimeSha, operationId: baseline.operationId,
    baselineDeployment: baseline.previousDeployment, recoveryMode: 'CLOSED_V2',
    packageTree: baseline.packageTree, verifiedExportFiles: baseline.verifiedExportFiles };
  const evidence = {
    gitTree: baseline.packageTree,
    stage: { ...shared, schema: 'vdsen-fleet-recovery-stage-v1', status: 'STAGED_NOT_PROMOTED',
      stagedId: baseline.deployment, expectedLive: baseline.previousDeployment, digest: baseline.seal,
      clientCount: 24, pidCount: 803, shardCount: 5, attestedCohorts: cohorts },
    claim: { stageRunId: baseline.stageRunId, runtimeSha: baseline.runtimeSha, operationId: baseline.operationId,
      stagedId: baseline.deployment },
    report: { ...shared, schema: 'vdsen-fleet-runtime-prep-v1', status: 'FLEET_RUNTIME_READY_FENCES_CLOSED',
      fleetDeployment: baseline.deployment, recoveryStageRunId: baseline.stageRunId, verifiedPublicPaths: 46,
      rosterSummary: { eligibleCount: 24, totalEligiblePids: 803, cohortCount: 3 }, cohorts: structuredClone(cohorts),
      attestation: { attested: true, deploymentId: baseline.deployment, alias: 'vdsen-ecosistema.vercel.app',
        runtimeSha: baseline.runtimeSha, recoverySeal: baseline.seal, attestedCohorts: structuredClone(cohorts),
        envNames: [1, 2, 3, 4, 5].map(i => 'VDSEN_NUMERIC_COHORT_' + i) } },
  };
  assert.equal(verify(evidence).status, 'VERIFIED_CLOSED_V2_PROVENANCE');
  const cases = [
    [e => { e.gitTree = '0'.repeat(40); }, 'TREE'],
    [e => { e.stage.expectedLive = 'dpl_Another'; }, 'STAGE'],
    [e => { e.claim.stageRunId = '987654'; }, 'CLAIM'],
    [e => { e.report.recoveryStageRunId = '987654'; }, 'PROMOTION'],
    [e => { e.report.attestation.deploymentId = 'dpl_Another'; }, 'ATTESTATION'],
    [e => { e.report.attestation.envNames.pop(); }, 'SHARDS'],
    [e => { e.report.attestation.attestedCohorts[0].windowsDigest = 'd'.repeat(64); }, 'SHARDS'],
    [e => { e.report.rosterSummary.totalEligiblePids--; }, 'SHARDS'],
  ];
  for (const [mutate, stage] of cases) {
    const substitute = structuredClone(evidence);
    mutate(substitute);
    assert.throws(() => verify(substitute), new RegExp('RECOVERY_BASELINE_' + stage + '_MISMATCH'));
  }
});
