'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const APPROVAL_MODELS = Object.freeze({
  DUAL_PERSON_REVIEW: 'DUAL_PERSON_REVIEW',
  SINGLE_OWNER_PROTECTED_CHANNEL: 'SINGLE_OWNER_PROTECTED_CHANNEL',
});

const CANONICAL_REPO = 'vdsenasesoria-svg/vdsen-ecosistema';
const CANONICAL_BRANCH = 'refs/heads/codex/client-app-next';
const CANONICAL_WORKFLOW_PATH = '.github/workflows/vdsen-numeric-pilot.yml';
const CANONICAL_ENVIRONMENT = 'Production';
const CANONICAL_WIF_SA = 'vdsen-release-bot@vdsen-ecosistema.iam.gserviceaccount.com';
const APPROVAL_RECEIPT_COLLECTION = 'releaseControl/numericPilot/operationalApprovalReceipts/';
const MAX_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

const ACCREDITED_OWNER = Object.freeze({
  githubLogin: 'vdsenasesoria-svg',
  githubActorId: '258960859',
  coachId: 'z82EDPvsCaabfMN3eGAP3rpxeMt1',
  derivedApprovedBy: 'github-owner_258960859',
});

const PROTECTED_ACTIONS = new Set([
  'provision-operational-controls',
  'release-operational-stop',
  'reconcile-cohort-custody',
  'align-closed-cohort',
  'migrate-cohort-operational',
  'rollback-cohort-operational',
  // T894: reduces (never extends) the authority window of an already migrated, closed operational cohort.
  'shorten-cohort-window-operational',
  // T894: rebinds a marked, closed cohort to the verified runtime and current active plans without changing its dates.
  'realign-cohort-operational',
]);

const SHORTEN_ACTION = 'shorten-cohort-window-operational';
const SHORTEN_DIGEST_SCHEMA = 'vdsen-shorten-window-approval-digest-v1';
const SHORTEN_PAYLOAD_KEYS = 'deploymentId,envelopeExpiresAt,envelopeStartsAt,inventoryDigest,productionRuntimeSha,stopEpoch,windowKind,windowsDigest';
const ISO_SECOND_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

// T892: fleet-wide control-plane actions share scope FLEET:CONTROL-PLANE, generation 0 and a payload digest.
const CONTROL_PLANE_ACTIONS = new Set(['provision-operational-controls', 'release-operational-stop']);

const SHA_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const DPL_RE = /^dpl_[A-Za-z0-9]+$/;
const ID_RE = /^[A-Za-z0-9_-]{3,80}$/;
const OP_RE = /^[A-Za-z0-9_-]{8,80}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const COHORT_SCOPE_RE = /^COHORT:cohort-(0[1-9]|10)$/;
const NUMERIC_RE = /^[1-9][0-9]*$/;

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function resolveScope(action, uidInput) {
  if (CONTROL_PLANE_ACTIONS.has(action)) return 'FLEET:CONTROL-PLANE';
  assert.match(uidInput || '', COHORT_SCOPE_RE, 'OPERATIONAL_MIGRATION_COHORT_REQUIRED');
  return uidInput;
}

function resolveGeneration(action, rawGen) {
  if (CONTROL_PLANE_ACTIONS.has(action)) return 0;
  const n = Number(rawGen);
  assert.ok(Number.isSafeInteger(n) && n > 0, 'OPERATIONAL_GENERATION_REQUIRED');
  return n;
}

// The approval of a window reduction is cryptographically bound to the full effective state it was issued for:
// identity, authorization, expected generation, STOP epoch, workflow code SHA, production runtime and deployment,
// the exact dates, and the membership/plan digests. The payload is a strict, closed set of keys.
function parseShortenPayload(raw) {
  let p;
  try {
    p = JSON.parse(typeof raw === 'string' && raw.trim() ? raw : '{}');
  } catch (_) {
    throw new Error('SHORTEN_PAYLOAD_INVALID');
  }
  assert.ok(p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).sort().join(',') === SHORTEN_PAYLOAD_KEYS,
    'SHORTEN_PAYLOAD_INVALID');
  assert.ok(Number.isSafeInteger(p.stopEpoch) && p.stopEpoch >= 0 && SHA_RE.test(p.productionRuntimeSha) &&
    DPL_RE.test(p.deploymentId) && SHA256_RE.test(p.inventoryDigest) && SHA256_RE.test(p.windowsDigest) &&
    (p.windowKind === 'TEMPORARY' || p.windowKind === 'RESTORE') && ISO_SECOND_UTC.test(p.envelopeStartsAt || '') &&
    ISO_SECOND_UTC.test(p.envelopeExpiresAt || ''),
  'SHORTEN_PAYLOAD_INVALID');
  return p;
}

