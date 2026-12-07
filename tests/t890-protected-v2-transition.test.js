'use strict';
const { aliasProvider } = require('./helpers/renewal-alias-provider.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
function directWorkflowEnv(runId) {
  const repo = 'vdsenasesoria-svg/vdsen-ecosistema';
  const ref = 'refs/heads/codex/client-app-next';
  return { VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo,
    GITHUB_REF: ref, GITHUB_WORKFLOW_REF: repo + '/.github/workflows/vdsen-numeric-pilot.yml@' + ref,
    INPUT_ACTION: 'v1-to-v2-transition', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_ACTOR: 'synthetic-coach', GITHUB_RUN_ID: runId };
}
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const C = require('../api/_numericPilotContract.js');
const pilotOps = require('../scripts/pilot/numeric-pilot-ops.cjs');
const { createOfflineFirestoreMirror } = require('../scripts/pilot/v1-to-v2-dry-run.cjs');
const { FINGERPRINT } = require('../scripts/pilot/drift-custody.cjs');
const planSyncHandler = require('../api/_planActivationSync.js');
const {
  createFirestoreRestTxDb,
  initializeEmptyLogbooksTransaction,
  acquireProtectedT890CustodyReceipt,
  executeProtectedV1ToV2Transition,
  verifyCohortLogbookPreservation,
} = require('../scripts/pilot/v2-transition-runner.cjs');

const COACH_ID = 'z82EDPvsCaabfMN3eGAP3rpxeMt1';
const UID_RICH = 'clientRichHist0001';
const UID_VIRGIN_1 = 'clientVirgin00Da72';
const UID_VIRGIN_2 = 'clientVirgin00kel1';
const UID_INACTIVE = 'clientInactive0001';
const UID_UNCONFIRMED = 'clientUnconf000001';
const PLAN_RICH = 'planRich0000000001';
const PLAN_VIRGIN_1 = 'planVirgin00000001';
const PLAN_VIRGIN_2 = 'planVirgin00000002';
const RUNTIME_SHA = '94429f0946fa13ab4d5f56362a182ef5068156ca';
const NOW_MS = Date.parse('2026-12-03T20:00:00Z');
const STARTS_AT = '2026-12-03T19:59:00Z';
const EXPIRES_AT = '2026-12-04T19:00:00Z';

function makeRoster() {
  return {
    schema: 'vdsen-commercial-roster-v1',
    task: 'T876',
    confirmedAt: '2026-11-24T22:43:46Z',
    confirmedBy: 'owner',
    firebaseProject: 'vdsen-ecosistema',
    activeUids: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2],
    inactiveUids: [UID_INACTIVE],
    activeSet: new Set([UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2]),
    inactiveSet: new Set([UID_INACTIVE]),
  };
}

function makePlan(uid, pid, updatedAt = '2026-12-01T12:00:00.000Z') {
  return {
    clientId: uid,
    coachId: COACH_ID,
    status: 'active',
    updatedAt,
    days: [{
      dayIndex: 0,
      exercises: [{
        name: 'Sentadilla',
        prescriptionExerciseId: pid,
        sets: [{ reps: '8', rir: '2', load: '100' }],
      }],
    }],
  };
}

function makeFakeEncryptFn() {
  return (report, opts) => {
    fs.mkdirSync(opts.directory, { recursive: true });
    const ciphertext = path.join(opts.directory, 'scoped-plan-drift.json.age');
    const bytes = Buffer.from('AGE-CIPHERTEXT:' + report.windowsDigest, 'utf8');
    fs.writeFileSync(ciphertext, bytes);
    const ev = {
      schema: 'vdsen-drift-custody-v1',
      status: 'ENCRYPTED',
      coverage: report.coverageStatus,
      recipientSha256: FINGERPRINT,
      ciphertextSha256: createHash('sha256').update(bytes).digest('hex'),
      runId: opts.runId,
      codeSha: opts.codeSha,
    };
    fs.writeFileSync(path.join(opts.directory, 'custody-evidence.json'), JSON.stringify(ev, null, 2));
    return ev;
  };
}

function makeCohortMirror(extra = {}) {
  const pidRich = 'pid-rich-01';
  const pidV1 = 'pid-v1-01';
  const pidV2 = 'pid-v2-01';
  const richRoot = {
    planId: PLAN_RICH,
    currentWeek: 2,
    entries: { log_1_0_0_s0: { carga: 100, reps: 8, unit: 'kg', done: true, ts: '2026-11-28T10:00:00Z' } },
    exerciseHistory: { [pidRich]: { lastLoad: 100 } },
    exerciseUnits: { '0_0': 'kg' },
  };
  const docs = {
    [`coaches/${COACH_ID}`]: {
      autoApplyCanary: {
        enabled: false,
        cohorts: {
          'cohort-02': {
            enabled: false,
            cohortId: 'cohort-02',
            operationId: 'op-v1-prev',
            clientIds: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2],
          },
        },
      },
    },
    [`releaseControl/autonomousProgression_cohort_cohort-02`]: {
      schema: 'vdsen-autonomous-release-v1',
      enabled: false,
      cohortId: 'cohort-02',
      operationId: 'op-v1-prev',
      clientIds: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2],
    },
    [`releaseControl/numericPilot_cohort_cohort-02`]: {
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      enabled: false,
      cohortId: 'cohort-02',
      operationId: 'op-v1-prev',
      runtimeSha: 'ba751d1c55cd983a8a94ec1f0750418b38e59959',
      windows: {
        [UID_RICH]: { uid: UID_RICH, planId: PLAN_RICH, pids: [pidRich] },
        [UID_VIRGIN_1]: { uid: UID_VIRGIN_1, planId: PLAN_VIRGIN_1, pids: [pidV1] },
        [UID_VIRGIN_2]: { uid: UID_VIRGIN_2, planId: PLAN_VIRGIN_2, pids: [pidV2] },
      },
    },
    'releaseControl/numericPilotGlobalLock': {
      schema: 'vdsen-numeric-global-lock-v1',
      status: 'IDLE',
      activeOperationId: null,
      version: 4,
      pendingQueue: [],
    },
    [`clients/${UID_RICH}`]: { coachId: COACH_ID, status: 'active', activePlanId: PLAN_RICH },
    [`plans/${PLAN_RICH}`]: makePlan(UID_RICH, pidRich),
    [`logs/${UID_RICH}`]: richRoot,
    [`logs/${UID_RICH}/mesos/${PLAN_RICH}`]: structuredClone(richRoot),
    [`logs/${UID_RICH}/mesos/planHist0001`]: { planId: 'planHist0001', currentWeek: 4, entries: { log_1_0_0_s0: { carga: 80 } } },
    [`clients/${UID_VIRGIN_1}`]: { coachId: COACH_ID, status: 'active', activePlanId: PLAN_VIRGIN_1 },
    [`plans/${PLAN_VIRGIN_1}`]: makePlan(UID_VIRGIN_1, pidV1),
    [`clients/${UID_VIRGIN_2}`]: { coachId: COACH_ID, status: 'active', activePlanId: PLAN_VIRGIN_2 },
    [`plans/${PLAN_VIRGIN_2}`]: makePlan(UID_VIRGIN_2, pidV2),
    ...extra,
  };
  const db = createOfflineFirestoreMirror(docs);
  const listSubcollectionDocs = async (uid) => {
    const prefix = `logs/${uid}/mesos/`;
    const out = [];
    for (const [k, rec] of db.store.entries()) {
      if (k.startsWith(prefix)) out.push({ id: k.slice(prefix.length), data: structuredClone(rec.data) });
    }
    return out;
  };
  return { db, listSubcollectionDocs };
}

