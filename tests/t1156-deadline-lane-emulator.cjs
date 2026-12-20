'use strict';
// T1156: the REAL lane entrypoint of the activation deadline close, run as separate OS processes against the Firestore emulator.
//   governance : scripts/pilot/numeric-pilot-ops.cjs invocation(...)  (what the workflow validates first; needs the lane's GITHUB_* identity)
//   command    : node scripts/pilot/numeric-cohort-ops.cjs activation-deadline-stop  (the exact `run:` line of the workflow step), env as the step sets it
// No production project, no GitHub, no browser. The unit test of the module does NOT prove the lane; this does what can be proven without dispatching a production run.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const admin = require('firebase-admin');
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
assert.match(PROJECT, /^demo-/, 'never a real project');
const app = admin.initializeApp({ projectId: PROJECT }, 't1156');
const fs = admin.firestore(app);
const D = (p) => fs.doc('releaseControl/' + p);
const ctl = D('autoCohortRenewalControl'), n3 = D('numericPilot_cohort_cohort-03'), a3 = D('autonomousProgression_cohort_cohort-03'), n1 = D('numericPilot_cohort_cohort-01');
const OP = 'w-window-t1156', OP2 = 'w-window-later';
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');
const released = (op, epoch, expiresInMs) => ({ enabled: true, stopped: false, stopEpoch: epoch, releasedAt: iso(Date.now()), releasedBy: 'synthetic', releaseReason: 'W3_COHORT_03_WINDOW',
  releaseScope: { cohortId: 'cohort-03', windowOperationId: op, startsAt: iso(Date.now() - 60000), expiresAt: iso(Date.now() + expiresInMs) } });
const laneEnv = (op, deadlineMs, extra) => ({ ...process.env, GCP_PROJECT_ID: PROJECT, GOOGLE_ACCESS_TOKEN: 'emulator-token', INPUT_UID: 'COHORT:cohort-03', INPUT_MIGRATION_ID: op,
  INPUT_EXPIRES: iso(Date.now() + deadlineMs), GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next', GITHUB_RUN_ATTEMPT: '1', ...(extra || {}) });
const lane = (env) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs'), 'activation-deadline-stop'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  p.on('close', (code) => { const m = /\{"event":"activation-deadline-stop".*\}/.exec(out); resolve({ code, report: m ? JSON.parse(m[0]) : null, out }); });
});
test.beforeEach(async () => { await Promise.all([ctl.delete(), n3.delete(), a3.delete(), n1.delete()]); });
test.after(async () => { await Promise.all([ctl.delete(), n3.delete(), a3.delete(), n1.delete()]); await app.delete(); });

test('T1156 governance: the lane validates the action as a close-only emergency action (no release switch, reruns allowed) and refuses outside the canonical lane', () => {
  const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');
  const env = laneEnv(OP, 1000);
  assert.deepEqual(invocation(env, 'activation-deadline-stop'), { authorized: true, action: 'activation-deadline-stop' });
  assert.deepEqual(invocation({ ...env, GITHUB_RUN_ATTEMPT: '3' }, 'activation-deadline-stop'), { authorized: true, action: 'activation-deadline-stop' }, 'a rerun may close; it can never open');
  assert.throws(() => invocation({ ...env, GITHUB_REF: 'refs/heads/main' }, 'activation-deadline-stop'));
  assert.throws(() => invocation({ ...env, GITHUB_ACTIONS: '' }, 'activation-deadline-stop'));
  assert.throws(() => invocation({ ...env, VDSEN_NUMERIC_PILOT_STOP_ENABLED: 'false' }, 'activation-deadline-stop'), /STOP_BLOCKED/);
});

