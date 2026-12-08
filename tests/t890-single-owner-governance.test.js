'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  APPROVAL_MODELS,
  ACCREDITED_OWNER,
  CANONICAL_REPO,
  CANONICAL_BRANCH,
  CANONICAL_WORKFLOW_PATH,
  CANONICAL_ENVIRONMENT,
  CANONICAL_WIF_SA,
  APPROVAL_RECEIPT_COLLECTION,
  computeActionPayloadDigest,
  formatOperationalApprovalToken,
  parseOperationalApprovalToken,
  resolveProtectedWorkflowGovernance,
  assertApprovalMetadata,
  assertAndConsumeApprovalReceipt,
} = require('../scripts/pilot/operational-governance.cjs');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

const SHA = 'ed43628d1f928771f246c749a267d23b8bab0d95';
const DPL = 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr';
const NOW = Date.parse('2026-12-08T16:00:00.000Z');
const EXP = '2026-12-08T18:00:00.000Z';

function buildValidEnv(overrides = {}) {
  const action = overrides.INPUT_ACTION || 'migrate-cohort-operational';
  const operationId = overrides.INPUT_OPERATION || 't890-v2-cohort-02-01';
  const scope = action === 'provision-operational-controls'
    ? 'FLEET:CONTROL-PLANE'
    : (overrides.INPUT_UID || 'COHORT:cohort-02');
  const migrationId = overrides.INPUT_MIGRATION_ID || 'mig-c02-ed43628-01';
  const generation = action === 'provision-operational-controls'
    ? 0
    : Number(overrides.INPUT_TARGET_GENERATION ?? 6);
  const controlPayloadJson = overrides.INPUT_CONTROL_PAYLOAD_JSON || '';
  const payloadDigest = computeActionPayloadDigest(action, {
    controlPayloadJson,
    cohortScope: scope,
    operationId,
    migrationId,
    generation,
  });
  const model = overrides.INPUT_APPROVAL_MODEL || APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL;
  const approvedBy = model === APPROVAL_MODELS.DUAL_PERSON_REVIEW
    ? (overrides.INPUT_APPROVED_BY || 'second-human-reviewer')
    : ACCREDITED_OWNER.derivedApprovedBy;
  const token = formatOperationalApprovalToken({
    runtimeSha: overrides.tokenSha || SHA,
    deploymentId: overrides.tokenDeployment || DPL,
    action: overrides.tokenAction || action,
    operationId: overrides.tokenOperation || operationId,
    scope: overrides.tokenScope || scope,
    generation: overrides.tokenGeneration ?? generation,
    payloadDigest: overrides.tokenDigest || payloadDigest,
    approvedBy: overrides.tokenApprovedBy || approvedBy,
    nonce: overrides.tokenNonce || 'nonce-c02-ed43628-01',
    expiresAt: overrides.tokenExpiresAt || EXP,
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
    INPUT_OPERATION: operationId,
    INPUT_UID: scope === 'FLEET:CONTROL-PLANE' ? 'FLEET:ALL' : scope,
    INPUT_COACH: ACCREDITED_OWNER.coachId,
    INPUT_MIGRATION_ID: migrationId,
    INPUT_TARGET_GENERATION: String(generation),
    INPUT_CONTROL_PAYLOAD_JSON: controlPayloadJson,
    INPUT_APPROVAL_MODEL: model,
    INPUT_APPROVED_BY: model === APPROVAL_MODELS.DUAL_PERSON_REVIEW ? approvedBy : '',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
    VDSEN_OPERATIONAL_MIGRATION_APPROVAL: token,
    ...overrides,
  };
}

test('SINGLE_OWNER_PROTECTED_CHANNEL resolves authenticated origin and rejects non-owner, free-text, and tampering', () => {
  const gov = resolveProtectedWorkflowGovernance(
    buildValidEnv(),
    'migrate-cohort-operational',
    { now: NOW, expectedDeploymentId: DPL }
  );
  assert.equal(gov.approvalModel, APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL);
  assert.equal(gov.approvedBy, ACCREDITED_OWNER.derivedApprovedBy);
  assert.equal(gov.approvalEvidence.actorLogin, ACCREDITED_OWNER.githubLogin);
  assert.equal(gov.approvalEvidence.actorId, ACCREDITED_OWNER.githubActorId);
  assert.equal(gov.approvalEvidence.environment, CANONICAL_ENVIRONMENT);
  assert.equal(gov.approvalEvidence.wifServiceAccount, CANONICAL_WIF_SA);

  const negativeCases = [
    ['arbitrary approved_by free text', { INPUT_APPROVED_BY: 'fake-approver' }, /OPERATIONAL_APPROVER_FREE_TEXT_FORBIDDEN/],
    ['unauthorized GitHub actor', { GITHUB_ACTOR: 'future-collaborator', GITHUB_TRIGGERING_ACTOR: 'future-collaborator' }, /OPERATIONAL_OWNER_IDENTITY_UNVERIFIED/],
    ['unaccredited GitHub actor ID', { GITHUB_ACTOR_ID: '999999999' }, /OPERATIONAL_OWNER_IDENTITY_UNVERIFIED/],
    ['unauthorized workflow', { GITHUB_WORKFLOW_REF: `${CANONICAL_REPO}/.github/workflows/other.yml@${CANONICAL_BRANCH}` }, /OPERATIONAL_WORKFLOW_UNAUTHORIZED/],
    ['wrong repository', { GITHUB_REPOSITORY: 'other/repo' }, /OPERATIONAL_REPO_UNAUTHORIZED/],
    ['wrong branch', { GITHUB_REF: 'refs/heads/main' }, /OPERATIONAL_BRANCH_UNAUTHORIZED/],
    ['incompatible environment', { GITHUB_ENVIRONMENT: 'Staging' }, /OPERATIONAL_ENVIRONMENT_INCOMPATIBLE/],
    ['wrong WIF SA', { GCP_RELEASE_SERVICE_ACCOUNT: 'other@vdsen-ecosistema.iam.gserviceaccount.com' }, /OPERATIONAL_WIF_IDENTITY_INVALID/],
    ['unauthorized retry actor', { GITHUB_TRIGGERING_ACTOR: 'another-actor' }, /OPERATIONAL_RETRY_ACTOR_MISMATCH/],
    ['job rerun attempt 2', { GITHUB_RUN_ATTEMPT: '2' }, /NO_JOB_RERUNS/],
    ['wrong SHA in token', { tokenSha: 'a'.repeat(40) }, /OPERATIONAL_APPROVAL_SHA_MISMATCH/],
    ['wrong deployment in token', { tokenDeployment: 'dpl_WrongDeployment' }, /OPERATIONAL_APPROVAL_DEPLOYMENT_MISMATCH/],
    ['different action in token', { tokenAction: 'rollback-cohort-operational' }, /OPERATIONAL_APPROVAL_ACTION_MISMATCH/],
    ['different operation in token', { tokenOperation: 'other-op-20261208' }, /OPERATIONAL_APPROVAL_OPERATION_MISMATCH/],
    ['different cohort in token', { tokenScope: 'COHORT:cohort-01' }, /OPERATIONAL_APPROVAL_SCOPE_MISMATCH/],
    ['obsolete generation in token', { tokenGeneration: 5 }, /OPERATIONAL_APPROVAL_GENERATION_MISMATCH/],
    ['modified payload digest', { tokenDigest: 'f'.repeat(64) }, /OPERATIONAL_APPROVAL_PAYLOAD_MISMATCH/],
    ['expired token', { tokenExpiresAt: '2026-12-08T15:59:59.000Z' }, /OPERATIONAL_APPROVAL_EXPIRED/],
    ['excessive TTL (>24h)', { tokenExpiresAt: '2026-12-10T00:00:00.000Z' }, /OPERATIONAL_APPROVAL_TTL_EXCEEDED/],
    ['unknown approval model', { INPUT_APPROVAL_MODEL: 'SELF_APPROVED_MAGIC' }, /OPERATIONAL_APPROVAL_MODEL_UNKNOWN/],
    ['multiline approval token', { VDSEN_OPERATIONAL_MIGRATION_APPROVAL: 'v2|a\nb' }, /OPERATIONAL_APPROVAL_MULTILINE_FORBIDDEN/],
  ];

  for (const [label, overrides, pattern] of negativeCases) {
    assert.throws(
      () => resolveProtectedWorkflowGovernance(buildValidEnv(overrides), 'migrate-cohort-operational', {
        now: NOW,
        expectedDeploymentId: DPL,
      }),
      pattern,
      `Expected failure for: ${label}`
    );
  }
});

test('DUAL_PERSON_REVIEW requires real second GitHub reviewer distinct from actor and coach', () => {
  const validDual = buildValidEnv({
    INPUT_APPROVAL_MODEL: APPROVAL_MODELS.DUAL_PERSON_REVIEW,
    INPUT_APPROVED_BY: 'independent-reviewer',
    GITHUB_REVIEWER_ACTOR: 'independent-reviewer',
    GITHUB_REVIEWER_ACTOR_ID: '777888999',
  });
  const gov = resolveProtectedWorkflowGovernance(validDual, 'migrate-cohort-operational', {
    now: NOW,
    expectedDeploymentId: DPL,
  });
  assert.equal(gov.approvalModel, APPROVAL_MODELS.DUAL_PERSON_REVIEW);
  assert.equal(gov.approvedBy, 'independent-reviewer');

  assert.throws(
    () => resolveProtectedWorkflowGovernance(buildValidEnv({
      INPUT_APPROVAL_MODEL: APPROVAL_MODELS.DUAL_PERSON_REVIEW,
      INPUT_APPROVED_BY: ACCREDITED_OWNER.githubLogin,
      GITHUB_REVIEWER_ACTOR: ACCREDITED_OWNER.githubLogin,
      GITHUB_REVIEWER_ACTOR_ID: ACCREDITED_OWNER.githubActorId,
    }), 'migrate-cohort-operational', { now: NOW, expectedDeploymentId: DPL }),
    /OPERATIONAL_DUAL_REVIEW_EVIDENCE_INVALID/
  );
});

test('anti-replay receipt distinguishes new, idempotent same-op, nonce reuse, revoked, indeterminate, and expired', async () => {
  const gov = resolveProtectedWorkflowGovernance(
    buildValidEnv(),
    'migrate-cohort-operational',
    { now: NOW, expectedDeploymentId: DPL }
  );
  const db = fakeDb({});

  const first = await db.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, db, gov, { now: NOW }));
  assert.equal(first.state, 'CONSUMED_NEW');

  const replaySame = await db.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, db, gov, { now: NOW }));
  assert.equal(replaySame.state, 'ALREADY_CONSUMED_SAME_OPERATION');

  const govOtherAction = resolveProtectedWorkflowGovernance(
    buildValidEnv({
      INPUT_ACTION: 'rollback-cohort-operational',
      INPUT_OPERATION: 'rb-c02-ed43628-01',
      tokenNonce: gov.authorizationNonce,
    }),
    'rollback-cohort-operational',
    { now: NOW, expectedDeploymentId: DPL }
  );
  await assert.rejects(
    db.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, db, govOtherAction, { now: NOW })),
    /OPERATIONAL_APPROVAL_NONCE_REUSED/
  );

  const receiptPath = APPROVAL_RECEIPT_COLLECTION + gov.authorizationNonce;
  const dbRevoked = fakeDb({ [receiptPath]: { status: 'REVOKED' } });
  await assert.rejects(
    dbRevoked.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, dbRevoked, gov, { now: NOW })),
    /OPERATIONAL_APPROVAL_REVOKED/
  );

  const dbIndeterminate = fakeDb({ [receiptPath]: { status: 'INDETERMINATE' } });
  await assert.rejects(
    dbIndeterminate.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, dbIndeterminate, gov, { now: NOW })),
    /OPERATIONAL_APPROVAL_STATE_INDETERMINATE/
  );

  await assert.rejects(
    db.runTransaction(tx => assertAndConsumeApprovalReceipt(tx, db, gov, { now: Date.parse(EXP) + 1000 })),
    /OPERATIONAL_APPROVAL_EXPIRED/
  );
});

test('historical metadata preserves compatibility without mislabeling as DUAL_PERSON_REVIEW and rejects unknown/self-auth', () => {
  const legacy = assertApprovalMetadata({ approvedBy: 'historical-owner-record' }, {
    coachId: ACCREDITED_OWNER.coachId,
    allowLegacy: true,
  });
  assert.equal(legacy.legacyUnclassified, true);
  assert.equal(legacy.approvalModel, null);

  assert.throws(
    () => assertApprovalMetadata({ approvedBy: ACCREDITED_OWNER.coachId }, { coachId: ACCREDITED_OWNER.coachId }),
    /OPERATIONAL_APPROVAL_LEGACY_INVALID/
  );
  assert.throws(
    () => assertApprovalMetadata({ approvalModel: 'FAKE_MODEL', approvedBy: 'someone' }, { coachId: ACCREDITED_OWNER.coachId }),
    /OPERATIONAL_APPROVAL_MODEL_UNKNOWN/
  );
  assert.throws(
    () => parseOperationalApprovalToken('v2|bad'),
    /OPERATIONAL_MIGRATION_NOT_APPROVED/
  );
});