function assertShortenDates(startsAt, expiresAt) {
  assert.ok(ISO_SECOND_UTC.test(startsAt || '') && ISO_SECOND_UTC.test(expiresAt || '') &&
    Number.isFinite(Date.parse(startsAt)) && Number.isFinite(Date.parse(expiresAt)) &&
    Date.parse(startsAt) < Date.parse(expiresAt), 'SHORTEN_WINDOW_DATES_INVALID');
}

function computeShortenWindowDigest(inputs = {}) {
  const scope = resolveScope(SHORTEN_ACTION, inputs.cohortScope || inputs.pilotUid);
  const generation = resolveGeneration(SHORTEN_ACTION, inputs.generation ?? inputs.targetGeneration);
  const payload = parseShortenPayload(inputs.controlPayloadJson);
  assertShortenDates(inputs.startsAt, inputs.expiresAt);
  assert.ok(ID_RE.test(inputs.coachId || '') && OP_RE.test(inputs.operationId || '') &&
    OP_RE.test(inputs.migrationId || '') && SHA_RE.test(inputs.workflowSha || ''), 'SHORTEN_IDENTITY_INVALID');
  return sha256Hex(canonicalJson({
    schema: SHORTEN_DIGEST_SCHEMA,
    action: SHORTEN_ACTION,
    coachId: inputs.coachId,
    scope,
    operationId: inputs.operationId,
    authorizationId: inputs.migrationId,
    generation,
    stopEpoch: payload.stopEpoch,
    workflowSha: inputs.workflowSha,
    productionRuntimeSha: payload.productionRuntimeSha,
    deploymentId: payload.deploymentId,
    startsAt: inputs.startsAt,
    expiresAt: inputs.expiresAt,
    inventoryDigest: payload.inventoryDigest,
    windowsDigest: payload.windowsDigest,
    windowKind: payload.windowKind,
    envelopeStartsAt: payload.envelopeStartsAt,
    envelopeExpiresAt: payload.envelopeExpiresAt,
  }));
}

function computeActionPayloadDigest(action, inputs = {}) {
  assert.ok(PROTECTED_ACTIONS.has(action), 'OPERATIONAL_ACTION_UNKNOWN');
  if (CONTROL_PLANE_ACTIONS.has(action)) {
    let payload = {};
    if (typeof inputs.controlPayloadJson === 'string' && inputs.controlPayloadJson.trim()) {
      try {
        payload = JSON.parse(inputs.controlPayloadJson);
      } catch (_) {
        throw new Error('OPERATIONAL_CONTROL_PAYLOAD_INVALID');
      }
    }
    return sha256Hex(canonicalJson(payload));
  }
  if (action === SHORTEN_ACTION) return computeShortenWindowDigest(inputs);
  const scope = resolveScope(action, inputs.cohortScope || inputs.pilotUid);
  const generation = resolveGeneration(action, inputs.generation ?? inputs.targetGeneration);
  return sha256Hex(canonicalJson({
    action,
    scope,
    operationId: String(inputs.operationId || ''),
    migrationId: String(inputs.migrationId || ''),
    generation,
  }));
}

