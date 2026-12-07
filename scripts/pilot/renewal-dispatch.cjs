'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const REPO = 'vdsenasesoria-svg/vdsen-ecosistema';
const BRANCH = 'codex/client-app-next';
const WORKFLOW = 'vdsen-numeric-pilot.yml';
const WORKFLOW_PATH = '.github/workflows/' + WORKFLOW;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ACTOR = /^[a-z0-9][a-z0-9-]{0,79}(?:\[bot\])?$/i;
const DIRECT_V2 = 'PROTECTED_V1_TO_V2';
const BOT = /^[a-z0-9-]{1,80}\[bot\]$/i;
const RUN_ID = /^[1-9]\d*$/;
const LOCK_PATH = 'releaseControl/numericPilotGlobalLock';
const OPERATIONS = 'releaseControl/numericPilot/operations/';
const activeStates = ['REQUESTED', 'QUEUED', 'VALIDATING'];
const pendingStates = ['PREPARED', 'SENDING', 'INDETERMINATE', 'ACCEPTED'];
const data = snap => snap?.exists === true ? snap.data() : null;
const runTitle = id => 'Renewal dispatch ' + id;
const isRenewalDispatchId = id => typeof id === 'string' && UUID.test(id);

function attemptRef(db, operationId, attemptId) {
  assert.ok(SAFE_ID.test(operationId || '') && UUID.test(attemptId || ''), 'DISPATCH_IDENTITY_INVALID');
  return db.doc(OPERATIONS + operationId + '/dispatchAttempts/' + attemptId);
}

function binding(op) {
  const v2 = op?.bindingVersion === 2;
  if (v2 && op.dispatchSource === DIRECT_V2) {
    return { operationId: op.operationId, generation: op.fenceGeneration, coachUid: op.coachUid,
      cohortId: op.cohortId, runtimeSha: op.runtimeSha, mode: DIRECT_V2, version: 2 };
  }
  const clientId = v2 ? op.activation?.clientId : op?.clientId;
  const window = v2 && op.windows?.[clientId];
  return {
    operationId: op?.operationId, generation: v2 ? op.fenceGeneration : op?.lockVersion,
    coachUid: op?.coachUid, cohortId: op?.cohortId, clientId, planId: v2 ? window?.planId : op?.planId,
    runtimeSha: op?.runtimeSha, mode: v2 ? op.activation?.renewalMode : op?.renewalMode,
    startsAt: v2 ? window?.startsAt : op?.startsAt, expiresAt: v2 ? window?.expiresAt : op?.expiresAt,
    version: v2 ? 2 : 1,
  };
}

function holdsLock(op, lock, expected) {
  if (!op || !lock) return false;
  const actual = binding(op);
  return Object.keys(actual).every(key => actual[key] === expected[key]) &&
    lock.activeOperationId === expected.operationId && lock.cohortId === expected.cohortId &&
    lock.version === expected.generation && (expected.version === 2
      ? lock.bindingVersion === 2 && lock.coachUid === expected.coachUid
      : lock.bindingVersion === undefined && lock.clientId === expected.clientId && lock.planId === expected.planId);
}

function ownsAttempt(op, lock, attempt) {
  return holdsLock(op, lock, attempt) && op.dispatchAttemptId === attempt.id && lock.dispatchAttemptId === attempt.id;
}

function isUnresolvedHistoricalDispatch(lock) {
  return Boolean(lock?.activeOperationId && !UUID.test(lock.dispatchAttemptId || '') &&
    ['REQUESTED', 'QUEUED'].includes(lock.status));
}

