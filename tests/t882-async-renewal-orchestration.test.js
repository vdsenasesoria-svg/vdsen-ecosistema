'use strict';
const { aliasProvider, mapTransactions } = require('./helpers/renewal-alias-provider.cjs');

function promotionFixture(store, io, beforeWrite) {
  const provider = io.provider || aliasProvider({ getAlias: io.currentApp, clock: () => Date.parse(io.now?.() || new Date().toISOString()),
    onPromote: io.promoteDeployment, onRollback: ({ previousDeploymentId }) => io.revertDeployment(previousDeploymentId) });
  return { db: mapTransactions(store, beforeWrite), io: { ...io, provider, verifyPromotion: io.verifyPromotion || provider.verifyPromotion } };
}

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const planSync = require('../api/_planActivationSync.js');
const cohortOps = require('../scripts/pilot/numeric-cohort-ops.cjs');
const pilotOps = require('../scripts/pilot/numeric-pilot-ops.cjs');
const numericGuard = require('../scripts/release/numeric-guard.cjs');

function makeDisarmedGuardEvidence() {
  return numericGuard.evaluateProductionEnv([
    { id: 'e1', key: 'AUTONOMOUS_PROGRESSION_ENABLED', type: 'plain', target: ['production'], value: 'false', updatedAt: 1793494508147 },
    { id: 'e2', key: 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', type: 'plain', target: ['production'], value: 'false', updatedAt: 1793494240690 },
  ], { project: 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN', team: 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8' });
}

const {
  RENEWAL_STATES,
  resolveAutoRenewalMode,
  parseAndEvaluatePilotScope,
  createGitHubActionsRenewalDispatcher,
  makeHandler,
} = planSync;

const SHA = 'b57e8291bc1b258beec9cbd55824b7c87b80e4d1';
const NOW_ISO = '2026-11-26T12:00:00Z';
const EXP_ISO = '2026-12-24T05:15:00Z';

function seedClaimedV1(store, operationId, runId = '999001') {
  const opPath = 'releaseControl/numericPilot/operations/' + operationId;
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  const { randomUUID } = crypto;
  const attemptId = randomUUID(), actor = 'test-renewal[bot]';
  const op = store.get(opPath), lock = store.get(lockPath);
  const mode = op.renewalMode || 'GENERAL_AUTHORIZED';
  const leaseExpiresAt = lock.leaseExpiresAt || EXP_ISO;
  store.set(opPath, { ...op, renewalMode: mode, lockVersion: lock.version, workflowRunId: runId, leaseExpiresAt,
    dispatchAttemptId: attemptId, dispatchPending: false });
  store.set(lockPath, { status: 'QUEUED', ...lock, cohortId: op.cohortId, clientId: op.clientId, planId: op.planId,
    leaseExpiresAt, dispatchAttemptId: attemptId, dispatchPending: false });
  store.set(opPath + '/dispatchAttempts/' + attemptId, {
    schema: 'vdsen-renewal-dispatch-v1', id: attemptId, state: 'CLAIMED', actor, runId, version: 1, generation: lock.version,
    operationId, coachUid: op.coachUid, cohortId: op.cohortId, clientId: op.clientId, planId: op.planId,
    runtimeSha: op.runtimeSha, mode, startsAt: op.startsAt, expiresAt: op.expiresAt,
  });
  return { runId, dispatchClaim: { attemptId, actor, runId } };
}

function makeFakeDb(docs = {}) {
  const store = new Map(Object.entries(docs));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const mkRef = (p) => ({
    path: p,
    id: p.split('/').pop(),
    get: async () => ({ exists: store.has(p), id: p.split('/').pop(), data: () => (store.has(p) ? clone(store.get(p)) : undefined) }),
    set: async (data, opts) => {
      if (opts && opts.merge && store.has(p)) store.set(p, Object.assign({}, store.get(p), clone(data)));
      else store.set(p, clone(data));
    },
    collection: (sub) => ({ doc: (id) => mkRef(p + '/' + sub + '/' + id) }),
  });
  return {
    store,
    doc: (p) => mkRef(p),
    collection: (name) => ({ doc: (id) => mkRef(name + '/' + id) }),
    runTransaction: async (fn) => {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, data, opts) => {
          if (opts && opts.merge && store.has(ref.path)) store.set(ref.path, Object.assign({}, store.get(ref.path), clone(data)));
          else store.set(ref.path, clone(data));
        },
      };
      return fn(tx);
    },
  };
}