function formatOperationalApprovalToken(fields) {
  const f = fields || {};
  assert.match(f.runtimeSha || '', SHA_RE, 'OPERATIONAL_APPROVAL_SHA_INVALID');
  assert.match(f.deploymentId || '', DPL_RE, 'OPERATIONAL_APPROVAL_DEPLOYMENT_INVALID');
  assert.ok(PROTECTED_ACTIONS.has(f.action), 'OPERATIONAL_APPROVAL_ACTION_INVALID');
  assert.match(f.operationId || '', OP_RE, 'OPERATIONAL_APPROVAL_OPERATION_INVALID');
  assert.ok(f.scope === 'FLEET:CONTROL-PLANE' || COHORT_SCOPE_RE.test(f.scope || ''), 'OPERATIONAL_APPROVAL_SCOPE_INVALID');
  assert.ok(Number.isSafeInteger(f.generation) && f.generation >= 0, 'OPERATIONAL_APPROVAL_GENERATION_INVALID');
  assert.match(f.payloadDigest || '', SHA256_RE, 'OPERATIONAL_APPROVAL_DIGEST_INVALID');
  assert.match(f.approvedBy || '', ID_RE, 'OPERATIONAL_APPROVAL_APPROVER_INVALID');
  assert.match(f.nonce || '', NONCE_RE, 'OPERATIONAL_APPROVAL_NONCE_INVALID');
  assert.ok(Number.isFinite(Date.parse(f.expiresAt || '')), 'OPERATIONAL_APPROVAL_EXPIRY_INVALID');
  return [
    'v2', f.runtimeSha, f.deploymentId, f.action, f.operationId, f.scope,
    String(f.generation), f.payloadDigest, f.approvedBy, f.nonce, f.expiresAt,
  ].join('|');
}

function parseOperationalApprovalToken(raw) {
  assert.ok(typeof raw === 'string' && raw.length > 0, 'OPERATIONAL_MIGRATION_NOT_APPROVED');
  assert.ok(!/[\r\n]/.test(raw), 'OPERATIONAL_APPROVAL_MULTILINE_FORBIDDEN');
  const parts = raw.split('|');
  assert.equal(parts.length, 11, 'OPERATIONAL_MIGRATION_NOT_APPROVED');
  assert.equal(parts[0], 'v2', 'OPERATIONAL_MIGRATION_NOT_APPROVED');
  const [
    , runtimeSha, deploymentId, action, operationId, scope,
    genStr, payloadDigest, approvedBy, nonce, expiresAt,
  ] = parts;
  assert.match(runtimeSha, SHA_RE, 'OPERATIONAL_APPROVAL_SHA_INVALID');
  assert.match(deploymentId, DPL_RE, 'OPERATIONAL_APPROVAL_DEPLOYMENT_INVALID');
  assert.ok(PROTECTED_ACTIONS.has(action), 'OPERATIONAL_APPROVAL_ACTION_INVALID');
  assert.match(operationId, OP_RE, 'OPERATIONAL_APPROVAL_OPERATION_INVALID');
  assert.ok(scope === 'FLEET:CONTROL-PLANE' || COHORT_SCOPE_RE.test(scope), 'OPERATIONAL_APPROVAL_SCOPE_INVALID');
  assert.match(genStr, /^(0|[1-9][0-9]*)$/, 'OPERATIONAL_APPROVAL_GENERATION_INVALID');
  const generation = Number(genStr);
  assert.ok(Number.isSafeInteger(generation) && generation >= 0, 'OPERATIONAL_APPROVAL_GENERATION_INVALID');
  assert.match(payloadDigest, SHA256_RE, 'OPERATIONAL_APPROVAL_DIGEST_INVALID');
  assert.match(approvedBy, ID_RE, 'OPERATIONAL_APPROVAL_APPROVER_INVALID');
  assert.match(nonce, NONCE_RE, 'OPERATIONAL_APPROVAL_NONCE_INVALID');
  const expiresMs = Date.parse(expiresAt);
  assert.ok(Number.isFinite(expiresMs), 'OPERATIONAL_APPROVAL_EXPIRY_INVALID');
  return {
    version: 'v2',
    runtimeSha,
    deploymentId,
    action,
    operationId,
    scope,
    generation,
    payloadDigest,
    approvedBy,
    nonce,
    expiresAt,
    expiresMs,
  };
}