function isRenewalLockHeld(lock, now) {
  return Boolean(lock && (['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock.status) ||
    (lock.activeOperationId && (lock.dispatchPending || isUnresolvedHistoricalDispatch(lock) ||
      Date.parse(lock.leaseExpiresAt) > now))));
}

function claimedRenewalAttemptPath(operationId, attemptId) {
  assert.ok(SAFE_ID.test(operationId || '') && UUID.test(attemptId || ''), 'DISPATCH_CLAIM_REQUIRED');
  return OPERATIONS + operationId + '/dispatchAttempts/' + attemptId;
}

function assertClaimedRenewalDispatch(op, lock, attempt, execution, now, { allowExpired = false } = {}) {
  assert.ok(attempt?.schema === 'vdsen-renewal-dispatch-v1' && attempt.state === 'CLAIMED' &&
    UUID.test(execution?.attemptId || '') && attempt.id === execution.attemptId &&
    RUN_ID.test(execution.runId || '') && attempt.runId === execution.runId && op?.workflowRunId === execution.runId &&
    (attempt.mode === DIRECT_V2 ? ACTOR : BOT).test(execution.actor || '') && attempt.actor === execution.actor &&
    op.dispatchPending === false && lock?.dispatchPending === false && ownsAttempt(op, lock, attempt),
  'DISPATCH_CLAIM_REQUIRED');
  if (!allowExpired) assert.ok(Date.parse(lock.leaseExpiresAt) > now, 'DISPATCH_CLAIM_LEASE_EXPIRED');
}

function protectedRenewalRun(env, action = 'v1-to-v2-transition') {
  assert.ok(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === REPO &&
    env.GITHUB_REF === 'refs/heads/' + BRANCH && env.GITHUB_WORKFLOW_REF === REPO + '/' + WORKFLOW_PATH + '@' + env.GITHUB_REF &&
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.INPUT_ACTION === action && RUN_ID.test(env.GITHUB_RUN_ID || '') && ACTOR.test(env.GITHUB_ACTOR || ''),
  'V2_DIRECT_WORKFLOW_REQUIRED');
  return { runId: env.GITHUB_RUN_ID, actor: env.GITHUB_ACTOR };
}

function writeClaimedDirectV2Dispatch(db, tx, op, lock, execution, now) {
  assert.ok(op.bindingVersion === 2 && op.status === 'REQUESTED' && lock.status === 'REQUESTED' &&
    !op.dispatchAttemptId && !lock.dispatchPending && Date.parse(lock.leaseExpiresAt) > now &&
    RUN_ID.test(execution.runId || '') && ACTOR.test(execution.actor || ''), 'DISPATCH_CLAIM_INVALID');
  op.dispatchSource = DIRECT_V2;
  const expected = binding(op);
  assert.ok(holdsLock(op, lock, expected), 'DISPATCH_CLAIM_INVALID');
  const id = randomUUID();
  const { runId, actor } = execution;
  const at = new Date(now).toISOString();
  tx.create(attemptRef(db, op.operationId, id), { schema: 'vdsen-renewal-dispatch-v1', id, ...expected,
    state: 'CLAIMED', runId, actor, createdAt: at, updatedAt: at });
  const fields = { dispatchAttemptId: id, dispatchPending: false };
  Object.assign(op, fields, { workflowRunId: runId });
  Object.assign(lock, fields);
  return { attemptId: id, runId, actor };
}

async function verifyCompletedRenewalRun(worker, read = readGitHub, dispatchAttemptId) {
  assert.ok(RUN_ID.test(worker?.runId || '') && ACTOR.test(worker?.actor || ''), 'V2_ROLLBACK_RUN_UNVERIFIED');
  const run = await read('runs/' + worker.runId + '/attempts/1');
  assert.ok(String(run.id) === worker.runId && run.repository?.full_name === REPO &&
    [WORKFLOW_PATH, WORKFLOW_PATH + '@' + BRANCH, WORKFLOW_PATH + '@refs/heads/' + BRANCH].includes(run.path) &&
    run.head_branch === BRANCH && run.event === 'workflow_dispatch' && run.run_attempt === 1 &&
    run.actor?.login === worker.actor && run.status === 'completed' &&
    (!dispatchAttemptId || (run.actor?.type === 'Bot' && run.display_title === runTitle(dispatchAttemptId))), 'V2_ROLLBACK_RUN_UNVERIFIED');
}

async function expiredDispatchNeedsReconciliation(db, tx, lock, now) {
  if (!lock?.activeOperationId || lock.dispatchPending || Date.parse(lock.leaseExpiresAt) > now) return false;
  if (isUnresolvedHistoricalDispatch(lock)) return true;
  if (!lock.dispatchAttemptId) return false;
  if (!UUID.test(lock.dispatchAttemptId) || !SAFE_ID.test(lock.activeOperationId)) return true;
  const [op, attempt] = (await Promise.all([
    tx.get(db.doc(OPERATIONS + lock.activeOperationId)), tx.get(attemptRef(db, lock.activeOperationId, lock.dispatchAttemptId)),
  ])).map(data);
  try {
    assertClaimedRenewalDispatch(op, lock, attempt,
      { attemptId: lock.dispatchAttemptId, actor: attempt?.actor, runId: attempt?.runId }, now, { allowExpired: true });
    return false;
  } catch (err) {
    if (err.message !== 'DISPATCH_CLAIM_REQUIRED') throw err;
    return true;
  }
}

function writePreparedRenewalDispatch(db, tx, op, lock, now) {
  const id = randomUUID();
  const expected = binding(op);
  assert.ok(Number.isSafeInteger(expected.generation) && expected.generation > 0 &&
    holdsLock(op, lock, expected) && op.status === 'REQUESTED' && lock.status === 'REQUESTED' &&
    !op.dispatchAttemptId && !lock.dispatchPending && Date.parse(lock.leaseExpiresAt) > now, 'DISPATCH_RESERVATION_UNAVAILABLE');
  const attempt = { schema: 'vdsen-renewal-dispatch-v1', id, ...expected, state: 'PREPARED',
    createdAt: new Date(now).toISOString(), actor: null, runId: null };
  tx.set(attemptRef(db, op.operationId, id), attempt);
  return { id, fields: { dispatchAttemptId: id, dispatchPending: true } };
}

async function transitionRenewalDispatch(db, request, decision, clock = Date.now) {
  const { operationId, attemptId, coachUid } = request;
  const ref = attemptRef(db, operationId, attemptId);
  const opRef = db.doc(OPERATIONS + operationId), lockRef = db.doc(LOCK_PATH);
  return db.runTransaction(async tx => {
    const [attempt, op, lock] = (await Promise.all([tx.get(ref), tx.get(opRef), tx.get(lockRef)])).map(data);
    assert.ok(attempt?.schema === 'vdsen-renewal-dispatch-v1' && attempt.id === attemptId &&
      attempt.operationId === operationId && attempt.coachUid === coachUid, 'DISPATCH_IDENTITY_INVALID');
    if (!pendingStates.includes(attempt.state)) {
      return { state: attempt.state, runId: attempt.runId, changed: false };
    }
    // A late receipt cannot alter the old operation or its successor's lock.
    if (!ownsAttempt(op, lock, attempt) || !activeStates.includes(op.status) ||
        !['REQUESTED', 'QUEUED'].includes(lock.status) || !op.dispatchPending || !lock.dispatchPending) {
      return { state: 'SUPERSEDED', runId: attempt.runId, changed: false };
    }
    if ((decision.runId && attempt.runId && decision.runId !== attempt.runId) ||
        (decision.expectedActor && decision.expectedActor !== attempt.actor)) {
      return { state: 'INDETERMINATE', runId: attempt.runId, changed: false };
    }
    const now = clock(), at = new Date(now).toISOString();
    let next = { ...attempt, updatedAt: at, runId: decision.runId || attempt.runId };
    if (decision.type === 'SEND') {
      assert.ok(attempt.state === 'PREPARED' && BOT.test(decision.actor || '') &&
        Date.parse(lock.leaseExpiresAt) > now, 'DISPATCH_SEND_NOT_OWNED');
      next = { ...next, state: 'SENDING', actor: decision.actor, sendAt: at };
    } else if (decision.type === 'CLAIM') {
      assert.ok(attempt.state !== 'PREPARED' && BOT.test(attempt.actor || '') && decision.actor === attempt.actor &&
        RUN_ID.test(decision.runId || '') && Date.parse(attempt.expiresAt) > now &&
        request.cohortId === attempt.cohortId && request.runtimeSha === attempt.runtimeSha &&
        request.clientId === attempt.clientId && request.planId === attempt.planId, 'DISPATCH_CLAIM_INVALID');
      next.state = 'CLAIMED';
      const leaseExpiresAt = new Date(now + 15 * 60000).toISOString();
      tx.set(opRef, { ...op, dispatchPending: false, workflowRunId: next.runId, leaseExpiresAt });
      tx.set(lockRef, { ...lock, dispatchPending: false, leaseExpiresAt });
    } else if (decision.type === 'REJECT') {
      // An accepted run can close only with affirmative evidence that it never entered the worker.
      if ((attempt.state === 'ACCEPTED' && !decision.noWorker) ||
          (decision.preparedOnly && attempt.state !== 'PREPARED')) {
        return { state: attempt.state, runId: attempt.runId, changed: false };
      }
      if (attempt.version === 1 && attempt.mode === 'PILOT_RESTRICTED') {
        const authRef = db.doc('releaseControl/numericPilot/pilotAuthorizations/' + operationId);
        const auth = data(await tx.get(authRef));
        assert.ok(auth?.operationId === operationId && auth.uid === attempt.clientId && auth.planId === attempt.planId &&
          auth.cohortId === attempt.cohortId && auth.dispatchGeneration === attempt.generation && auth.consumed === true,
        'DISPATCH_PILOT_AUTHORIZATION_MISMATCH');
        tx.set(authRef, { ...auth, consumed: false, releasedOnDispatchFailureAt: at });
      }
      next = { ...next, state: 'REJECTED', errorCode: decision.errorCode, evidence: decision.evidence || 'SENDER_CONFIRMED' };
      const history = Array.isArray(op.history) ? op.history.slice(-20) : [];
      tx.set(opRef, { ...op, status: 'FAILED', dispatchPending: false, errorCode: decision.errorCode, failedAt: at,
        updatedAt: at, dispatchRetryable: Date.parse(attempt.expiresAt) > now,
        history: history.concat([{ state: 'FAILED', at, errorCode: decision.errorCode, dispatchAttemptId: attempt.id }]) });
      tx.set(lockRef, { ...lock, status: 'IDLE', activeOperationId: null, dispatchPending: false, dispatchAttemptId: null,
        leaseExpiresAt: null, updatedAt: at, version: lock.version + 1 });
    } else if (decision.type === 'ACCEPT') {
      assert.ok(attempt.state !== 'PREPARED' && BOT.test(attempt.actor || ''), 'DISPATCH_ACCEPT_INVALID');
      if (attempt.state === 'ACCEPTED' && attempt.runId === next.runId) {
        return { state: attempt.state, runId: attempt.runId, changed: false };
      }
      next.state = 'ACCEPTED';
      if (attempt.version === 1 && op.status === 'REQUESTED') {
        const history = Array.isArray(op.history) ? op.history.slice(-20) : [];
        tx.set(opRef, { ...op, status: 'QUEUED', updatedAt: at, dispatchedAt: at, workflow: WORKFLOW,
          workflowRef: BRANCH, workflowRunId: next.runId,
          history: history.concat([{ state: 'QUEUED', at, workflow: WORKFLOW, dispatchAttemptId: attempt.id }]) });
        tx.set(lockRef, { ...lock, status: 'QUEUED', updatedAt: at });
      }
    } else {
      assert.equal(decision.type, 'INDETERMINATE');
      if (attempt.state !== 'SENDING') return { state: attempt.state, runId: attempt.runId, changed: false };
      next.state = 'INDETERMINATE';
    }
    tx.set(ref, next);
    return { state: next.state, runId: next.runId, changed: true,
      retryable: next.state === 'REJECTED' && Date.parse(attempt.expiresAt) > now };
  });
}

function readGitHub(route) {
  return JSON.parse(execFileSync('gh', ['api', 'repos/' + REPO + '/actions/' + route],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }));
}