function makeRes() {
  const res = { statusCode: null, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

function makeMultiCohortDocs() {
  return {
    'clients/client-c1': { uid: 'client-c1', status: 'active', coachId: 'coach-1', activePlanId: 'plan-c1-new' },
    'clients/client-c2': { uid: 'client-c2', status: 'active', coachId: 'coach-1', activePlanId: 'plan-c2-new' },
    'clients/client-inact': { uid: 'client-inact', status: 'active', coachId: 'coach-1', activePlanId: 'plan-inact' },
    'plans/plan-c1-new': {
      clientId: 'client-c1', coachId: 'coach-1', status: 'active', updatedAt: '2026-11-26T11:50:00Z',
      days: [{ exercises: [{ name: 'Press', prescriptionExerciseId: '11111111-1111-4111-8111-111111111111' }] }],
    },
    'plans/plan-c2-new': {
      clientId: 'client-c2', coachId: 'coach-1', status: 'active', updatedAt: '2026-11-26T11:51:00Z',
      days: [{ exercises: [{ name: 'Squat', prescriptionExerciseId: '22222222-2222-4222-8222-222222222222' }] }],
    },
    'plans/plan-inact': {
      clientId: 'client-inact', coachId: 'coach-1', status: 'active', updatedAt: '2026-11-26T11:51:00Z',
      days: [{ exercises: [{ name: 'Curl', prescriptionExerciseId: '33333333-3333-4333-8333-333333333333' }] }],
    },
    'releaseControl/autonomousProgression_cohort_cohort-01': { enabled: true, cohortId: 'cohort-01', startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, clientIds: ['client-c1'] },
    'releaseControl/numericPilot_cohort_cohort-01': {
      schema: 'vdsen-numeric-cohort-v1', mode: 'NUMERIC_APPLY', enabled: true, cohortId: 'cohort-01', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO,
      windows: { 'client-c1': { enabled: true, uid: 'client-c1', planId: 'plan-c1-old', pids: ['old-1'], pidCount: 1, pidsHash: 'a'.repeat(64) } },
    },
    'releaseControl/autonomousProgression_cohort_cohort-02': { enabled: true, cohortId: 'cohort-02', startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, clientIds: ['client-c2'] },
    'releaseControl/numericPilot_cohort_cohort-02': {
      schema: 'vdsen-numeric-cohort-v1', mode: 'NUMERIC_APPLY', enabled: true, cohortId: 'cohort-02', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO,
      windows: { 'client-c2': { enabled: true, uid: 'client-c2', planId: 'plan-c2-old', pids: ['old-2'], pidCount: 1, pidsHash: 'b'.repeat(64) } },
    },
    'coaches/coach-1': {
      uid: 'coach-1',
      autoApplyCanary: {
        enabled: true,
        cohorts: {
          'cohort-01': { enabled: true, cohortId: 'cohort-01', operationId: 'op-c1-old', startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, clientIds: ['client-c1'], prescriptionExerciseIds: ['old-1'] },
          'cohort-02': { enabled: true, cohortId: 'cohort-02', operationId: 'op-c2-old', startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, clientIds: ['client-c2'], prescriptionExerciseIds: ['old-2'] },
        },
      },
    },
  };
}

function makeManifestWithFiveShards(clientId, planId, cohortId) {
  return {
    cohorts: [
      {
        cohortId: 'cohort-01',
        clientIds: ['client-c1'],
        allPids: ['11111111-1111-4111-8111-111111111111'],
        envVarNames: ['VDSEN_NUMERIC_COHORT_1', 'VDSEN_NUMERIC_COHORT_2'],
        envShards: [
          { name: 'VDSEN_NUMERIC_COHORT_1', windows: [{ cohortId: 'cohort-01', uid: 'client-c1', planId: cohortId === 'cohort-01' ? planId : 'plan-c1-old' }] },
          { name: 'VDSEN_NUMERIC_COHORT_2', windows: [] },
        ],
        clients: [{ uid: 'client-c1', planId: cohortId === 'cohort-01' ? planId : 'plan-c1-old', pids: ['11111111-1111-4111-8111-111111111111'], pidCount: 1, pidsHash: 'c'.repeat(64) }],
      },
      {
        cohortId: 'cohort-02',
        clientIds: ['client-c2'],
        allPids: ['22222222-2222-4222-8222-222222222222'],
        envVarNames: ['VDSEN_NUMERIC_COHORT_3', 'VDSEN_NUMERIC_COHORT_4'],
        envShards: [
          { name: 'VDSEN_NUMERIC_COHORT_3', windows: [{ cohortId: 'cohort-02', uid: 'client-c2', planId: 'plan-c2-old' }] },
          { name: 'VDSEN_NUMERIC_COHORT_4', windows: [] },
        ],
        clients: [{ uid: 'client-c2', planId: 'plan-c2-old', pids: ['22222222-2222-4222-8222-222222222222'], pidCount: 1, pidsHash: 'd'.repeat(64) }],
      },
      {
        cohortId: 'cohort-03',
        clientIds: ['client-c3'],
        allPids: ['33333333-3333-4333-8333-333333333333'],
        envVarNames: ['VDSEN_NUMERIC_COHORT_5'],
        envShards: [
          { name: 'VDSEN_NUMERIC_COHORT_5', windows: [{ cohortId: 'cohort-03', uid: 'client-c3', planId: 'plan-c3-old' }] },
        ],
        clients: [{ uid: 'client-c3', planId: 'plan-c3-old', pids: ['33333333-3333-4333-8333-333333333333'], pidCount: 1, pidsHash: 'e'.repeat(64) }],
      },
    ],
  };
}

test('T882.1: Explicit 3-mode resolution fails closed on incomplete or unknown configuration', () => {
  assert.equal(resolveAutoRenewalMode({}), 'DISABLED');
  assert.equal(resolveAutoRenewalMode({ VDSEN_AUTO_COHORT_RENEWAL_ENABLED: 'true' }), 'DISABLED');
  assert.equal(resolveAutoRenewalMode({ VDSEN_AUTO_COHORT_RENEWAL_ENABLED: 'true', VDSEN_AUTO_COHORT_RENEWAL_MODE: 'unknown' }), 'DISABLED');
  assert.equal(resolveAutoRenewalMode({ VDSEN_AUTO_COHORT_RENEWAL_ENABLED: 'true', VDSEN_AUTO_COHORT_RENEWAL_MODE: 'pilot' }), 'PILOT_RESTRICTED');
  assert.equal(resolveAutoRenewalMode({ VDSEN_AUTO_COHORT_RENEWAL_ENABLED: 'true', VDSEN_AUTO_COHORT_RENEWAL_MODE: 'general' }), 'GENERAL_AUTHORIZED');
  // Partial pilot scope + general mode stays restricted fail-closed
  assert.equal(resolveAutoRenewalMode({ VDSEN_AUTO_COHORT_RENEWAL_ENABLED: 'true', VDSEN_AUTO_COHORT_RENEWAL_MODE: 'general', VDSEN_AUTO_COHORT_RENEWAL_PILOT_SCOPE: '{}' }), 'PILOT_RESTRICTED');
});

test('T882.2: Credential isolation — Vercel API defaultHandler never reads VERCEL_TOKEN and GitHub App dispatcher uses short-lived scoped token', async () => {
  const triggerSrc = fs.readFileSync('api/autonomous-progression-trigger.js', 'utf8');
  assert.ok(!triggerSrc.includes('createVercelCohortShardSyncer'), 'trigger defaultHandler must not wire VERCEL_TOKEN syncer');
  assert.ok(!triggerSrc.includes('VERCEL_TOKEN'), 'trigger must never reference VERCEL_TOKEN');
  assert.ok(triggerSrc.includes('createGitHubActionsRenewalDispatcher'), 'trigger must wire GitHub Actions dispatcher');

  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const calls = [];
  const dispatcher = createGitHubActionsRenewalDispatcher({
    VDSEN_GH_RENEWAL_APP_ID: '101',
    VDSEN_GH_RENEWAL_APP_INSTALLATION_ID: '202',
    VDSEN_GH_RENEWAL_APP_PRIVATE_KEY: privateKey,
  }, async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/app')) return { ok: true, status: 200, json: async () => ({ id: 101, slug: 'test-renewal' }) };
    if (url.includes('/access_tokens')) return { ok: true, status: 201, json: async () => ({ token: 'ghs_ephemeral' }) };
    return { ok: true, status: 204, json: async () => ({}) };
  });
  const payload = {
    operationId: 'T882-OP-0001',
    cohortId: 'cohort-03',
    clientId: 'z82EDPvsCaabfMN3eGAP3rpxeMt1',
    planId: 'plan-test',
    coachUid: 'z82EDPvsCaabfMN3eGAP3rpxeMt1',
    runtimeSha: SHA,
    dispatchAttemptId: crypto.randomUUID(),
  };
  assert.deepEqual(await dispatcher(payload), { ok: false, errorCode: 'DISPATCH_RESERVATION_UNAVAILABLE' });
  assert.equal(calls.length, 0);
  const r = await dispatcher(payload, async ({ actor }) => {
    assert.equal(actor, 'test-renewal[bot]');
    return null;
  });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1].body, { repositories: ['vdsen-ecosistema'], permissions: { actions: 'write' } });
  assert.ok(calls[2].url.endsWith('/repos/vdsenasesoria-svg/vdsen-ecosistema/actions/workflows/vdsen-numeric-pilot.yml/dispatches'));
  assert.equal(calls[2].body.ref, 'codex/client-app-next');
  assert.equal(calls[2].body.inputs.action, 'renew-cohort');
  assert.equal(calls[2].body.inputs.renewal_dispatch_id, payload.dispatchAttemptId);

  const conflict = await dispatcher(payload, async () => {
    assert.equal(calls.length, 5);
    assert.ok(calls[4].url.endsWith('/access_tokens'));
    return 'ACTIVE_PLAN_MISMATCH';
  });
  assert.deepEqual(conflict, { ok: false, errorCode: 'ACTIVE_PLAN_MISMATCH' });
  assert.equal(calls.length, 5, 'a post-token conflict must suppress the workflow POST');
});

