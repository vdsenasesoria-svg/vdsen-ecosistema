'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareAuthorization } = require('../scripts/pilot/drift-evidence.cjs');
const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');
const C = require('../api/_numericPilotContract.js');

test('reports added and removed PIDs and hashes without claiming legitimacy', () => {
  const result = compareAuthorization(
    { planId: 'old', pidsHash: C.computePidsHash(['a', 'b']), pids: ['a', 'b'] },
    { planId: 'new', pidsHash: C.computePidsHash(['b', 'c']), pids: ['b', 'c'] },
  );
  assert.deepEqual(result, { classification: 'UNKNOWN', reason: 'CHANGE_CAUSE_NOT_ATTESTED', previousPlanId: 'old', currentPlanId: 'new', previousPidsHash: C.computePidsHash(['a', 'b']), currentPidsHash: C.computePidsHash(['b', 'c']), addedPids: ['c'], removedPids: ['a'] });
});

function fixture(options = {}) {
  const op = 'operation-01', coach = 'coach-one', cohort = 'cohort-01', uid = 'client-one';
  const window = { uid, cohortId: cohort, schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', enabled: true, operationId: op, planId: 'old-plan', pids: ['old-pid'], pidCount: 1, pidsHash: C.computePidsHash(['old-pid']), expiresAt: '2099-01-01T00:00:00Z', ...options.window };
  const docs = {
    ['releaseControl/autonomousProgression_cohort_' + cohort]: { cohortId: cohort, operationId: op, enabled: options.suspended !== true, clientIds: [uid] },
    ['releaseControl/numericPilot_cohort_' + cohort]: { cohortId: cohort, operationId: op, enabled: options.suspended !== true, windows: { [uid]: window } },
    ['coaches/' + coach]: { autoApplyCanary: { cohorts: { [cohort]: { operationId: op, enabled: options.suspended !== true, clientIds: [uid] } } } },
    ['clients/' + uid]: { coachId: options.otherCoach ? 'coach-other' : coach, activePlanId: 'new-plan', email: 'private@example.invalid' },
    'plans/new-plan': { clientId: uid, coachId: coach, days: [{ exercises: [{ prescriptionExerciseId: 'new-pid' }] }] },
  };
  if (options.missingClient) delete docs['clients/' + uid];
  if (options.missingPlan) delete docs['plans/new-plan'];
  if (options.invalidPlan) docs['plans/new-plan'].days = [{ exercises: [{ exerciseName: 'missing PID' }] }];
  if (options.invalidPid) docs['plans/new-plan'].days = [{ exercises: [{ prescriptionExerciseId: 'bad pid' }] }];
  if (options.rawPids) docs['plans/new-plan'].days = [{ exercises: options.rawPids.map(p => ({ prescriptionExerciseId: p })) }];
  if (options.foreignPlan) docs['plans/new-plan'].coachId = 'other-coach';
  if (options.extraReleaseMember) docs['releaseControl/autonomousProgression_cohort_' + cohort].clientIds.push('foreign-extra');
  if (options.invalidReleaseList) docs['releaseControl/autonomousProgression_cohort_' + cohort].clientIds = null;
  if (options.mixedCoach) {
    docs['coaches/' + coach].autoApplyCanary.cohorts[cohort].clientIds.push('foreign-client');
    docs['clients/foreign-client'] = { coachId: 'other-coach', activePlanId: 'foreign-plan' };
    docs['releaseControl/numericPilot_cohort_' + cohort].windows['foreign-client'] = { uid: 'foreign-client', pids: ['private-other'] };
  }
  const reads = [], maskReads = [];
  const snapTime = '2026-11-30T00:00:00.000000Z';
  const versions = Object.fromEntries(Object.keys(docs).map(key => [key, snapTime]));
  const snapshot = structuredClone(docs);
  let mutated = false;
  const fetcher = async (url, init = {}) => {
    const request = String(url);
    if (request.endsWith(':beginTransaction')) {
      assert.deepEqual(JSON.parse(init.body), { options: { readOnly: {} } });
      reads.push('read-only-transaction');
      return { status: 200, json: async () => ({ transaction: 'dGVzdA==' }) };
    }
    if (request.endsWith(':rollback')) {
      assert.deepEqual(JSON.parse(init.body), { transaction: 'dGVzdA==' });
      return { status: 200 };
    }
    if (request.endsWith(':runQuery')) {
      const body = JSON.parse(init.body);
      assert.equal(body.transaction, 'dGVzdA==');
      const filters = body.structuredQuery.where.compositeFilter.filters;
      if (filters[1].fieldFilter.field.fieldPath === 'windows') {
        assert.deepEqual(body.structuredQuery.select.fields, [{ fieldPath: 'cohortId' }]);
        assert.deepEqual(Object.keys(filters[1].fieldFilter.value.mapValue.fields), [uid]);
        reads.push('window-map-equality');
        if (options.windowQueryDenied) return { status: 403 };
        return { status: 200, json: async () => options.orphanWindow ? [{}] : [{ document: {
          name: 'projects/vdsen-ecosistema/databases/(default)/documents/releaseControl/numericPilot_cohort_' + cohort,
          updateTime: snapTime } }] };
      }
      if (body.structuredQuery.from[0].collectionId === 'clients') {
        const filters = body.structuredQuery.where.compositeFilter.filters;
        const clientName = filters[0].fieldFilter.value.referenceValue;
        const key = clientName.split('/documents/')[1];
        assert.equal(filters[1].fieldFilter.value.stringValue, coach);
        assert.deepEqual(body.structuredQuery.select.fields, [{ fieldPath: 'coachId' }]);
        reads.push('identity-query');
        return { status: 200, json: async () => snapshot[key]?.coachId === coach ? [{ document: { name: clientName, updateTime: snapTime } }] : [{}] };
      }
      assert.equal(body.structuredQuery.where.compositeFilter.filters[1].fieldFilter.value.stringValue, uid);
      assert.deepEqual(body.structuredQuery.select.fields, [{ fieldPath: 'cohortId' }]);
      reads.push('membership');
      if (options.membershipMismatch) return { status: 200, json: async () => [{ readTime: snapTime }] };
      if (options.missingIndex) return { status: 400 };
      return { status: 200, json: async () => [{ document: { name: 'projects/vdsen-ecosistema/databases/(default)/documents/releaseControl/autonomousProgression_cohort_' + cohort, updateTime: snapTime } }] };
    }
    assert.ok(request.endsWith(':batchGet') && init.method === 'POST', 'unexpected write');
    const body = JSON.parse(init.body);
    assert.equal(body.transaction, 'dGVzdA==');
    const masks = body.mask.fieldPaths;
    assert.ok(masks.length > 0);
    const key = body.documents[0].split('/documents/')[1];
    reads.push(key);
    maskReads.push({ key, masks });
    if (key === 'clients/foreign-client') assert.deepEqual(masks, ['coachId']);
    if (options.denied && key === 'clients/' + uid) return { status: 403 };
    if (!snapshot[key]) return { status: 200, json: async () => [{ missing: body.documents[0] }] };
    let data = structuredClone(snapshot[key]);
    if (key.startsWith('releaseControl/numericPilot_')) {
      assert.ok(masks.includes('windows.`' + uid + '`'));
      data = { ...data, windows: { [uid]: data.windows[uid] } };
    }
    const version = snapTime;
    if (options.concurrentMutation && key === 'coaches/' + coach && !mutated) {
      mutated = true;
      docs['plans/new-plan'].days = [{ exercises: [{ prescriptionExerciseId: 'changed-later' }] }];
      docs['releaseControl/numericPilot_cohort_' + cohort].windows[uid].pids = ['changed-later'];
      docs['coaches/' + coach].autoApplyCanary.cohorts[cohort].clientIds = [];
      for (const changed of ['plans/new-plan', 'releaseControl/numericPilot_cohort_' + cohort, 'coaches/' + coach]) versions[changed] = '2026-11-30T00:00:01.000000Z';
    }
    return { status: 200, json: async () => [{ found: { name: body.documents[0], updateTime: version, fields: ops.toFsFields(data) } }] };
  };
  return { reads, maskReads, args: { projectId: 'vdsen-ecosistema', googleToken: 'secret-token', coachId: coach, diagnosticScope: { cohortId: cohort, operationId: op }, fetcher } };
}

test('scoped diagnostic reads selected cohort and members only, including suspended windows', async () => {
  const f = fixture({ suspended: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.entries[0].authorizationState, 'SUSPENDED');
  assert.deepEqual(report.entries[0].removedPids, ['old-pid']);
  assert.deepEqual(report.entries[0].addedPids, ['new-pid']);
  assert.equal(report.entries[0].previousPlanId, 'old-plan');
  assert.equal(report.entries[0].currentPlanId, 'new-plan');
  assert.notEqual(report.entries[0].previousPidsHash, report.entries[0].currentPidsHash);
  assert.ok(f.reads.every(p => !p.includes('cohort-02') && p !== 'clients'));
  assert.doesNotMatch(JSON.stringify(report), /secret-token|private@example/);
  assert.equal(report.reverseMembershipStatus, 'MATCH');
  assert.equal(report.orphanWindowStatus, 'MAP_MATCH_UNVERIFIED_INDEX');
});

test('window map equality reports unverified non-match and fails closed on denied queries', async () => {
  for (const [options, expected] of [[{ orphanWindow: true }, 'MAP_NO_MATCH_UNVERIFIED_INDEX'], [{ windowQueryDenied: true }, 'UNKNOWN']]) {
    const f = fixture(options), report = await ops.detectPlanChangeDrift(f.args);
    assert.equal(report.orphanWindowStatus, expected);
    assert.equal(report.coverageStatus, 'PARTIAL');
    assert.ok(f.reads.includes('window-map-equality'));
    assert.ok(f.maskReads.filter(x => x.key.startsWith('releaseControl/numericPilot_')).every(x => !x.masks.includes('windows')));
  }
});

test('reverse membership detects extra release identity without reading its data', async () => {
  const f = fixture({ extraReleaseMember: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.reverseMembershipStatus, 'MISMATCH');
  assert.equal(report.coverageStatus, 'PARTIAL');
  assert.ok(f.reads.every(path => !path.includes('foreign-extra')));
  assert.doesNotMatch(JSON.stringify(report), /foreign-extra/);
  assert.equal((await ops.detectPlanChangeDrift(fixture({ invalidReleaseList: true }).args)).reverseMembershipStatus, 'UNKNOWN');
});

test('invalid scope fails before any read', async () => {
  const f = fixture(); f.args.diagnosticScope.cohortId = '../other';
  await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_SCOPE_INVALID/);
  assert.deepEqual(f.reads, []);
});

test('another coach does not cause a plan read or result disclosure', async () => {
  const f = fixture({ otherCoach: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.coverageStatus, 'PARTIAL');
  assert.equal(report.entries[0].reason, 'CLIENT_MISSING_OR_UNAUTHORIZED');
  assert.ok(!f.reads.includes('plans/new-plan'));
});

test('incomplete client, plan, extraction and historical evidence are explicit', async () => {
  for (const [options, field, reason] of [
    [{ missingClient: true }, 'clientUnavailable', 'CLIENT_MISSING_OR_UNAUTHORIZED'],
    [{ missingPlan: true }, 'planMissing', 'CURRENT_PLAN_MISSING'],
    [{ invalidPlan: true }, 'invalidExtraction', 'CURRENT_PID_EXTRACTION_INCOMPLETE'],
    [{ window: { pids: null } }, 'historicalInsufficient', 'HISTORICAL_PID_COUNT_MISMATCH'],
  ]) {
    const report = await ops.detectPlanChangeDrift(fixture(options).args);
    assert.equal(report.coverageStatus, 'PARTIAL');
    assert.equal(report.coverage[field], 1);
    assert.equal(report.entries[0].reason, reason);
    assert.equal(report.entries[0].classification, 'UNKNOWN');
  }
});

test('foreign cohort and inconsistent PID count cannot establish complete coverage', async () => {
  const wrongCohort = fixture({ window: { cohortId: 'cohort-02' } });
  await assert.rejects(ops.detectPlanChangeDrift(wrongCohort.args), /DIAGNOSTIC_WINDOW_IDENTITY_MISMATCH/);
  const wrongCount = await ops.detectPlanChangeDrift(fixture({ window: { pidCount: 2 } }).args);
  assert.equal(wrongCount.coverageStatus, 'PARTIAL');
  assert.equal(wrongCount.entries[0].reason, 'HISTORICAL_PID_COUNT_MISMATCH');
});

test('diagnostic workflow pins encryption and uploads only ciphertext and custody evidence', () => {
  const fs = require('node:fs');
  const workflow = fs.readFileSync(require('node:path').join(__dirname, '../.github/workflows/vdsen-numeric-pilot.yml'), 'utf8');
  assert.match(workflow, /cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10/);
  assert.match(workflow, /always\(\) && inputs\.action != 'diagnose-scoped-drift'/);
  assert.match(workflow, /scoped-plan-drift\.json\.age/);
  assert.match(workflow, /retention-days: 1/);
});

test('expired authorization remains historical, not operational', async () => {
  const f = fixture({ window: { expiresAt: '2020-01-01T00:00:00Z' } });
  assert.equal((await ops.detectPlanChangeDrift(f.args)).entries[0].authorizationState, 'EXPIRED');
});

test('permission failure propagates without writing', async () => {
  const f = fixture({ denied: true });
  await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_READ_FAILED/);
});

test('missing historical PID evidence cannot establish a change', () => {
  assert.deepEqual(compareAuthorization({ pidsHash: 'old' }, { pids: ['a'] }),
    { classification: 'UNKNOWN', reason: 'AUTHORIZATION_OR_PID_EVIDENCE_MISSING', previousPlanId: null, currentPlanId: null, previousPidsHash: 'old', currentPidsHash: null });
});

test('inconsistent historical hash cannot establish PID changes', () => {
  assert.equal(compareAuthorization({ pids: ['a'], pidsHash: 'wrong' }, { pids: ['b'], pidsHash: C.computePidsHash(['b']) }).reason, 'PID_HASH_INCONSISTENT');
});

test('a different cohort or operation cannot be used as retained authorization', async () => {
  const f = fixture(); f.args.diagnosticScope.operationId = 'another-operation';
  await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_AUTHORIZATION_SCOPE_MISMATCH/);
  assert.ok(!f.reads.some(p => p.startsWith('clients/')));
});

test('window identity is checked before reading the plan', async () => {
  const f = fixture({ window: { uid: 'different-client' } });
  await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_WINDOW_IDENTITY_MISMATCH/);
  assert.ok(!f.reads.some(p => p.startsWith('plans/')));
});

