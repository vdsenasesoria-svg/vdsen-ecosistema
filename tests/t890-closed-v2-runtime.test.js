'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../scripts/release/app-live.cjs');
const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');

test('closed V2 dispatch is bound to the protected exact SHA while numeric release remains OFF', () => {
  const sha = 'a'.repeat(40);
  const approved = {
    GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha,
    INPUT_RECOVER_CLOSED_V2: 'true', INPUT_RUNTIME: sha, VDSEN_V2_RECOVERY_APPROVED_SHA: sha,
    INPUT_UID: 'FLEET:RECOVERY-STAGE', VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false',
  };
  assert.equal(invocation(approved, 'prepare-runtime').authorized, true);
  assert.throws(() => invocation(approved, 'arm-fences'), /RECOVERY_ACTION_INVALID/);
  assert.throws(() => invocation({ ...approved, VDSEN_V2_RECOVERY_APPROVED_SHA: '' }, 'prepare-runtime'), /RECOVERY_EXACT_SHA_NOT_APPROVED/);
  assert.throws(() => invocation({ ...approved, INPUT_RUNTIME: 'b'.repeat(40) }, 'prepare-runtime'), /RECOVERY_CANONICAL_SHA_MISMATCH/);
  assert.throws(() => invocation({ ...approved, VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }, 'prepare-runtime'), /NUMERIC_PILOT_MUST_REMAIN_DISABLED/);
  assert.throws(() => invocation({ ...approved, INPUT_UID: 'FLEET:RECOVERY-PROMOTE' }, 'prepare-runtime'), /RECOVERY_STAGE_RUN_REQUIRED/);
});

test('full package identity includes backend code and rejects additional files', () => {
  const runtimeSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-recovery-package-test-'));
  try {
    A.exportCandidateTree(runtimeSha, dir);
    const identity = A.completeExportIdentity(runtimeSha);
    assert.match(identity.packageTree, /^[a-f0-9]{40}$/);
    assert.ok(identity.verifiedExportFiles > A.servedSurface().length);
    assert.equal(A.verifyCompleteExport(runtimeSha, dir), identity.verifiedExportFiles);
    const backend = path.join(dir, 'api', 'autonomous-progression-trigger.js');
    const exact = fs.readFileSync(backend);
    fs.appendFileSync(backend, '\n// modified package');
    assert.throws(() => A.verifyCompleteExport(runtimeSha, dir), /Candidate export blob differs: api\/autonomous-progression-trigger.js/);
    fs.writeFileSync(backend, exact);
    fs.writeFileSync(path.join(dir, 'unexpected.txt'), 'unreviewed file');
    assert.throws(() => A.verifyCompleteExport(runtimeSha, dir), /file count differs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an already claimed STAGE is rejected even after the alias returns to baseline', () => {
  const { assertPromotionClaims } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const runtimeSha = 'a'.repeat(40);
  const claim = { id: 456, name: 'closed-v2-promotion-123', expired: false,
    workflow_run: { id: 789, head_branch: 'codex/client-app-next', head_sha: runtimeSha } };
  const expected = { stageRunId: '123', runId: '789', artifactId: '456', runtimeSha };
  assert.doesNotThrow(() => assertPromotionClaims({ total_count: 0, artifacts: [] }));
  assert.doesNotThrow(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }, expected));
  assert.throws(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }), /RECOVERY_STAGE_ALREADY_CONSUMED/);
  assert.throws(() => assertPromotionClaims({ total_count: 1, artifacts: [claim] }, { ...expected, runId: '999' }), /RECOVERY_PROMOTION_CLAIM_MISMATCH/);
  assert.throws(() => assertPromotionClaims({ total_count: 2, artifacts: [claim] }, expected), /RECOVERY_PROMOTION_CLAIMS_UNVERIFIED/);
});

