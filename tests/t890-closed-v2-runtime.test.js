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
