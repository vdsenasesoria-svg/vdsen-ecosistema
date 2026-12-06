'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { fakeDb } = require('./helpers/t890-v2-fence-fixture');
const { writePreparedRenewalDispatch, transitionRenewalDispatch, reconcileRenewalDispatch, runTitle } =
  require('../scripts/pilot/renewal-dispatch.cjs');
const { isRenewalLockHeld, expiredDispatchNeedsReconciliation, assertClaimedRenewalDispatch } =
  require('../scripts/pilot/renewal-dispatch.cjs');

const operationId = 'synthetic-renewal', coachUid = 'synthetic-coach', cohortId = 'cohort-01', clientId = 'synthetic-client';
const planId = 'synthetic-plan', runtimeSha = 'a'.repeat(40), actor = 'test-renewal[bot]';
const opPath = 'releaseControl/numericPilot/operations/' + operationId;
const lockPath = 'releaseControl/numericPilotGlobalLock';
const authPath = 'releaseControl/numericPilot/pilotAuthorizations/' + operationId;
const started = Date.parse('2026-01-01T12:00:00Z');
const startsAt = '2026-01-01T00:00:00Z', expiresAt = '2026-01-02T00:00:00Z';
const leaseExpiresAt = '2026-01-01T12:15:00Z';
const identity = { operationId, coachUid, cohortId, clientId, planId, runtimeSha };

async function prepared(version, { rejectWrite } = {}) {
  let now = started;
  const op = { ...identity, startsAt, expiresAt, status: 'REQUESTED', history: [{ state: 'REQUESTED' }] };
  const lock = { activeOperationId: operationId, cohortId, version: 7, leaseExpiresAt, status: 'REQUESTED',
    pendingQueue: [{ operationId: 'successor-in-queue' }] };
  if (version === 1) {
    Object.assign(op, { lockVersion: 7, leaseExpiresAt, renewalMode: 'PILOT_RESTRICTED' });
    Object.assign(lock, { clientId, planId });
  } else {
    Object.assign(op, { bindingVersion: 2, fenceGeneration: 7, activation: { clientId, renewalMode: 'GENERAL_AUTHORIZED' },
      windows: { [clientId]: { planId, startsAt, expiresAt } } });
    Object.assign(lock, { bindingVersion: 2, coachUid });
  }
  const historic = { previous: { planId: 'historic', entries: { proof: true } } };
  const initial = { ['logs/' + clientId]: historic };
  if (version === 1) initial[authPath] = { operationId, cohortId, uid: clientId, planId, dispatchGeneration: 7, consumed: true };
  const fixture = fakeDb(initial);
  const snap = path => ({ exists: Object.hasOwn(fixture.docs, path), data: () => structuredClone(fixture.docs[path]) });
  const db = {
    doc: path => ({ path, get: async () => snap(path) }),
    async runTransaction(callback) {
      // Firestore SDK retries a read/write conflict. Keep the reads and writes in the fixture's atomic transaction.
      for (let i = 0; ; i++) {
        try {
          return await fixture.runTransaction(tx => callback({
            get: ref => tx.get(ref.path),
            set(ref, value) {
              if (rejectWrite?.(ref.path, value)) throw new Error('SYNTHETIC_ACK_COMMIT_ERROR');
              tx.set(ref.path, value);
            },
          }));
        } catch (err) {
          if (err.message !== 'ABORTED' || i === 2) throw err;
        }
      }
    },
  };
  const request = await db.runTransaction(async tx => {
    const attempt = writePreparedRenewalDispatch(db, tx, op, lock, now);
    tx.set(db.doc(opPath), { ...op, ...attempt.fields });
    tx.set(db.doc(lockPath), { ...lock, ...attempt.fields });
    return { ...identity, attemptId: attempt.id };
  });
  const attemptPath = opPath + '/dispatchAttempts/' + request.attemptId;
  const clock = () => now;
  const transition = decision => transitionRenewalDispatch(db, request, decision, clock);
  return { db, docs: fixture.docs, request, attemptPath, transition, clock, expire() { now += 16 * 60000; },
    reconcile: read => reconcileRenewalDispatch(db, request, { read, clock }) };
}

function matchingRun(s, overrides = {}) {
  return { id: 42, repository: { full_name: 'vdsenasesoria-svg/vdsen-ecosistema' }, actor: { type: 'Bot', login: actor },
    path: '.github/workflows/vdsen-numeric-pilot.yml', head_branch: 'codex/client-app-next', event: 'workflow_dispatch',
    run_attempt: 1, display_title: runTitle(s.request.attemptId), status: 'queued', ...overrides };
}