function resolveProtectedWorkflowGovernance(env, action, { now = Date.now(), expectedDeploymentId = '' } = {}) {
  env = env || process.env;
  assert.ok(PROTECTED_ACTIONS.has(action), 'OPERATIONAL_ACTION_UNKNOWN');
  assert.equal(env.GITHUB_ACTIONS, 'true', 'OPERATIONAL_WORKFLOW_REQUIRED');
  assert.equal(env.GITHUB_REPOSITORY, CANONICAL_REPO, 'OPERATIONAL_REPO_UNAUTHORIZED');
  assert.equal(env.GITHUB_REF, CANONICAL_BRANCH, 'OPERATIONAL_BRANCH_UNAUTHORIZED');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'OPERATIONAL_MIGRATION_DISPATCH_REQUIRED');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'NO_JOB_RERUNS');
  assert.match(env.GITHUB_SHA || '', SHA_RE, 'OPERATIONAL_MIGRATION_CANONICAL_SHA_REQUIRED');
  assert.equal(env.INPUT_RUNTIME, env.GITHUB_SHA, 'OPERATIONAL_MIGRATION_SHA_MISMATCH');
  assert.match(env.GITHUB_RUN_ID || '', NUMERIC_RE, 'OPERATIONAL_RUN_ID_REQUIRED');
  assert.equal(env.GITHUB_ENVIRONMENT, CANONICAL_ENVIRONMENT, 'OPERATIONAL_ENVIRONMENT_INCOMPATIBLE');
  assert.equal(env.GCP_RELEASE_SERVICE_ACCOUNT, CANONICAL_WIF_SA, 'OPERATIONAL_WIF_IDENTITY_INVALID');
  assert.ok(
    typeof env.GITHUB_WORKFLOW_REF === 'string' &&
      env.GITHUB_WORKFLOW_REF.startsWith(`${CANONICAL_REPO}/${CANONICAL_WORKFLOW_PATH}@${CANONICAL_BRANCH}`),
    'OPERATIONAL_WORKFLOW_UNAUTHORIZED'
  );
  assert.ok(typeof env.GITHUB_ACTOR === 'string' && env.GITHUB_ACTOR.trim().length > 0, 'OPERATIONAL_ACTOR_REQUIRED');
  assert.match(env.GITHUB_ACTOR_ID || '', NUMERIC_RE, 'OPERATIONAL_ACTOR_ID_REQUIRED');
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, env.GITHUB_ACTOR, 'OPERATIONAL_RETRY_ACTOR_MISMATCH');
  assert.ok(
    env.VDSEN_NUMERIC_PILOT_RELEASE_ENABLED === 'false' &&
      env.VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED === 'false' &&
      env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'false',
    'OPERATIONAL_MIGRATION_REQUIRES_OFF'
  );
  assert.match(env.INPUT_OPERATION || '', OP_RE, 'OPERATIONAL_MIGRATION_OPERATION_INVALID');
  assert.match(env.INPUT_COACH || '', ID_RE, 'OPERATIONAL_COACH_INVALID');
  if (['align-closed-cohort', 'realign-cohort-operational', 'migrate-cohort-operational', 'rollback-cohort-operational', SHORTEN_ACTION].includes(action)) {
    assert.match(env.INPUT_MIGRATION_ID || '', OP_RE, 'OPERATIONAL_MIGRATION_ID_REQUIRED');
  }

  const scope = resolveScope(action, env.INPUT_UID);
  const generation = resolveGeneration(action, env.INPUT_TARGET_GENERATION);
  const approvalModel = env.INPUT_APPROVAL_MODEL || APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL;
  assert.ok(Object.values(APPROVAL_MODELS).includes(approvalModel), 'OPERATIONAL_APPROVAL_MODEL_UNKNOWN');

  let approvedBy;
  let reviewerEvidence = null;
  if (approvalModel === APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL) {
    assert.ok(!(env.INPUT_APPROVED_BY || '').trim(), 'OPERATIONAL_APPROVER_FREE_TEXT_FORBIDDEN');
    assert.ok(
      env.GITHUB_ACTOR === ACCREDITED_OWNER.githubLogin &&
        env.GITHUB_ACTOR_ID === ACCREDITED_OWNER.githubActorId,
      'OPERATIONAL_OWNER_IDENTITY_UNVERIFIED'
    );
    approvedBy = 'github-owner_' + env.GITHUB_ACTOR_ID;
  } else {
    const reqApprover = String(env.INPUT_APPROVED_BY || '').trim();
    assert.ok(
      ID_RE.test(reqApprover) &&
        reqApprover !== env.INPUT_COACH &&
        reqApprover !== env.GITHUB_ACTOR &&
        reqApprover !== CANONICAL_WIF_SA &&
        env.GITHUB_REVIEWER_ACTOR === reqApprover &&
        NUMERIC_RE.test(env.GITHUB_REVIEWER_ACTOR_ID || '') &&
        env.GITHUB_REVIEWER_ACTOR_ID !== env.GITHUB_ACTOR_ID,
      'OPERATIONAL_DUAL_REVIEW_EVIDENCE_INVALID'
    );
    approvedBy = reqApprover;
    reviewerEvidence = {
      reviewerActor: env.GITHUB_REVIEWER_ACTOR,
      reviewerActorId: env.GITHUB_REVIEWER_ACTOR_ID,
    };
  }
  assert.ok(
    approvedBy !== env.INPUT_COACH && approvedBy !== CANONICAL_WIF_SA,
    'OPERATIONAL_SELF_AUTHORIZATION_FORBIDDEN'
  );

  const token = parseOperationalApprovalToken(env.VDSEN_OPERATIONAL_MIGRATION_APPROVAL);
  const payloadDigest = computeActionPayloadDigest(action, {
    controlPayloadJson: env.INPUT_CONTROL_PAYLOAD_JSON,
    cohortScope: scope,
    operationId: env.INPUT_OPERATION,
    migrationId: env.INPUT_MIGRATION_ID,
    generation,
    coachId: env.INPUT_COACH,
    startsAt: env.INPUT_STARTS,
    expiresAt: env.INPUT_EXPIRES,
    workflowSha: env.GITHUB_SHA,
  });
  const shortenBinding = action === SHORTEN_ACTION ? (() => {
    const p = parseShortenPayload(env.INPUT_CONTROL_PAYLOAD_JSON);
    return { startsAt: env.INPUT_STARTS, expiresAt: env.INPUT_EXPIRES, stopEpoch: p.stopEpoch,
      productionRuntimeSha: p.productionRuntimeSha, productionDeploymentId: p.deploymentId,
      inventoryDigest: p.inventoryDigest, windowsDigest: p.windowsDigest,
      windowKind: p.windowKind, envelopeStartsAt: p.envelopeStartsAt, envelopeExpiresAt: p.envelopeExpiresAt };
  })() : null;

  assert.equal(token.runtimeSha, env.GITHUB_SHA, 'OPERATIONAL_APPROVAL_SHA_MISMATCH');
  assert.equal(token.action, action, 'OPERATIONAL_APPROVAL_ACTION_MISMATCH');
  assert.equal(token.operationId, env.INPUT_OPERATION, 'OPERATIONAL_APPROVAL_OPERATION_MISMATCH');
  assert.equal(token.scope, scope, 'OPERATIONAL_APPROVAL_SCOPE_MISMATCH');
  assert.equal(token.generation, generation, 'OPERATIONAL_APPROVAL_GENERATION_MISMATCH');
  assert.equal(token.payloadDigest, payloadDigest, 'OPERATIONAL_APPROVAL_PAYLOAD_MISMATCH');
  assert.equal(token.approvedBy, approvedBy, 'OPERATIONAL_APPROVAL_APPROVER_MISMATCH');
  if (expectedDeploymentId) {
    assert.equal(token.deploymentId, expectedDeploymentId, 'OPERATIONAL_APPROVAL_DEPLOYMENT_MISMATCH');
  }
  if (shortenBinding) {
    assert.equal(token.deploymentId, shortenBinding.productionDeploymentId, 'OPERATIONAL_APPROVAL_DEPLOYMENT_MISMATCH');
  }
  assert.ok(Number.isFinite(now) && now < token.expiresMs, 'OPERATIONAL_APPROVAL_EXPIRED');
  assert.ok(token.expiresMs - now <= MAX_APPROVAL_TTL_MS, 'OPERATIONAL_APPROVAL_TTL_EXCEEDED');

  const actorIdentity = {
    provider: 'github_actions',
    actorLogin: env.GITHUB_ACTOR,
    actorId: env.GITHUB_ACTOR_ID,
    triggeringActor: env.GITHUB_TRIGGERING_ACTOR,
    wifServiceAccount: env.GCP_RELEASE_SERVICE_ACCOUNT,
  };
  const approvalEvidence = {
    schema: 'vdsen-approval-evidence-v1',
    approvalModel,
    repository: env.GITHUB_REPOSITORY,
    branch: env.GITHUB_REF,
    workflowPath: CANONICAL_WORKFLOW_PATH,
    workflowRef: env.GITHUB_WORKFLOW_REF,
    environment: env.GITHUB_ENVIRONMENT,
    wifServiceAccount: env.GCP_RELEASE_SERVICE_ACCOUNT,
    actorLogin: env.GITHUB_ACTOR,
    actorId: env.GITHUB_ACTOR_ID,
    triggeringActor: env.GITHUB_TRIGGERING_ACTOR,
    runId: env.GITHUB_RUN_ID,
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    authorizationNonce: token.nonce,
    authorizationExpiresAt: token.expiresAt,
    payloadDigest,
    deploymentId: token.deploymentId,
    ...(reviewerEvidence ? { reviewer: reviewerEvidence } : {}),
  };
  const operationScope = {
    action,
    scope,
    operationId: env.INPUT_OPERATION,
    ...(env.INPUT_MIGRATION_ID ? { migrationId: env.INPUT_MIGRATION_ID } : {}),
    ...(shortenBinding ? { shortenWindow: shortenBinding } : {}),
    generation,
    runtimeSha: env.GITHUB_SHA,
    deploymentId: token.deploymentId,
    coachId: env.INPUT_COACH,
  };

  return {
    authorized: true,
    action,
    approvalModel,
    approvedBy,
    actorIdentity,
    approvalEvidence,
    operationScope,
    authorizationRevision: 1,
    authorizationNonce: token.nonce,
    authorizationExpiresAt: token.expiresAt,
    payloadDigest,
    expectedDeploymentId: token.deploymentId,
  };
}