test('T882.3: Global concurrency serializes simultaneous requests across different cohorts without discarding pending requests + recovers expired lock', async () => {
  const db = makeFakeDb(makeMultiCohortDocs());
  const dispatched = [];
  const handler = makeHandler({
    db,
    verifyIdToken: async () => ({ uid: 'coach-1' }),
    commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['client-c1', 'client-c2'], inactiveUids: ['client-inact'] }),
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    runtimeSha: SHA,
    clock: () => NOW_ISO,
    dispatchRenewalWorkflow: async (p, guard) => {
      assert.equal(await guard({ actor: 'test-renewal[bot]' }), null);
      dispatched.push(p);
      return { ok: true, dispatched: true };
    },
  });

  // Request 1 (cohort-01) acquires global lock and dispatches
  const res1 = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c1', planId: 'plan-c1-new' } }, res1);
  assert.equal(res1.statusCode, 202);
  assert.equal(res1.body.status, RENEWAL_STATES.QUEUED);
  assert.equal(res1.body.workflowDispatched, true);
  assert.equal(dispatched.length, 1);

  // Request 2 (cohort-02) arrives while cohort-01 holds lock -> QUEUED in pendingQueue (NOT discarded!)
  const res2 = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c2', planId: 'plan-c2-new' } }, res2);
  assert.equal(res2.statusCode, 202);
  assert.equal(res2.body.status, RENEWAL_STATES.QUEUED);
  assert.equal(res2.body.workflowDispatched, false);
  assert.equal(res2.body.queuedBehindOperationId, res1.body.operationId);
  assert.equal(dispatched.length, 1);
  assert.equal(db.store.get('releaseControl/numericPilotGlobalLock').pendingQueue.length, 1);

  // Duplicate of Request 1 while in-flight -> 202 alreadyInProgress, zero duplicate dispatch
  const res1Dup = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c1', planId: 'plan-c1-new' } }, res1Dup);
  assert.equal(res1Dup.statusCode, 202);
  assert.equal(res1Dup.body.alreadyInProgress, true);
  assert.equal(dispatched.length, 1);

  // Excluded client is always rejected
  const resInact = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-inact', planId: 'plan-inact' } }, resInact);
  assert.equal(resInact.statusCode, 200);
  assert.equal(resInact.body.status, 'NOT_COMMERCIALLY_AUTHORIZED');

  // Once the first worker has claimed its dispatch, the usual expired worker lease recovery still applies.
  const { transitionRenewalDispatch } = require('../scripts/pilot/renewal-dispatch.cjs');
  const first = dispatched[0];
  const claim = await transitionRenewalDispatch(db, { ...first, attemptId: first.dispatchAttemptId },
    { type: 'CLAIM', actor: 'test-renewal[bot]', runId: '91' }, () => Date.parse(NOW_ISO));
  assert.equal(claim.state, 'CLAIMED');
  const lock = db.store.get('releaseControl/numericPilotGlobalLock');
  lock.leaseExpiresAt = '2026-11-26T11:00:00Z';
  const op2 = db.store.get('releaseControl/numericPilot/operations/' + res2.body.operationId);
  op2.leaseExpiresAt = '2026-11-26T11:00:00Z';
  const res2Recover = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c2', planId: 'plan-c2-new' } }, res2Recover);
  assert.equal(res2Recover.statusCode, 202);
  assert.equal(res2Recover.body.workflowDispatched, true);
  assert.equal(res2Recover.body.recoveredExpiredLock, true);
  assert.equal(dispatched.length, 2);
});

test('T882.4: Effective STOP fence in Firestore blocks renewals immediately without redeployment + pilot consumed authorization cannot be reused', async () => {
  const docs = makeMultiCohortDocs();
  docs['releaseControl/autoCohortRenewalControl'] = { stopped: true, reason: 'EMERGENCY_STOP_T882' };
  const db = makeFakeDb(docs);
  let dispatches = 0;
  const handler = makeHandler({
    db,
    verifyIdToken: async () => ({ uid: 'coach-1' }),
    commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['client-c1', 'client-c2'], inactiveUids: [] }),
    autoRenewalEnabled: true,
    autoRenewalMode: 'pilot',
    pilotScope: JSON.stringify({
      schema: 'vdsen-auto-renewal-pilot-scope-v1',
      uid: 'client-c1',
      planId: 'plan-c1-new',
      cohortId: 'cohort-01',
      operationId: 'T882-PILOT-SINGLE-1',
      startsAt: '2026-11-26T10:00:00Z',
      expiresAt: '2026-11-27T10:00:00Z',
    }),
    runtimeSha: SHA,
    clock: () => NOW_ISO,
    dispatchRenewalWorkflow: async (_, guard) => {
      assert.equal(await guard({ actor: 'test-renewal[bot]' }), null);
      dispatches++;
      return { ok: true };
    },
  });

  // 1. STOP active -> blocked immediately without touching anything
  const rStop = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c1', planId: 'plan-c1-new', operationId: 'T882-PILOT-SINGLE-1' } }, rStop);
  assert.equal(rStop.statusCode, 200);
  assert.equal(rStop.body.status, 'RENEWAL_STOPPED');
  assert.equal(rStop.body.stoppedEffective, true);
  assert.equal(dispatches, 0);

  // 2. Lift STOP -> pilot succeeds once and marks pilotAuthorization consumed
  db.store.delete('releaseControl/autoCohortRenewalControl');
  const rPilot = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c1', planId: 'plan-c1-new', operationId: 'T882-PILOT-SINGLE-1' } }, rPilot);
  assert.equal(rPilot.statusCode, 202);
  assert.equal(rPilot.body.operationId, 'T882-PILOT-SINGLE-1');
  assert.equal(dispatches, 1);
  assert.equal(db.store.get('releaseControl/numericPilot/pilotAuthorizations/T882-PILOT-SINGLE-1').consumed, true);

  // 3. Reusing consumed pilot authorization fails closed
  const rReuse = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'client-c1', planId: 'plan-c1-new', operationId: 'T882-PILOT-SINGLE-1' } }, rReuse);
  assert.equal(rReuse.statusCode, 200);
  assert.equal(rReuse.body.pilotScopeBlocked, true);
  assert.equal(rReuse.body.pilotScopeReason, 'PILOT_SCOPE_ALREADY_CONSUMED');
  assert.equal(dispatches, 1);
});