test('T1156 released and never activated: the lane process closes within the deadline, writes STOP once, reads it back, and extends nothing', async () => {
  await ctl.set(released(OP, 30, 3600000));
  await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  await n1.set({ enabled: true, operationId: 'unrelated', windows: { x: { enabled: true } } });
  const before = (await ctl.get()).data(), n1Before = (await n1.get()).data();
  const env = laneEnv(OP, 1500), deadline = Date.parse(env.INPUT_EXPIRES), r = await lane(env);
  assert.equal(r.code, 0, r.out.slice(-400));
  assert.deepEqual([r.report.outcome, r.report.stopEpoch], ['CLOSED_NO_ACTIVATION_VERIFIED', 31]);
  assert.ok(Date.now() >= deadline, 'it waited for the exact deadline instead of closing early (finished ' + (deadline - Date.now()) + ' ms before it)');
  const after = (await ctl.get()).data();
  assert.equal(after.stopped, true); assert.equal(after.enabled, false); assert.equal(after.stopReason, 'ACTIVATION_DEADLINE_MISSED'); assert.equal(after.stopEpoch, 31);
  const lateExpiry = after.releaseScope && Date.parse(after.releaseScope.expiresAt) > Date.parse(before.releaseScope.expiresAt);
  assert.ok(!lateExpiry, 'no validity was extended');
  assert.deepEqual((await n1.get()).data(), n1Before, 'another cohort document is untouched');
});

test('T1156 idempotent and tolerant of a lost response: a second process finds it already stopped and changes nothing', async () => {
  await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  assert.equal((await lane(laneEnv(OP, 1200))).report.outcome, 'CLOSED_NO_ACTIVATION_VERIFIED');
  const once = (await ctl.get()).data();
  const again = await lane(laneEnv(OP, 400));
  assert.equal(again.code, 0); assert.equal(again.report.outcome, 'ALREADY_STOPPED');
  assert.deepEqual((await ctl.get()).data(), once, 'no second write');
});

test('T1156 two lane processes at once (retry while the first is still waiting): exactly one STOP epoch is consumed', async () => {
  await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  const [a, b] = await Promise.all([lane(laneEnv(OP, 1500)), lane(laneEnv(OP, 1500))]);
  assert.deepEqual([a.code, b.code], [0, 0], a.out.slice(-500) + ' ||| ' + b.out.slice(-500));
  assert.deepEqual([a.report.outcome, b.report.outcome].sort(), ['ALREADY_STOPPED', 'CLOSED_NO_ACTIVATION_VERIFIED']);
  assert.equal((await ctl.get()).data().stopEpoch, 31);
});

test('T1156 an effective activation is left running; a later window and a different cohort are never touched by this window\'s close', async () => {
  await ctl.set(released(OP, 30, 3600000));
  await n3.set({ enabled: true, operationId: 'v2-activation-' + 'c'.repeat(64), windows: { m1: { enabled: true } } }); await a3.set({ enabled: true });
  const ok = await lane(laneEnv(OP, 800));
  assert.equal(ok.report.outcome, 'ACTIVATION_CONFIRMED'); assert.equal((await ctl.get()).data().stopped, false);
  await ctl.set(released(OP2, 40, 3600000));
  const later = await lane(laneEnv(OP, 800));
  assert.equal(later.report.outcome, 'RELEASE_CHANGED'); assert.equal((await ctl.get()).data().stopped, false, 'the later window keeps running');
  await ctl.set({ ...released(OP, 50, 3600000), releaseScope: { ...released(OP, 50, 3600000).releaseScope, cohortId: 'cohort-01' } });
  const other = await lane(laneEnv(OP, 800));
  assert.notEqual(other.report && other.report.outcome, 'CLOSED_NO_ACTIVATION_VERIFIED'); assert.equal((await ctl.get()).data().stopped, false, 'a different cohort release is not this lane\'s to close');
});

