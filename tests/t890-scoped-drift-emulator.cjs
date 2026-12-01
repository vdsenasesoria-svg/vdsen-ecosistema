'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');
const C = require('../api/_numericPilotContract.js');

test('T890 REST masked read-only transaction (synthetic emulator only)', { timeout: 30000 }, async () => {
  const project = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.match(project || '', /^demo-/); assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const app = initializeApp({ projectId: project }, 't890-snapshot');
  const db = getFirestore(app), coach = 'fictional-coach', uid = 'fictional-client', co = 'cohort-01', op = 'fictional-operation';
  const window = { uid, cohortId: co, schema: C.COHORT_SCHEMA, mode: 'NUMERIC_APPLY', operationId: op,
    enabled: false, planId: 'fictional-old', pids: ['old-pid'], pidCount: 1, pidsHash: C.computePidsHash(['old-pid']), expiresAt: '2099-01-01T00:00:00Z' };
  try {
    const b = db.batch();
    b.set(db.doc('coaches/' + coach), { autoApplyCanary: { cohorts: { [co]: { operationId: op, enabled: false, clientIds: [uid] } } } });
    b.set(db.doc('releaseControl/autonomousProgression_cohort_' + co), { cohortId: co, operationId: op, enabled: false, clientIds: [uid] });
    b.set(db.doc('releaseControl/numericPilot_cohort_' + co), { cohortId: co, operationId: op, enabled: false, windows: { [uid]: window } });
    b.set(db.doc('clients/' + uid), { coachId: coach, activePlanId: 'fictional-plan' });
    b.set(db.doc('plans/fictional-plan'), { coachId: coach, clientId: uid, days: [{ exercises: [{ prescriptionExerciseId: 'new-pid' }] }] });
    await b.commit();
    let mutate = false, mutated = false, concurrentWrite;
    const fetcher = async (input, init = {}) => {
      const url = new URL(input);
      assert.equal(url.hostname, 'firestore.googleapis.com');
      assert.ok(init.method === 'POST' && /:(beginTransaction|batchGet|runQuery|rollback)$/.test(url.pathname));
      const pathname = url.pathname.replace('/projects/vdsen-ecosistema/', '/projects/' + project + '/');
      const body = init.body && init.body.replaceAll('/projects/vdsen-ecosistema/', '/projects/' + project + '/').replaceAll('projects/vdsen-ecosistema/', 'projects/' + project + '/');
      const response = await fetch('http://' + host + pathname + url.search, { ...init, body, signal: AbortSignal.timeout(10000), headers: { ...init.headers, authorization: 'Bearer owner' } });
      const text = await response.text();
      if (mutate && !mutated && url.pathname.endsWith(':batchGet') && JSON.parse(init.body).documents[0].endsWith('/coaches/' + coach) && response.ok) {
        mutated = true;
        const changed = db.batch();
        changed.update(db.doc('plans/fictional-plan'), { days: [{ exercises: [{ prescriptionExerciseId: 'later-pid' }] }] });
        changed.update(db.doc('releaseControl/numericPilot_cohort_' + co), { windows: { [uid]: { ...window, pids: ['later-pid'] } } });
        changed.update(db.doc('coaches/' + coach), { 'autoApplyCanary.cohorts.cohort-01.clientIds': [] });
        concurrentWrite = changed.commit();
      }
      if (!response.ok) console.error('Synthetic emulator error:', response.status, text);
      return new Response(text.replaceAll('projects/' + project + '/', 'projects/vdsen-ecosistema/'), { status: response.status, headers: { 'content-type': 'application/json' } });
    };
    const report = await ops.detectPlanChangeDrift({ projectId: 'vdsen-ecosistema', googleToken: 'synthetic', coachId: coach,
      diagnosticScope: { cohortId: co, operationId: op }, fetcher });
    assert.equal(report.listedMembersStatus, 'COMPARED');
    assert.equal(report.coverageStatus, 'PARTIAL');
    assert.equal(report.orphanWindowStatus, 'MAP_MATCH_UNVERIFIED_INDEX');
    assert.deepEqual(report.entries[0].addedPids, ['new-pid']);
    assert.deepEqual(report.entries[0].removedPids, ['old-pid']);
    await db.doc('releaseControl/numericPilot_cohort_' + co).update({ 'windows.foreign-extra': { sensitive: 'fictional' } });
    const withExtra = await ops.detectPlanChangeDrift({ projectId: 'vdsen-ecosistema', googleToken: 'synthetic', coachId: coach,
      diagnosticScope: { cohortId: co, operationId: op }, fetcher });
    assert.equal(withExtra.orphanWindowStatus, 'MAP_NO_MATCH_UNVERIFIED_INDEX');
    assert.doesNotMatch(JSON.stringify(withExtra), /foreign-extra|fictional.*sensitive/);
    await db.doc('releaseControl/numericPilot_cohort_' + co).set({ cohortId: co, operationId: op, enabled: false, windows: { [uid]: window } });
    mutate = true;
    const concurrentReport = await ops.detectPlanChangeDrift({ projectId: 'vdsen-ecosistema', googleToken: 'synthetic', coachId: coach,
      diagnosticScope: { cohortId: co, operationId: op }, fetcher });
    await concurrentWrite;
    assert.deepEqual(concurrentReport.entries[0].addedPids, ['new-pid']);
    assert.deepEqual(concurrentReport.entries[0].removedPids, ['old-pid']);
  } finally { await deleteApp(app); }
});