for (const version of [1, 2]) {
  test('V' + version + ' unknown dispatch survives lease expiry and an empty authenticated listing', async () => {
    const s = await prepared(version);
    assert.equal((await s.transition({ type: 'SEND', actor })).state, 'SENDING');
    await assert.rejects(s.transition({ type: 'SEND', actor }), /DISPATCH_SEND_NOT_OWNED/);
    assert.equal((await s.transition({ type: 'INDETERMINATE' })).state, 'INDETERMINATE');
    const before = structuredClone(s.docs);
    const empty = async () => ({ total_count: 0, workflow_runs: [] });
    assert.equal((await s.reconcile(empty)).reason, 'RUN_NOT_FOUND');
    s.expire();
    assert.equal((await s.reconcile(empty)).reason, 'RUN_NOT_FOUND');
    assert.deepEqual(s.docs, before);
  });

  test('V' + version + ' uses the uniquely linked run after losing the acknowledgment', async () => {
    let rejectAck = true;
    const s = await prepared(version, { rejectWrite: (_, value) => rejectAck && value.state === 'ACCEPTED' });
    await s.transition({ type: 'SEND', actor });
    await assert.rejects(s.transition({ type: 'ACCEPT', runId: '42' }), /SYNTHETIC_ACK_COMMIT_ERROR/);
    assert.equal(s.docs[s.attemptPath].state, 'SENDING');
    assert.equal(s.docs[lockPath].dispatchPending, true);
    rejectAck = false;
    s.expire();
    const run = matchingRun(s);
    const lookup = async path => path.startsWith('runs/') ? run : { total_count: 1, workflow_runs: [run] };
    const reconciled = await Promise.all([s.reconcile(lookup), s.reconcile(lookup)]);
    assert.equal(reconciled.filter(r => r.changed).length, 1);
    assert.ok(reconciled.every(r => r.state === 'ACCEPTED' && r.runId === '42'));
    const claim = { type: 'CLAIM', actor, runId: '42' };
    const claimed = await Promise.all([s.transition(claim), s.transition(claim)]);
    assert.equal(claimed.filter(r => r.changed).length, 1);
    assert.ok(claimed.every(r => r.state === 'CLAIMED'));
    assert.equal(s.docs[lockPath].version, 7);
    assert.equal(s.docs[lockPath].dispatchPending, false);
    assert.equal(s.docs[opPath].workflowRunId, '42');
    assert.ok(Date.parse(s.docs[lockPath].leaseExpiresAt) > Date.parse(leaseExpiresAt));
  });

  test('V' + version + ' proven rejection closes only its own reservation and preserves evidence', async () => {
    const s = await prepared(version);
    await s.transition({ type: 'SEND', actor });
    const direct = await s.transition({ type: 'REJECT', errorCode: 'GITHUB_DISPATCH_FAILED' });
    assert.equal(direct.state, 'REJECTED');
    assert.equal(direct.retryable, true);
    assert.equal(s.docs[opPath].status, 'FAILED');
    assert.deepEqual(s.docs[opPath].history[0], { state: 'REQUESTED' });
    assert.equal(s.docs[lockPath].status, 'IDLE');
    assert.equal(s.docs[lockPath].version, 8);
    assert.deepEqual(s.docs[lockPath].pendingQueue, [{ operationId: 'successor-in-queue' }]);
    assert.deepEqual(s.docs['logs/' + clientId], { previous: { planId: 'historic', entries: { proof: true } } });
    if (version === 1) {
      assert.equal(s.docs[authPath].consumed, false);
      assert.equal(s.docs[authPath].dispatchGeneration, 7);
    }
    assert.equal((await s.reconcile(async () => assert.fail('terminal attempts need no GitHub request'))).changed, false);
  });
}

test('a fully verified skipped worker is affirmative non-execution, including concurrent reconciliation', async () => {
  const s = await prepared(2);
  await s.transition({ type: 'SEND', actor });
  const run = matchingRun(s, { status: 'completed' });
  const read = async path => path.startsWith('runs/42/attempts/')
    ? { total_count: 1, jobs: [{ name: 'numeric-pilot-ops', run_id: 42, status: 'completed',
      steps: [{ name: 'Renew isolated cohort asynchronously from persisted ledger (T882)', conclusion: 'skipped' }],
    }] }
    : { total_count: 1, workflow_runs: [run] };
  const results = await Promise.all([s.reconcile(read), s.reconcile(read)]);
  assert.equal(results.filter(r => r.changed).length, 1);
  assert.ok(results.every(r => r.state === 'REJECTED'));
  assert.equal(s.docs[s.attemptPath].evidence, 'GITHUB_WORKER_SKIPPED');
  assert.equal(s.docs[s.attemptPath].runId, '42');
  assert.equal(s.docs[lockPath].version, 8);
});

