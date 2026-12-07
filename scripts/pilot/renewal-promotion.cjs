'use strict';

const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const A = require('../release/app-live.cjs');
const { DIRECT_V2, claimedRenewalAttemptPath, assertClaimedRenewalDispatch,
  protectedRenewalRun, verifyCompletedRenewalRun } = require('./renewal-dispatch.cjs');

const SCHEMA = 'vdsen-renewal-promotion-v2';
const LOCK = 'releaseControl/numericPilotGlobalLock';
const OPS = 'releaseControl/numericPilot/operations/';
const DEPLOYMENT = /^dpl_[A-Za-z0-9_]+$/;
const SHA = /^[a-f0-9]{40}$/;
const data = snap => snap?.exists ? snap.data() : null;
const pendingPromotion = state => ['PROMOTING', 'PROMOTED', 'ROLLBACK_REQUIRED'].includes(state);
const generationOf = op => op.bindingVersion === 2 ? op.fenceGeneration : op.lockVersion;

function createPromotionRecord(op, claim, candidate, previousFences, now) {
  assert.ok(DEPLOYMENT.test(candidate.deploymentId || '') && DEPLOYMENT.test(candidate.previousDeploymentId || '') &&
    candidate.deploymentId !== candidate.previousDeploymentId && SHA.test(candidate.previousRuntimeSha || ''),
  'RENEWAL_ROLLBACK_PROVENANCE_REQUIRED');
  return { schema: SCHEMA, state: 'PROMOTING', operationId: op.operationId, coachUid: op.coachUid,
    cohortId: op.cohortId, generation: generationOf(op), attemptId: claim.attemptId,
    worker: { actor: claim.actor, runId: claim.runId }, startedAt: new Date(now).toISOString(),
    candidateDeploymentId: candidate.deploymentId, previousDeploymentId: candidate.previousDeploymentId,
    previousRuntimeSha: candidate.previousRuntimeSha, previousFences, forward: null, rollback: null };
}

