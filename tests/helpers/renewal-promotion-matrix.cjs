'use strict';

const assert = require('node:assert/strict');
const { reconcileRenewalPromotion } = require('../../scripts/pilot/renewal-promotion.cjs');
const { DIRECT_V2, runTitle } = require('../../scripts/pilot/renewal-dispatch.cjs');
const { createV2Request } = require('../../scripts/pilot/renewal-fence-v2.cjs');

const repo = 'vdsenasesoria-svg/vdsen-ecosistema';
const branch = 'codex/client-app-next';
const workflow = '.github/workflows/vdsen-numeric-pilot.yml';
const previous = 'dpl_matrixPrevious', candidate = 'dpl_matrixCandidate';
const lockPath = 'releaseControl/numericPilotGlobalLock';

function recoveryEnv(runId, operationId, attemptId, coachId, cohortId) {
  const sha = 'a'.repeat(40);
  return { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/' + branch,
    GITHUB_WORKFLOW_REF: repo + '/' + workflow + '@refs/heads/' + branch, GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_RUN_ATTEMPT: '1', INPUT_ACTION: 'reconcile-renewal-dispatch', GITHUB_RUN_ID: runId, GITHUB_ACTOR: 'recovery-operator',
    GITHUB_SHA: sha, INPUT_RUNTIME: sha, INPUT_OPERATION: operationId, INPUT_RENEWAL_DISPATCH_ID: attemptId,
    INPUT_UID: 'COHORT:' + cohortId, INPUT_COACH: coachId,
    VDSEN_RENEWAL_DISPATCH_RECONCILIATION_APPROVAL: [sha, operationId, attemptId].join(':'),
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
    VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false' };
}

// The calling suite registers each case so the reporter attributes it to its suite file.
function* promotionMatrix(route, fixture) {
  for (const scenario of ['successful promotion', 'confirmed rejection', 'ack lost before effect', 'ack lost after effect',
    'late effect', 'abrupt exit', 'verified rollback', 'indeterminate rollback', 'concurrent recovery',
    'repeated recovery', 'successor acquisition', 'expired lease']) {
    const name = 'renewal promotion matrix ' + route + ' - ' + scenario;
    yield { name, run: async t => {
      const s = await fixture(t, { previous, candidate });
      const ledger = 'releaseControl/numericPilot/operations/' + s.operationId;
      let alias = previous, job = null, forwardJob, rollbackJob, builds = 0, promotions = 0, rollbacks = 0;
      let gate, beforeRollback;
      const stoppedRuns = new Set();
      const provider = {
        currentAlias: async () => alias,
        rollbackIdentity: async id => { assert.equal(id, previous); return 'b'.repeat(40); },
        readJob: async () => job,
        async post(type, toDeploymentId) {
          const op = s.get(ledger);
          const field = type === 'promote' ? 'forward' : 'rollback';
          const record = op.promotion[field];
          assert.equal(record.toDeploymentId, toDeploymentId);
          assert.equal(record.evidence, null);
          assert.equal(s.get(lockPath).activeOperationId, s.operationId);
          assert.equal(s.get(lockPath).version, op.promotion.generation);
          const entry = { type, fromDeploymentId: alias, toDeploymentId, jobStatus: 'succeeded',
            requestedAt: Math.max(s.clock(), (job?.requestedAt || 0) + 1) };
          if (type === 'rollback') {
            assert.ok(op.promotion.forward.evidence, 'terminal forward evidence must predate compensation');
            rollbacks++;
            rollbackJob = entry;
            if (gate) {
              beforeRollback();
              await gate;
            }
            alias = previous;
            if (scenario === 'indeterminate rollback') {
              job = { ...entry, jobStatus: 'pending' };
              throw new Error('ROLLBACK_ACK_LOST');
            }
            job = entry;
            return 200;
          }
          promotions++;
          assert.equal(op.status, 'PROMOTING');
          assert.equal(s.get(lockPath).status, 'PROMOTING');
          forwardJob = entry;
          if (scenario === 'confirmed rejection') return 403;
          if (['ack lost before effect', 'late effect', 'concurrent recovery', 'repeated recovery', 'successor acquisition'].includes(scenario)) {
            throw new Error('FORWARD_ACK_LOST');
          }
          alias = candidate;
          if (scenario === 'ack lost after effect') throw new Error('FORWARD_ACK_LOST');
          job = entry;
          if (scenario === 'abrupt exit') {
            const live = s.db.runTransaction;
            s.db.runTransaction = () => Promise.reject(new Error('EXECUTOR_TERMINATED'));
            t.after(() => { s.db.runTransaction = live; });
            s.restoreTransaction = () => { s.db.runTransaction = live; };
            throw new Error('EXECUTOR_TERMINATED');
          }
          return 200;
        },
      };
      const run = () => s.run({ provider,
        onBuild: () => { builds++; },
        onProbe: () => { if (scenario === 'expired lease') s.advance(16 * 60000); },
        verify: ({ deploymentId }) => {
          if (['verified rollback', 'indeterminate rollback'].includes(scenario)) throw new Error('VERIFY_SURFACE_FAILED');
          return { promoted: true, deploymentId, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 1 };
        } });
      const runResult = await run().catch(error => ({ error: error.message }));
      if (scenario === 'abrupt exit') {
        assert.match(runResult.error, /EXECUTOR_TERMINATED/);
        s.restoreTransaction();
      }
      const lock = () => s.get(lockPath), op = () => s.get(ledger);
      const expectHeld = () => {
        assert.equal(lock().activeOperationId, s.operationId);
        assert.equal(lock().version, op().promotion.generation);
        assert.ok(['PROMOTING', 'ROLLBACK_REQUIRED'].includes(lock().status));
      };
      const expectRestored = () => {
        assert.equal(op().status, 'ROLLED_BACK_VERIFIED');
        assert.equal(lock().status, 'IDLE');
        assert.equal(lock().version, op().promotion.generation + 1);
        assert.equal(alias, previous);
      };
      const recover = id => {
        const env = recoveryEnv(id, s.operationId, op().dispatchAttemptId, op().coachUid, op().cohortId);
        const prior = op().promotion.rollbackWorker || op().promotion.worker;
        return reconcileRenewalPromotion({ db: s.db, env, operationId: s.operationId, coachId: op().coachUid,
          cohortId: op().cohortId, attemptId: op().dispatchAttemptId, provider, clock: s.clock,
          readGitHub: async path => {
            assert.equal(path, 'runs/' + prior.runId + '/attempts/1');
            return { id: prior.runId, repository: { full_name: repo }, path: workflow, head_branch: branch,
              event: 'workflow_dispatch', run_attempt: 1, display_title: runTitle(op().dispatchAttemptId),
              actor: { login: prior.actor, type: op().dispatchSource !== DIRECT_V2 ? 'Bot' : 'User' },
              status: stoppedRuns.has(prior.runId) ? 'completed' : 'in_progress' };
          } });
      };

      assert.equal(builds, 1);
      assert.equal(promotions, scenario === 'expired lease' ? 0 : 1);
      if (scenario === 'expired lease') {
        assert.equal(alias, previous);
        assert.equal(op().status, 'FAILED');
        assert.equal(lock().status, 'IDLE');
        return;
      }
      if (scenario === 'successful promotion') {
        assert.equal(alias, candidate);
        assert.equal(op().promotion.state, 'VERIFIED');
        assert.equal(lock().status, 'IDLE');
        return;
      }
      if (scenario === 'confirmed rejection' || scenario === 'verified rollback') {
        expectRestored();
        assert.equal(rollbacks, scenario === 'confirmed rejection' ? 0 : 1);
        return;
      }
      expectHeld();
      stoppedRuns.add(op().promotion.worker.runId);
      if (scenario === 'successor acquisition') {
        s.advance(16 * 60000);
        const w = Object.values(op().windows || {})[0] || op();
        const locked = structuredClone(lock());
        await assert.rejects(createV2Request(s.db, { coachId: op().coachUid, cohortId: op().cohortId,
          runtimeSha: op().runtimeSha, operationId: 'matrix-successor', acquireLock: true,
          startsAt: w.startsAt, expiresAt: w.expiresAt, members: [{ uid: w.uid || w.clientId }], clock: s.clock }),
        /V2_REQUEST_LOCK_NOT_OWNED/);
        assert.deepEqual(lock(), locked);
        assert.equal(s.get('releaseControl/numericPilot/operations/matrix-successor'), undefined);
        return;
      }
      if (scenario === 'indeterminate rollback') {
        assert.equal(alias, previous);
        assert.equal(rollbacks, 1);
        assert.equal((await recover('806')).status, 'ROLLBACK_REQUIRED');
        expectHeld();
        stoppedRuns.add('806');
        job = rollbackJob;
      } else if (scenario === 'ack lost before effect') {
        const old = { ...forwardJob, requestedAt: op().promotion.forward.authorizedAt - 1 };
        job = old;
        assert.equal((await recover('806')).status, 'ROLLBACK_REQUIRED');
        expectHeld();
        stoppedRuns.add('806');
        job = { ...forwardJob, jobStatus: 'failed' };
      } else if (scenario === 'late effect' || scenario === 'ack lost after effect') {
        assert.equal((await recover('806')).status, 'ROLLBACK_REQUIRED');
        expectHeld();
        stoppedRuns.add('806');
        alias = candidate;
        job = { ...forwardJob, jobStatus: 'pending' };
        assert.equal((await recover('807')).status, 'ROLLBACK_REQUIRED');
        expectHeld();
        assert.equal(rollbacks, 0);
        stoppedRuns.add('807');
        job = forwardJob;
      } else {
        alias = candidate;
        job = forwardJob;
      }
      if (scenario === 'concurrent recovery') {
        let release;
        gate = new Promise(resolve => { release = resolve; });
        const observed = new Promise(resolve => { beforeRollback = resolve; });
        const first = recover('808');
        await Promise.race([first, observed]);
        try { await assert.rejects(recover('809'), /V2_ROLLBACK_RUN_UNVERIFIED/); }
        finally { release(); }
        assert.equal((await first).status, 'ROLLED_BACK_VERIFIED');
      } else assert.equal((await recover('808')).status, 'ROLLED_BACK_VERIFIED');
      expectRestored();
      assert.equal(rollbacks, scenario === 'ack lost before effect' ? 0 : 1);
      const preserved = structuredClone(lock());
      assert.equal((await recover('810')).status, 'ROLLED_BACK_VERIFIED');
      assert.deepEqual(lock(), preserved);
      assert.equal(rollbacks, scenario === 'ack lost before effect' ? 0 : 1);
      assert.equal(promotions, 1);
      assert.equal(builds, 1);
    } };
  }
}

module.exports = { promotionMatrix, recoveryEnv };