test('partial, mismatched, and ambiguous GitHub results cannot release a reservation', async () => {
  const s = await prepared(2);
  await s.transition({ type: 'SEND', actor });
  const before = structuredClone(s.docs);
  const run = matchingRun(s);
  for (const [result, reason] of [
    [{ total_count: 2, workflow_runs: [run] }, 'RUN_LIST_INCOMPLETE'],
    [{ total_count: 2, workflow_runs: [run, matchingRun(s, { id: 43 })] }, 'RUN_AMBIGUOUS'],
    [{ total_count: 1, workflow_runs: [matchingRun(s, { actor: { type: 'User', login: actor } })] }, 'RUN_NOT_FOUND'],
  ]) {
    assert.equal((await s.reconcile(async () => result)).reason, reason);
    assert.deepEqual(s.docs, before);
  }
});

test('a late result cannot release the successor lock or modify the old operation', async () => {
  const s = await prepared(1);
  await s.transition({ type: 'SEND', actor });
  s.docs[lockPath] = { ...s.docs[lockPath], activeOperationId: 'synthetic-successor', version: 8 };
  const before = structuredClone(s.docs);
  assert.equal((await s.transition({ type: 'REJECT', errorCode: 'GITHUB_DISPATCH_FAILED' })).state, 'SUPERSEDED');
  assert.deepEqual(s.docs, before);
});

test('prepared attempts can be closed with proof that POST was never authorized', async () => {
  const s = await prepared(2);
  assert.equal((await s.reconcile(async () => assert.fail('PREPARED should not query GitHub'))).state, 'REJECTED');
  assert.equal(s.docs[s.attemptPath].evidence, 'POST_NOT_AUTHORIZED');
  assert.equal((await s.transition({ type: 'SEND', actor })).changed, false);
});

for (const version of [1, 2]) {
  for (const historical of [true, false]) {
    for (const expired of [false, true]) {
      for (const authorized of [false, true]) {
        test(`dispatch matrix V${version}, ${historical ? 'historical' : 'durable'}, ${expired ? 'expired' : 'live'}, ${authorized ? 'matching' : 'foreign'} run`, async () => {
          const s = await prepared(version);
          await s.transition({ type: 'SEND', actor });
          await s.transition({ type: 'CLAIM', actor, runId: '42' });
          if (historical) {
            delete s.docs[opPath].dispatchAttemptId;
            delete s.docs[lockPath].dispatchAttemptId;
            delete s.docs[s.attemptPath];
          }
          if (expired) s.expire();
          const before = structuredClone(s.docs);
          const lock = s.docs[lockPath];
          const execution = { actor, attemptId: s.request.attemptId, runId: authorized ? '42' : '91' };
          const check = () => assertClaimedRenewalDispatch(s.docs[opPath], lock, s.docs[s.attemptPath], execution, s.clock());
          if (!historical && !expired && authorized) assert.doesNotThrow(check);
          else assert.throws(check, /DISPATCH_CLAIM_(REQUIRED|LEASE_EXPIRED)/);
          const reconciliationRequired = await s.db.runTransaction(tx => expiredDispatchNeedsReconciliation(s.db, tx, lock, s.clock()));
          assert.equal(reconciliationRequired, historical && expired);
          assert.equal(isRenewalLockHeld(lock, s.clock()), historical || !expired);
          assert.deepEqual(s.docs, before);
        });
      }
    }
  }
}

test('a durable-looking expired lock without its attempt cannot be replaced', async () => {
  const s = await prepared(2);
  await s.transition({ type: 'SEND', actor });
  await s.transition({ type: 'CLAIM', actor, runId: '42' });
  delete s.docs[s.attemptPath];
  s.expire();
  const before = structuredClone(s.docs);
  assert.equal(await s.db.runTransaction(tx => expiredDispatchNeedsReconciliation(s.db, tx, s.docs[lockPath], s.clock())), true);
  assert.deepEqual(s.docs, before);
});
