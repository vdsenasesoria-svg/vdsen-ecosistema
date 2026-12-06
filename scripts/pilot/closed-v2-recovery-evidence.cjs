'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');

const REPO = 'vdsenasesoria-svg/vdsen-ecosistema';
const BRANCH = 'codex/client-app-next';
const RUN_ID = /^[1-9][0-9]*$/;

function gh(...args) {
  return execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
}

function get(path) {
  return JSON.parse(gh('api', 'repos/' + REPO + '/' + path));
}

function promotionClaimName(stageRunId) {
  assert.match(stageRunId || '', RUN_ID, 'RECOVERY_STAGE_RUN_REQUIRED');
  return 'closed-v2-promotion-' + stageRunId;
}

function assertPromotionClaims(list, expected = null) {
  assert.ok(Array.isArray(list?.artifacts) && list.total_count === list.artifacts.length, 'RECOVERY_PROMOTION_CLAIMS_UNVERIFIED');
  if (!expected) {
    assert.equal(list.artifacts.length, 0, 'RECOVERY_STAGE_ALREADY_CONSUMED');
    return;
  }
  assert.equal(list.artifacts.length, 1, 'RECOVERY_PROMOTION_CLAIM_NOT_UNIQUE');
  const [claim] = list.artifacts;
  assert.ok(String(claim.id) === expected.artifactId && claim.name === promotionClaimName(expected.stageRunId) &&
    claim.expired === false && String(claim.workflow_run?.id) === expected.runId &&
    claim.workflow_run.head_branch === BRANCH && claim.workflow_run.head_sha === expected.runtimeSha,
  'RECOVERY_PROMOTION_CLAIM_MISMATCH');
}

function promotionClaims(stageRunId) {
  return get('actions/artifacts?per_page=100&name=' + promotionClaimName(stageRunId));
}

function verifyPromotionClaim(env) {
  const stageRunId = env.INPUT_RECOVERY_STAGE_RUN_ID;
  assert.match(env.RECOVERY_PROMOTION_CLAIM_ID || '', RUN_ID, 'RECOVERY_PROMOTION_CLAIM_REQUIRED');
  assert.match(env.GITHUB_RUN_ID || '', RUN_ID, 'RECOVERY_PROMOTION_RUN_REQUIRED');
  assertPromotionClaims(promotionClaims(stageRunId), { stageRunId, artifactId: env.RECOVERY_PROMOTION_CLAIM_ID,
    runId: env.GITHUB_RUN_ID, runtimeSha: env.INPUT_RUNTIME });
}

function readStageEvidence(runId, runtimeSha) {
  assert.match(runId || '', RUN_ID, 'RECOVERY_STAGE_RUN_REQUIRED');
  const run = get('actions/runs/' + runId);
  assert.ok(String(run.id) === runId && run.repository?.full_name === REPO &&
    run.head_sha === runtimeSha && run.head_branch === BRANCH &&
    run.path === '.github/workflows/vdsen-numeric-pilot.yml' && run.event === 'workflow_dispatch' &&
    run.conclusion === 'success' && run.run_attempt === 1, 'RECOVERY_STAGE_RUN_UNVERIFIED');
  const name = 'numeric-pilot-evidence-' + runId;
  const list = get('actions/runs/' + runId + '/artifacts?name=' + name);
  assert.ok(list.total_count === 1 && list.artifacts?.length === 1, 'RECOVERY_STAGE_ARTIFACT_NOT_UNIQUE');
  const [artifact] = list.artifacts;
  assert.ok(artifact.name === name && artifact.expired === false && RUN_ID.test(String(artifact.id)) &&
    String(artifact.workflow_run?.id) === runId && artifact.workflow_run.head_sha === runtimeSha &&
    artifact.workflow_run.head_branch === BRANCH && /^sha256:[a-f0-9]{64}$/.test(artifact.digest || ''),
  'RECOVERY_STAGE_ARTIFACT_UNVERIFIED');
  const zip = gh('api', 'repos/' + REPO + '/actions/artifacts/' + artifact.id + '/zip');
  assert.equal('sha256:' + createHash('sha256').update(zip).digest('hex'), artifact.digest, 'RECOVERY_STAGE_ARTIFACT_DIGEST_MISMATCH');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-recovery-evidence-'));
  try {
    const zipPath = path.join(dir, 'evidence.zip');
    fs.writeFileSync(zipPath, zip);
    const json = execFileSync('unzip', ['-p', zipPath, 'fleet-runtime-prep.json'], { maxBuffer: 256 * 1024 });
    return JSON.parse(json);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function preparePromotionClaim(env) {
  const stageRunId = env.INPUT_RECOVERY_STAGE_RUN_ID;
  const runtimeSha = env.INPUT_RUNTIME;
  const evidence = readStageEvidence(stageRunId, runtimeSha);
  assert.ok(evidence.schema === 'vdsen-fleet-recovery-stage-v1' && evidence.recoveryMode === 'CLOSED_V2' &&
    evidence.status === 'STAGED_NOT_PROMOTED' && evidence.stagedId === env.INPUT_DEPLOYMENT &&
    evidence.operationId === env.INPUT_OPERATION && evidence.runtimeSha === runtimeSha,
  'RECOVERY_STAGE_EVIDENCE_MISMATCH');
  assertPromotionClaims(promotionClaims(stageRunId));
  fs.writeFileSync(path.join(env.RUNNER_TEMP, 'closed-v2-promotion.json'), JSON.stringify({
    stageRunId, runtimeSha, operationId: evidence.operationId, stagedId: evidence.stagedId,
  }), { flag: 'wx' });
}

module.exports = { assertPromotionClaims, preparePromotionClaim, readStageEvidence, verifyPromotionClaim };
