'use strict';

const assert = require('node:assert/strict');

const EXECUTOR_DEPLOY_SPEC = Object.freeze({
  serviceName: 'vdsen-operational-executor',
  region: 'us-central1',
  runtime: 'nodejs22',
  port: 8080,
  ingress: 'all',
  allowUnauthenticated: false,
  cpu: 1,
  memory: '512Mi',
  minInstances: 0,
  maxInstances: 3,
  concurrency: 4,
  timeoutSeconds: 30,
  maxRequestBodyBytes: 65536,
  billingModel: 'request-based',
  iam: Object.freeze({
    vercelServiceAccount: 'vdsen-vercel-runtime',
    vercelRole: 'roles/datastore.viewer',
    executorServiceAccount: 'vdsen-operational-executor@vdsen-ecosistema.iam.gserviceaccount.com',
    executorCustomRoleId: 'vdsenOperationalExecutorFirestore',
    executorPermissions: Object.freeze([
      'datastore.databases.get',
      'datastore.entities.get',
      'datastore.entities.list',
      'datastore.entities.create',
      'datastore.entities.update',
    ]),
    forbiddenRolesAndPermissions: Object.freeze([
      'datastore.entities.delete',
      'roles/datastore.user',
      'roles/editor',
      'roles/owner',
    ]),
    schedulerServiceAccount: 'vdsen-progression-scheduler@vdsen-ecosistema.iam.gserviceaccount.com',
    schedulerRole: 'roles/run.invoker',
    vercelInvokerAuth: 'WORKLOAD_IDENTITY_FEDERATION_OIDC',
  }),
  residualRisks: Object.freeze({
    perDocumentIamRestriction: false,
    adminSdkRestrictedByFirestoreRules: false,
    endpointWhitelistNeutralizesCompromisedContainer: false,
    envVarStopsCompromisedContainer: false,
    note: 'Cloud Firestore IAM binds at projects/<project>/databases/(default) granularity. External containment must revoke Firestore IAM / disable the executor service account in addition to Firestore STOP.',
  }),
  emergencyContainment: Object.freeze([
    'Disable executor service account and remove custom Firestore role binding via gcloud IAM (cuts database access even for compromised instances, subject to IAM propagation and in-flight OAuth token TTL).',
    'Set Firestore releaseControl/autoCohortRenewalControl to stopped=true, enabled=false (immediate logical STOP for legitimate instances).',
    'Revoke roles/run.invoker and set Cloud Run maxInstances=0 / 0% traffic or delete service; rotate executor service account after incident.',
  ]),
});

const SHA_RE = /^[a-f0-9]{40}$/;
const DPL_RE = /^dpl_[A-Za-z0-9]+$/;

function parseEmailSet(raw) {
  if (!raw || typeof raw !== 'string') return new Set();
  return new Set(
    raw
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );
}

function readRuntimeConfig(env = process.env) {
  const timeoutRaw = Number(env.VDSEN_EXECUTOR_TIMEOUT_MS || 15000);
  const requestTimeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0
    ? Math.min(timeoutRaw, 25000)
    : 15000;
  const maxBodyRaw = Number(env.VDSEN_EXECUTOR_MAX_BODY_BYTES || EXECUTOR_DEPLOY_SPEC.maxRequestBodyBytes);
  const maxBodyBytes = Number.isFinite(maxBodyRaw) && maxBodyRaw > 0
    ? Math.min(maxBodyRaw, EXECUTOR_DEPLOY_SPEC.maxRequestBodyBytes)
    : EXECUTOR_DEPLOY_SPEC.maxRequestBodyBytes;

  const expectedRuntimeSha = env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA || env.VERCEL_GIT_COMMIT_SHA || '';
  const expectedDeploymentId = env.VERCEL_DEPLOYMENT_ID || '';

  return {
    enabled: env.VDSEN_EXECUTOR_ENABLED === 'true',
    numericApplyEnabled: env.NUMERIC_APPLY_ENABLED === 'true',
    checkFirebaseRevoked: env.VDSEN_EXECUTOR_CHECK_FIREBASE_REVOKED === 'true',
    emergencyKill: env.VDSEN_EXECUTOR_EMERGENCY_KILL === 'true',
    port: Number(env.PORT || EXECUTOR_DEPLOY_SPEC.port),
    projectId: env.GCP_PROJECT_ID || env.GCLOUD_PROJECT || 'vdsen-ecosistema',
    expectedRuntimeSha: SHA_RE.test(expectedRuntimeSha) ? expectedRuntimeSha : null,
    expectedDeploymentId: DPL_RE.test(expectedDeploymentId) ? expectedDeploymentId : null,
    expectedServiceAudience: env.VDSEN_EXECUTOR_AUDIENCE || '',
    allowedCallerServiceAccounts: parseEmailSet(env.VDSEN_EXECUTOR_ALLOWED_CALLERS || ''),
    allowedSchedulerServiceAccounts: parseEmailSet(env.VDSEN_EXECUTOR_ALLOWED_SCHEDULERS || ''),
    requestTimeoutMs,
    maxBodyBytes,
  };
}

function assertDeploySpecInvariants(spec = EXECUTOR_DEPLOY_SPEC) {
  assert.equal(spec.allowUnauthenticated, false);
  assert.equal(spec.iam.vercelRole, 'roles/datastore.viewer');
  assert.ok(!spec.iam.executorPermissions.includes('datastore.entities.delete'));
  assert.equal(spec.residualRisks.perDocumentIamRestriction, false);
  assert.equal(spec.residualRisks.endpointWhitelistNeutralizesCompromisedContainer, false);
  return true;
}

module.exports = {
  EXECUTOR_DEPLOY_SPEC,
  readRuntimeConfig,
  assertDeploySpecInvariants,
};