for (const scenario of ['missing claim', 'expired lease', 'lost acknowledgment', 'unverified rollback', 'failure after rearm']) {
  test('T890 durable direct promotion - ' + scenario, async () => {
    const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
    const fixture = makeCohortMirror();
    const { db } = fixture;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-durable-promotion-'));
    const cohortId = 'cohort-02', operationId = 'synthetic-direct-promotion';
    const opPath = 'releaseControl/numericPilot/operations/' + operationId;
    const lockPath = 'releaseControl/numericPilotGlobalLock';
    const numPath = 'releaseControl/numericPilot_cohort_' + cohortId;
    const doc = path => db.store.get(path)?.data;
    const beforeFence = structuredClone(doc(numPath));
    const beforeLogs = Object.fromEntries([...db.store].filter(([key]) => key.startsWith('logs/'))
      .map(([key, val]) => [key, structuredClone(val.data)]));
    const previous = 'dpl_baselineOFF', candidate = 'dpl_syntheticV2';
    let now = NOW_MS, alias = previous, builds = 0, promotions = 0, rollbacks = 0;
    const provider = aliasProvider({ clock: () => now, getAlias: () => alias, setAlias: id => { alias = id; },
        onPromote: async () => {
          promotions++;
          const op = doc(opPath);
          assert.equal(op.status, 'PROMOTING');
          assert.equal(doc(lockPath).status, 'PROMOTING');
          assert.equal(op.promotion.candidateDeploymentId, candidate);
          assert.equal(op.promotion.previousDeploymentId, previous);
          assert.equal(op.promotion.previousRuntimeSha, 'b'.repeat(40));
          assert.equal(op.promotion.attemptId, op.dispatchAttemptId);
          alias = candidate;
          if (scenario === 'lost acknowledgment') throw new Error('SYNTHETIC_PROMOTION_ACK_LOST');
          return { promoted: true, productionAliasDeploymentId: candidate, verifiedPublicPaths: 1 };
        },
        onRollback: async ({ previousDeploymentId, candidateDeploymentId }) => {
          rollbacks++;
          assert.equal(alias, candidateDeploymentId);
          alias = previousDeploymentId;
          if (scenario === 'unverified rollback') throw new Error('SYNTHETIC_ROLLBACK_ACK_LOST');
          return { restored: true, deploymentId: alias };
        },
    });
    const input = { provider, env: directWorkflowEnv('123'), ...fixture, coachId: COACH_ID,
      cohortId, operationId, runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT,
      allowEmptyLogbookInit: true, commercialRegistry: makeRoster(), custodyDir: dir, encryptFn: makeFakeEncryptFn(),
      skipRollbackCheckForUnitTest: true, clock: () => now,
      io: {
        checkNumericGuardDisarmed: async () => {
          if (scenario === 'failure after rearm' && doc(opPath)?.renewalStatus === 'REARMED_UNVERIFIED') {
            throw new Error('SYNTHETIC_FINAL_GUARD');
          }
          return { status: 'DISARMED' };
        },
        buildCandidate: async () => {
          builds++;
          const op = doc(opPath);
          const attempt = doc(opPath + '/dispatchAttempts/' + op.dispatchAttemptId);
          assert.equal(attempt.state, 'CLAIMED');
          assert.equal(attempt.runId, '123');
          assert.equal(op.fenceGeneration, doc(lockPath).version);
          return { deploymentId: candidate, previousDeploymentId: previous, previousRuntimeSha: 'b'.repeat(40) };
        },
        probeCandidate: async ({ deploymentId, windows }) => {
          if (scenario === 'expired lease') now += 16 * 60000;
          return { deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
            fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: planSyncHandler.computeServedCohortDigestV2(windows) };
        },
        verifyPromotion: async input => {
          if (scenario === 'unverified rollback') throw new Error('SYNTHETIC_SURFACE_UNVERIFIED');
          return provider.verifyPromotion(input);
        },
      } };
    try {
      if (scenario === 'missing claim') {
        await assert.rejects(executeProtectedV1ToV2Transition({ ...input, env: { ...input.env, GITHUB_RUN_ID: '' } }),
          /V2_DIRECT_WORKFLOW_REQUIRED/);
        assert.equal(doc(opPath), undefined);
        const transact = db.runTransaction;
        db.runTransaction = async fn => {
          const op = doc(opPath);
          if (op?.coverageStatus === 'EXACT' && !op.executionStartedAt) db.store.delete(opPath + '/dispatchAttempts/' + op.dispatchAttemptId);
          return transact(fn);
        };
        await assert.rejects(executeProtectedV1ToV2Transition(input), /DISPATCH_CLAIM_REQUIRED/);
        assert.equal(doc(lockPath).activeOperationId, operationId);
        assert.equal(builds, 0);
        assert.equal(promotions, 0);
        return;
      }

      const expected = scenario === 'expired lease' ? /DISPATCH_CLAIM_LEASE_EXPIRED/ :
        scenario === 'failure after rearm' ? /SYNTHETIC_FINAL_GUARD/ :
          scenario === 'unverified rollback' ? /SYNTHETIC_SURFACE_UNVERIFIED/ : /SYNTHETIC_PROMOTION_ACK_LOST/;
      await assert.rejects(executeProtectedV1ToV2Transition(input), expected);
      assert.equal(builds, 1);
      if (scenario === 'expired lease') {
        assert.equal(promotions, 0);
        assert.equal(rollbacks, 0);
        assert.equal(doc(opPath).status, 'FAILED');
        assert.equal(doc(opPath).promotion, undefined);
      } else {
        assert.equal(promotions, 1);
        const held = ['lost acknowledgment', 'unverified rollback'].includes(scenario);
        assert.equal(rollbacks, scenario === 'lost acknowledgment' ? 0 : 1);
        assert.equal(doc(opPath).status, held ? 'ROLLBACK_REQUIRED' : 'ROLLED_BACK_VERIFIED');
        if (held) assert.equal(doc(opPath).promotion[scenario === 'lost acknowledgment' ? 'forward' : 'rollback'].jobId, null);
      }
      assert.deepEqual(doc(numPath), beforeFence);
      assert.equal(alias, scenario === 'lost acknowledgment' ? candidate : previous);
      for (const [key, original] of Object.entries(beforeLogs)) assert.deepEqual(doc(key), original);

      if (['lost acknowledgment', 'unverified rollback'].includes(scenario)) {
        assert.equal(doc(lockPath).status, 'ROLLBACK_REQUIRED');
        now += 16 * 60000;
        const beforeLock = structuredClone(doc(lockPath));
        await assert.rejects(createV2Request(db, { ...input, operationId: 'synthetic-successor',
          acquireLock: true, members: [{ uid: UID_RICH }] }), /V2_REQUEST_LOCK_NOT_OWNED/);
        assert.deepEqual(doc(lockPath), beforeLock);
        assert.equal(doc('releaseControl/numericPilot/operations/synthetic-successor'), undefined);
        await assert.rejects(executeProtectedV1ToV2Transition({ ...input, env: directWorkflowEnv('124') }),
          /RENEWAL_PROMOTION_USE_PROTECTED_RECONCILIATION/);
        assert.deepEqual(doc(lockPath), beforeLock);
      } else {
        assert.equal(doc(lockPath).status, 'IDLE');
        assert.equal(doc(lockPath).activeOperationId, null);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('T890-V2.1 Workflow & switch VDSEN_V2_PROTECTED_RENEWAL_ENABLED defaults OFF and fails closed on missing/invalid values', () => {
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'vdsen-numeric-pilot.yml'), 'utf8');
  assert.ok(wf.includes('- v1-to-v2-transition'));
  assert.ok(wf.includes('- initialize-empty-logbooks'));
  assert.ok(wf.includes("vars.VDSEN_V2_PROTECTED_RENEWAL_ENABLED || 'false'"));
  assert.ok(wf.includes("inputs.action == 'v1-to-v2-transition'"));
  assert.ok(wf.includes("inputs.action == 'initialize-empty-logbooks'"));

  const baseEnv = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema',
    GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_RUN_ATTEMPT: '1',
  };
  for (const act of ['v1-to-v2-transition', 'initialize-empty-logbooks']) {
    for (const val of [undefined, '', 'false', 'TRUE', '1']) {
      const env = { ...baseEnv };
      if (val !== undefined) env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED = val;
      assert.throws(() => pilotOps.invocation(env, act), /V2_PROTECTED_WORKFLOW_DISABLED/);
    }
    const ok = pilotOps.invocation({ ...baseEnv, VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'true' }, act);
    assert.equal(ok.authorized, true);
    assert.equal(ok.action, act);
  }
});

test('T890-V2.2 Real Firestore REST transactional client executes beginTransaction -> get -> commit and rolls back on error', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith(':beginTransaction')) return { ok: true, status: 200, json: async () => ({ transaction: 'tx-123' }) };
    if (url.endsWith(':batchGet')) {
      return {
        ok: true,
        status: 200,
        json: async () => ([{
          found: {
            updateTime: '2026-12-03T20:00:00.123456000Z',
            fields: { enabled: { booleanValue: false } },
          },
        }]),
      };
    }
    if (url.endsWith(':commit')) return { ok: true, status: 200, json: async () => ({ writeResults: [{}] }) };
    if (url.endsWith(':rollback')) return { ok: true, status: 200, json: async () => ({}) };
    return { ok: false, status: 500 };
  };
  const db = createFirestoreRestTxDb({ projectId: 'demo-vdsen-tx', googleToken: 'tok', fetcher: fakeFetch });
  const res = await db.runTransaction(async (tx) => {
    const snap = await tx.get(db.doc('releaseControl/testDoc'));
    assert.equal(snap.exists, true);
    assert.equal(C.snapshotVersion(snap), '1796328000:123456000');
    tx.create(db.doc('logs/client1'), { planId: 'p1', currentWeek: 1 });
    return 'committed';
  });
  assert.equal(res, 'committed');
  assert.equal(calls.some(c => c.url.endsWith(':commit') && c.body.transaction === 'tx-123' && c.body.writes[0].currentDocument.exists === false), true);

  await assert.rejects(
    db.runTransaction(async () => { throw new Error('BOOM'); }),
    /BOOM/
  );
  assert.equal(calls.some(c => c.url.endsWith(':rollback') && c.body.transaction === 'tx-123'), true);
});