test('T1156 survives its launcher: started detached and the parent never reads its output, the close still lands', async () => {
  await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs'), 'activation-deadline-stop'], { env: laneEnv(OP, 1200), stdio: 'ignore', detached: true });
  p.unref();
  const t0 = Date.now(); let doc;
  while (Date.now() - t0 < 15000) { doc = (await ctl.get()).data(); if (doc.stopped === true) break; await new Promise((r) => setTimeout(r, 200)); }
  assert.equal(doc.stopped, true); assert.equal(doc.stopReason, 'ACTIVATION_DEADLINE_MISSED');
});

// T1332: the failure seen after the T1156 merge was a lock-upgrade deadlock between simultaneous lane processes (every attempt of every contender ended in a
// 409 lock timeout and no STOP epoch was consumed). Same invariants, more contenders, retries launched late, and a contender killed mid-wait.
const settle = (rs) => { const names = rs.map((x) => (x.report ? x.report.outcome : 'NO_REPORT:' + x.code)); return { names, closed: names.filter((n) => n === 'CLOSED_NO_ACTIVATION_VERIFIED').length }; };
for (const n of [3, 8]) {
  test('T1332 ' + n + ' lane processes at once: one transition, one epoch, every process ends cleanly and idempotently', async () => {
    await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
    const deadline = 2500, rs = await Promise.all(Array.from({ length: n }, () => lane(laneEnv(OP, deadline))));
    const { names, closed } = settle(rs);
    assert.deepEqual(rs.map((x) => x.code), Array(n).fill(0), names.join(',') + ' ' + rs.filter((x) => x.code).map((x) => x.out.slice(-200)).join('|'));
    assert.equal(closed, 1, names.join(','));
    assert.ok(names.every((x) => ['CLOSED_NO_ACTIVATION_VERIFIED', 'ALREADY_STOPPED'].includes(x)), names.join(','));
    const after = (await ctl.get()).data(); assert.equal(after.stopEpoch, 31); assert.equal(after.stopped, true);
  });
}

test('T1332 a delayed retry that arrives after the close changes nothing, and a later window is left alone', async () => {
  await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  const first = lane(laneEnv(OP, 1200)); await new Promise((r) => setTimeout(r, 2500));
  const late = await lane(laneEnv(OP, 300)); await first;
  assert.equal(late.report.outcome, 'ALREADY_STOPPED'); assert.equal((await ctl.get()).data().stopEpoch, 31);
  await ctl.set(released(OP2, 40, 3600000));
  const next = await lane(laneEnv(OP, 500));
  assert.equal(next.report.outcome, 'RELEASE_CHANGED'); const doc = (await ctl.get()).data();
  assert.equal(doc.stopped, false); assert.equal(doc.stopEpoch, 40, 'the later window\'s epoch is untouched');
});

test('T1332 a contender killed while waiting leaves nothing behind: the survivor still closes once', async () => {
  await ctl.set(released(OP, 30, 3600000)); await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  const env = laneEnv(OP, 2000), doomed = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'pilot', 'numeric-cohort-ops.cjs'), 'activation-deadline-stop'], { env, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 600)); doomed.kill('SIGKILL');
  const survivor = await lane(laneEnv(OP, 1500));
  assert.equal(survivor.code, 0, survivor.out.slice(-300)); assert.equal(survivor.report.outcome, 'CLOSED_NO_ACTIVATION_VERIFIED');
  assert.equal((await ctl.get()).data().stopEpoch, 31);
});

test('T1332 a STOP already persisted (previous run) is never advanced again', async () => {
  await ctl.set({ ...released(OP, 30, 3600000), enabled: false, stopped: true, stopEpoch: 31, stopReason: 'ACTIVATION_DEADLINE_MISSED' });
  const rs = await Promise.all([lane(laneEnv(OP, 400)), lane(laneEnv(OP, 400)), lane(laneEnv(OP, 400))]);
  assert.deepEqual(rs.map((x) => x.report.outcome), ['ALREADY_STOPPED', 'ALREADY_STOPPED', 'ALREADY_STOPPED']); assert.equal((await ctl.get()).data().stopEpoch, 31);
});