function assertApprovalMetadata(doc, { coachId, allowLegacy = true } = {}) {
  assert.ok(doc && typeof doc === 'object', 'OPERATIONAL_APPROVAL_METADATA_MISSING');
  const model = doc.approvalModel;
  if (model === undefined) {
    assert.equal(allowLegacy, true, 'OPERATIONAL_APPROVAL_MODEL_REQUIRED');
    assert.ok(
      typeof doc.approvedBy === 'string' &&
        ID_RE.test(doc.approvedBy) &&
        doc.approvedBy !== coachId &&
        doc.approvedBy !== CANONICAL_WIF_SA,
      'OPERATIONAL_APPROVAL_LEGACY_INVALID'
    );
    return { legacyUnclassified: true, approvalModel: null, approvedBy: doc.approvedBy };
  }
  assert.ok(Object.values(APPROVAL_MODELS).includes(model), 'OPERATIONAL_APPROVAL_MODEL_UNKNOWN');
  const ev = doc.approvalEvidence;
  assert.ok(
    ev &&
      ev.schema === 'vdsen-approval-evidence-v1' &&
      ev.approvalModel === model &&
      ev.repository === CANONICAL_REPO &&
      ev.branch === CANONICAL_BRANCH &&
      ev.workflowPath === CANONICAL_WORKFLOW_PATH &&
      ev.environment === CANONICAL_ENVIRONMENT &&
      ev.wifServiceAccount === CANONICAL_WIF_SA &&
      NUMERIC_RE.test(String(ev.runId || '')) &&
      ev.runAttempt === 1 &&
      NONCE_RE.test(ev.authorizationNonce || ''),
    'OPERATIONAL_APPROVAL_EVIDENCE_INCOMPLETE'
  );
  if (model === APPROVAL_MODELS.SINGLE_OWNER_PROTECTED_CHANNEL) {
    assert.ok(
      ev.actorLogin === ACCREDITED_OWNER.githubLogin &&
        ev.actorId === ACCREDITED_OWNER.githubActorId &&
        ev.triggeringActor === ev.actorLogin &&
        doc.approvedBy === 'github-owner_' + ev.actorId &&
        doc.approvedBy !== coachId &&
        doc.approvedBy !== CANONICAL_WIF_SA,
      'OPERATIONAL_SINGLE_OWNER_EVIDENCE_INVALID'
    );
  } else {
    assert.ok(
      ev.reviewer &&
        ID_RE.test(doc.approvedBy || '') &&
        doc.approvedBy !== coachId &&
        doc.approvedBy !== ev.actorLogin &&
        doc.approvedBy !== CANONICAL_WIF_SA &&
        ev.reviewer.reviewerActor === doc.approvedBy &&
        NUMERIC_RE.test(String(ev.reviewer.reviewerActorId || '')) &&
        ev.reviewer.reviewerActorId !== ev.actorId,
      'OPERATIONAL_DUAL_REVIEW_EVIDENCE_INVALID'
    );
  }
  return { legacyUnclassified: false, approvalModel: model, approvedBy: doc.approvedBy };
}