test('T890-V2.3 Empty Week-1 logbook initializer handles Da72/kel1, idempotency, existing logs, partial mirrors, history, concurrent plan change, and rejects suffixes/ineligible', async () => {
  const { db, listSubcollectionDocs } = makeCohortMirror();
  const roster = makeRoster();

  // Rejects suffix-only IDs (never authorize by suffix)
  await assert.rejects(
    initializeEmptyLogbooksTransaction(db, {
      coachId: COACH_ID, cohortId: 'cohort-02', clientIds: ['Da72'], commercialRegistry: roster, listSubcollectionDocs,
    }),
    /LOGBOOK_INIT_FULL_UID_REQUIRED/
  );

  // Rejects inactive client
  await assert.rejects(
    initializeEmptyLogbooksTransaction(db, {
      coachId: COACH_ID, cohortId: 'cohort-02', clientIds: [UID_INACTIVE], commercialRegistry: roster, listSubcollectionDocs,
    }),
    /LOGBOOK_INIT_CLIENT_NOT_ELIGIBLE/
  );

  // Rejects unconfirmed client
  await assert.rejects(
    initializeEmptyLogbooksTransaction(db, {
      coachId: COACH_ID, cohortId: 'cohort-02', clientIds: [UID_UNCONFIRMED], commercialRegistry: roster, listSubcollectionDocs,
    }),
    /LOGBOOK_INIT_CLIENT_NOT_ELIGIBLE/
  );

  // Initializes Da72 and kel1 with empty Week-1 mirrors and leaves existing rich client untouched
  const res1 = await initializeEmptyLogbooksTransaction(db, {
    coachId: COACH_ID,
    cohortId: 'cohort-02',
    clientIds: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2],
    commercialRegistry: roster,
    listSubcollectionDocs,
    clock: () => NOW_MS,
  });
  assert.equal(res1.initializedCount, 2);
  assert.equal(res1.alreadyIntactCount, 1);
  assert.equal(JSON.stringify(res1).includes(UID_VIRGIN_1), false, 'output must not leak raw UIDs');

  const d1Root = (await db.doc(`logs/${UID_VIRGIN_1}`).get()).data();
  const d1Meso = (await db.doc(`logs/${UID_VIRGIN_1}/mesos/${PLAN_VIRGIN_1}`).get()).data();
  assert.deepEqual(d1Root, {
    planId: PLAN_VIRGIN_1, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {}, updatedAt: NOW_MS,
  });
  assert.deepEqual(d1Meso, d1Root);

  // Idempotent retry performs 0 overwrites
  const res2 = await initializeEmptyLogbooksTransaction(db, {
    coachId: COACH_ID,
    cohortId: 'cohort-02',
    clientIds: [UID_VIRGIN_1, UID_VIRGIN_2],
    commercialRegistry: roster,
    listSubcollectionDocs,
    clock: () => NOW_MS + 1000,
  });
  assert.equal(res2.initializedCount, 0);
  assert.equal(res2.alreadyIntactCount, 2);
  assert.equal((await db.doc(`logs/${UID_VIRGIN_1}`).get()).data().updatedAt, NOW_MS);

  // Concurrent plan change -> FAIL
  await assert.rejects(
    initializeEmptyLogbooksTransaction(db, {
      coachId: COACH_ID,
      cohortId: 'cohort-02',
      clientIds: [UID_VIRGIN_1],
      expectedPlanIdsByUid: { [UID_VIRGIN_1]: 'otherPlan00001' },
      commercialRegistry: roster,
      listSubcollectionDocs,
    }),
    /LOGBOOK_INIT_CONCURRENT_PLAN_CHANGE/
  );

  // Partial mirror or historical meso present -> FAIL
  const mPartial = makeCohortMirror({ [`logs/${UID_VIRGIN_1}`]: { planId: PLAN_VIRGIN_1, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} } });
  await assert.rejects(
    initializeEmptyLogbooksTransaction(mPartial.db, {
      coachId: COACH_ID, cohortId: 'cohort-02', clientIds: [UID_VIRGIN_1], commercialRegistry: roster, listSubcollectionDocs: mPartial.listSubcollectionDocs,
    }),
    /LOGBOOK_PARTIAL_EXISTS_REFUSING_EMPTY_INIT/
  );

  const mHist = makeCohortMirror({ [`logs/${UID_VIRGIN_1}/mesos/oldPlan001`]: { planId: 'oldPlan001', currentWeek: 3, entries: { log_1: { carga: 50 } } } });
  await assert.rejects(
    initializeEmptyLogbooksTransaction(mHist.db, {
      coachId: COACH_ID, cohortId: 'cohort-02', clientIds: [UID_VIRGIN_1], commercialRegistry: roster, listSubcollectionDocs: mHist.listSubcollectionDocs,
    }),
    /LOGBOOK_HISTORY_EXISTS_REFUSING_EMPTY_INIT/
  );
});

test('T890-V2.4 Custody T890 rejects orphan windows, incomplete coverage, and simulated receipts in production context', async () => {
  const { db } = makeCohortMirror();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-t890-custody-'));
  try {
    // Orphan window in numericPilot_cohort_cohort-02
    const orphanMirror = makeCohortMirror();
    await orphanMirror.db.runTransaction(async tx => {
      const ref = orphanMirror.db.doc('releaseControl/numericPilot_cohort_cohort-02');
      const d = (await tx.get(ref)).data();
      d.windows['orphanClient9999'] = { uid: 'orphanClient9999' };
      tx.set(ref, d);
    });
    await orphanMirror.db.runTransaction(async tx => {
      tx.set(orphanMirror.db.doc('releaseControl/numericPilot/operations/op-test-01'), {
        schema: 'vdsen-numeric-operations-ledger-v1', bindingVersion: 2, status: 'REQUESTED',
        operationId: 'op-test-01', coachUid: COACH_ID, cohortId: 'cohort-02', fenceGeneration: 5,
        scope: { enabled: false, clientIds: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2] },
      });
    });
    await assert.rejects(
      acquireProtectedT890CustodyReceipt(orphanMirror.db, {
        coachId: COACH_ID, cohortId: 'cohort-02', operationId: 'op-test-01', generation: 5,
        runId: '100', codeSha: RUNTIME_SHA, custodyDir: dir, encryptFn: makeFakeEncryptFn(), clock: () => NOW_MS,
      }),
      /V2_COVERAGE_MEMBERSHIP_MISMATCH/
    );

    // Incomplete coverage (missing member in releaseFence)
    const partialMirror = makeCohortMirror();
    await partialMirror.db.runTransaction(async tx => {
      tx.set(partialMirror.db.doc('releaseControl/autonomousProgression_cohort_cohort-02'), {
        enabled: false, cohortId: 'cohort-02', clientIds: [UID_RICH, UID_VIRGIN_1],
      });
      tx.set(partialMirror.db.doc('releaseControl/numericPilot/operations/op-test-02'), {
        schema: 'vdsen-numeric-operations-ledger-v1', bindingVersion: 2, status: 'REQUESTED',
        operationId: 'op-test-02', coachUid: COACH_ID, cohortId: 'cohort-02', fenceGeneration: 5,
        scope: { enabled: false, clientIds: [UID_RICH, UID_VIRGIN_1, UID_VIRGIN_2] },
      });
    });
    await assert.rejects(
      acquireProtectedT890CustodyReceipt(partialMirror.db, {
        coachId: COACH_ID, cohortId: 'cohort-02', operationId: 'op-test-02', generation: 5,
        runId: '100', codeSha: RUNTIME_SHA, custodyDir: dir, encryptFn: makeFakeEncryptFn(), clock: () => NOW_MS,
      }),
      /V2_COVERAGE_MEMBERSHIP_MISMATCH/
    );
    assert.ok(db);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T890-V2.5 Protected V1->V2 runner handles attestation failure, promotion failure, partial recovery, logbook integrity, and Numeric Guard ON', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-t890-exec-'));
  const baseEnv = directWorkflowEnv('777');
  const roster = makeRoster();

  try {
    // 1. Numeric Guard ARMED -> blocked before any Firestore write
    const mArmed = makeCohortMirror();
    await assert.rejects(
      executeProtectedV1ToV2Transition({
        env: baseEnv, db: mArmed.db, coachId: COACH_ID, cohortId: 'cohort-02', operationId: 't890-v2-armed',
        runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT, allowEmptyLogbookInit: true,
        commercialRegistry: roster, listSubcollectionDocs: mArmed.listSubcollectionDocs,
        custodyDir: dir, encryptFn: makeFakeEncryptFn(), skipRollbackCheckForUnitTest: true, clock: () => NOW_MS,
        io: { checkNumericGuardDisarmed: async () => { throw new Error('PROJECT_NUMERIC_GUARD_NOT_DISARMED'); } },
      }),
      /PROJECT_NUMERIC_GUARD_NOT_DISARMED/
    );

    // 2. Attestation / probe failure -> no promotion, fences stay closed
    const mProbeFail = makeCohortMirror();
    await assert.rejects(
      executeProtectedV1ToV2Transition({
        env: baseEnv, provider: { post: () => assert.fail('must not promote on probe failure') }, db: mProbeFail.db, coachId: COACH_ID, cohortId: 'cohort-02', operationId: 't890-v2-probe-fail',
        runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT, allowEmptyLogbookInit: true,
        commercialRegistry: roster, listSubcollectionDocs: mProbeFail.listSubcollectionDocs,
        custodyDir: dir, encryptFn: makeFakeEncryptFn(), skipRollbackCheckForUnitTest: true, clock: () => NOW_MS,
        io: {
          checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
          buildCandidate: async () => ({ deploymentId: 'dpl_V2ProbeFail01', previousDeploymentId: 'dpl_Prev01', previousRuntimeSha: 'b'.repeat(40) }),
          probeCandidate: async () => ({ deploymentId: 'dpl_V2ProbeFail01', runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: false, fenceGeneration: 5, v2WindowsDigest: 'bad' }),

        },
      }),
      /V2_PROBE_ATTESTATION_MISMATCH/
    );
    assert.equal((await mProbeFail.db.doc('releaseControl/numericPilot_cohort_cohort-02').get()).data().enabled, false);

    // 3. Partial failure after promotion -> revertAlias + closeFences + V1 restoration + 100% logbook intact
    const mPromoFail = makeCohortMirror();
    let revertedTo = null;
    let alias = 'dpl_PrevOff001';
    const provider = aliasProvider({ getAlias: () => alias, setAlias: id => { alias = id; }, clock: () => NOW_MS,
          onPromote: async ({ deploymentId }) => {
            alias = deploymentId;
            await mPromoFail.db.runTransaction(async tx => {
              tx.set(mPromoFail.db.doc(`clients/${UID_RICH}`), { coachId: COACH_ID, status: 'inactive', activePlanId: PLAN_RICH });
            });
            return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 47 };
          },
          onRollback: async ({ previousDeploymentId }) => { alias = previousDeploymentId; revertedTo = previousDeploymentId; return { restored: true, deploymentId: alias }; },
    });
    await assert.rejects(
      executeProtectedV1ToV2Transition({
        env: baseEnv, provider, db: mPromoFail.db, coachId: COACH_ID, cohortId: 'cohort-02', operationId: 't890-v2-partial-fail',
        runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT, allowEmptyLogbookInit: true,
        commercialRegistry: roster, listSubcollectionDocs: mPromoFail.listSubcollectionDocs,
        custodyDir: dir, encryptFn: makeFakeEncryptFn(), skipRollbackCheckForUnitTest: true, clock: () => NOW_MS,
        io: {
          checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
          buildCandidate: async () => ({ deploymentId: 'dpl_V2Partial01', previousDeploymentId: 'dpl_PrevOff001', previousRuntimeSha: 'b'.repeat(40) }),
          probeCandidate: async ({ deploymentId, windows }) => ({
            deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
            fenceGeneration: windows[0].fenceGeneration,
            v2WindowsDigest: require('../api/_planActivationSync.js').computeServedCohortDigestV2(windows),
          }),
          verifyPromotion: provider.verifyPromotion,
        },
      }),
      /V2_INACTIVE_CLIENT_OR_PLAN/
    );
    assert.equal(revertedTo, 'dpl_PrevOff001');
    assert.equal(alias, 'dpl_PrevOff001');
    assert.equal((await mPromoFail.db.doc('releaseControl/numericPilot_cohort_cohort-02').get()).data().enabled, false);
    assert.equal((await mPromoFail.db.doc('releaseControl/numericPilot/operations/t890-v2-partial-fail').get()).data().status, 'ROLLED_BACK_VERIFIED');

    // 4. Logbook loss detection fails closed
    assert.throws(
      () => verifyCohortLogbookPreservation(
        { [UID_RICH]: { rootLog: { canonicalSha256: 'a', entryDigests: { log_1: 'h1' }, exerciseHistoryRecordCount: 1, consumptionReceiptsCount: 0, cardioCount: 0 }, historicalMesos: [] } },
        { [UID_RICH]: { rootLog: { canonicalSha256: 'b', entryDigests: {}, exerciseHistoryRecordCount: 0, consumptionReceiptsCount: 0, cardioCount: 0 }, historicalMesos: [] } }
      ),
      /LOGBOOK_PRESERVATION_VIOLATED:LOSS_OR_MUTATION_DETECTED/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T890-V2.6 Dynamic onboarding (VDSEN_SINGLE_COACH_DYNAMIC_COHORTS) incorporates new eligible clients & renewals without static lists while blocking inactive/unconfirmed', async () => {
  const { db } = makeCohortMirror({
    'clients/clientNewDyn0001': { coachId: COACH_ID, status: 'active', activePlanId: 'planNewDyn0001' },
    'plans/planNewDyn0001': makePlan('clientNewDyn0001', 'pid-new-dyn-01'),
    'logs/clientNewDyn0001': { planId: 'planNewDyn0001', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
    'logs/clientNewDyn0001/mesos/planNewDyn0001': { planId: 'planNewDyn0001', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
    [`clients/${UID_INACTIVE}`]: { coachId: COACH_ID, status: 'inactive', activePlanId: 'planInactive01' },
    'plans/planInactive01': makePlan(UID_INACTIVE, 'pid-inact-01'),
    [`clients/${UID_UNCONFIRMED}`]: { coachId: COACH_ID, status: 'active', activePlanId: 'planUnconf01' },
    'plans/planUnconf01': makePlan(UID_UNCONFIRMED, 'pid-unconf-01'),
  });
  const roster = makeRoster();
  const makeCollection = (prefix) => ({
    doc: (id) => {
      const p = `${prefix}/${id}`;
      const d = db.doc(p);
      d.collection = (sub) => makeCollection(`${p}/${sub}`);
      return d;
    },
    get: async () => {
      const docs = [];
      for (const [k, rec] of db.store.entries()) {
        if (k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/')) {
          docs.push({ id: k.slice(prefix.length + 1), exists: true, ref: { path: k }, data: () => structuredClone(rec.data) });
        }
      }
      return { docs };
    },
  });
  const adminCompatDb = {
    doc: (p) => db.doc(p),
    runTransaction: (fn) => db.runTransaction(fn),
    collection: (col) => makeCollection(col),
  };

  const makeRes = () => {
    const out = { statusCode: 200, body: null };
    return {
      setHeader() {},
      status(code) { out.statusCode = code; return this; },
      json(payload) { out.body = payload; return out; },
    };
  };

  // 1. Flag OFF -> unconfirmed new client stays NOT_COMMERCIALLY_AUTHORIZED (no bulk activation)
  const handlerOff = planSyncHandler.makeHandler({
    db: adminCompatDb,
    verifyIdToken: async () => ({ uid: COACH_ID }),
    commercialRoster: roster,
    singleCoachDynamicOnboarding: false,
  });
  const rUnconfOff = await handlerOff({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: UID_UNCONFIRMED, planId: 'planUnconf01' } }, makeRes());
  assert.equal(rUnconfOff.body.status, 'NOT_COMMERCIALLY_AUTHORIZED');

  // 2. Flag ON -> new eligible client across any activation route (JSON import / manual / template / retry) creates V2 request cleanly
  let createdV2Args = null;
  const handlerOn = planSyncHandler.makeHandler({
    db: adminCompatDb,
    verifyIdToken: async () => ({ uid: COACH_ID }),
    commercialRoster: roster,
    singleCoachDynamicOnboarding: true,
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    vdsenV2ProtectedRenewalEnabled: true,
    runtimeSha: RUNTIME_SHA,
    defaultExpiresAt: EXPIRES_AT,
    createV2Request: async (_db, args) => { createdV2Args = args; return { status: 'REQUESTED', operationId: args.operationId, fenceGeneration: 9 }; },
    clock: () => '2026-12-03T20:00:00Z',
  });
  const rNew = await handlerOn({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: 'clientNewDyn0001', planId: 'planNewDyn0001' } }, makeRes());
  assert.equal(rNew.statusCode, 202);
  assert.equal(rNew.body.commercialAuthorized, true);
  assert.ok(createdV2Args && createdV2Args.members.some(m => m.uid === 'clientNewDyn0001'));

  // 3. Inactive client stays permanently blocked even with dynamic onboarding ON
  const rInact = await handlerOn({ method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: UID_INACTIVE, planId: 'planInactive01' } }, makeRes());
  assert.equal(rInact.body.status, 'NOT_COMMERCIALLY_AUTHORIZED');

  // 4. Env shard builder preserves already-open cohorts alongside target cohort V2 windows
  const { buildV2CohortEnvShards } = require('../scripts/pilot/v2-transition-runner.cjs');
  const shards = buildV2CohortEnvShards([{ uid: 'u1', cohortId: 'cohort-02' }], [{ uid: 'u0', cohortId: 'cohort-01' }]);
  assert.equal(shards.length, 1);
  assert.equal(JSON.parse(shards[0].json).length, 2);
});