test('T882.5: executeRenewCohortOperation preserves five shards and the next queued operation', async () => {
  const store = new Map(Object.entries(makeMultiCohortDocs()));
  store.set('releaseControl/numericPilot/operations/T882-OP-HAPPY', {
    operationId: 'T882-OP-HAPPY', cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1',
    planId: 'plan-c1-new', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, status: 'QUEUED', history: [],
  });
  store.set('releaseControl/numericPilotGlobalLock', {
    activeOperationId: 'T882-OP-HAPPY', version: 1,
    pendingQueue: [{ operationId: 'T882-OP-NEXT', cohortId: 'cohort-02', clientId: 'client-c2', planId: 'plan-c2-new' }],
  });
  let liveAlias = 'dpl_prev_live';
  const rep = await cohortOps.executeRenewCohortOperation({
    operationId: 'T882-OP-HAPPY',
    ...seedClaimedV1(store, 'T882-OP-HAPPY'),
    ...promotionFixture(store, {
      readDoc: async (p) => store.has(p) ? JSON.parse(JSON.stringify(store.get(p))) : null,
      writeDoc: async (p, d) => { store.set(p, JSON.parse(JSON.stringify(d))); },
      loadLiveRoster: async () => makeManifestWithFiveShards('client-c1', 'plan-c1-new', 'cohort-01'),
      currentApp: async () => liveAlias,
      checkNumericGuardOff: async () => makeDisarmedGuardEvidence(),
      baselineState: { production_deployment: 'dpl_off_base' },
      buildDeployment: async ({ cohorts }) => {
        const shardNames = cohorts.flatMap(c => c.envVarNames);
        assert.deepEqual(shardNames, ['VDSEN_NUMERIC_COHORT_1', 'VDSEN_NUMERIC_COHORT_2', 'VDSEN_NUMERIC_COHORT_3', 'VDSEN_NUMERIC_COHORT_4', 'VDSEN_NUMERIC_COHORT_5']);
        return { deploymentId: 'dpl_new_cand', url: 'cand.vercel.app', readyState: 'READY' };
      },
      verifyCandidate: async () => ({ verified: true }),
      promoteDeployment: async ({ deploymentId }) => { liveAlias = deploymentId; return { promoted: true, deploymentId, verifiedPublicPaths: 46 }; },
    }),
  });
  assert.equal(rep.status, 'RENEWED_VERIFIED');
  assert.equal(rep.deploymentId, 'dpl_new_cand');
  assert.equal(rep.effectiveDeploymentProvenance.baselineOffDeployment, 'dpl_off_base');
  assert.equal(rep.effectiveDeploymentProvenance.effectiveDeploymentId, 'dpl_new_cand');
  assert.equal(rep.effectiveDeploymentProvenance.productionAliasDeploymentId, 'dpl_new_cand');
  assert.equal(rep.effectiveDeploymentProvenance.promotionEvidence.verifiedPublicPaths, 46);
  assert.deepEqual(store.get('releaseControl/numericPilot/operations/T882-OP-HAPPY').effectiveDeploymentProvenance, rep.effectiveDeploymentProvenance);
  assert.equal(rep.shardNames.length, 5);
  assert.deepEqual(rep.unaffectedCohortIds, ['cohort-02', 'cohort-03']);
  assert.equal(store.get('releaseControl/numericPilot_cohort_cohort-02').windows['client-c2'].planId, 'plan-c2-old', 'cohort-02 untouched');
  assert.equal(store.get('releaseControl/numericPilotGlobalLock').activeOperationId, null);
  assert.equal(rep.nextQueuedOperationId, 'T882-OP-NEXT');
  assert.equal(store.get('releaseControl/numericPilotGlobalLock').pendingQueue[0].operationId, 'T882-OP-NEXT');
});