async function assertAndConsumeApprovalReceipt(tx, db, governance, { now = Date.now() } = {}) {
  assert.ok(governance && NONCE_RE.test(governance.authorizationNonce || ''), 'OPERATIONAL_APPROVAL_NONCE_INVALID');
  const expMs = Date.parse(governance.authorizationExpiresAt || '');
  assert.ok(Number.isFinite(now) && Number.isFinite(expMs) && now < expMs, 'OPERATIONAL_APPROVAL_EXPIRED');

  const receiptRef = db.doc(APPROVAL_RECEIPT_COLLECTION + governance.authorizationNonce);
  const snap = await tx.get(receiptRef);
  const existing = snap?.exists === true ? snap.data() : null;

  if (existing) {
    if (existing.status === 'REVOKED') throw new Error('OPERATIONAL_APPROVAL_REVOKED');
    if (existing.status === 'IN_PROGRESS' || existing.status === 'INDETERMINATE') {
      throw new Error('OPERATIONAL_APPROVAL_STATE_INDETERMINATE');
    }
    if (existing.status === 'CONSUMED') {
      const sameOp =
        existing.approvalModel === governance.approvalModel &&
        existing.approvedBy === governance.approvedBy &&
        existing.payloadDigest === governance.payloadDigest &&
        existing.deploymentId === governance.expectedDeploymentId &&
        existing.runtimeSha === governance.operationScope.runtimeSha &&
        isDeepStrictEqual(existing.operationScope, governance.operationScope);
      assert.ok(sameOp, 'OPERATIONAL_APPROVAL_NONCE_REUSED');
      return { state: 'ALREADY_CONSUMED_SAME_OPERATION', receipt: existing };
    }
    throw new Error('OPERATIONAL_APPROVAL_RECEIPT_INVALID');
  }

  const receipt = {
    schema: 'vdsen-operational-approval-receipt-v1',
    status: 'CONSUMED',
    approvalModel: governance.approvalModel,
    approvalEvidence: governance.approvalEvidence,
    approvedBy: governance.approvedBy,
    actorIdentity: governance.actorIdentity,
    operationScope: governance.operationScope,
    authorizationRevision: governance.authorizationRevision || 1,
    authorizationNonce: governance.authorizationNonce,
    payloadDigest: governance.payloadDigest,
    deploymentId: governance.expectedDeploymentId,
    runtimeSha: governance.operationScope.runtimeSha,
    consumedAt: new Date(now).toISOString(),
  };
  tx.create(receiptRef, receipt);
  return { state: 'CONSUMED_NEW', receipt };
}

module.exports = {
  APPROVAL_MODELS,
  CANONICAL_REPO,
  CANONICAL_BRANCH,
  CANONICAL_WORKFLOW_PATH,
  CANONICAL_ENVIRONMENT,
  CANONICAL_WIF_SA,
  ACCREDITED_OWNER,
  APPROVAL_RECEIPT_COLLECTION,
  MAX_APPROVAL_TTL_MS,
  PROTECTED_ACTIONS,
  computeActionPayloadDigest,
  computeShortenWindowDigest,
  parseShortenPayload,
  assertShortenDates,
  SHORTEN_ACTION,
  SHORTEN_DIGEST_SCHEMA,
  formatOperationalApprovalToken,
  parseOperationalApprovalToken,
  resolveProtectedWorkflowGovernance,
  assertApprovalMetadata,
  assertAndConsumeApprovalReceipt,
};