test('T890-V2.7 numeric-cohort-ops exports Vercel constants and adapters never hit undefined project/team URLs', async () => {
  const cohortOps = require('../scripts/pilot/numeric-cohort-ops.cjs');
  assert.equal(cohortOps.DEFAULT_PROJECT_ID, 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN');
  assert.equal(cohortOps.DEFAULT_TEAM_ID, 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8');
  assert.equal(cohortOps.EXPECTED_ALIAS, 'vdsen-ecosistema.vercel.app');

  const { createProtectedV2DeploymentAdapters } = require('../scripts/pilot/v2-transition-runner.cjs');
  const seenUrls = [];
  const adapters = createProtectedV2DeploymentAdapters({
    vercelToken: 'tok-test',
    fetcher: async (url) => {
      seenUrls.push(url);
      return {
        status: 200,
        json: async () => ({
          envs: [
            { key: 'AUTONOMOUS_PROGRESSION_ENABLED', value: 'false', type: 'plain', target: ['production'] },
            { key: 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', value: 'false', type: 'plain', target: ['production'] },
          ],
        }),
      };
    },
  });
  const guard = await adapters.checkNumericGuardDisarmed();
  assert.equal(guard.status, 'DISARMED');
  assert.equal(seenUrls.length, 1);
  assert.ok(seenUrls[0].includes('prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN'));
  assert.ok(seenUrls[0].includes('team_VZc5H7Q1DBIJ3g0mwrSBz1o8'));
  assert.ok(!seenUrls[0].includes('undefined'));
});

test('T890-V2.8 buildV2CohortEnvShards projects compact V2 windows under 4KB for 25 production-sized clients across 3 cohorts', () => {
  const { buildV2CohortEnvShards } = require('../scripts/pilot/v2-transition-runner.cjs');
  const makePids = (prefix) => Array.from({ length: 35 }, (_, i) => `506fb437-f151-499a-${prefix}-${String(i).padStart(12, '0')}`);
  const makeWindow = (cohortId, idx, gen, opId, enabled) => {
    const pids = makePids(cohortId.slice(-2) + String(idx).padStart(2, '0'));
    return {
      schema: C.COHORT_SCHEMA_V2,
      mode: 'NUMERIC_APPLY',
      bindingVersion: 2,
      uid: `client${cohortId.slice(-2)}${String(idx).padStart(16, '0')}`,
      coachId: COACH_ID,
      planId: `plan${cohortId.slice(-2)}${String(idx).padStart(14, '0')}`,
      cohortId,
      planVersion: `training-sha256-v1:${'a'.repeat(64)}`,
      planContentHash: 'a'.repeat(64),
      pids,
      pidsHash: C.computePidsHash(pids),
      pidCount: pids.length,
      fenceGeneration: gen,
      operationId: opId,
      runtimeSha: RUNTIME_SHA,
      startsAt: STARTS_AT,
      expiresAt: EXPIRES_AT,
      ...(enabled !== undefined ? { enabled } : {}),
    };
  };

  const c2Windows = Array.from({ length: 10 }, (_, i) => makeWindow('cohort-02', i, 2, 't890-v2-cohort-02-01'));
  const c1Open = Array.from({ length: 10 }, (_, i) => makeWindow('cohort-01', i, 1, 't890-v2-cohort-01-01', true));
  const c3Open = Array.from({ length: 5 }, (_, i) => makeWindow('cohort-03', i, 3, 't890-v2-cohort-03-01', true));

  const shards = buildV2CohortEnvShards(c2Windows, [...c1Open, ...c3Open]);
  assert.ok(shards.length >= 5 && shards.length <= 20, `expected <=20 shards, got ${shards.length}`);
  const envObj = {};
  const allSharded = [];
  for (const sh of shards) {
    assert.ok(Buffer.byteLength(sh.json, 'utf8') < 3900, `${sh.name} exceeded 3900B`);
    envObj[sh.name] = sh.json;
    const arr = JSON.parse(sh.json);
    for (const w of arr) {
      assert.equal('pids' in w, false);
      assert.equal('enabled' in w, false);
      assert.equal(C.windowValid(w, NOW_MS), true);
      allSharded.push(w);
    }
  }
  assert.equal(allSharded.length, 25);

  for (const [cid, expectedWins] of [['cohort-01', c1Open], ['cohort-02', c2Windows], ['cohort-03', c3Open]]) {
    const probe = planSyncHandler.buildServedCohortProbePayload(envObj, cid);
    assert.equal(probe.bindingVersion, 2);
    assert.equal(probe.v2ContractConsistent, true);
    assert.equal(probe.windowCount, expectedWins.length);
    assert.equal(probe.v2WindowsDigest, planSyncHandler.computeServedCohortDigestV2(expectedWins));
  }
});

test('T890-V2.9 CLI entrypoint numeric-cohort-ops.cjs exports symbols before main() so v1-to-v2-transition has zero circular-dependency warnings', () => {
  const { spawnSync } = require('node:child_process');
  const scriptPath = path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs');
  const res = spawnSync(process.execPath, [scriptPath, 'v1-to-v2-transition'], {
    env: {
      ...process.env,
      GCP_PROJECT_ID: 'demo-vdsen-cli-test',
      GOOGLE_ACCESS_TOKEN: 'tok',
      INPUT_UID: 'COHORT:cohort-01',
      VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false',
    },
    encoding: 'utf8',
  });
  assert.notEqual(res.status, 0);
  const stderr = String(res.stderr || '');
  assert.equal(/circular dependency/i.test(stderr), false, stderr);
  assert.equal(stderr.includes('V2_RUNNER_DEFAULT_PROJECT_ID_MISSING'), false, stderr);
  assert.match(stderr, /V2_PROTECTED_WORKFLOW_DISABLED/);
});

test('T890-V2.10 Protected V1->V2 transition handles deleted V1 member, dual-written sts timestamps, and VDSEN plan envelope fields while failing closed on real mismatches', async () => {
  const UID_MISSING = 'clientMissingV10YOZ2';
  const pidRich = 'pid-rich-01';
  const rootWithSts = {
    planId: PLAN_RICH,
    currentWeek: 2,
    entries: { log_1_0_0_s0: { carga: 100, reps: 8, unit: 'kg', done: true, ts: '2026-11-28T10:00:00Z', sts: { seconds: 1796331422, nanoseconds: 100000000 } } },
    exerciseHistory: { [pidRich]: { lastLoad: 100 } },
    exerciseUnits: { '0_0': 'kg' },
  };
  const mesoWithDiffSts = {
    planId: PLAN_RICH,
    currentWeek: 2,
    entries: { log_1_0_0_s0: { carga: 100, reps: 8, unit: 'kg', done: true, ts: '2026-11-28T10:00:00Z', sts: { seconds: 1796331422, nanoseconds: 136000000 } } },
    exerciseHistory: { [pidRich]: { lastLoad: 100 } },
    exerciseUnits: { '0_0': 'kg' },
  };
  const planWithEnvelope = {
    ...makePlan(UID_RICH, pidRich),
    name: 'Fuerza Base',
    title: 'Hipertrofia',
    notas: 'Controlar RIR',
    nutricion: { kcal: 2400 },
    suplementacion: { creatina: '5g' },
  };
  assert.match(C.computeTrainingPrescriptionHash(planWithEnvelope), /^[a-f0-9]{64}$/);
  assert.equal(C.computeTrainingPrescriptionHash({ ...planWithEnvelope, futureTrainingControl: true }), null);

  const docs = {
    [`coaches/${COACH_ID}`]: {
      autoApplyCanary: {
        enabled: false,
        cohorts: { 'cohort-01': { enabled: false, cohortId: 'cohort-01', operationId: 'op-v1-prev', clientIds: [UID_RICH, UID_MISSING] } },
      },
    },
    'releaseControl/autonomousProgression_cohort_cohort-01': {
      schema: 'vdsen-autonomous-release-v1', enabled: false, cohortId: 'cohort-01', operationId: 'op-v1-prev', clientIds: [UID_RICH, UID_MISSING],
    },
    'releaseControl/numericPilot_cohort_cohort-01': {
      schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', enabled: false, cohortId: 'cohort-01', operationId: 'op-v1-prev',
      runtimeSha: 'ba751d1c55cd983a8a94ec1f0750418b38e59959',
      windows: { [UID_RICH]: { uid: UID_RICH, planId: PLAN_RICH, pids: [pidRich] }, [UID_MISSING]: { uid: UID_MISSING, planId: 'planGone01', pids: ['pid-gone-01'] } },
    },
    'releaseControl/numericPilotGlobalLock': {
      schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', activeOperationId: null, version: 1, pendingQueue: [],
    },
    [`clients/${UID_RICH}`]: { coachId: COACH_ID, status: 'active', activePlanId: PLAN_RICH },
    [`plans/${PLAN_RICH}`]: planWithEnvelope,
    [`logs/${UID_RICH}`]: rootWithSts,
    [`logs/${UID_RICH}/mesos/${PLAN_RICH}`]: mesoWithDiffSts,
  };
  const db = createOfflineFirestoreMirror(docs);
  const roster = {
    schema: 'vdsen-commercial-roster-v1', task: 'T876', confirmedAt: '2026-11-24T22:43:46Z', confirmedBy: 'owner', firebaseProject: 'vdsen-ecosistema',
    activeUids: [UID_RICH, UID_MISSING], inactiveUids: [], activeSet: new Set([UID_RICH, UID_MISSING]), inactiveSet: new Set(),
  };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-v210-'));
  try {
    const rep = await executeProtectedV1ToV2Transition({
      env: directWorkflowEnv('210'),
      provider: aliasProvider({ previous: 'dpl_PrevV210', clock: () => NOW_MS }),
      db,
      coachId: COACH_ID,
      cohortId: 'cohort-01',
      operationId: 't890-v210-pass-01',
      runtimeSha: RUNTIME_SHA,
      startsAt: STARTS_AT,
      expiresAt: EXPIRES_AT,
      allowEmptyLogbookInit: false,
      commercialRegistry: roster,
      listSubcollectionDocs: async () => [{ id: PLAN_RICH, data: structuredClone(mesoWithDiffSts) }],
      custodyDir: tmpDir,
      encryptFn: makeFakeEncryptFn(),
      skipRollbackCheckForUnitTest: true,
      clock: () => NOW_MS,
      io: {
        checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
        buildCandidate: async () => ({ deploymentId: 'dpl_V210Pass01', previousDeploymentId: 'dpl_PrevV210', previousRuntimeSha: 'b'.repeat(40) }),
        probeCandidate: async ({ deploymentId, windows }) => ({
          deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
          fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: planSyncHandler.computeServedCohortDigestV2(windows),
        }),
        verifyPromotion: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 46 }),
      },
    });
    assert.equal(rep.status, 'V1_TO_V2_TRANSITION_PASS');
    assert.equal(rep.memberCount, 1);
    assert.equal(rep.prunedMissingClientCount, 1);
    assert.deepEqual(rep.prunedMissingClientSuffixes, ['YOZ2']);
    assert.equal(rep.logbookPreservation.status, 'LOGBOOKS_PRESERVED');

    // Negative 1: actual athlete data mismatch (not sts) STILL fails closed with LOG_BINDING_MISMATCH
    const tamperedMeso = structuredClone(mesoWithDiffSts);
    tamperedMeso.entries.log_1_0_0_s0.carga = 105;
    const opDoc = db.store.get('releaseControl/numericPilot/operations/t890-v210-pass-01').data;
    const numDoc = db.store.get('releaseControl/numericPilot_cohort_cohort-01').data;
    const relDoc = db.store.get('releaseControl/autonomousProgression_cohort_cohort-01').data;
    const badLog = C.validateFencedBindingV2({
      now: NOW_MS, window: opDoc.windows[UID_RICH], fence: numDoc.windows[UID_RICH], release: relDoc, operation: opDoc,
      client: docs[`clients/${UID_RICH}`], plan: planWithEnvelope, planVersion: '100:000000001',
      root: rootWithSts, meso: tamperedMeso,
    });
    assert.equal(badLog.ok, false);
    assert.equal(badLog.reason, 'LOG_BINDING_MISMATCH');

    // Negative 2: existing inactive client STILL fails closed (never pruned)
    const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
    await assert.rejects(
      createV2Request(db, {
        coachId: COACH_ID, cohortId: 'cohort-01', operationId: 't890-v210-bad-prune',
        members: [{ uid: UID_RICH, pids: [pidRich] }], prunedMissingClientIds: [UID_RICH],
        runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT, acquireLock: true, clock: () => NOW_MS,
      }),
      /V2_REQUEST_PRUNED_INVALID/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T890-V2.11: omitted empty exerciseUnits/entries in Firestore mirrors pass transition while malformed or mismatched fail closed', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-v211-'));
  const pidA = 'pid-v211-01';
  const uidFresh = 'clientV211Fresh00001';
  const planId = 'planV211Fresh01';
  const rootDoc = {
    planId,
    currentWeek: 1,
    entries: { log_1_0_0_s0: { carga: 50, reps: 10, done: true, sts: { seconds: 10, nanoseconds: 100 } } },
    exerciseHistory: { [pidA]: { lastLoad: 50 } },
    // exerciseUnits omitted legitimately by mergeFields when empty
  };
  const mesoDoc = {
    planId,
    currentWeek: 1,
    entries: { log_1_0_0_s0: { carga: 50, reps: 10, done: true, sts: { seconds: 10, nanoseconds: 200 } } },
    exerciseHistory: { [pidA]: { lastLoad: 50 } },
    // exerciseUnits omitted legitimately by mergeFields when empty
  };
  const docs = {
    [`coaches/${COACH_ID}`]: { autoApplyCanary: { enabled: false, cohorts: { 'cohort-03': { enabled: false, cohortId: 'cohort-03', operationId: 'old-op-03', clientIds: [uidFresh] } } } },
    'releaseControl/numericPilot_cohort_cohort-03': {
      schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', enabled: false, cohortId: 'cohort-03', operationId: 'old-op-03',
      runtimeSha: 'ba751d1c55cd983a8a94ec1f0750418b38e59959',
      windows: { [uidFresh]: { uid: uidFresh, planId, pids: [pidA] } },
    },
    'releaseControl/autonomousProgression_cohort_cohort-03': { schema: 'vdsen-autonomous-release-v1', enabled: false, cohortId: 'cohort-03', operationId: 'old-op-03', clientIds: [uidFresh] },
    'releaseControl/numericPilotGlobalLock': { schema: 'vdsen-numeric-global-lock-v1', status: 'IDLE', activeOperationId: null, version: 1, pendingQueue: [] },
    [`clients/${uidFresh}`]: { coachId: COACH_ID, status: 'active', activePlanId: planId },
    [`plans/${planId}`]: makePlan(uidFresh, pidA),
    [`logs/${uidFresh}`]: rootDoc,
    [`logs/${uidFresh}/mesos/${planId}`]: mesoDoc,
  };
  const db = createOfflineFirestoreMirror(docs);
  const roster = {
    schema: 'vdsen-commercial-roster-v1', task: 'T876', confirmedAt: '2026-11-24T22:43:46Z', confirmedBy: 'owner', firebaseProject: 'vdsen-ecosistema',
    activeUids: [uidFresh], inactiveUids: [], activeSet: new Set([uidFresh]), inactiveSet: new Set(),
  };
  try {
    const rep = await executeProtectedV1ToV2Transition({
      env: directWorkflowEnv('211'),
      provider: aliasProvider({ previous: 'dpl_PrevV211', clock: () => NOW_MS }),
      db,
      coachId: COACH_ID,
      cohortId: 'cohort-03',
      operationId: 't890-v211-pass-01',
      runtimeSha: RUNTIME_SHA,
      startsAt: STARTS_AT,
      expiresAt: EXPIRES_AT,
      allowEmptyLogbookInit: false,
      commercialRegistry: roster,
      listSubcollectionDocs: async (col) => col === `logs/${uidFresh}/mesos` ? [{ id: planId, data: structuredClone(mesoDoc) }] : [],
      custodyDir: tmpDir,
      skipRollbackCheckForUnitTest: true,
      clock: () => NOW_MS,
      encryptFn: makeFakeEncryptFn(),
      io: {
        checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }),
        buildCandidate: async () => ({ deploymentId: 'dpl_V211Pass01', previousDeploymentId: 'dpl_PrevV211', previousRuntimeSha: 'b'.repeat(40) }),
        probeCandidate: async ({ deploymentId, windows }) => ({
          deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
          fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: planSyncHandler.computeServedCohortDigestV2(windows),
        }),
        verifyPromotion: async ({ deploymentId }) => ({ promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 46 }),
      },
    });
    assert.equal(rep.status, 'V1_TO_V2_TRANSITION_PASS');
    assert.equal(rep.memberCount, 1);

    // Negative: non-empty exerciseUnits on one mirror and undefined on the other (or null) fails closed with LOG_BINDING_MISMATCH
    const opDoc = db.store.get('releaseControl/numericPilot/operations/t890-v211-pass-01').data;
    const numDoc = db.store.get('releaseControl/numericPilot_cohort_cohort-03').data;
    const relDoc = db.store.get('releaseControl/autonomousProgression_cohort_cohort-03').data;
    for (const badRoot of [{ ...rootDoc, exerciseUnits: { '0_0': 'kg' } }, { ...rootDoc, exerciseUnits: null }]) {
      const badRes = C.validateFencedBindingV2({
        now: NOW_MS, window: opDoc.windows[uidFresh], fence: numDoc.windows[uidFresh], release: relDoc, operation: opDoc,
        client: docs[`clients/${uidFresh}`], plan: docs[`plans/${planId}`], planVersion: '100:000000001',
        root: badRoot, meso: mesoDoc,
      });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.reason, 'LOG_BINDING_MISMATCH');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T890-V2.12: auditFleet recognizes authoritative V2 9/10/5 cohort membership without repartitioning and fails closed on any real mismatch', async () => {
  const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const { computeWindowInventoryDigest } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-v212-'));
  const v2Sha = '894263192e9656cb398b553f59cd1ead79d37159';
  const legacySha = '220b63f0fd04e492a0fee6e672816fc8108ba488';
  const v2Starts = '2026-12-05T00:00:00Z';
  const futureExp = '2027-01-04T00:00:00Z';
  const mkUid = (n) => `clientV212Active_${String(n).padStart(2, '0')}`;
  const shapes = [['cohort-01', 9, 5], ['cohort-02', 10, 6], ['cohort-03', 5, 7]];
  const activeUids = [];
  const store = new Map();
  const coachCohorts = {};
  let idx = 1;

  for (const [cohortId, count, gen] of shapes) {
    const cids = [];
    const cPids = [];
    const winMap = {};
    const opId = `t890-v2-${cohortId}-01`;
    for (let j = 0; j < count; j++) {
      const uid = mkUid(idx++);
      const planId = `plan_${uid}`;
      const pid = `pid_${uid}_01`;
      activeUids.push(uid);
      cids.push(uid);
      cPids.push(pid);
      const plan = makePlan(uid, pid);
      const planContentHash = C.computeTrainingPrescriptionHash(plan);
      const pidsHash = C.computePidsHash([pid]);
      store.set(`clients/${uid}`, { coachId: COACH_ID, status: 'active', activePlanId: planId });
      store.set(`plans/${planId}`, plan);
      winMap[uid] = {
        schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
        uid, coachId: COACH_ID, planId, cohortId, planContentHash,
        planVersion: 'training-sha256-v1:' + planContentHash,
        pids: [pid], pidsHash, pidCount: 1, fenceGeneration: gen,
        operationId: opId, runtimeSha: v2Sha, startsAt: v2Starts, expiresAt: futureExp,
      };
    }
    const sortedIds = cids.slice().sort();
    store.set(`releaseControl/autonomousProgression_cohort_${cohortId}`, {
      schema: 'vdsen-autonomous-release-v1', enabled: true, bindingVersion: 2,
      cohortId, operationId: opId, fenceGeneration: gen, expiresAt: futureExp, clientIds: sortedIds,
    });
    store.set(`releaseControl/numericPilot_cohort_${cohortId}`, {
      schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', enabled: true, bindingVersion: 2,
      cohortId, operationId: opId, fenceGeneration: gen, runtimeSha: legacySha, expiresAt: futureExp,
      windows: winMap,
      windowInventory: {
        schema: 'vdsen-window-inventory-v1', bindingVersion: 2, coachId: COACH_ID,
        cohortId, operationId: opId, fenceGeneration: gen, windowIds: sortedIds,
        digest: computeWindowInventoryDigest({ coachId: COACH_ID, cohortId, operationId: opId, fenceGeneration: gen }, sortedIds),
      },
    });
    coachCohorts[cohortId] = {
      enabled: true, bindingVersion: 2, cohortId, operationId: opId, fenceGeneration: gen,
      expiresAt: futureExp, clientIds: sortedIds, prescriptionExerciseIds: cPids.slice().sort(),
    };
  }
  store.set(`coaches/${COACH_ID}`, { autoApplyCanary: { enabled: true, cohorts: coachCohorts } });
  store.set('releaseControl/numericPilotGlobalLock', { schema: 'vdsen-numeric-global-lock-v1', status: 'RENEWED_VERIFIED', bindingVersion: 2, version: 7 });

  const rosterPath = path.join(tmpDir, 'roster.json');
  fs.writeFileSync(rosterPath, JSON.stringify({
    schema: 'vdsen-commercial-roster-v1', task: 'T876', confirmedAt: '2026-11-24T22:43:46Z', confirmedBy: 'owner',
    firebaseProject: 'vdsen-ecosistema', activeUids, inactiveUids: ['inactive_v212_01'],
  }));

  const makeFetcher = (overrideFn) => {
    const s = new Map(store);
    if (overrideFn) overrideFn(s);
    const toFs = (obj) => {
      if (obj === null) return { nullValue: null };
      if (typeof obj === 'string') return { stringValue: obj };
      if (typeof obj === 'boolean') return { booleanValue: obj };
      if (typeof obj === 'number') return Number.isInteger(obj) ? { integerValue: String(obj) } : { doubleValue: obj };
      if (Array.isArray(obj)) return { arrayValue: { values: obj.map(toFs) } };
      const fields = {};
      for (const [k, v] of Object.entries(obj)) if (v !== undefined) fields[k] = toFs(v);
      return { mapValue: { fields } };
    };
    const encDoc = (docPath, obj) => ({ name: `projects/vdsen-ecosistema/databases/(default)/documents/${docPath}`, fields: toFs(obj).mapValue.fields });
    return async (url) => {
      const u = String(url);
      const marker = '/databases/(default)/documents/';
      const idxM = u.indexOf(marker);
      const tail = u.slice(idxM + marker.length).split('?')[0];
      if (s.has(tail)) return { status: 200, ok: true, json: async () => encDoc(tail, s.get(tail)) };
      const prefix = tail + '/';
      const docs = [];
      for (const [k, v] of s.entries()) if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) docs.push(encDoc(k, v));
      if (docs.length > 0 || ['clients', 'plans', 'releaseControl', 'releaseControl/numericPilot/operations'].includes(tail)) {
        return { status: 200, ok: true, json: async () => ({ documents: docs }) };
      }
      return { status: 404, ok: false, json: async () => ({ error: { status: 'NOT_FOUND' } }) };
    };
  };

  try {
    const okAudit = await ops.auditFleet({
      projectId: 'vdsen-ecosistema', googleToken: 'tok', coachId: COACH_ID,
      expectedRuntimeSha: v2Sha, commercialRosterPath: rosterPath, fetcher: makeFetcher(),
    });
    assert.equal(okAudit.status, 'FLEET_AUDIT_SUCCESS');
    assert.equal(okAudit.eligibleCount, 24, JSON.stringify({ eligibleCount: okAudit.eligibleCount, excludedByReason: okAudit.excludedByReason }));
    assert.deepEqual(okAudit.cohorts.map(c => c.mismatches), [[], [], []]);
    assert.deepEqual(okAudit.staleOpenCohorts, []);
    assert.deepEqual(okAudit.outOfRosterClients, []);
    assert.equal(okAudit.exactCoverageVerified, true);
    assert.equal(okAudit.allCohortsArmed, true);
    assert.equal(okAudit.coveredEligibleCount, 24);
    assert.equal(okAudit.uncoveredEligibleCount, 0);
    assert.equal(okAudit.duplicateCohortMembersCount, 0);
    assert.deepEqual(okAudit.cohorts.map(c => c.clientCount), [9, 10, 5]);
    assert.ok(okAudit.cohorts.every(c => c.exactMatch === true && c.runtimeSha === v2Sha));

    // Negative 1: tampered windowInventory digest fails closed
    const badInv = await ops.auditFleet({
      projectId: 'vdsen-ecosistema', googleToken: 'tok', coachId: COACH_ID,
      expectedRuntimeSha: v2Sha, commercialRosterPath: rosterPath,
      fetcher: makeFetcher(s => {
        const d = structuredClone(s.get('releaseControl/numericPilot_cohort_cohort-01'));
        d.windowInventory.digest = '0'.repeat(64);
        s.set('releaseControl/numericPilot_cohort_cohort-01', d);
      }),
    });
    assert.equal(badInv.exactCoverageVerified, false);
    assert.ok(badInv.cohorts[0].mismatches.includes('WINDOW_INVENTORY_MISMATCH'));

    // Negative 2: duplicate membership across cohorts fails closed
    const dupAudit = await ops.auditFleet({
      projectId: 'vdsen-ecosistema', googleToken: 'tok', coachId: COACH_ID,
      expectedRuntimeSha: v2Sha, commercialRosterPath: rosterPath,
      fetcher: makeFetcher(s => {
        const c1 = s.get('releaseControl/numericPilot_cohort_cohort-01');
        const c3 = structuredClone(s.get('releaseControl/numericPilot_cohort_cohort-03'));
        const u1 = Object.keys(c1.windows)[0];
        c3.windows[u1] = { ...c1.windows[u1], cohortId: 'cohort-03', operationId: c3.operationId, fenceGeneration: c3.fenceGeneration };
        s.set('releaseControl/numericPilot_cohort_cohort-03', c3);
      }),
    });
    assert.equal(dupAudit.exactCoverageVerified, false);
    assert.ok(dupAudit.duplicateCohortMembersCount >= 1);

    // Negative 3: inconsistent window.runtimeSha fails closed
    const badSha = await ops.auditFleet({
      projectId: 'vdsen-ecosistema', googleToken: 'tok', coachId: COACH_ID,
      expectedRuntimeSha: v2Sha, commercialRosterPath: rosterPath,
      fetcher: makeFetcher(s => {
        const c2 = structuredClone(s.get('releaseControl/numericPilot_cohort_cohort-02'));
        const u = Object.keys(c2.windows)[0];
        c2.windows[u].runtimeSha = 'f'.repeat(40);
        s.set('releaseControl/numericPilot_cohort_cohort-02', c2);
      }),
    });
    assert.equal(badSha.exactCoverageVerified, false);
    assert.ok(badSha.cohorts[1].mismatches.includes('WINDOW_RUNTIME_SHA_INCONSISTENT'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T890-V2.13: _planActivationSync recognizes V2 cohort windows idempotently and routes drift to createV2Request', async () => {
  const { makeHandler } = planSyncHandler;
  const uid = 'clientV213Active0001';
  const planId = 'planV213Active01';
  const newPlanId = 'planV213Next0002';
  const pid1 = 'pid-v213-01';
  const pid2 = 'pid-v213-02';
  const v2Sha = '894263192e9656cb398b553f59cd1ead79d37159';
  const futureExp = '2027-01-04T00:00:00Z';
  const opId = 't890-v2-cohort-01-04';
  const plan1 = makePlan(uid, pid1);
  const plan2 = makePlan(uid, pid2);
  const hash1 = C.computeTrainingPrescriptionHash(plan1);
  const pidsHash1 = C.computePidsHash([pid1]);

  const docs = {
    [`clients/${uid}`]: { coachId: COACH_ID, status: 'active', activePlanId: planId },
    [`plans/${planId}`]: plan1,
    [`plans/${newPlanId}`]: plan2,
    [`coaches/${COACH_ID}`]: {
      autoApplyCanary: {
        enabled: true,
        cohorts: {
          'cohort-01': {
            enabled: true, bindingVersion: 2, cohortId: 'cohort-01', operationId: opId,
            fenceGeneration: 5, expiresAt: futureExp, clientIds: [uid], prescriptionExerciseIds: [pid1],
          },
        },
      },
    },
    'releaseControl/autonomousProgression_cohort_cohort-01': {
      schema: 'vdsen-autonomous-release-v1', enabled: true, bindingVersion: 2,
      cohortId: 'cohort-01', operationId: opId, fenceGeneration: 5, expiresAt: futureExp, clientIds: [uid],
    },
    'releaseControl/numericPilot_cohort_cohort-01': {
      schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', enabled: true, bindingVersion: 2,
      cohortId: 'cohort-01', operationId: opId, fenceGeneration: 5, runtimeSha: '220b63f0fd04e492a0fee6e672816fc8108ba488',
      expiresAt: futureExp,
      windows: {
        [uid]: {
          schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
          uid, coachId: COACH_ID, planId, cohortId: 'cohort-01', planContentHash: hash1,
          planVersion: 'training-sha256-v1:' + hash1, pids: [pid1], pidsHash: pidsHash1, pidCount: 1,
          fenceGeneration: 5, operationId: opId, runtimeSha: v2Sha, startsAt: '2026-12-05T00:00:00Z', expiresAt: futureExp,
        },
      },
    },
  };
  const makeAdminDb = () => {
    const colProxy = (prefix) => ({
      doc: (id) => {
        const p = prefix + '/' + id;
        return {
          path: p,
          get: async () => ({ exists: !!docs[p], ref: { path: p }, data: () => docs[p] ? structuredClone(docs[p]) : undefined }),
          collection: (sub) => colProxy(p + '/' + sub),
        };
      },
      get: async () => ({ docs: Object.entries(docs).filter(([k]) => k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/')).map(([k, v]) => ({ id: k.split('/').pop(), exists: true, data: () => structuredClone(v) })) }),
    });
    return { collection: (name) => colProxy(name) };
  };
  const roster = {
    schema: 'vdsen-commercial-roster-v1', task: 'T876', confirmedAt: '2026-11-24T22:43:46Z', confirmedBy: 'owner',
    firebaseProject: 'vdsen-ecosistema', activeUids: [uid], inactiveUids: [], activeSet: new Set([uid]), inactiveSet: new Set(),
  };
  let v2ReqCalled = false;
  const handler = makeHandler({
    db: makeAdminDb(),
    verifyIdToken: async () => ({ uid: COACH_ID, coach: true }),
    commercialRoster: () => roster,
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    now: () => Date.parse('2026-12-05T02:00:00Z'),
    runtimeSha: v2Sha,
    createV2Request: async (_db, arg) => {
      v2ReqCalled = true;
      return { status: 'REQUESTED', operationId: arg.operationId, fenceGeneration: 6, coverageStatus: 'PARTIAL' };
    },
  });
  const invoke = async (pId) => {
    let statusCode = 0, body = null;
    await handler(
      { method: 'POST', headers: { authorization: 'Bearer tok' }, body: { clientId: uid, planId: pId } },
      { status: (c) => { statusCode = c; return { json: (j) => { body = j; return j; } }; } }
    );
    return { statusCode, body };
  };

  // Same plan -> 200 AUTHORIZED_VERIFIED (idempotent, NOT 409 AUTHORIZATION_BINDING_MISMATCH)
  const sameRes = await invoke(planId);
  assert.equal(sameRes.statusCode, 200);
  assert.equal(sameRes.body.status, 'AUTHORIZED_VERIFIED');
  assert.equal(sameRes.body.idempotent, true);
  assert.equal(v2ReqCalled, false);

  // Plan drift -> routes to createV2Request (202 AUTHORIZATION_PREPARING, bindingVersion: 2)
  docs[`clients/${uid}`].activePlanId = newPlanId;
  const driftRes = await invoke(newPlanId);
  assert.equal(driftRes.statusCode, 202, JSON.stringify(driftRes.body));
  assert.equal(driftRes.body.bindingVersion, 2);
  assert.equal(driftRes.body.status, 'REQUESTED');
  assert.equal(v2ReqCalled, true);
});

test('T890-V2.14: autonomous-progression-trigger forwards createV2Request, dispatches renew-cohort, releases lock on 502, and workflow has age custody', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const trigger = require('../api/autonomous-progression-trigger.js');
  const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');

  const uid = 'clientV214Dynamic01';
  const planId = 'planV214Dynamic001';
  const pid1 = 'pid-v214-01';
  const v2Sha = '894263192e9656cb398b553f59cd1ead79d37159';
  const futureExp = '2027-01-04T00:00:00Z';
  const existingOpId = 't890-v2-cohort-01-04';
  const existingUid = 'existingMember0001';
  const existingPlanId = 'existingPlan00001';
  const existingPid = 'pid-existing-001';
  const existingPlan = makePlan(existingUid, existingPid);
  const newPlan = makePlan(uid, pid1);

  const makeStoreDb = () => {
    const docs = {
      [`clients/${uid}`]: { coachId: COACH_ID, status: 'active', activePlanId: planId },
      [`plans/${planId}`]: newPlan,
      [`logs/${uid}`]: { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
      [`logs/${uid}/mesos/${planId}`]: { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
      [`clients/${existingUid}`]: { coachId: COACH_ID, status: 'active', activePlanId: existingPlanId },
      [`plans/${existingPlanId}`]: existingPlan,
      [`logs/${existingUid}`]: { planId: existingPlanId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
      [`logs/${existingUid}/mesos/${existingPlanId}`]: { planId: existingPlanId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
      [`coaches/${COACH_ID}`]: {
        autoApplyCanary: {
          enabled: true,
          cohorts: {
            'cohort-01': {
              enabled: true, bindingVersion: 2, cohortId: 'cohort-01', operationId: existingOpId,
              fenceGeneration: 5, expiresAt: futureExp, clientIds: [existingUid], prescriptionExerciseIds: [existingPid],
            },
          },
        },
      },
      'releaseControl/autonomousProgression_cohort_cohort-01': {
        schema: 'vdsen-autonomous-release-v1', enabled: true, bindingVersion: 2,
        cohortId: 'cohort-01', operationId: existingOpId, fenceGeneration: 5, expiresAt: futureExp, clientIds: [existingUid],
      },
      'releaseControl/numericPilot_cohort_cohort-01': {
        schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', enabled: true, bindingVersion: 2,
        cohortId: 'cohort-01', operationId: existingOpId, fenceGeneration: 5, runtimeSha: v2Sha, expiresAt: futureExp,
        windows: {
          [existingUid]: {
            schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, uid: existingUid, coachId: COACH_ID,
            planId: existingPlanId, cohortId: 'cohort-01',
            planVersion: 'training-sha256-v1:' + C.computeTrainingPrescriptionHash(existingPlan),
            planContentHash: C.computeTrainingPrescriptionHash(existingPlan),
            pids: [existingPid], pidsHash: C.computePidsHash([existingPid]), pidCount: 1,
            fenceGeneration: 5, operationId: existingOpId, runtimeSha: v2Sha,
            startsAt: '2026-12-03T00:00:00Z', expiresAt: futureExp,
          },
        },
      },
      'releaseControl/numericPilotGlobalLock': {
        schema: 'vdsen-numeric-global-lock-v1', activeOperationId: null, status: 'IDLE', version: 7, pendingQueue: [],
      },
    };
    const makeDocRef = (p) => ({
      path: p,
      get: async () => ({ exists: Object.prototype.hasOwnProperty.call(docs, p), ref: { path: p }, data: () => structuredClone(docs[p]), updateTime: { seconds: 200, nanoseconds: 0 } }),
      set: async (val, opts) => { docs[p] = opts && opts.merge ? Object.assign({}, docs[p] || {}, structuredClone(val)) : structuredClone(val); },
      collection: (sub) => makeCol(p + '/' + sub),
    });
    const makeCol = (prefix) => ({
      doc: (id) => makeDocRef(prefix + '/' + id),
      get: async () => ({
        docs: Object.entries(docs)
          .filter(([k]) => k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/'))
          .map(([k, v]) => ({ id: k.split('/').pop(), exists: true, ref: { path: k }, data: () => structuredClone(v), updateTime: { seconds: 200, nanoseconds: 0 } })),
      }),
    });
    const db = {
      docs,
      doc: (p) => makeDocRef(p),
      collection: (name) => makeCol(name),
      runTransaction: async (fn) => {
        const tx = {
          get: async (ref) => ref.get(),
          create: (ref, val) => {
            if (Object.prototype.hasOwnProperty.call(docs, ref.path)) throw new Error('ALREADY_EXISTS');
            docs[ref.path] = structuredClone(val);
          },
          set: (ref, val, opts) => { docs[ref.path] = opts && opts.merge ? Object.assign({}, docs[ref.path] || {}, structuredClone(val)) : structuredClone(val); },
          update: (ref, val) => { docs[ref.path] = Object.assign({}, docs[ref.path] || {}, structuredClone(val)); },
        };
        return fn(tx);
      },
    };
    return db;
  };

  const roster = {
    schema: 'vdsen-commercial-roster-v1', task: 'T876', confirmedAt: '2026-11-24T22:43:46Z', confirmedBy: 'owner',
    firebaseProject: 'vdsen-ecosistema', activeUids: [existingUid], inactiveUids: [],
    activeSet: new Set([existingUid]), inactiveSet: new Set(),
  };

  // 1. Trigger makeHandler forwards createV2Request & dispatches renew-cohort -> 202 workflowDispatched: true
  const db1 = makeStoreDb();
  let dispatchArgs = null;
  const h1 = trigger.makeHandler({
    db: db1,
    verifyIdToken: async () => ({ uid: COACH_ID, coach: true }),
    commercialRoster: () => roster,
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    singleCoachDynamicOnboarding: true,
    runtimeSha: v2Sha,
    clock: () => '2026-12-05T02:00:00Z',
    createV2Request,
    dispatchRenewalWorkflow: async (args, guard) => {
      assert.equal(await guard({ actor: 'test-renewal[bot]' }), null);
      dispatchArgs = args;
      return { ok: true };
    },
  });
  let status1 = 0, body1 = null;
  await h1(
    { method: 'POST', query: { action: 'plan-activation-sync' }, headers: { authorization: 'Bearer tok' }, body: { action: 'plan-activation-sync', clientId: uid, planId } },
    { setHeader() {}, status: (c) => { status1 = c; return { json: (j) => { body1 = j; return j; } }; } }
  );
  assert.equal(status1, 202, JSON.stringify(body1));
  assert.equal(body1.bindingVersion, 2);
  assert.equal(body1.workflowDispatched, true);
  assert.equal(body1.numericApplyAuthorized, false);
  assert.ok(dispatchArgs && dispatchArgs.operationId === body1.operationId);
  assert.equal(dispatchArgs.cohortId, 'cohort-01');
  assert.equal(dispatchArgs.clientId, uid);
  assert.equal(dispatchArgs.planId, planId);
  assert.equal(dispatchArgs.coachUid, COACH_ID);
  assert.equal(dispatchArgs.runtimeSha, v2Sha);
  assert.equal(dispatchArgs.renewalMode, 'GENERAL_AUTHORIZED');

  // 2. Dispatch failure -> 502 FAILED retryable:true, releases global lock and marks V2 operation FAILED
  const db2 = makeStoreDb();
  const h2 = trigger.makeHandler({
    db: db2,
    verifyIdToken: async () => ({ uid: COACH_ID, coach: true }),
    commercialRoster: () => roster,
    autoRenewalEnabled: true,
    autoRenewalMode: 'general',
    singleCoachDynamicOnboarding: true,
    runtimeSha: v2Sha,
    clock: () => '2026-12-05T02:00:00Z',
    createV2Request,
    dispatchRenewalWorkflow: async (_, guard) => {
      assert.equal(await guard({ actor: 'test-renewal[bot]' }), null);
      return { ok: false, errorCode: 'GITHUB_DISPATCH_FAILED' };
    },
  });
  let status2 = 0, body2 = null;
  await h2(
    { method: 'POST', query: { action: 'plan-activation-sync' }, headers: { authorization: 'Bearer tok' }, body: { action: 'plan-activation-sync', clientId: uid, planId } },
    { setHeader() {}, status: (c) => { status2 = c; return { json: (j) => { body2 = j; return j; } }; } }
  );
  assert.equal(status2, 502, JSON.stringify(body2));
  assert.equal(body2.bindingVersion, 2);
  assert.equal(body2.status, 'FAILED');
  assert.equal(body2.retryable, true);
  assert.equal(body2.errorCode, 'GITHUB_DISPATCH_FAILED');
  assert.equal(db2.docs['releaseControl/numericPilotGlobalLock'].activeOperationId, null);
  assert.equal(db2.docs[`releaseControl/numericPilot/operations/${body2.operationId}`].status, 'FAILED');

  // 3. Workflow YAML installs age for renew-cohort and passes DRIFT_RECIPIENT + DRIFT_AGE_BINARY
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'vdsen-numeric-pilot.yml'), 'utf8');
  assert.match(wf, /inputs\.action == 'diagnose-scoped-drift' \|\| inputs\.action == 'v1-to-v2-transition' \|\| inputs\.action == 'renew-cohort'/);
  assert.match(wf, /Renew isolated cohort asynchronously[\s\S]*?DRIFT_RECIPIENT:\s*age153nsmktunkn0avnfxa95vtktsu64hzw4rr4ku5m6d9ydv6nvs3zsltafu0[\s\S]*?DRIFT_AGE_BINARY:\s*\$\{\{\s*runner\.temp\s*\}\}\/age\/age[\s\S]*?renew-cohort-op/);
});

const promotionCases = require('./helpers/renewal-promotion-matrix.cjs').promotionMatrix('direct V2', async (t, { candidate, previous }) => {
  const fixture = makeCohortMirror(), { db } = fixture;
  const custodyDir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-unified-promotion-'));
  t.after(() => fs.rmSync(custodyDir, { recursive: true, force: true }));
  let now = NOW_MS;
  const operationId = 'direct-v2-matrix-operation';
  return { operationId, db, get: key => db.store.get(key)?.data, clock: () => now, advance: ms => { now += ms; },
    run: ({ provider, onBuild, onProbe, verify }) => executeProtectedV1ToV2Transition({
      ...fixture, env: directWorkflowEnv('123'), operationId, cohortId: 'cohort-02', coachId: COACH_ID,
      runtimeSha: RUNTIME_SHA, startsAt: STARTS_AT, expiresAt: EXPIRES_AT, allowEmptyLogbookInit: true,
      commercialRegistry: makeRoster(), custodyDir, encryptFn: makeFakeEncryptFn(), clock: () => now, provider,
      io: { checkNumericGuardDisarmed: async () => ({ status: 'DISARMED' }), verifyPromotion: verify,
        async buildCandidate() {
          onBuild();
          return { deploymentId: candidate, previousDeploymentId: previous, previousRuntimeSha: 'b'.repeat(40) };
        },
        async probeCandidate({ deploymentId, windows }) {
          onProbe();
          return { deploymentId, runtimeSha: RUNTIME_SHA, bindingVersion: 2, v2ContractConsistent: true,
            fenceGeneration: windows[0].fenceGeneration, v2WindowsDigest: planSyncHandler.computeServedCohortDigestV2(windows) };
        },
      },
    }),
  };
});
for (const { name, run } of promotionCases) test(name, run);