test('protected recovery provenance binds exact package, one-use claim, alias and cohort evidence', () => {
  const { PROTECTED_RECOVERY_BASELINE: baseline, verifyProtectedRecoveryBaseline: verify } =
    require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  const cohorts = [9, 10, 5].map((windowCount, i) => ({ cohortId: 'cohort-0' + (i + 1),
    shardSetDigest: 'a'.repeat(64), windowsDigest: 'b'.repeat(64), windowCount }));
  const shared = { runtimeSha: baseline.runtimeSha, operationId: baseline.operationId,
    baselineDeployment: baseline.previousDeployment, recoveryMode: 'CLOSED_V2',
    packageTree: baseline.packageTree, verifiedExportFiles: baseline.verifiedExportFiles };
  const evidence = {
    gitTree: baseline.packageTree,
    stage: { ...shared, schema: 'vdsen-fleet-recovery-stage-v1', status: 'STAGED_NOT_PROMOTED',
      stagedId: baseline.deployment, expectedLive: baseline.previousDeployment, digest: baseline.seal,
      clientCount: 24, pidCount: baseline.expectedLivePids, shardCount: 5, attestedCohorts: cohorts },
    claim: { stageRunId: baseline.stageRunId, runtimeSha: baseline.runtimeSha, operationId: baseline.operationId,
      stagedId: baseline.deployment },
    report: { ...shared, schema: 'vdsen-fleet-runtime-prep-v1', status: 'FLEET_RUNTIME_READY_FENCES_CLOSED',
      fleetDeployment: baseline.deployment, recoveryStageRunId: baseline.stageRunId, verifiedPublicPaths: 46,
      rosterSummary: { eligibleCount: 24, totalEligiblePids: baseline.expectedLivePids, cohortCount: 3 }, cohorts: structuredClone(cohorts),
      attestation: { attested: true, deploymentId: baseline.deployment, alias: 'vdsen-ecosistema.vercel.app',
        runtimeSha: baseline.runtimeSha, recoverySeal: baseline.seal, attestedCohorts: structuredClone(cohorts),
        envNames: [1, 2, 3, 4, 5].map(i => 'VDSEN_NUMERIC_COHORT_' + i) } },
  };
  assert.equal(verify(evidence).status, 'VERIFIED_CLOSED_V2_PROVENANCE');
  const cases = [
    [e => { e.gitTree = '0'.repeat(40); }, 'TREE'],
    [e => { e.stage.expectedLive = 'dpl_Another'; }, 'STAGE'],
    [e => { e.claim.stageRunId = '987654'; }, 'CLAIM'],
    [e => { e.report.recoveryStageRunId = '987654'; }, 'PROMOTION'],
    [e => { e.report.attestation.deploymentId = 'dpl_Another'; }, 'ATTESTATION'],
    [e => { e.report.attestation.envNames.pop(); }, 'SHARDS'],
    [e => { e.report.attestation.attestedCohorts[0].windowsDigest = 'd'.repeat(64); }, 'SHARDS'],
    [e => { e.report.rosterSummary.totalEligiblePids--; }, 'SHARDS'],
  ];
  for (const [mutate, stage] of cases) {
    const substitute = structuredClone(evidence);
    mutate(substitute);
    assert.throws(() => verify(substitute), new RegExp('RECOVERY_BASELINE_' + stage + '_MISMATCH'));
  }
});