test('T882.6: executeRenewCohortOperation — granular rollback on build fail, plan change during deploy, alias change, STOP during renewal, and re-arm fail (never reverts newer promotion)', async () => {
  const runScenario = async (overrides = {}) => {
    const store = new Map(Object.entries(makeMultiCohortDocs()));
    store.set('releaseControl/numericPilot/operations/T882-OP-FAIL', {
      operationId: 'T882-OP-FAIL', cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1',
      planId: 'plan-c1-new', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, status: 'QUEUED', history: [],
    });
    store.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'T882-OP-FAIL', version: 1,
      leaseExpiresAt: '2026-11-26T13:00:00Z', pendingQueue: [{operationId:'T882-OP-NEXT'}] });
    const execution = seedClaimedV1(store, 'T882-OP-FAIL');
    let liveAlias = 'dpl_prev_live';
    let revertedTo = null;
    const baseIo = {
      now: () => NOW_ISO,
      readDoc: async (p) => store.has(p) ? JSON.parse(JSON.stringify(store.get(p))) : null,
      writeDoc: async (p, d) => { store.set(p, JSON.parse(JSON.stringify(d))); },
      loadLiveRoster: async () => makeManifestWithFiveShards('client-c1', 'plan-c1-new', 'cohort-01'),
      currentApp: async () => liveAlias,
      checkNumericGuardOff: async () => makeDisarmedGuardEvidence(),
      baselineState: { production_deployment: 'dpl_off_base' },
      buildDeployment: async () => ({ deploymentId: 'dpl_cand_fail', url: 'cand.vercel.app', readyState: 'READY' }),
      verifyCandidate: async () => ({ verified: true }),
      promoteDeployment: async ({ deploymentId }) => { liveAlias = deploymentId; return { promoted: true, deploymentId, verifiedPublicPaths: 46 }; },
      revertDeployment: async (id) => { revertedTo = id; liveAlias = id; return { restored: true }; },
    };
    const rep = await cohortOps.executeRenewCohortOperation({
      operationId: 'T882-OP-FAIL',
      ...execution,
      ...promotionFixture(store, { ...baseIo, ...overrides(store, () => liveAlias, v => { liveAlias = v; }) },
        (p, value) => {
          if (p.endsWith('/T882-OP-FAIL') && value.status === 'RENEWED_VERIFIED' && value.forceFinalizationFailure) {
            throw new Error('LEDGER_FINALIZATION_FAILED');
          }
        }),
    });
    return { rep, store, getAlias: () => liveAlias, getRevertedTo: () => revertedTo };
  };

  // A. Build failure -> FAILED, zero alias/fence rollback needed, lock released
  const rBuild = await runScenario(() => ({ buildDeployment: async () => { throw new Error('BUILD_CRASH'); } }));
  assert.equal(rBuild.rep.status, 'FAILED');
  assert.equal(rBuild.rep.failedPhase, 'DEPLOYING');
  assert.equal(rBuild.rep.rollbackPerformed, false);
  assert.equal(rBuild.getAlias(), 'dpl_prev_live');
  assert.equal(rBuild.store.get('releaseControl/numericPilotGlobalLock').activeOperationId, null);

  // B. Plan changed during deployment -> FAILED before promotion
  const rPlanDrift = await runScenario((store) => ({
    buildDeployment: async () => {
      store.get('clients/client-c1').activePlanId = 'plan-c1-even-newer';
      return { deploymentId: 'dpl_cand_stale', url: 'cand.vercel.app', readyState: 'READY' };
    },
  }));
  assert.equal(rPlanDrift.rep.status, 'FAILED');
  assert.equal(rPlanDrift.rep.errorCode, 'PLAN_CHANGED_DURING_DEPLOYMENT');
  assert.equal(rPlanDrift.getAlias(), 'dpl_prev_live');

  // Change the plan after the pre-promotion read but before the re-arm.
  const rPostPromoteDrift = await runScenario((store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => {
      setAlias(deploymentId);
      store.get('clients/client-c1').activePlanId = 'plan-c1-after-promote';
      return { promoted: true, deploymentId, verifiedPublicPaths: 46 };
    },
  }));
  assert.equal(rPostPromoteDrift.rep.status, 'ROLLED_BACK_VERIFIED');
  assert.equal(rPostPromoteDrift.getAlias(), 'dpl_prev_live');

  for (const change of ['missing', 'unbound', 'foreign']) {
    const rInvalid = await runScenario((store) => ({
      buildDeployment: async () => {
        if (change === 'missing') store.delete('clients/client-c1');
        if (change === 'unbound') delete store.get('clients/client-c1').activePlanId;
        if (change === 'foreign') store.get('clients/client-c1').coachId = 'other-coach';
        return { deploymentId: 'dpl_cand_invalid', url: 'cand.vercel.app', readyState: 'READY' };
      },
    }));
    assert.equal(rInvalid.rep.status, 'FAILED', change);
    assert.equal(rInvalid.rep.errorCode, 'PLAN_CHANGED_DURING_DEPLOYMENT', change);
    assert.equal(rInvalid.getAlias(), 'dpl_prev_live', change);
  }

  // C. Alias moved concurrently before promote -> FAILED (optimistic concurrency)
  const rAliasMoved = await runScenario((_store, _get, setAlias) => ({
    buildDeployment: async () => {
      setAlias('dpl_other_promotion');
      return { deploymentId: 'dpl_cand_late', url: 'cand.vercel.app', readyState: 'READY' };
    },
  }));
  assert.equal(rAliasMoved.rep.status, 'FAILED');
  assert.equal(rAliasMoved.rep.errorCode, 'OPTIMISTIC_CONCURRENCY_ALIAS_CHANGED');
  assert.equal(rAliasMoved.getAlias(), 'dpl_other_promotion');

  // D. STOP triggered during renewal -> aborts cleanly before promote
  const rStopMid = await runScenario((store) => ({
    buildDeployment: async () => {
      store.set('releaseControl/autoCohortRenewalControl', { stopped: true, reason: 'STOP_MID_BUILD' });
      return { deploymentId: 'dpl_cand_stopped', url: 'cand.vercel.app', readyState: 'READY' };
    },
  }));
  assert.equal(rStopMid.rep.status, 'FAILED');
  assert.equal(rStopMid.rep.errorCode, 'STOP_ACTIVE_DURING_RENEWAL');
  assert.equal(rStopMid.getAlias(), 'dpl_prev_live');

  // E. Re-arm failure after promotion -> ROLLED_BACK_VERIFIED restoring previous deployment & fences
  const rRearmFail = await runScenario(() => ({
    rearmCohortFences: async () => { throw new Error('FIRESTORE_REARM_ERROR'); },
  }));
  assert.equal(rRearmFail.rep.status, 'ROLLED_BACK_VERIFIED');
  assert.equal(rRearmFail.rep.aliasRestored, true);
  assert.equal(rRearmFail.rep.fencesRestored, true);
  assert.equal(rRearmFail.getRevertedTo(), 'dpl_prev_live');
  assert.equal(rRearmFail.getAlias(), 'dpl_prev_live');

  // F. Post-promotion failure when a NEWER promotion already moved alias -> NEVER reverts newer promotion
  const rNewerProm = await runScenario((_store, _get, setAlias) => ({
    rearmCohortFences: async () => {
      setAlias('dpl_newer_legit_prod');
      throw new Error('REARM_AFTER_NEWER_PROMO');
    },
  }));
  assert.equal(rNewerProm.rep.status, 'ROLLBACK_REQUIRED');
  assert.equal(rNewerProm.rep.rollbackSkippedNewerPromotion, true);
  assert.equal(rNewerProm.getRevertedTo(), null);
  assert.equal(rNewerProm.getAlias(), 'dpl_newer_legit_prod');
  assert.equal(rNewerProm.store.get('releaseControl/numericPilotGlobalLock').status, 'ROLLBACK_REQUIRED');
  assert.deepEqual(rNewerProm.store.get('releaseControl/numericPilotGlobalLock').pendingQueue, [{operationId:'T882-OP-NEXT'}]);

  const versioned = await runScenario(store => {
    const lockPath = 'releaseControl/numericPilotGlobalLock';
    const name = p => 'projects/vdsen-ecosistema/databases/(default)/documents/' + p;
    return {
      readVersion: async p => ({ name: name(p), updateTime: p === lockPath ? 'lock-v1' : 'fence-v1',
        fields: cohortOps.toFsFields(store.get(p) || {}) }),
      commitVersion: async writes => {
        const lockWrite = writes.find(w => w.update.name === name(lockPath));
        assert.equal(lockWrite.currentDocument.updateTime, 'lock-v1');
        assert.ok(writes.slice(0, 3).every(w => w.currentDocument.updateTime === 'fence-v1'));
        throw new Error('STALE_FENCE_VERSION');
      },
    };
  });
  assert.equal(versioned.rep.status, 'ROLLED_BACK_VERIFIED');
  assert.equal(versioned.rep.errorCode, 'STALE_FENCE_VERSION');
  assert.equal(versioned.rep.fencesRestored, true);
  assert.equal(versioned.store.get('releaseControl/numericPilot_cohort_cohort-01').windows['client-c1'].planId, 'plan-c1-old');

  for (const restoreConflict of [false, true]) {
    const num = 'releaseControl/numericPilot_cohort_cohort-01';
    const r = await runScenario((store, _getAlias, setAlias) => ({
      writeDoc: async (p, value) => {
        store.set(p, value);
        if (p === 'coaches/coach-1') {
          store.get('releaseControl/numericPilot/operations/T882-OP-FAIL').forceFinalizationFailure = true;
        }
      },
      revertDeployment: async id => {
        setAlias(id);
        if (restoreConflict) store.get(num).concurrentField = 'preserve';
        return { restored: true };
      },
    }));
    assert.equal(r.rep.status, restoreConflict ? 'ROLLBACK_REQUIRED' : 'ROLLED_BACK_VERIFIED');
    assert.equal(r.rep.fencesRestored, !restoreConflict);
    assert.equal(r.store.get(num).concurrentField, restoreConflict ? 'preserve' : undefined);
  }

  const verifyFailed = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => { setAlias(deploymentId); },
    verifyPromotion: async () => { throw new Error('VERIFY_PUBLIC_BYTES_FAILED'); },
  }));
  assert.equal(verifyFailed.rep.status, 'ROLLED_BACK_VERIFIED');
  assert.equal(verifyFailed.getAlias(), 'dpl_prev_live');
  const lostAck = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => { setAlias(deploymentId); throw new Error('PROMOTION_TIMEOUT'); },
  }));
  assert.equal(lostAck.rep.status, 'ROLLBACK_REQUIRED');
  assert.equal(lostAck.getRevertedTo(), null);
  assert.equal(lostAck.store.get('releaseControl/numericPilotGlobalLock').status, 'ROLLBACK_REQUIRED');
  const incomplete = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => { setAlias(deploymentId); return {}; },
  }));
  assert.equal(incomplete.rep.status, 'ROLLED_BACK_VERIFIED');
  const unexpected = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async () => { setAlias('dpl_foreign'); throw new Error('TIMEOUT'); },
  }));
  assert.equal(unexpected.rep.status, 'ROLLBACK_REQUIRED');
  assert.equal(unexpected.getRevertedTo(), null);
  const noChange = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => { setAlias(deploymentId); },
    verifyPromotion: async () => { throw new Error('VERIFY_PUBLIC_BYTES_FAILED'); },
    revertDeployment: async () => ({ restored: true }),
  }));
  assert.equal(noChange.rep.status, 'ROLLBACK_REQUIRED');
  const lostLock = await runScenario((store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => {
      setAlias(deploymentId);
      store.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'other-op', version: 2 });
      throw new Error('TIMEOUT');
    },
  }));
  assert.equal(lostLock.rep.status, 'ROLLBACK_REQUIRED');
  assert.equal(lostLock.getRevertedTo(), null);
  const denied = await runScenario((_store, _get, setAlias) => ({
    promoteDeployment: async ({ deploymentId }) => { setAlias(deploymentId); },
    verifyPromotion: async () => { throw new Error('VERIFY_PUBLIC_BYTES_FAILED'); },
    revertDeployment: async () => { throw new Error('PERMISSION_DENIED'); },
  }));
  assert.equal(denied.rep.status, 'ROLLBACK_REQUIRED');
});

