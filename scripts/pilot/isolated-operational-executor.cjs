'use strict';

const assert = require('node:assert/strict');
const progression = require('../../api/_autonomousProgression.js');
const { createOperationalActivationCoordinator } = require('./operational-renewal-v2.cjs');

const ALLOWED_VERBS = Object.freeze([
  'activate-plan',
  'materialize-progression',
  'apply-pending',
  'consume-pending',
]);

const FORBIDDEN_OVERRIDE_KEYS = Object.freeze([
  'operationalAuthority',
  'approvedBy',
  'policy',
  'runtime',
  'approvalModel',
  'approvalEvidence',
  'operationalSource',
  'stop',
  'autoApplyCanary',
]);

// Cloud Firestore IAM conditions only evaluate resource.name at the database
// level (projects/<project>/databases/(default)), never per collection/doc.
const EXECUTOR_IAM_BOUNDARY = Object.freeze({
  databaseScoped: true,
  perDocumentIamRestriction: false,
  crossDatabaseAtomicity: false,
  vercelRuntimeRole: 'roles/datastore.viewer',
  executorRequiresDatabaseWriteOnDefault: true,
});

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SHA_RE = /^[a-f0-9]{40}$/;
const DPL_RE = /^dpl_[A-Za-z0-9]+$/;

function createIsolatedOperationalExecutor({
  db,
  verifyIdToken,
  runtime,
  clock = Date.now,
  enabled = false,
  log,
} = {}) {
  assert.ok(db && typeof db.collection === 'function', 'EXECUTOR_DB_REQUIRED');
  assert.equal(typeof verifyIdToken, 'function', 'EXECUTOR_AUTH_VERIFIER_REQUIRED');

  const validRuntime = Boolean(
    runtime &&
      SHA_RE.test(runtime.sha || '') &&
      DPL_RE.test(runtime.deploymentId || '')
  );

  const numericClock = () => {
    const v = typeof clock === 'function' ? clock() : Date.now();
    return typeof v === 'number' ? v : Date.parse(v);
  };
  const isoClock = () => new Date(numericClock()).toISOString();

  const authorityOpts = validRuntime
    ? { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } }
    : null;

  return async function execute(request = {}) {
    assert.equal(enabled, true, 'EXECUTOR_DISABLED');
    assert.ok(validRuntime, 'EXECUTOR_RUNTIME_INVALID');
    assert.ok(request && typeof request === 'object' && !Array.isArray(request), 'EXECUTOR_REQUEST_INVALID');

    const verb = request.verb;
    assert.ok(ALLOWED_VERBS.includes(verb), 'EXECUTOR_VERB_FORBIDDEN');

    for (const key of FORBIDDEN_OVERRIDE_KEYS) {
      assert.ok(!Object.hasOwn(request, key), 'EXECUTOR_CLIENT_AUTHORITY_OVERRIDE_FORBIDDEN');
    }

    const idToken = request.idToken;
    assert.ok(typeof idToken === 'string' && idToken.length > 0, 'EXECUTOR_UNAUTHENTICATED');
    const identity = await verifyIdToken(idToken);
    const actorUid = identity && typeof identity.uid === 'string' ? identity.uid : '';
    assert.ok(ID_RE.test(actorUid), 'EXECUTOR_UNAUTHENTICATED');

    let result;
    if (verb === 'activate-plan') {
      assert.ok(ID_RE.test(request.coachId || ''), 'EXECUTOR_COACH_INVALID');
      assert.equal(actorUid, request.coachId, 'EXECUTOR_COACH_IDENTITY_MISMATCH');
      let { cohortId, members, previousFenceGeneration, startsAt, expiresAt } = request;
      if (!request.enrollmentOnly && !members) {
        assert.ok(/^cohort-(0[1-9]|10)$/.test(cohortId || ''), 'EXECUTOR_COHORT_INVALID');
        const numRef = db.collection('releaseControl').doc('numericPilot_cohort_' + cohortId);
        const numSnap = typeof numRef.get === 'function'
          ? await numRef.get()
          : await db.runTransaction(tx => tx.get(numRef), { readOnly: true });
        const numeric = numSnap && numSnap.exists ? numSnap.data() : null;
        const ids = numeric && numeric.windows && typeof numeric.windows === 'object' ? Object.keys(numeric.windows) : [];
        assert.ok(numeric && ids.length > 0, 'EXECUTOR_COHORT_NOT_READY');
        members = ids.map(uid => ({ uid }));
        previousFenceGeneration = numeric.fenceGeneration;
        startsAt = numeric.startsAt;
        expiresAt = numeric.expiresAt;
      }
      const coordinator = createOperationalActivationCoordinator({
        db,
        verifyIdToken,
        runtime,
        clock: numericClock,
        enabled: true,
      });
      result = await coordinator({
        idToken,
        coachId: request.coachId,
        cohortId,
        members,
        previousFenceGeneration,
        startsAt,
        expiresAt,
        enrollmentOnly: Boolean(request.enrollmentOnly),
        activation: request.activation,
      });
    } else {
      const clientId = request.clientId;
      const planId = request.planId;
      assert.ok(ID_RE.test(clientId || '') && ID_RE.test(planId || ''), 'EXECUTOR_TARGET_INVALID');

      const clientRef = db.collection('clients').doc(clientId);
      const clientSnap = typeof clientRef.get === 'function'
        ? await clientRef.get()
        : await db.runTransaction(tx => tx.get(clientRef), { readOnly: true });
      const client = clientSnap && clientSnap.exists ? clientSnap.data() : null;
      assert.ok(client && ID_RE.test(client.coachId || ''), 'EXECUTOR_CLIENT_NOT_FOUND');
      assert.ok(actorUid === client.coachId || actorUid === clientId, 'EXECUTOR_TENANT_ISOLATION_DENIED');

      if (verb === 'materialize-progression') {
        result = await progression.materialize(db, clientId, planId, isoClock, {
          enforceActiveEligibility: request.enforceActiveEligibility === true,
          operationalAuthority: authorityOpts,
          causeRef: request.causeRef,
        });
      } else if (verb === 'apply-pending') {
        result = await progression.applyPending(db, clientId, planId, isoClock, {
          operationalAuthority: authorityOpts,
        });
      } else {
        result = await progression.consumePending(db, clientId, planId, isoClock, {
          operationalAuthority: authorityOpts,
        });
      }
    }

    if (typeof log === 'function') {
      log({
        event: 'VDSEN_ISOLATED_EXECUTOR',
        verb,
        // T918: a stable reference instead of the account identifier, enough to follow one actor across lines.
        actorRef: require('node:crypto').createHash('sha256').update(String(actorUid)).digest('hex').slice(0, 16),
        runtimeSha: runtime.sha,
        deploymentId: runtime.deploymentId,
      });
    }
    return { verb, result };
  };
}

module.exports = {
  ALLOWED_VERBS,
  FORBIDDEN_OVERRIDE_KEYS,
  EXECUTOR_IAM_BOUNDARY,
  createIsolatedOperationalExecutor,
};
