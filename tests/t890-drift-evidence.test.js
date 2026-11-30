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
  const window = { uid, enabled: true, operationId: op, planId: 'old-plan', pids: ['old-pid'], pidsHash: C.computePidsHash(['old-pid']), expiresAt: '2099-01-01T00:00:00Z', ...options.window };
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
  if (options.mixedCoach) {
    docs['coaches/' + coach].autoApplyCanary.cohorts[cohort].clientIds.push('foreign-client');
    docs['clients/foreign-client'] = { coachId: 'other-coach', activePlanId: 'foreign-plan' };
    docs['releaseControl/numericPilot_cohort_' + cohort].windows['foreign-client'] = { uid: 'foreign-client', pids: ['private-other'] };
  }
  const reads = [];
  const snapshot = structuredClone(docs);
  const snapTime = '2026-11-30T00:00:00.000000Z';
  const fetcher = async (url, init = {}) => {
    const request = String(url);
    if (request.endsWith(':batchGet')) {
      const body = JSON.parse(init.body);
      assert.deepEqual(body.documents, ['projects/vdsen-ecosistema/databases/(default)/documents/coaches/' + coach]);
      assert.ok(body.mask.fieldPaths.every(f => !f.includes('prescriptionExerciseIds')));
      reads.push('snapshot');
      if (options.concurrentMutation) {
        docs['plans/new-plan'].days = [{ exercises: [{ prescriptionExerciseId: 'changed-later' }] }];
        docs['releaseControl/numericPilot_cohort_' + cohort].windows[uid].pids = ['changed-later'];
        docs['coaches/' + coach].autoApplyCanary.cohorts[cohort].clientIds = [];
      }
      return { status: 200, json: async () => [{ readTime: snapTime, found: { name: body.documents[0], fields: ops.toFsFields(snapshot['coaches/' + coach]) } }] };
    }
    if (request.endsWith(':runQuery')) {
      const body = JSON.parse(init.body);
      assert.equal(body.readTime, snapTime);
      assert.equal(body.structuredQuery.where.compositeFilter.filters[1].fieldFilter.value.stringValue, uid);
      assert.deepEqual(body.structuredQuery.select.fields, [{ fieldPath: 'cohortId' }]);
      reads.push('membership');
      if (options.membershipMismatch) return { status: 200, json: async () => [{ readTime: snapTime }] };
      if (options.missingIndex) return { status: 400 };
      return { status: 200, json: async () => [{ document: { name: 'projects/vdsen-ecosistema/databases/(default)/documents/releaseControl/autonomousProgression_cohort_' + cohort } }] };
    }
    assert.ok(!init.method || init.method === 'GET', 'unexpected write');
    const parsed = new URL(request);
    assert.equal(parsed.searchParams.get('readTime'), snapTime);
    const masks = parsed.searchParams.getAll('mask.fieldPaths');
    assert.ok(masks.length > 0);
    const key = parsed.pathname.split('/documents/')[1];
    reads.push(key);
    if (key === 'clients/foreign-client') assert.deepEqual(masks, ['coachId']);
    if (options.denied && key === 'clients/' + uid) return { status: 403 };
    if (!snapshot[key]) return { status: 404 };
    let data = snapshot[key];
    if (key.startsWith('releaseControl/numericPilot_')) {
      assert.ok(masks.includes('windows.`' + uid + '`'));
      data = { ...data, windows: { [uid]: data.windows[uid] } };
    }
    return { status: 200, json: async () => ({ name: 'documents/' + key, fields: ops.toFsFields(data) }) };
  };
  return { reads, args: { projectId: 'vdsen-ecosistema', googleToken: 'secret-token', coachId: coach, diagnosticScope: { cohortId: cohort, operationId: op }, fetcher } };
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
  assert.equal(report.entries[0].reason, 'COACH_MISMATCH');
  assert.ok(!f.reads.includes('plans/new-plan'));
});

test('incomplete client, plan, extraction and historical evidence are explicit', async () => {
  for (const [options, field, reason] of [
    [{ missingClient: true }, 'clientMissing', 'CLIENT_MISSING'],
    [{ missingPlan: true }, 'planMissing', 'CURRENT_PLAN_MISSING'],
    [{ invalidPlan: true }, 'invalidExtraction', 'CURRENT_PID_EXTRACTION_INCOMPLETE'],
    [{ window: { pids: null } }, 'historicalInsufficient', 'AUTHORIZATION_OR_PID_EVIDENCE_MISSING'],
  ]) {
    const report = await ops.detectPlanChangeDrift(fixture(options).args);
    assert.equal(report.coverageStatus, 'PARTIAL');
    assert.equal(report.coverage[field], 1);
    assert.equal(report.entries[0].reason, reason);
    assert.equal(report.entries[0].classification, 'UNKNOWN');
  }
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

test('window identity is checked before reading the client', async () => {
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
  assert.equal(report.entries[0].reason, 'PID_HASH_INCONSISTENT');
});

test('mixed coaches never cause reads of foreign windows or plans', async () => {
  const f = fixture({ mixedCoach: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.coverageStatus, 'PARTIAL');
  assert.equal(report.coverage.coachMismatch, 1);
  assert.ok(!f.reads.includes('plans/foreign-plan'));
  assert.doesNotMatch(JSON.stringify(report), /private-other/);
});

test('plan, window and membership changes after anchor do not alter snapshot', async () => {
  const f = fixture({ concurrentMutation: true });
  const report = await ops.detectPlanChangeDrift(f.args);
  assert.equal(report.readTime, '2026-11-30T00:00:00.000000Z');
  assert.equal(report.coverageStatus, 'COMPLETE');
  assert.deepEqual(report.entries[0].addedPids, ['new-pid']);
  assert.deepEqual(report.entries[0].removedPids, ['old-pid']);
  assert.doesNotMatch(JSON.stringify(report), /changed-later/);
});

test('membership mismatch and query failure stop before window and plan reads', async () => {
  for (const options of [{ membershipMismatch: true }, { missingIndex: true }]) {
    const f = fixture(options);
    await assert.rejects(ops.detectPlanChangeDrift(f.args), /DIAGNOSTIC_MEMBERSHIP/);
    assert.ok(!f.reads.some(p => p.startsWith('releaseControl/numericPilot_') || p.startsWith('plans/')));
  }
});