test('T882.7: Workflow contract & invocation authorization for renew-cohort + App Coach truthful states', () => {
  const wf = fs.readFileSync('.github/workflows/vdsen-numeric-pilot.yml', 'utf8');
  assert.ok(wf.includes('- renew-cohort'), 'workflow must expose renew-cohort action');
  assert.ok(wf.includes("inputs.action == 'renew-cohort'"), 'workflow must route renew-cohort');
  assert.ok(wf.includes("inputs.action == 'stop' && 'vdsen-numeric-pilot-stop'"), 'STOP must stay in its independent priority group');

  assert.throws(() => pilotOps.invocation({
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema',
    GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_RUN_ATTEMPT: '1',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false',
  }, 'renew-cohort'), /NUMERIC_PILOT_RENEW_DISABLED/);

  const auth = pilotOps.invocation({
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema',
    GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_RUN_ATTEMPT: '1',
    VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
    VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'true',
  }, 'renew-cohort');
  assert.equal(auth.authorized, true);

  // App Coach status renderer never claims active for QUEUED/DEPLOYING/STOPPED
  const coachHtml = fs.readFileSync('vdsen-coach.html', 'utf8');
  const m = coachHtml.match(/function _renderPlanEngineSyncStatus\(syncRes\) \{[\s\S]*?\n  \}/);
  assert.ok(m, '_renderPlanEngineSyncStatus must exist in vdsen-coach.html');
  const render = new Function('syncRes', m[0] + '\nreturn _renderPlanEngineSyncStatus(syncRes);');
  assert.equal(render({ status: 'QUEUED', engineState: 'AUTHORIZATION_PREPARING', numericApplyAuthorized: false }).code, 'AUTHORIZATION_PREPARING');
  assert.equal(render({ status: 'DEPLOYING', numericApplyAuthorized: false }).code, 'AUTHORIZATION_PREPARING');
  assert.equal(render({ status: 'RENEWAL_STOPPED', engineState: 'AUTHORIZATION_PENDING', numericApplyAuthorized: false }).code, 'AUTHORIZATION_PENDING');
  assert.equal(render({ status: 'FAILED', retryable: true, numericApplyAuthorized: false }).label.includes('reintentar'), true);
  assert.equal(render({ status: 'RENEWED_VERIFIED', engineState: 'MOTOR_INTEGRATED_AUTHORIZED', numericApplyAuthorized: true }).code, 'MOTOR_INTEGRATED_AUTHORIZED');
});

test('T883-B.1 & B.3: Stale lock fencing token (expired lease / higher version) blocks promotion + independent workflow verification rejects spoofed requester', async () => {
  // B1: Spoofed requester coachId mismatch against persisted operation fails before any build
  const store1 = new Map(Object.entries(makeMultiCohortDocs()));
  store1.set('releaseControl/numericPilot/operations/T883-OP-B1', {
    operationId: 'T883-OP-B1', cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1',
    planId: 'plan-c1-new', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, status: 'QUEUED', lockVersion: 2, history: [],
  });
  store1.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'T883-OP-B1', version: 2, leaseExpiresAt: '2026-11-26T12:30:00Z', pendingQueue: [] });
  await assert.rejects(() => cohortOps.executeRenewCohortOperation({
    operationId: 'T883-OP-B1',
    cohortId: 'cohort-01',
    coachId: 'coach-intruder',
    io: {
      now: () => NOW_ISO,
      readDoc: async (p) => store1.has(p) ? JSON.parse(JSON.stringify(store1.get(p))) : null,
      writeDoc: async (p, d) => { store1.set(p, JSON.parse(JSON.stringify(d))); },
    },
  }), /OPERATION_REQUESTER_MISMATCH/);

  // B3: Another operation acquired higher fencing version while build ran -> STALE_LOCK_FENCING_ABORT before promotion!
  const store2 = new Map(Object.entries(makeMultiCohortDocs()));
  store2.set('releaseControl/numericPilot/operations/T883-OP-STALE', {
    operationId: 'T883-OP-STALE', cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1',
    planId: 'plan-c1-new', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, status: 'QUEUED', lockVersion: 5, history: [],
  });
  store2.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'T883-OP-STALE', version: 5, leaseExpiresAt: '2026-11-26T12:30:00Z', pendingQueue: [] });
  let promotedCalled = false;
  const repStale = await cohortOps.executeRenewCohortOperation({
    operationId: 'T883-OP-STALE',
    ...seedClaimedV1(store2, 'T883-OP-STALE'),
    db: mapTransactions(store2),
    io: {
      now: () => NOW_ISO,
      readDoc: async (p) => store2.has(p) ? JSON.parse(JSON.stringify(store2.get(p))) : null,
      writeDoc: async (p, d) => { store2.set(p, JSON.parse(JSON.stringify(d))); },
      loadLiveRoster: async () => makeManifestWithFiveShards('client-c1', 'plan-c1-new', 'cohort-01'),
      currentApp: async () => 'dpl_prev_live',
      checkNumericGuardOff: async () => makeDisarmedGuardEvidence(),
      baselineState: { production_deployment: 'dpl_off_base' },
      buildDeployment: async () => {
        // Simulate lease expiry & another operation taking version 6!
        store2.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'T883-OP-NEWER', version: 6, leaseExpiresAt: '2026-11-26T12:45:00Z', pendingQueue: [] });
        return { deploymentId: 'dpl_cand_stale_fence', url: 'cand.vercel.app', readyState: 'READY' };
      },
      verifyCandidate: async () => ({ verified: true }),
      promoteDeployment: async () => { promotedCalled = true; return { promoted: true }; },
    },
  });
  assert.equal(promotedCalled, false, 'Stale operation must NEVER promote after losing fencing lock');
  assert.equal(repStale.status, 'FAILED');
  assert.equal(repStale.errorCode, 'STALE_LOCK_FENCING_ABORT');
});