test('invalid PIDs and null hashes cannot be accepted as comparisons', () => {
  const bad = { pids: ['bad pid'], pidsHash: null };
  assert.equal(compareAuthorization(bad, bad).reason, 'PID_HASH_INCONSISTENT');
  assert.equal(compareAuthorization({ pids: ['good'], pidsHash: C.computePidsHash(['good']) }, bad).reason, 'PID_HASH_INCONSISTENT');
  assert.equal(compareAuthorization({ pids: ['same', 'same'], pidsHash: null }, bad).reason, 'PID_HASH_INCONSISTENT');
});

test('invalid current PID makes coverage partial', async () => {
  const report = await ops.detectPlanChangeDrift(fixture({ invalidPid: true }).args);
  assert.equal(report.coverageStatus, 'PARTIAL');
  assert.equal(report.coverage.compared, 0);
  assert.equal(report.entries[0].reason, 'CURRENT_PID_EXTRACTION_INCOMPLETE');
});

test('persisted whitespace, blank and duplicated PIDs cannot become complete by normalization', async () => {
  for (const rawPids of [['  good-pid  '], [''], ['same', 'same']]) {
    const report = await ops.detectPlanChangeDrift(fixture({ rawPids }).args);
    assert.equal(report.coverageStatus, 'PARTIAL');
    assert.equal(report.coverage.compared, 0);
    assert.equal(report.entries[0].reason, 'CURRENT_PID_EXTRACTION_INCOMPLETE');
  }
});