function matchesRun(run, attempt) {
  return RUN_ID.test(String(run.id || '')) && run.repository?.full_name === REPO &&
    [WORKFLOW_PATH, WORKFLOW_PATH + '@' + BRANCH, WORKFLOW_PATH + '@refs/heads/' + BRANCH].includes(run.path) &&
    run.head_branch === BRANCH && run.event === 'workflow_dispatch' && run.run_attempt === 1 &&
    run.display_title === runTitle(attempt.id) && run.actor?.type === 'Bot' && run.actor.login === attempt.actor;
}

async function reconcileRenewalDispatch(db, request, { read = readGitHub, clock = Date.now } = {}) {
  const attempt = data(await attemptRef(db, request.operationId, request.attemptId).get());
  assert.ok(attempt?.schema === 'vdsen-renewal-dispatch-v1' && attempt.id === request.attemptId &&
    attempt.operationId === request.operationId && attempt.coachUid === request.coachUid &&
    attempt.cohortId === request.cohortId, 'DISPATCH_IDENTITY_INVALID');
  if (!pendingStates.includes(attempt.state)) return { state: attempt.state, runId: attempt.runId, changed: false };
  if (attempt.state === 'PREPARED') {
    return transitionRenewalDispatch(db, request, { type: 'REJECT', preparedOnly: true,
      evidence: 'POST_NOT_AUTHORIZED', errorCode: 'GITHUB_DISPATCH_FAILED' }, clock);
  }

  const unknown = reason => ({ state: 'INDETERMINATE', runId: attempt.runId, changed: false, reason });
  let run, noWorker = false;
  try {
    if (attempt.runId) {
      run = await read('runs/' + attempt.runId);
      if (String(run.id) !== attempt.runId || !matchesRun(run, attempt)) return unknown('RUN_IDENTITY_UNVERIFIED');
    } else {
      const query = new URLSearchParams({ branch: BRANCH, event: 'workflow_dispatch', per_page: '100',
        created: '>=' + new Date(Date.parse(attempt.sendAt) - 30000).toISOString() });
      const list = await read('workflows/' + WORKFLOW + '/runs?' + query);
      if (!Array.isArray(list.workflow_runs) || list.total_count !== list.workflow_runs.length) return unknown('RUN_LIST_INCOMPLETE');
      const runs = list.workflow_runs.filter(row => matchesRun(row, attempt));
      if (runs.length !== 1) return unknown(runs.length ? 'RUN_AMBIGUOUS' : 'RUN_NOT_FOUND');
      [run] = runs;
    }
    if (run.status === 'completed') {
      const jobs = await read('runs/' + run.id + '/attempts/1/jobs?per_page=100');
      if (Array.isArray(jobs.jobs) && jobs.total_count === jobs.jobs.length && jobs.jobs.length === 1) {
        const [job] = jobs.jobs;
        const worker = job.steps?.filter(step => step.name === 'Renew isolated cohort asynchronously from persisted ledger (T882)') || [];
        noWorker = String(job.run_id) === String(run.id) && job.name === 'numeric-pilot-ops' &&
          job.status === 'completed' && worker.length === 1 && worker[0].conclusion === 'skipped';
      }
      if (!noWorker) return unknown('WORKER_OUTCOME_UNVERIFIED');
    }
  } catch (_) {
    return unknown('GITHUB_EVIDENCE_UNAVAILABLE');
  }
  const identity = { runId: String(run.id), expectedActor: attempt.actor };
  const decision = noWorker ? { ...identity, type: 'REJECT', noWorker: true, evidence: 'GITHUB_WORKER_SKIPPED',
    errorCode: 'GITHUB_DISPATCH_FAILED' } : { ...identity, type: 'ACCEPT' };
  return transitionRenewalDispatch(db, request, decision, clock);
}

module.exports = { writePreparedRenewalDispatch, transitionRenewalDispatch, reconcileRenewalDispatch, runTitle,
  isRenewalDispatchId, isUnresolvedHistoricalDispatch, isRenewalLockHeld, expiredDispatchNeedsReconciliation,
  claimedRenewalAttemptPath, assertClaimedRenewalDispatch, DIRECT_V2, protectedRenewalRun, writeClaimedDirectV2Dispatch, verifyCompletedRenewalRun };
