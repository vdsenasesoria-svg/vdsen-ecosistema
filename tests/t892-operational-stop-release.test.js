'use strict';

// T892 (B1): governance and wiring of the protected STOP release. No network, no Firestore.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const G = require('../scripts/pilot/operational-governance.cjs');

const ROOT = path.join(__dirname, '..');
const SHA = 'c'.repeat(40);
const DPL = 'dpl_t892Unit';
const ACTION = 'release-operational-stop';
const PAYLOAD = '{"expectedStopEpoch":1,"releaseReason":"COHORT02_OBSERVATION_PREP"}';

function env(token, overrides = {}) {
  return {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: G.CANONICAL_REPO, GITHUB_REF: G.CANONICAL_BRANCH,
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA, INPUT_RUNTIME: SHA,
    GITHUB_RUN_ID: '42', GITHUB_ENVIRONMENT: G.CANONICAL_ENVIRONMENT, GCP_RELEASE_SERVICE_ACCOUNT: G.CANONICAL_WIF_SA,
    GITHUB_WORKFLOW_REF: G.CANONICAL_REPO + '/' + G.CANONICAL_WORKFLOW_PATH + '@' + G.CANONICAL_BRANCH,
    GITHUB_ACTOR: G.ACCREDITED_OWNER.githubLogin, GITHUB_ACTOR_ID: G.ACCREDITED_OWNER.githubActorId,
    GITHUB_TRIGGERING_ACTOR: G.ACCREDITED_OWNER.githubLogin,
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false', INPUT_OPERATION: 'stop-release-t892-01', INPUT_COACH: 't892-coach',
    INPUT_UID: 'FLEET:CONTROL-PLANE', INPUT_CONTROL_PAYLOAD_JSON: PAYLOAD,
    INPUT_APPROVAL_MODEL: 'SINGLE_OWNER_PROTECTED_CHANNEL', VDSEN_OPERATIONAL_MIGRATION_APPROVAL: token, ...overrides,
  };
}

function token(fields = {}) {
  return G.formatOperationalApprovalToken({
    runtimeSha: SHA, deploymentId: DPL, action: ACTION, operationId: 'stop-release-t892-01', scope: 'FLEET:CONTROL-PLANE',
    generation: 0, payloadDigest: G.computeActionPayloadDigest(ACTION, { controlPayloadJson: PAYLOAD }),
    approvedBy: G.ACCREDITED_OWNER.derivedApprovedBy, nonce: 't892nonce01',
    expiresAt: new Date(Date.now() + 30 * 60e3).toISOString(), ...fields,
  });
}

test('T892.U1 release-operational-stop is a protected control-plane action bound to its exact payload', () => {
  assert.ok(G.PROTECTED_ACTIONS.has(ACTION));
  const expected = createHash('sha256').update('{"expectedStopEpoch":1,"releaseReason":"COHORT02_OBSERVATION_PREP"}').digest('hex');
  assert.equal(G.computeActionPayloadDigest(ACTION, { controlPayloadJson: PAYLOAD }), expected);
  const g = G.resolveProtectedWorkflowGovernance(env(token()), ACTION, { expectedDeploymentId: DPL });
  assert.equal(g.approvedBy, G.ACCREDITED_OWNER.derivedApprovedBy);
});