function assertOwnedPromotion(op, lock, promotion) {
  assert.ok(promotion?.schema === SCHEMA && isDeepStrictEqual(op?.promotion, promotion) &&
    Object.hasOwn(promotion, 'forward') && Object.hasOwn(promotion, 'rollback') &&
    op.operationId === promotion.operationId && op.coachUid === promotion.coachUid && op.cohortId === promotion.cohortId &&
    generationOf(op) === promotion.generation && op.dispatchAttemptId === promotion.attemptId &&
    lock?.activeOperationId === promotion.operationId && lock.version === promotion.generation &&
    lock.dispatchAttemptId === promotion.attemptId && ['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status) &&
    pendingPromotion(promotion.state), 'RENEWAL_PROMOTION_NOT_OWNED');
}

async function readOwnedClaim(db, tx, op, lock, execution, now, allowExpired = false) {
  const attempt = data(await tx.get(db.doc(claimedRenewalAttemptPath(op?.operationId, execution?.attemptId))));
  assertClaimedRenewalDispatch(op, lock, attempt, execution, now, { allowExpired });
}

function releasedLock(lock, operationId, state, updatedAt) {
  return { ...lock, status: 'IDLE', activeOperationId: null, leaseExpiresAt: null,
    dispatchAttemptId: null, dispatchPending: false, version: lock.version + 1, updatedAt,
    lastCompletedOperationId: operationId, lastFinalState: state };
}

// An identity received from the original POST must also identify the terminal
// record. The latest job for a project can belong to a different request.
const validJobId = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(id);

function providerEvidence(job, request) {
  if (!validJobId(request.jobId) || !job || job.jobId !== request.jobId ||
      job.type !== request.type || job.fromDeploymentId !== request.fromDeploymentId ||
      job.toDeploymentId !== request.toDeploymentId || !Number.isSafeInteger(job.requestedAt) ||
      job.requestedAt < request.authorizedAt) return null;
  const status = job.jobStatus;
  if (!['succeeded', 'failed', 'skipped'].includes(status)) return null;
  return { source: 'CORRELATED_ALIAS_JOB', jobId: job.jobId, status, requestedAt: job.requestedAt,
    type: job.type, fromDeploymentId: job.fromDeploymentId, toDeploymentId: job.toDeploymentId };
}

function createVercelRenewalProvider(state, token, fetcher = globalThis.fetch) {
  const project = encodeURIComponent(state.production_project);
  const fetchVercel = (route, method = 'GET') => fetcher(A.vercelUrl(state, route), {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    ...(method === 'POST' ? { body: '{}' } : {}), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000),
  });
  return {
    async readJob() {
      const response = await fetchVercel('/v9/projects/' + project + '?rollbackInfo=true');
      assert.ok(response.ok, 'VERCEL_ALIAS_JOB_READ_FAILED');
      const payload = await response.json();
      assert.ok(payload.id === state.production_project && payload.accountId === state.vercel_team && !payload.rollingRelease?.activeStage,
        'VERCEL_ALIAS_JOB_PROJECT_UNVERIFIED');
      return payload.lastAliasRequest || null;
    },
    async post(type, id) {
      const version = type === 'promote' ? '/v10' : '/v1';
      const response = await fetchVercel(version + '/projects/' + project + '/' + type + '/' + encodeURIComponent(id), 'POST');
      // Documented successful responses are empty. No request header or
      // project-wide status record is a documented job receipt.
      return { httpStatus: response.status };
    },
    async currentAlias() {
      const host = new URL(state.production_origin).hostname;
      const response = await fetchVercel('/v4/aliases/' + encodeURIComponent(host));
      assert.ok(response.ok, 'VERCEL_ALIAS_READ_FAILED');
      const alias = await response.json();
      const id = alias.deployment?.id || alias.deployment?.uid;
      assert.ok(alias.alias === host && alias.projectId === state.production_project && DEPLOYMENT.test(id || '') &&
        (!alias.deploymentId || alias.deploymentId === id), 'VERCEL_ALIAS_IDENTITY_UNVERIFIED');
      return id;
    },
    async rollbackIdentity(id) {
      assert.match(id || '', DEPLOYMENT, 'RENEWAL_ROLLBACK_PROVENANCE_REQUIRED');
      const response = await fetchVercel('/v13/deployments/' + encodeURIComponent(id));
      assert.ok(response.ok, 'RENEWAL_ROLLBACK_PROVENANCE_REQUIRED');
      const deployment = await response.json();
      const sha = deployment.meta?.githubCommitSha;
      assert.ok((deployment.id || deployment.uid) === id && deployment.projectId === state.production_project &&
        (deployment.teamId || deployment.ownerId) === state.vercel_team && deployment.target === 'production' &&
        deployment.readyState === 'READY' && SHA.test(sha || ''), 'RENEWAL_ROLLBACK_PROVENANCE_REQUIRED');
      return sha;
    },
  };
}