test('T883-B.4 & B.5 & B.6: Authenticated status polling endpoint enforces Coach+client isolation + Coach HTML exposes B4/B5/B6 safely', async () => {
  const docs = makeMultiCohortDocs();
  docs['releaseControl/numericPilot/operations/T883-OP-POLL'] = {
    operationId: 'T883-OP-POLL',
    status: 'RENEWED_VERIFIED',
    cohortId: 'cohort-01',
    clientId: 'client-c1',
    coachUid: 'coach-1',
    planId: 'plan-c1-new',
    pidCount: 1,
    deploymentId: 'dpl_verified_99',
    workflowRunId: '777888',
    updatedAt: NOW_ISO,
  };
  const db = makeFakeDb(docs);
  const statusHandler = planSync.makeStatusHandler({
    db,
    verifyIdToken: async (tok) => ({ uid: tok === 'tok-coach-1' ? 'coach-1' : 'coach-other' }),
  });

  // Unauthenticated -> 401
  const rUnauth = makeRes();
  await statusHandler({ method: 'GET', headers: {}, query: { operationId: 'T883-OP-POLL', clientId: 'client-c1' } }, rUnauth);
  assert.equal(rUnauth.statusCode, 401);

  // Another Coach -> 403 CLIENT_NOT_OWNED
  const rOther = makeRes();
  await statusHandler({ method: 'GET', headers: { authorization: 'Bearer tok-coach-other' }, query: { operationId: 'T883-OP-POLL', clientId: 'client-c1' } }, rOther);
  assert.equal(rOther.statusCode, 403);

  // Owner Coach -> 200 with verified status
  const rOwner = makeRes();
  await statusHandler({ method: 'GET', headers: { authorization: 'Bearer tok-coach-1' }, query: { operationId: 'T883-OP-POLL', clientId: 'client-c1' } }, rOwner);
  assert.equal(rOwner.statusCode, 200);
  assert.equal(rOwner.body.schema, 'vdsen-plan-activation-status-v1');
  assert.equal(rOwner.body.status, 'RENEWED_VERIFIED');
  assert.equal(rOwner.body.engineState, 'MOTOR_INTEGRATED_AUTHORIZED');
  assert.equal(rOwner.body.numericApplyAuthorized, true);
  assert.equal(rOwner.body.deploymentId, 'dpl_verified_99');

  docs['clients/client-c1'].activePlanId = 'plan-c1-replaced';
  const rSuperseded = makeRes();
  await statusHandler({ method: 'GET', headers: { authorization: 'Bearer tok-coach-1' }, query: { operationId: 'T883-OP-POLL', clientId: 'client-c1' } }, rSuperseded);
  assert.equal(rSuperseded.body.status, 'SUPERSEDED');
  assert.equal(rSuperseded.body.numericApplyAuthorized, false);

  // Coach HTML static checks for B4/B5/B6
  const coachHtml = fs.readFileSync('vdsen-coach.html', 'utf8');
  assert.ok(coachHtml.includes('function _pollPlanEngineSyncStatus('), 'B4 polling function must exist');
  assert.ok(coachHtml.includes('check=plan-activation-status'), 'B4 polling must call authenticated status endpoint');
  assert.ok(coachHtml.includes('pilotTargetPlanId'), 'B5 deterministic pilot planId support must exist');
  assert.ok(coachHtml.includes('function _vdsenCheckCohortShards('), 'B6 built-in cohort-shard diagnostic must exist');
});

test('T883-RO.1 Read-only Vercel Firestore IAM (7 PERMISSION_DENIED) blocks dispatch without a durable reservation', async () => {
  const db = makeFakeDb(makeMultiCohortDocs());
  db.runTransaction = async () => {
    const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.');
    err.code = 7;
    throw err;
  };
  const dispatched = [];
  const handler = makeHandler({
    db,
    verifyIdToken: async () => ({ uid: 'coach-1' }),
    autoRenewalEnabled: true,
    autoRenewalMode: 'pilot',
    pilotScope: {
      schema: 'vdsen-auto-renewal-pilot-scope-v1',
      uid: 'client-c1',
      planId: 'plan-c1-new',
      cohortId: 'cohort-01',
      operationId: 'T883-RO-PILOT-20261126',
      startsAt: '2026-11-26T00:00:00Z',
      expiresAt: '2026-11-28T00:00:00Z',
    },
    commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['client-c1', 'client-c2'], inactiveUids: [] }),
    clock: () => '2026-11-26T12:00:00Z',
    dispatchRenewalWorkflow: async (p) => { dispatched.push(p); return { ok: true, workflow: 'vdsen-numeric-pilot.yml', ref: 'codex/client-app-next' }; },
  });
  const res = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { action: 'plan-activation-sync', clientId: 'client-c1', planId: 'plan-c1-new' } }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.status, 'AUTHORIZATION_PENDING');
  assert.equal(res.body.errorCode, 'DISPATCH_RESERVATION_UNAVAILABLE');
  assert.equal(res.body.numericApplyAuthorized, false);
  assert.equal(dispatched.length, 0);
  assert.equal(db.store.has('releaseControl/numericPilot/operations/T883-RO-PILOT-20261126'), false);
});

test('T883-RO.2 the worker cannot bootstrap without a durable claim', async () => {
  const store = new Map(Object.entries(makeMultiCohortDocs()));
  const before = structuredClone(store);
  await assert.rejects(cohortOps.executeRenewCohortOperation({
    operationId: 'T883-RO-PILOT-20261126', cohortId: 'cohort-01', runtimeSha: SHA,
    coachId: 'coach-1', clientId: 'client-c1', planId: 'plan-c1-new', expiresAt: EXP_ISO, runId: '99887766',
    io: {
      readDoc: async p => store.get(p) || null,
      writeDoc: async () => assert.fail('The worker cannot write without a claim'),
      buildDeployment: async () => assert.fail('The worker cannot build without a claim'),
    },
  }), /DISPATCH_CLAIM_REQUIRED/);
  assert.deepEqual(store, before);
});