test('T892.U2 governance refuses reused, mismatched or unapproved release requests', () => {
  assert.throws(() => G.resolveProtectedWorkflowGovernance(env(token()), ACTION, { expectedDeploymentId: 'dpl_other' }),
    /OPERATIONAL_APPROVAL_DEPLOYMENT_MISMATCH/);
  assert.throws(() => G.resolveProtectedWorkflowGovernance(
    env(token(), { INPUT_CONTROL_PAYLOAD_JSON: '{"expectedStopEpoch":1,"releaseReason":"OTHER_REASON_X"}' }), ACTION), /OPERATIONAL_APPROVAL_PAYLOAD_MISMATCH/);
  // An approval issued for STOP epoch 1 cannot be replayed once a later STOP moved the epoch to 2.
  assert.throws(() => G.resolveProtectedWorkflowGovernance(
    env(token(), { INPUT_CONTROL_PAYLOAD_JSON: '{"expectedStopEpoch":2,"releaseReason":"COHORT02_OBSERVATION_PREP"}' }), ACTION),
  /OPERATIONAL_APPROVAL_PAYLOAD_MISMATCH/);
  assert.throws(() => G.resolveProtectedWorkflowGovernance(env(token({ action: 'provision-operational-controls' })), ACTION),
    /OPERATIONAL_APPROVAL_ACTION_MISMATCH/);
  assert.throws(() => G.resolveProtectedWorkflowGovernance(env(''), ACTION), /OPERATIONAL_MIGRATION_NOT_APPROVED/);
  assert.throws(() => G.resolveProtectedWorkflowGovernance(env(token(), { GITHUB_ACTOR_ID: '1' }), ACTION),
    /OPERATIONAL_OWNER_IDENTITY_UNVERIFIED/);
  assert.throws(() => G.resolveProtectedWorkflowGovernance(env(token(), { VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }), ACTION),
    /OPERATIONAL_MIGRATION_REQUIRES_OFF/);
});

test('T892.U3 workflow and CLI wiring: guarded step, serialized concurrency, epoch-bound payload, every STOP order supersedes', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/vdsen-numeric-pilot.yml'), 'utf8');
  assert.match(wf, /\n {10}- release-operational-stop\n/);
  assert.match(wf, /inputs\.action == 'release-operational-stop' && inputs\.pilot_uid == 'FLEET:CONTROL-PLANE'/);
  assert.match(wf, /inputs\.action == 'release-operational-stop' \|\| inputs\.action == 'reconcile-cohort-custody'/);
  const ops = fs.readFileSync(path.join(ROOT, 'scripts/pilot/numeric-cohort-ops.cjs'), 'utf8');
  // Exactly two payload shapes: unbound, or bound to one temporary window (T894). Both are covered by the approval digest.
  assert.match(ops, /\['expectedStopEpoch,releaseReason', 'expectedStopEpoch,releaseReason,windowOperationId'\]\.includes\(Object\.keys\(payload\)\.sort\(\)\.join\(','\)\),\s*'STOP_RELEASE_PAYLOAD_INVALID'/);
  assert.match(ops, /windowOperationId: payload\.windowOperationId,/);
  assert.match(ops, /expectedStopEpoch: payload\.expectedStopEpoch,/);
  // Fleet STOP re-engages the logical STOP; a cohort STOP bumps the epoch. Both run on success and on throw.
  assert.match(ops, /const engageStopOrder = \(\) => \{[\s\S]{0,500}\(target === 'ALL' \? ops\.engageOperationalStop : ops\.supersedePendingStopRelease\)\(/);
  assert.match(ops, /catch \(stopErr\) \{\s*await engageStopOrder\(\);\s*throw stopErr;/);
  assert.match(ops, /rep\.operationalStop = await engageStopOrder\(\);/);
  assert.match(ops, /stopEpoch: renewalControlDoc\.stopEpoch === undefined \? 0 : renewalControlDoc\.stopEpoch,/);
  // A single-pilot STOP order supersedes pending release approvals too.
  const pilot = fs.readFileSync(path.join(ROOT, 'scripts/pilot/numeric-pilot-ops.cjs'), 'utf8');
  assert.match(pilot, /catch \(stopErr\) \{\s*await supersede\(\);\s*throw stopErr;/);
  assert.match(pilot, /rep\.operationalStop = await supersede\(\);/);
  const src = fs.readFileSync(path.join(ROOT, 'scripts/pilot/operational-source-migration.cjs'), 'utf8');
  const fn = src.slice(src.indexOf('async function executeProtectedOperationalStopRelease'), src.indexOf('async function engageOperationalStop'));
  assert.equal((fn.match(/tx\.(set|create|update|delete)\(/g) || []).length, 1, 'release writes exactly one document');
  assert.match(fn, /tx\.set\(stopRef,/);
  assert.doesNotMatch(fn, /NUMERIC_APPLY|numericApply|enabled: true, cohort/);
});