function promotionJournal({ db, operationId, dispatchClaim, recoveryRun, provider, clock = Date.now }) {
  const opRef = db.doc(OPS + operationId), lockRef = db.doc(LOCK);
  const withOwner = fn => db.runTransaction(async tx => {
    const [op, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
    const promotion = op?.promotion;
    assertOwnedPromotion(op, lock, promotion);
    if (recoveryRun) assert.deepEqual(promotion.rollbackWorker, recoveryRun, 'RENEWAL_ROLLBACK_WORKER_NOT_OWNED');
    else assert.ok(!promotion.rollbackWorker, 'RENEWAL_ROLLBACK_WORKER_NOT_OWNED');
    const original = { attemptId: promotion.attemptId, ...promotion.worker };
    if (!recoveryRun) assert.deepEqual(dispatchClaim, original, 'DISPATCH_CLAIM_REQUIRED');
    await readOwnedClaim(db, tx, op, lock, original, clock(), true);
    return fn({ tx, op, lock, promotion });
  });
  function patch(tx, op, next) {
    tx.set(opRef, { ...op, promotion: next, updatedAt: new Date(clock()).toISOString() });
  }
  async function resolve(field) {
    const request = await withOwner(({ promotion }) => promotion[field]);
    if (!request) return null;
    if (request.evidence) {
      const saved = request.evidence;
      const valid = saved.source === 'VERCEL_AUTH_REJECTION'
        ? saved.status === 'failed' && [401, 403].includes(saved.httpStatus)
        : isDeepStrictEqual(saved, providerEvidence({ ...saved, jobStatus: saved.status }, request));
      // Records from the previous tuple-based matcher do not prove termination.
      return valid ? saved : null;
    }
    if (!validJobId(request.jobId) || typeof provider.readJobById !== 'function') return null;
    const evidence = providerEvidence(await provider.readJobById(request.jobId), request);
    if (!evidence) return null;
    return withOwner(({ tx, op, promotion }) => {
      assert.deepEqual(promotion[field], request, 'RENEWAL_ALIAS_REQUEST_CHANGED');
      patch(tx, op, { ...promotion, [field]: { ...request, evidence } });
      return evidence;
    });
  }
  async function submit(field, fromDeploymentId, toDeploymentId, verifyForward) {
    const type = field === 'forward' ? 'promote' : 'rollback';
    const previous = await provider.readJob();
    assert.ok(!previous || (Number.isSafeInteger(previous.requestedAt) &&
      ['succeeded', 'failed', 'skipped'].includes(previous.jobStatus)), 'VERCEL_ALIAS_JOB_PENDING');
    // Vercel REST currently has no documented lookup tied to this POST. A
    // known unobservable mutation is blocked before granting send authority.
    assert.equal(typeof provider.readJobById, 'function', 'RENEWAL_PROVIDER_CORRELATION_UNAVAILABLE');
    assert.equal(await provider.currentAlias(), fromDeploymentId, 'RENEWAL_ALIAS_CHANGED');
    if (verifyForward) await verifyForward();
    const request = await withOwner(async ({ tx, op, lock, promotion }) => {
      assert.ok(!promotion[field], 'RENEWAL_ALIAS_REQUEST_ALREADY_AUTHORIZED');
      if (field === 'forward') {
        const stop = data(await tx.get(db.doc('releaseControl/autoCohortRenewalControl')));
        assert.ok(!stop || (stop.stopped !== true && stop.enabled !== false), 'RENEWAL_STOP_ACTIVE');
        assert.ok(!recoveryRun && promotion.state === 'PROMOTING' && Date.parse(lock.leaseExpiresAt) > clock(),
          'DISPATCH_CLAIM_LEASE_EXPIRED');
      } else assert.ok(promotion.forward?.evidence, 'RENEWAL_FORWARD_JOB_INDETERMINATE');
      const next = { type, fromDeploymentId, toDeploymentId, authorizedAt: clock(),
        jobId: null, evidence: null };
      patch(tx, op, { ...promotion, [field]: next });
      return next;
    });
    const receipt = await provider.post(type, toDeploymentId);
    // Auth rejection is an affirmative refusal of this one POST. Other HTTP
    // results require a receipt and a matching terminal job.
    const rejection = [401, 403].includes(receipt?.httpStatus);
    const jobId = validJobId(receipt?.jobId) ? receipt.jobId : null;
    if (!rejection && !jobId) return null;
    const evidence = rejection
      ? { source: 'VERCEL_AUTH_REJECTION', status: 'failed', httpStatus: receipt.httpStatus } : null;
    await withOwner(({ tx, op, promotion }) => {
      assert.deepEqual(promotion[field], request, 'RENEWAL_ALIAS_REQUEST_CHANGED');
      patch(tx, op, { ...promotion, [field]: { ...request, jobId, evidence } });
    });
    return evidence || resolve(field);
  }
  return { withOwner, resolve, submit };
}

async function restorePromotionFences(db, tx, op, promotion) {
  const { cohortId, coachUid, operationId, previousFences } = promotion;
  const paths = ['releaseControl/numericPilot_cohort_' + cohortId,
    'releaseControl/autonomousProgression_cohort_' + cohortId, 'coaches/' + coachUid];
  const refs = paths.map(path => db.doc(path));
  const [num, rel, coach] = (await Promise.all(refs.map(ref => tx.get(ref)))).map(data);
  const auto = coach?.autoApplyCanary, scope = auto?.cohorts?.[cohortId];
  const owns = fence => fence?.operationId === operationId && fence.cohortId === cohortId &&
    (op.bindingVersion === 2 ? fence.bindingVersion === 2 && fence.fenceGeneration === promotion.generation : fence.bindingVersion === undefined);
  const effective = [num, rel, scope];
  if (!effective.some(owns) && op.renewalStatus !== 'REARMED_UNVERIFIED') return true;
  assert.ok(effective.every(owns) && previousFences?.num && previousFences?.rel, 'RENEWAL_ROLLBACK_FENCES_NOT_OWNED');
  const stripStop = ({ stoppedAt, stopReason, enabled, ...value }) => value;
  if (promotion.rearmDocuments) {
    assert.ok(effective.every((value, i) => isDeepStrictEqual(stripStop(value), stripStop(promotion.rearmDocuments[i]))),
      'RENEWAL_ROLLBACK_FENCES_CHANGED');
  }
  const restore = (current, previous) => {
    const stopped = current.stoppedAt && current.stoppedAt !== previous.stoppedAt;
    return { ...previous, enabled: op.bindingVersion !== 2 && !stopped && current.enabled === true && previous.enabled === true,
      ...(stopped ? { stoppedAt: current.stoppedAt } : {}), ...(stopped && current.stopReason ? { stopReason: current.stopReason } : {}) };
  };
  const cohorts = { ...auto.cohorts, [cohortId]: restore(scope, previousFences.scope || {}) };
  const enabled = auto.enabled === true && (previousFences.coachEnabled || Object.values(cohorts).some(f => f?.enabled === true));
  tx.set(refs[0], restore(num, previousFences.num));
  tx.set(refs[1], restore(rel, previousFences.rel));
  tx.set(refs[2], { autoApplyCanary: { ...auto, enabled, cohorts } }, { merge: true });
  return true;
}

async function compensateRenewalPromotion(opts) {
  const { db, operationId, provider, clock = Date.now, errorCode } = opts;
  const journal = promotionJournal(opts);
  const opRef = db.doc(OPS + operationId), lockRef = db.doc(LOCK);
  let aliasRestored = false, rollbackSkippedNewerPromotion = false;
  try {
    const promotion = await journal.withOwner(({ promotion }) => promotion);
    assert.equal(await provider.rollbackIdentity(promotion.previousDeploymentId), promotion.previousRuntimeSha,
      'RENEWAL_ROLLBACK_PROVENANCE_CHANGED');
    const forward = await journal.resolve('forward');
    assert.ok(!promotion.forward || forward, 'RENEWAL_FORWARD_JOB_INDETERMINATE');
    const alias = await provider.currentAlias();
    rollbackSkippedNewerPromotion = ![promotion.candidateDeploymentId, promotion.previousDeploymentId].includes(alias);
    assert.ok(!rollbackSkippedNewerPromotion, 'RENEWAL_ROLLBACK_FOREIGN_ALIAS');
    if (promotion.rollback || alias === promotion.candidateDeploymentId) {
      const rollback = promotion.rollback ? await journal.resolve('rollback') :
        await journal.submit('rollback', promotion.candidateDeploymentId, promotion.previousDeploymentId);
      assert.equal(rollback?.status, 'succeeded', 'RENEWAL_ROLLBACK_JOB_UNVERIFIED');
    } else assert.ok(forward?.status !== 'succeeded', 'RENEWAL_RESTORATION_UNATTESTED');
    assert.equal(await provider.currentAlias(), promotion.previousDeploymentId, 'RENEWAL_ROLLBACK_ALIAS_UNVERIFIED');
    aliasRestored = true;
    return await journal.withOwner(async ({ tx, op, lock, promotion: current }) => {
      const fencesRestored = await restorePromotionFences(db, tx, op, current);
      const updatedAt = new Date(clock()).toISOString(), status = 'ROLLED_BACK_VERIFIED';
      tx.set(opRef, { ...op, status, ...(op.bindingVersion === 2 ? { renewalStatus: status, scope: { ...op.scope, enabled: false } } : {}),
        promotion: { ...current, state: status }, errorCode, updatedAt, aliasRestored, fencesRestored });
      tx.set(lockRef, releasedLock(lock, operationId, status, updatedAt));
      return { status, operationId, cohortId: op.cohortId, aliasRestored, fencesRestored };
    });
  } catch (err) {
    const committed = await db.runTransaction(async tx => data(await tx.get(opRef)));
    if (committed?.status === 'ROLLED_BACK_VERIFIED' && committed.promotion?.schema === SCHEMA) {
      return { status: committed.status, operationId, cohortId: committed.cohortId, aliasRestored: true, fencesRestored: true };
    }
    return journal.withOwner(({ tx, op, lock, promotion }) => {
      const status = 'ROLLBACK_REQUIRED', updatedAt = new Date(clock()).toISOString();
      const reason = /^RENEWAL_[A-Z_]+$/.test(err.message) ? err.message : 'RENEWAL_ROLLBACK_EVIDENCE_UNAVAILABLE';
      tx.set(opRef, { ...op, status, promotion: { ...promotion, state: status }, errorCode, updatedAt,
        aliasRestored, fencesRestored: false, rollbackSkippedNewerPromotion, rollbackError: reason });
      tx.set(lockRef, { ...lock, status, updatedAt });
      return { status, operationId, cohortId: op.cohortId, reason, aliasRestored, fencesRestored: false, rollbackSkippedNewerPromotion };
    });
  }
}

async function reconcileRenewalPromotion(opts) {
  const { db, env, operationId, coachId, cohortId, attemptId, readGitHub, clock = Date.now } = opts;
  const recoveryRun = protectedRenewalRun(env, 'reconcile-renewal-dispatch');
  require('./numeric-pilot-ops.cjs').invocation(env, 'reconcile-renewal-dispatch');
  assert.ok(env.INPUT_OPERATION === operationId && env.INPUT_RENEWAL_DISPATCH_ID === attemptId &&
    env.INPUT_COACH === coachId && env.INPUT_UID === 'COHORT:' + cohortId, 'RENEWAL_RECOVERY_SCOPE_MISMATCH');
  const opRef = db.doc(OPS + operationId), lockRef = db.doc(LOCK);
  const op = await db.runTransaction(async tx => data(await tx.get(opRef)));
  const promotion = op?.promotion;
  assert.ok(promotion?.schema === SCHEMA && op.operationId === operationId && op.coachUid === coachId && op.cohortId === cohortId &&
    op.dispatchAttemptId === attemptId,
  'RENEWAL_PROMOTION_NOT_OWNED');
  const done = { status: 'ROLLED_BACK_VERIFIED', operationId, cohortId };
  if (op.status === done.status && promotion.state === done.status) return done;
  assert.ok(pendingPromotion(promotion.state), 'RENEWAL_PROMOTION_NOT_PENDING');
  const original = promotion.worker, prior = promotion.rollbackWorker || original;
  assert.ok(recoveryRun.runId !== prior.runId && recoveryRun.runId !== original.runId, 'RENEWAL_ROLLBACK_FRESH_RUN_REQUIRED');
  await verifyCompletedRenewalRun(prior, readGitHub,
    !promotion.rollbackWorker && op.dispatchSource !== DIRECT_V2 ? promotion.attemptId : undefined);
  const claimed = await db.runTransaction(async tx => {
    const [current, lock] = (await Promise.all([tx.get(opRef), tx.get(lockRef)])).map(data);
    if (current?.status === done.status && current.promotion?.attemptId === promotion.attemptId) return false;
    assertOwnedPromotion(current, lock, promotion);
    await readOwnedClaim(db, tx, current, lock, { attemptId: promotion.attemptId, ...original }, clock(), true);
    const updatedAt = new Date(clock()).toISOString(), status = 'ROLLBACK_REQUIRED';
    tx.set(opRef, { ...current, status, promotion: { ...promotion, state: status, rollbackWorker: recoveryRun }, updatedAt });
    tx.set(lockRef, { ...lock, status, updatedAt });
    return true;
  });
  if (!claimed) return done;
  return compensateRenewalPromotion({ ...opts, recoveryRun, errorCode: 'RENEWAL_PROMOTION_INTERRUPTED' });
}

module.exports = { SCHEMA, createPromotionRecord, assertOwnedPromotion, readOwnedClaim, releasedLock,
  pendingPromotion, createVercelRenewalProvider, promotionJournal, compensateRenewalPromotion, reconcileRenewalPromotion };