test('mixed coaches never cause reads of foreign windows or plans', async () => {
  const f = fixture({ mixedCoach: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.coverageStatus, 'PARTIAL');
  assert.equal(report.coverage.clientUnavailable, 1);
  assert.ok(!f.reads.includes('plans/foreign-plan'));
  assert.doesNotMatch(JSON.stringify(report), /private-other/);
});

test('foreign plan identity stops before reading its exercises', async () => {
  const f = fixture({ foreignPlan: true });
  await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_PLAN_SCOPE_MISMATCH/);
  const planReads = f.maskReads.filter(r => r.key === 'plans/new-plan');
  assert.equal(planReads.length, 1);
  assert.deepEqual(planReads[0].masks, ['clientId', 'coachId']);
});

test('plan, window and membership changes do not alter read-only transaction snapshot', async () => {
  const f = fixture({ concurrentMutation: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.consistency, 'READ_ONLY_TRANSACTION');
  assert.deepEqual(report.entries[0].addedPids, ['new-pid']);
  assert.deepEqual(report.entries[0].removedPids, ['old-pid']);
});

test('membership mismatch and query failure stop before window and plan reads', async () => {
  for (const options of [{ membershipMismatch: true }, { missingIndex: true }]) {
    const f = fixture(options);
    await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_MEMBERSHIP/);
    assert.ok(!f.reads.some(p => p.startsWith('releaseControl/numericPilot_') || p.startsWith('plans/')));
  }
});