test('inspectClosedV2Fleet preserves frozen V2 shards across legitimate closed-fence plan drift and rejects tampering', () => {
  const C = require('../api/_numericPilotContract.js');
  const { computeWindowInventoryDigest } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { inspectClosedV2Fleet, projectClosedV2Fleet } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const coachId = 'coach-closed-v2-unit';
  const cohortId = 'cohort-03';
  const opId = 't890-v2-cohort-03-01';
  const runtimeSha = '1'.repeat(40);
  const startsAt = '2026-12-05T00:00:00Z';
  const expiresAt = '2027-01-04T00:00:00Z';
  const makeWindow = (uid, planId, pids, contentSeed) => {
    const planContentHash = C.computePlanContentHash({ seed: contentSeed });
    return {
      schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: true,
      coachId, cohortId, operationId: opId, fenceGeneration: 7, uid, planId,
      planContentHash, planVersion: 'training-sha256-v1:' + planContentHash,
      pids, pidsHash: C.computePidsHash(pids), pidCount: pids.length,
      runtimeSha, startsAt, expiresAt,
    };
  };
  const uidReplaced = 'client-replaced';
  const uidPidsChanged = 'client-pids-changed';
  const uidHashEdited = 'client-hash-edited';
  const uidStable = 'client-stable';
  const uids = [uidReplaced, uidPidsChanged, uidHashEdited, uidStable];
  const histWindows = {
    [uidReplaced]: makeWindow(uidReplaced, 'plan-old-1', ['pid-a1', 'pid-a2', 'pid-a3'], 'hist-1'),
    [uidPidsChanged]: makeWindow(uidPidsChanged, 'plan-same-2', ['pid-b1', 'pid-b2'], 'hist-2'),
    [uidHashEdited]: makeWindow(uidHashEdited, 'plan-same-3', ['pid-c1'], 'hist-3'),
    [uidStable]: makeWindow(uidStable, 'plan-same-4', ['pid-d1'], 'hist-4'),
  };
  const scope = { coachId, cohortId, operationId: opId, fenceGeneration: 7 };
  const allHistPids = [...new Set(Object.values(histWindows).flatMap(w => w.pids))].sort();
  const baseCohorts = [{
    cohortId,
    fences: {
      releaseFence: { ...scope, bindingVersion: 2, enabled: false, clientIds: uids, expiresAt },
      numericFence: {
        ...scope, bindingVersion: 2, enabled: false, expiresAt, windows: histWindows,
        windowInventory: {
          ...scope, bindingVersion: 2, schema: 'vdsen-window-inventory-v1',
          windowIds: uids, digest: computeWindowInventoryDigest(scope, uids),
        },
      },
      coachCanaryCohort: { ...scope, bindingVersion: 2, enabled: false, clientIds: uids, expiresAt, prescriptionExerciseIds: allHistPids },
      coachCanaryEnabled: false,
    },
  }];
  const baseEligible = [
    { uid: uidReplaced, coachId, planId: 'plan-new-1', pids: ['pid-new-1'], pidsHash: C.computePidsHash(['pid-new-1']), pidCount: 1, planContentHash: C.computePlanContentHash({ seed: 'live-1' }) },
    { uid: uidPidsChanged, coachId, planId: 'plan-same-2', pids: ['pid-b1'], pidsHash: C.computePidsHash(['pid-b1']), pidCount: 1, planContentHash: C.computePlanContentHash({ seed: 'live-2' }) },
    { uid: uidHashEdited, coachId, planId: 'plan-same-3', pids: ['pid-c1'], pidsHash: C.computePidsHash(['pid-c1']), pidCount: 1, planContentHash: C.computePlanContentHash({ seed: 'live-3-edited' }) },
    { uid: uidStable, coachId, planId: 'plan-same-4', pids: ['pid-d1'], pidsHash: C.computePidsHash(['pid-d1']), pidCount: 1, planContentHash: histWindows[uidStable].planContentHash },
  ];

  const inspection = inspectClosedV2Fleet(baseEligible, baseCohorts, coachId);
  assert.equal(inspection.historicalPidCount, 7);
  assert.equal(inspection.livePidCount, 4);
  assert.equal(inspection.pendingPlanAuthorizations.length, 3);
  assert.deepEqual(
    inspection.pendingPlanAuthorizations.map(p => [p.uid, p.reason, p.operationalAuthority]),
    [
      [uidHashEdited, 'PLAN_PRESCRIPTION_MODIFIED', 'PENDING_AUTHORIZATION'],
      [uidPidsChanged, 'PLAN_PIDS_MODIFIED', 'PENDING_AUTHORIZATION'],
      [uidReplaced, 'PLAN_REPLACED', 'PENDING_AUTHORIZATION'],
    ],
  );
  const projected = projectClosedV2Fleet(baseEligible, baseCohorts, coachId);
  assert.deepEqual(projected, inspection.shards);
  const shardWindows = projected.flatMap(s => s.windows);
  assert.equal(shardWindows.length, 4);
  for (const w of shardWindows) {
    const hist = histWindows[w.uid];
    assert.ok(C.windowFieldsMatch(w, hist));
    assert.equal(w.planId, hist.planId);
    assert.equal(w.pidsHash, hist.pidsHash);
    assert.equal(w.pidCount, hist.pidCount);
    assert.equal(w.planContentHash, hist.planContentHash);
    assert.notEqual(w.planId, 'plan-new-1');
  }

  // Fail-closed tampering checks
  const cases = [
    ['corrupted inventory', c => { c[0].fences.numericFence.windowInventory.digest = '0'.repeat(64); }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['corrupted window pidsHash', c => { c[0].fences.numericFence.windows[uidStable].pidsHash = 'f'.repeat(64); }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['tampered coach pids', c => { c[0].fences.coachCanaryCohort.prescriptionExerciseIds.push('pid-new-1'); }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['revoked window', c => { c[0].fences.numericFence.windows[uidStable].revoked = true; }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['open fence', c => { c[0].fences.numericFence.enabled = true; }, /RECOVERY_V2_FENCES_NOT_CLOSED/],
    ['generation mismatch', c => { c[0].fences.releaseFence.fenceGeneration = 99; }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['operation mismatch', c => { c[0].fences.coachCanaryCohort.operationId = 'other-op'; }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
    ['expiry mismatch', c => { c[0].fences.numericFence.expiresAt = '2027-02-01T00:00:00Z'; }, /RECOVERY_V2_AUTHORIZATION_DRIFT/],
  ];
  for (const [label, mutate, expectedErr] of cases) {
    const copy = structuredClone(baseCohorts);
    mutate(copy);
    assert.throws(() => inspectClosedV2Fleet(baseEligible, copy, coachId), expectedErr, label);
  }
  // Uncovered / out-of-roster checks
  assert.throws(
    () => inspectClosedV2Fleet([...baseEligible, { ...baseEligible[3], uid: 'extra-uncovered' }], baseCohorts, coachId),
    /RECOVERY_V2_COVERAGE_INCOMPLETE/,
  );
  assert.throws(
    () => inspectClosedV2Fleet(baseEligible.slice(0, 3), baseCohorts, coachId),
    /RECOVERY_V2_AUTHORIZATION_DRIFT/,
  );
  // Duplicate member across two cohorts
  const dupCohorts = [
    baseCohorts[0],
    { ...structuredClone(baseCohorts[0]), cohortId: 'cohort-04' },
  ];
  dupCohorts[1].fences.releaseFence.cohortId = 'cohort-04';
  dupCohorts[1].fences.numericFence.cohortId = 'cohort-04';
  dupCohorts[1].fences.numericFence.windowInventory.cohortId = 'cohort-04';
  dupCohorts[1].fences.numericFence.windowInventory.digest = computeWindowInventoryDigest({ coachId, cohortId: 'cohort-04', operationId: opId, fenceGeneration: 7 }, uids);
  for (const u of uids) dupCohorts[1].fences.numericFence.windows[u].cohortId = 'cohort-04';
  assert.throws(() => inspectClosedV2Fleet(baseEligible, dupCohorts, coachId), /RECOVERY_V2_AUTHORIZATION_DRIFT/);
});

test('protected recovery baselines chain Entry 0 -> Entry 1 -> Entry 2 -> Entry 3 -> Entry 4 -> Entry 5 -> Entry 6 -> Entry 7 -> Entry 8 -> Entry 9 -> Entry 10 -> Entry 11 -> Entry 12 -> Entry 13 -> Entry 14 -> Entry 15 -> Entry 16 -> Entry 17 -> Entry 18 -> Entry 19 -> Entry 20 -> Entry 21 -> Entry 22 -> Entry 23 -> Entry 24 -> Entry 25 -> Entry 26 -> Entry 27 -> Entry 28 -> Entry 29 -> Entry 30 -> Entry 31 -> Entry 32 -> Entry 33 -> Entry 34 -> Entry 35 with readerVersion awareness', () => {
  const {
    PROTECTED_RECOVERY_BASELINES,
    PROTECTED_RECOVERY_BASELINE,
    findProtectedRecoveryBaseline,
    isBaselineChainAnchoredToState,
  } = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');
  assert.equal(PROTECTED_RECOVERY_BASELINES.length, 59);
  assert.equal(PROTECTED_RECOVERY_BASELINE.runId, '52899819084');
  assert.equal(PROTECTED_RECOVERY_BASELINE.stageRunId, '52899494389');
  assert.equal(PROTECTED_RECOVERY_BASELINE.deployment, 'dpl_5Y5a4zruqa5PB68Wr2notpgMnW8G');
  assert.equal(PROTECTED_RECOVERY_BASELINE.runtimeSha, '329f83194d43081765fba3c3dd28493272dee003');
  assert.equal(PROTECTED_RECOVERY_BASELINE.previousDeployment, PROTECTED_RECOVERY_BASELINES[57].deployment);
  assert.equal(PROTECTED_RECOVERY_BASELINES[57].runId, '52883894866');
  assert.equal(PROTECTED_RECOVERY_BASELINES[49].runId, '52555894293');
  assert.equal(PROTECTED_RECOVERY_BASELINES[48].runId, '52458382719');
  assert.equal(PROTECTED_RECOVERY_BASELINES[47].runId, '52448447104');
  assert.equal(PROTECTED_RECOVERY_BASELINES[46].runId, '52383932531');
  assert.equal(PROTECTED_RECOVERY_BASELINES[45].runId, '52333607740');
  assert.equal(PROTECTED_RECOVERY_BASELINES[44].runId, '52067263242');
  assert.equal(PROTECTED_RECOVERY_BASELINES[43].runId, '52046899826');
  assert.equal(PROTECTED_RECOVERY_BASELINES[42].runId, '52027922389');
  assert.equal(PROTECTED_RECOVERY_BASELINES[41].runId, '51897423187');
  assert.equal(PROTECTED_RECOVERY_BASELINES[40].runId, '51890405195');
  assert.equal(PROTECTED_RECOVERY_BASELINES[39].runId, '51865136237');
  assert.equal(PROTECTED_RECOVERY_BASELINES[38].runId, '51694320351');
  assert.equal(PROTECTED_RECOVERY_BASELINES[37].runId, '51506440281');
  assert.equal(PROTECTED_RECOVERY_BASELINES[36].runId, '51250791337');
  assert.equal(PROTECTED_RECOVERY_BASELINES[35].runId, '51220306582');
  assert.equal(PROTECTED_RECOVERY_BASELINES[34].runId, '50975825378');
  assert.equal(PROTECTED_RECOVERY_BASELINES[33].runId, '50944745884');
  assert.equal(PROTECTED_RECOVERY_BASELINES[32].runId, '50900220422');
  assert.equal(PROTECTED_RECOVERY_BASELINES[30].runId, '50687570583');
  assert.equal(PROTECTED_RECOVERY_BASELINES[29].runId, '50423951664');
  assert.equal(PROTECTED_RECOVERY_BASELINES[28].runId, '50322728938');
  assert.equal(PROTECTED_RECOVERY_BASELINES[27].runId, '50074720343');
  assert.equal(PROTECTED_RECOVERY_BASELINES[26].runId, '50057872858');
  assert.equal(PROTECTED_RECOVERY_BASELINES[25].runId, '49971341439');
  assert.equal(PROTECTED_RECOVERY_BASELINES[24].runId, '49951457468');
  assert.equal(PROTECTED_RECOVERY_BASELINES[23].runId, '49807134987');
  assert.equal(PROTECTED_RECOVERY_BASELINES[22].runId, '49791394913');
  assert.equal(PROTECTED_RECOVERY_BASELINES[21].runId, '49723976728');
  assert.equal(PROTECTED_RECOVERY_BASELINES[20].runId, '49698445981');
  assert.equal(PROTECTED_RECOVERY_BASELINES[19].runId, '49530030346');
  assert.equal(PROTECTED_RECOVERY_BASELINES[18].runId, '49473380576');
  assert.equal(PROTECTED_RECOVERY_BASELINES[17].runId, '49463628752');
  assert.equal(PROTECTED_RECOVERY_BASELINES[15].runId, '49228864883');
  assert.equal(PROTECTED_RECOVERY_BASELINES[14].runId, '49212934756');
  assert.equal(PROTECTED_RECOVERY_BASELINES[13].runId, '49205974694');
  assert.equal(PROTECTED_RECOVERY_BASELINES[12].runId, '49130493572');
  assert.equal(PROTECTED_RECOVERY_BASELINES[11].runId, '49057404833');
  assert.equal(PROTECTED_RECOVERY_BASELINE.expectedLivePids, 808);
  assert.equal(PROTECTED_RECOVERY_BASELINE.expectedHistoricalPids, 808);
  assert.equal(findProtectedRecoveryBaseline('dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj')?.runId, '48552304493');
  assert.equal(PROTECTED_RECOVERY_BASELINES[10].runId, '48552304493');
  assert.equal(PROTECTED_RECOVERY_BASELINES[9].runId, '48368300798');
  assert.equal(PROTECTED_RECOVERY_BASELINES[9].previousDeployment, PROTECTED_RECOVERY_BASELINES[8].deployment);
  assert.equal(PROTECTED_RECOVERY_BASELINES[8].runId, '48360854465');
  assert.equal(findProtectedRecoveryBaseline('dpl_9VmNNP9VHV9mf4Qu9mUdKmnq4neR')?.runId, '48368300798');
  assert.equal(PROTECTED_RECOVERY_BASELINE.readerVersion, 1);
  assert.equal(PROTECTED_RECOVERY_BASELINES[0].runId, '47605468065');
  assert.equal(PROTECTED_RECOVERY_BASELINES[0].readerVersion, 0);
  assert.equal(PROTECTED_RECOVERY_BASELINES[1].runId, '47971144005');
  assert.equal(PROTECTED_RECOVERY_BASELINES[1].readerVersion, 1);
  assert.equal(PROTECTED_RECOVERY_BASELINES[2].runId, '48090852871');
  assert.equal(PROTECTED_RECOVERY_BASELINES[2].deployment, 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr');
  assert.equal(PROTECTED_RECOVERY_BASELINES[3].runId, '48164575326');
  assert.equal(PROTECTED_RECOVERY_BASELINES[3].deployment, 'dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT');
  assert.equal(PROTECTED_RECOVERY_BASELINES[4].runId, '48202184397');
  assert.equal(PROTECTED_RECOVERY_BASELINES[4].deployment, 'dpl_CTpgxAmSzeMS18we4rfdGtk2RUkv');
  assert.equal(PROTECTED_RECOVERY_BASELINES[5].runId, '48212864583');
  assert.equal(PROTECTED_RECOVERY_BASELINES[5].deployment, 'dpl_B7NvGZqZzip5Gnwq1Ven6u5eExFk');
  assert.equal(PROTECTED_RECOVERY_BASELINES[6].runId, '48234474566');
  assert.equal(PROTECTED_RECOVERY_BASELINES[6].deployment, 'dpl_DmxjyW8LeNxW8vPpPRmHXfrASutz');
  assert.equal(PROTECTED_RECOVERY_BASELINES[7].runId, '48341648327');
  assert.equal(PROTECTED_RECOVERY_BASELINES[7].deployment, 'dpl_BTj5QqYnZJzaq83TP9bEeEEB5edQ');
  assert.equal(findProtectedRecoveryBaseline('dpl_Di5bdkymiPA3ZoCbUPnRxCYXUBM7')?.runId, '48360854465');
  assert.equal(findProtectedRecoveryBaseline('dpl_BTj5QqYnZJzaq83TP9bEeEEB5edQ')?.runId, '48341648327');
  assert.equal(findProtectedRecoveryBaseline('dpl_DmxjyW8LeNxW8vPpPRmHXfrASutz')?.runId, '48234474566');
  assert.equal(findProtectedRecoveryBaseline('dpl_B7NvGZqZzip5Gnwq1Ven6u5eExFk')?.runId, '48212864583');
  assert.equal(findProtectedRecoveryBaseline('dpl_CTpgxAmSzeMS18we4rfdGtk2RUkv')?.runId, '48202184397');
  assert.equal(findProtectedRecoveryBaseline('dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT')?.runId, '48164575326');
  assert.equal(findProtectedRecoveryBaseline('dpl_7DSPzuzx65chanyNY4XGYp8SVPgr')?.runId, '48090852871');
  assert.equal(findProtectedRecoveryBaseline('dpl_6hZrtrN6dc7L3sgHieonKEgBdoMw')?.runId, '47971144005');
  assert.equal(findProtectedRecoveryBaseline('dpl_9g4czYfWT4rkgswTuheXKNkDuzhv')?.runId, '47605468065');
  assert.equal(findProtectedRecoveryBaseline('dpl_unknown'), null);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_CTpgxAmSzeMS18we4rfdGtk2RUkv'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_7DSPzuzx65chanyNY4XGYp8SVPgr'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_6hZrtrN6dc7L3sgHieonKEgBdoMw'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_9g4czYfWT4rkgswTuheXKNkDuzhv'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_65fvhavKWae5aEhjRkSmZa8ciapK'), true);
  assert.equal(isBaselineChainAnchoredToState(PROTECTED_RECOVERY_BASELINE, 'dpl_foreign'), false);
});

test('inspectClosedV2Fleet accepts aligned closed inner windows (enabled: false) while rejecting non-boolean enabled', () => {
  const C = require('../api/_numericPilotContract.js');
  const { computeWindowInventoryDigest } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const { inspectClosedV2Fleet } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const coachId = 'coach-closed-aligned-unit';
  const cohortId = 'cohort-03';
  const opId = 't890-v2-cohort-03-03';
  const uid = 'client-aligned-1';
  const pids = ['pid-1'];
  const planContentHash = C.computePlanContentHash({ seed: 'aligned-1' });
  const startsAt = '2026-12-08T00:00:00Z';
  const expiresAt = '2027-01-04T00:00:00Z';
  const scope = { coachId, cohortId, operationId: opId, fenceGeneration: 10 };
  const cohorts = [{
    cohortId,
    fences: {
      releaseFence: { ...scope, bindingVersion: 2, enabled: false, clientIds: [uid], expiresAt },
      numericFence: {
        ...scope, bindingVersion: 2, enabled: false, expiresAt,
        windows: {
          [uid]: {
            schema: C.COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2, enabled: false,
            coachId, cohortId, operationId: opId, fenceGeneration: 10, uid, planId: 'plan-1',
            planContentHash, planVersion: 'training-sha256-v1:' + planContentHash,
            pids, pidsHash: C.computePidsHash(pids), pidCount: 1,
            runtimeSha: '8'.repeat(40), startsAt, expiresAt,
          },
        },
        windowInventory: {
          ...scope, bindingVersion: 2, schema: 'vdsen-window-inventory-v1',
          windowIds: [uid], digest: computeWindowInventoryDigest(scope, [uid]),
        },
      },
      coachCanaryCohort: { ...scope, bindingVersion: 2, enabled: false, clientIds: [uid], expiresAt, prescriptionExerciseIds: pids },
      coachCanaryEnabled: false,
    },
  }];
  const eligible = [{
    uid, coachId, planId: 'plan-1', pids, pidsHash: C.computePidsHash(pids), pidCount: 1, planContentHash,
  }];
  const out = inspectClosedV2Fleet(eligible, cohorts, coachId);
  assert.equal(out.historicalPidCount, 1);
  assert.equal(out.livePidCount, 1);
  assert.equal(out.shards.length, 1);
  const bad = structuredClone(cohorts);
  delete bad[0].fences.numericFence.windows[uid].enabled;
  assert.throws(() => inspectClosedV2Fleet(eligible, bad, coachId), /RECOVERY_V2_AUTHORIZATION_DRIFT/);
});

test('attestRecoveryShards verifies historical baseline against expectedAttestedCohorts even after Firestore cohort alignment', async () => {
  const { attestRecoveryShards } = require('../scripts/pilot/numeric-cohort-ops.cjs');
  const deployment = { id: 'dpl_HistBaseline1', url: 'hist-baseline.vercel.app' };
  const runtimeSha = '8'.repeat(40);
  const expectedAttestedCohorts = [
    { cohortId: 'cohort-01', windowCount: 9, windowsDigest: 'a'.repeat(64), shardSetDigest: 'f'.repeat(64) },
    { cohortId: 'cohort-03', windowCount: 5, windowsDigest: 'b'.repeat(64), shardSetDigest: 'f'.repeat(64) },
  ];
  const makeFetcher = (tamperCohortId = null) => async (rawUrl) => {
    const u = new URL(rawUrl);
    const cId = u.searchParams.get('cohortId');
    const entry = expectedAttestedCohorts.find(e => e.cohortId === cId);
    return {
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({
        schema: 'vdsen-served-cohort-probe-v1',
        deploymentId: deployment.id,
        cohortId: cId,
        runtimeSha,
        windowCount: entry.windowCount,
        windowsDigest: entry.windowsDigest,
        bindingVersion: 2,
        v2ContractConsistent: true,
        v2WindowsDigest: 'c'.repeat(64),
        numericRuntimeOff: true,
        automaticRenewalOff: true,
        shardSetDigest: cId === tamperCohortId ? '0'.repeat(64) : entry.shardSetDigest,
      }),
    };
  };
  // Even with empty/changed current expectedShards, pinned baseline cohorts attest identically
  const attested = await attestRecoveryShards(deployment, [], runtimeSha, 'oidc.token.here', makeFetcher(), {
    requireClosedRuntime: true,
    expectedAttestedCohorts,
  });
  assert.deepEqual(attested, expectedAttestedCohorts);
  await assert.rejects(
    attestRecoveryShards(deployment, [], runtimeSha, 'oidc.token.here', makeFetcher('cohort-03'), {
      requireClosedRuntime: true,
      expectedAttestedCohorts,
    }),
    /RECOVERY_PROBE_SHARD_SET_DIGEST_MISMATCH/,
  );
});
