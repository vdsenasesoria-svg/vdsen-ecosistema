'use strict';

const assert = require('node:assert/strict');
const progression = require('../../api/_autonomousProgression.js');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const { REQUEST_ID } = require('../../api/_progressionDiagnostics.js');
const { createOperationalActivationCoordinator } = require('./operational-renewal-v2.cjs');
const individualLane = require('../../api/_individualLane.js');
const permitLib = require('../../api/_individualPermit.js');

const ALLOWED_VERBS = Object.freeze([
  'activate-plan',
  'materialize-progression',
  'apply-pending',
  'consume-pending',
  // T1451: owner supervision of an individual permit. Both can only READ or REDUCE authority; issuing a permit is never a verb (protected lane only).
  'individual-permit-status',
  'individual-permit-revoke',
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
  'individualLane',
  'individualPermit',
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

// T926/T931: read back what was just written and judge it on the database's own commit instant. Counts and record
// keys (digests) only. A failed read is reported as such and never changes the answer.
async function confirmationEvidence(db, clientId, planId, created) {
  const keys = Array.isArray(created) ? created : [];
  if (!keys.length) return null;
  try {
    const ref = db.collection('logs').doc(clientId).collection('mesos').doc(planId);
    const snap = typeof ref.get === 'function' ? await ref.get() : await db.runTransaction(tx => tx.get(ref), { readOnly: true });
    const records = (snap && snap.exists ? snap.data() : {}).progressionApplications || {};
    const count = { CONFIRMED: 0, LATE: 0, UNPROVEN: 0, UNBOUND: 0 };
    for (const key of keys) count[shadow.decisionStanding(records[key])] += 1;
    return { confirmed: count.CONFIRMED, late: count.LATE, unproven: count.UNPROVEN + count.UNBOUND, recordRefs: keys.slice(0, 10) };
  } catch (_) {
    return { confirmed: null, late: null, unproven: null, recordRefs: keys.slice(0, 10) };
  }
}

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
    let evidence = null;
    let authority = null;
    let mandate = null;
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
    } else if (verb === 'individual-permit-status' || verb === 'individual-permit-revoke') {
      const clientId = request.clientId;
      assert.ok(ID_RE.test(clientId || ''), 'EXECUTOR_TARGET_INVALID');
      const cRef = db.collection('clients').doc(clientId);
      const cSnap = typeof cRef.get === 'function' ? await cRef.get() : await db.runTransaction(tx => tx.get(cRef), { readOnly: true });
      const cDoc = cSnap && cSnap.exists ? cSnap.data() : null;
      assert.ok(cDoc && ID_RE.test(cDoc.coachId || ''), 'EXECUTOR_CLIENT_NOT_FOUND');
      // Only the verified owner Coach of this client may supervise its permit (never the athlete session, never another Coach).
      assert.equal(actorUid, cDoc.coachId, 'EXECUTOR_TENANT_ISOLATION_DENIED');
      result = verb === 'individual-permit-revoke'
        ? await permitLib.revokePermit({ db, coachId: actorUid, clientId, clock: numericClock })
        : await permitLib.supervisionStatus({ db, coachId: actorUid, clientId, clock: numericClock });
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

      // T1466: a standing mandate (the Coach's own athlete account) may derive the permit this evaluation needs. Any failure derives nothing.
      if (verb === 'materialize-progression') {
        try { mandate = (await require('../../api/_standingMandate.js').deriveFromMandate({ db, clientId, planId, runtime, clock: numericClock })).status; }
        catch (_) { mandate = 'DERIVE_FAILED'; }
        if (mandate === 'NO_MANDATE') mandate = null;
      }

      // T1451: a client holding an OPEN individual lane is evaluated ONLY through that lane (its permit is its whole authority); everyone else goes through the cohort lane exactly as before.
      const useIndividual = await individualLane.hasLane(db, clientId, numericClock());
      const laneOpts = useIndividual ? { individualLane: authorityOpts } : { operationalAuthority: authorityOpts };
      if (verb === 'materialize-progression') {
        result = await progression.materialize(db, clientId, planId, isoClock, {
          enforceActiveEligibility: request.enforceActiveEligibility === true,
          ...laneOpts,
          causeRef: request.causeRef,
          onAuthority: reason => { authority = reason; },
        });
        evidence = await confirmationEvidence(db, clientId, planId, result && result.created);
      } else if (verb === 'apply-pending') {
        result = await progression.applyPending(db, clientId, planId, isoClock, {
          ...laneOpts,
        });
      } else {
        result = await progression.consumePending(db, clientId, planId, isoClock, {
          ...laneOpts,
        });
      }
    }

    if (typeof log === 'function') {
      log({
        event: 'VDSEN_ISOLATED_EXECUTOR',
        verb,
        requestId: REQUEST_ID.test(String(request.causeRef || '')) ? request.causeRef : null,
        // T918: a stable reference instead of the account identifier, enough to follow one actor across lines.
        actorRef: require('node:crypto').createHash('sha256').update(String(actorUid)).digest('hex').slice(0, 16),
        runtimeSha: runtime.sha,
        deploymentId: runtime.deploymentId,
        ...(mandate ? { mandate } : {}),   // one fixed word
      });
    }
    return { verb, result, evidence, authority };
  };
}

module.exports = {
  ALLOWED_VERBS,
  FORBIDDEN_OVERRIDE_KEYS,
  EXECUTOR_IAM_BOUNDARY,
  createIsolatedOperationalExecutor,
};