test('V1 expired historical reservation blocks another client before writes and dispatch', async () => {
  const db = makeFakeDb(makeMultiCohortDocs());
  const lockPath = 'releaseControl/numericPilotGlobalLock', operationId = 'historical-v1-operation';
  db.store.set(lockPath, { activeOperationId: operationId, status: 'REQUESTED', version: 7,
    leaseExpiresAt: '2026-11-26T11:00:00Z', pendingQueue: [] });
  db.store.set('releaseControl/numericPilot/operations/' + operationId, {
    operationId, status: 'REQUESTED', lockVersion: 7, history: [{ state: 'REQUESTED' }],
  });
  const before = structuredClone(db.store);
  const handler = makeHandler({ db, verifyIdToken: async () => ({ uid: 'coach-1' }),
    runtimeSha: SHA, clock: () => NOW_ISO, autoRenewalEnabled: true, autoRenewalMode: 'general',
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema',
      activeUids: ['client-c2'], inactiveUids: [] },
    dispatchRenewalWorkflow: () => assert.fail('An expired historical reservation cannot enable a POST'), log() {},
  });
  const response = makeRes();
  await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' },
    body: { clientId: 'client-c2', planId: 'plan-c2-new' } }, response);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.errorCode, 'DISPATCH_RECONCILIATION_REQUIRED');
  assert.deepEqual(db.store, before);
});

test('V1 executor rejects a refreshed unclaimed attempt and a different run before effects', async () => {
  const operationId = 'synthetic-v1-claimed';
  const opPath = 'releaseControl/numericPilot/operations/' + operationId;
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  for (const state of ['SENDING', 'CLAIMED']) {
    const store = new Map(Object.entries(makeMultiCohortDocs()));
    store.set(opPath, { operationId, cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1', planId: 'plan-c1-new',
      runtimeSha: SHA, startsAt: NOW_ISO, expiresAt: EXP_ISO, status: 'REQUESTED', history: [] });
    store.set(lockPath, { activeOperationId: operationId, status: 'REQUESTED', version: 7, pendingQueue: [] });
    const { dispatchClaim } = seedClaimedV1(store, operationId);
    const path = opPath + '/dispatchAttempts/' + dispatchClaim.attemptId;
    store.get(path).state = state;
    const runId = state === 'SENDING' ? dispatchClaim.runId : '87';
    const before = structuredClone(store);
    await assert.rejects(cohortOps.executeRenewCohortOperation({
      operationId, runId, dispatchClaim: { ...dispatchClaim, runId },
      io: { now: () => NOW_ISO, readDoc: async p => store.get(p) || null,
        writeDoc: () => assert.fail('No ledger writes without the matching claim'),
        buildDeployment: () => assert.fail('No build without the matching claim') },
    }), /DISPATCH_CLAIM_REQUIRED/);
    assert.deepEqual(store, before);
  }
});

test('T883-A: renewal fails closed and rolls back when promotion lacks effective-deployment surface evidence', async () => {
  const store = new Map(Object.entries(makeMultiCohortDocs()));
  store.set('releaseControl/numericPilot/operations/T883-PROVENANCE', {
    operationId: 'T883-PROVENANCE', cohortId: 'cohort-01', clientId: 'client-c1', coachUid: 'coach-1',
    planId: 'plan-c1-new', runtimeSha: SHA, startsAt: '2026-11-26T05:15:00Z', expiresAt: EXP_ISO, status: 'QUEUED', history: [],
  });
  store.set('releaseControl/numericPilotGlobalLock', { activeOperationId: 'T883-PROVENANCE', version: 1, pendingQueue: [] });
  let liveAlias = 'dpl_previous_effective';
  const rep = await cohortOps.executeRenewCohortOperation({
    operationId: 'T883-PROVENANCE',
    ...seedClaimedV1(store, 'T883-PROVENANCE'),
    ...promotionFixture(store, {
      readDoc: async (p) => store.has(p) ? JSON.parse(JSON.stringify(store.get(p))) : null,
      writeDoc: async (p, d) => { store.set(p, JSON.parse(JSON.stringify(d))); },
      loadLiveRoster: async () => makeManifestWithFiveShards('client-c1', 'plan-c1-new', 'cohort-01'),
      currentApp: async () => liveAlias,
      checkNumericGuardOff: async () => makeDisarmedGuardEvidence(),
      baselineState: { production_deployment: 'dpl_off_baseline' },
      buildDeployment: async () => ({ deploymentId: 'dpl_candidate_effective', url: 'cand.vercel.app', readyState: 'READY' }),
      verifyCandidate: async () => ({ verified: true }),
      promoteDeployment: async ({ deploymentId }) => { liveAlias = deploymentId; return { promoted: true, deploymentId }; },
      revertDeployment: async (deploymentId) => { liveAlias = deploymentId; return { restored: true, deploymentId }; },
    }),
  });
  assert.equal(rep.status, 'ROLLED_BACK_VERIFIED');
  assert.equal(rep.errorCode, 'PROMOTION_SURFACE_EVIDENCE_MISSING');
  assert.equal(liveAlias, 'dpl_previous_effective');
  assert.equal(store.get('releaseControl/numericPilot/operations/T883-PROVENANCE').effectiveDeploymentProvenance, undefined);
});

const promotionCases = require('./helpers/renewal-promotion-matrix.cjs').promotionMatrix('V1', async (_t, { candidate, previous }) => {
  let now = Date.parse(NOW_ISO);
  const store = new Map(Object.entries(makeMultiCohortDocs())), db = mapTransactions(store);
  const operationId = 'v1-matrix-operation', cohortId = 'cohort-01';
  store.set('releaseControl/numericPilot/operations/' + operationId, { operationId, cohortId, clientId: 'client-c1',
    coachUid: 'coach-1', planId: 'plan-c1-new', runtimeSha: SHA, startsAt: NOW_ISO,
    expiresAt: new Date(Date.now() + 86400000).toISOString(), status: 'QUEUED', history: [] });
  store.set('releaseControl/numericPilotGlobalLock', { activeOperationId: operationId, version: 7,
    leaseExpiresAt: new Date(now + 15 * 60000).toISOString(), pendingQueue: [] });
  const execution = seedClaimedV1(store, operationId);
  return { operationId, db, get: key => store.get(key), clock: () => now, advance: ms => { now += ms; },
    run: ({ provider, onBuild, onProbe, verify }) => cohortOps.executeRenewCohortOperation({
      db, operationId, ...execution,
      io: { now: () => new Date(now).toISOString(), provider, currentApp: provider.currentAlias, verifyPromotion: verify,
        readDoc: async key => structuredClone(store.get(key)), writeDoc: async (key, data) => { store.set(key, structuredClone(data)); },
        loadLiveRoster: async () => makeManifestWithFiveShards('client-c1', 'plan-c1-new', cohortId),
        checkNumericGuardOff: async () => makeDisarmedGuardEvidence(), baselineState: { production_deployment: previous },
        buildDeployment: async () => { onBuild(); return { deploymentId: candidate }; },
        verifyCandidate: async () => onProbe(),
      },
    }),
  };
});
for (const { name, run } of promotionCases) test(name, run);
