'use strict';
// T1112/T1113: a released STOP is not an observable window, and a window with no effective activation by its deadline closes by itself.
// Controlled clock, in-memory documents: nothing here opens a production window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const L = require('../scripts/pilot/window-lifecycle.cjs');
const { activationDeadlineStop } = require('../scripts/pilot/activation-deadline-stop.cjs');

const START = '2026-12-19T14:00:00.000Z';   // 08:00 MX
const END = '2026-12-19T16:00:00.000Z';
const DEADLINE = '2026-12-19T14:15:00.000Z'; // 08:15 MX
const T = (iso) => Date.parse(iso);
const OP = 'w3-shorten-cohort-03-20261219-1521';
const CTL = 'releaseControl/autoCohortRenewalControl';
const NUM = 'releaseControl/numericPilot_cohort_cohort-03';
const AUTO = 'releaseControl/autonomousProgression_cohort_cohort-03';

const release = (over) => Object.assign({ enabled: true, stopped: false, stopEpoch: 21, releasedAt: START, releasedBy: 'synthetic', releaseReason: 'W3_COHORT_03_WINDOW',
  releaseScope: { cohortId: 'cohort-03', windowOperationId: OP, startsAt: START, expiresAt: END } }, over);
const activeNumeric = () => ({ enabled: true, operationId: 'v2-activation-' + 'a'.repeat(64), windows: { m1: { enabled: true }, m2: { enabled: true } } });
const shortenedNumeric = () => ({ enabled: false, operationId: OP, windows: { m1: { enabled: false }, m2: { enabled: false } } });

function world(docs) {
  const st = { docs: { ...docs }, at: T('2026-12-19T13:50:00.000Z'), writes: 0, hook: null };
  const snap = (p) => ({ exists: st.docs[p] !== undefined, data: () => structuredClone(st.docs[p]) });
  const ref = (p) => ({ path: p, get: async () => snap(p) });
  const db = { doc: ref, runTransaction: async (fn) => fn({ get: async (r) => snap(r.path), set: (r, v) => { st.writes++; st.docs[r.path] = v; } }) };
  return { st, db, now: () => st.at, sleep: async (ms) => { st.at += ms; if (st.hook) st.hook(st); } };
}
const run = (w, extra) => activationDeadlineStop({ db: w.db, now: w.now, sleep: w.sleep, deadlineIso: DEADLINE, expect: { windowOperationId: OP, cohortId: 'cohort-03' }, ...extra });

// ───────────────────────── state machine ─────────────────────────
test('the eleven states exist and a released STOP alone is never observable', () => {
  assert.deepEqual([...L.STATES].sort(), ['ABORTED', 'CLOSED', 'CLOSING', 'INTEGRATION_ACTIVE', 'INTEGRATION_PENDING', 'OBSERVATION_READY', 'OBSERVING', 'PREPARED', 'RESTORED', 'STOP_RELEASED', 'WINDOW_SHORTENED'].sort());
  assert.equal(L.deriveState({ stopStopped: false, windowShortened: true }), 'STOP_RELEASED');
  assert.equal(L.isObservable('STOP_RELEASED'), false);
  assert.equal(L.isObservable('INTEGRATION_PENDING'), false);
  assert.equal(L.isObservable('INTEGRATION_ACTIVE'), false);
  assert.equal(L.isObservable('OBSERVATION_READY'), true);
  assert.equal(L.isObservable('OBSERVING'), true);
});

test('what happened in W3: released with the close armed but no activation is INTEGRATION_PENDING, never OBSERVATION_READY', () => {
  const w3 = { stopStopped: false, windowShortened: true, integrationChecked: true, integrationActive: false, closeArmed: true, triggerPathVerified: false };
  assert.equal(L.deriveState(w3), 'INTEGRATION_PENDING');
  assert.equal(L.deriveState({ ...w3, integrationActive: true }), 'INTEGRATION_ACTIVE', 'activation without a verified trigger path is not enough');
  assert.equal(L.deriveState({ ...w3, integrationActive: true, triggerPathVerified: true }), 'OBSERVATION_READY');
  assert.equal(L.deriveState({ ...w3, integrationActive: true, triggerPathVerified: true, sessionObserved: true }), 'OBSERVING');
  assert.equal(L.deriveState({ ...w3, integrationActive: true, triggerPathVerified: true, closeArmed: false }), 'INTEGRATION_ACTIVE', 'no armed close, no observation');
});

test('lifecycle states are derived for the whole life of a window', () => {
  assert.equal(L.deriveState({ stopStopped: true }), 'PREPARED');
  assert.equal(L.deriveState({ stopStopped: true, windowShortened: true }), 'WINDOW_SHORTENED');
  assert.equal(L.deriveState({ stopStopped: false, closeOrdered: true }), 'CLOSING');
  assert.equal(L.deriveState({ stopStopped: false, abortReason: 'ACTIVATION_NOT_ACCREDITED' }), 'CLOSING');
  assert.equal(L.deriveState({ stopStopped: true, wasReleased: true }), 'CLOSED');
  assert.equal(L.deriveState({ stopStopped: true, wasReleased: true, abortReason: 'X' }), 'ABORTED');
  assert.equal(L.deriveState({ stopStopped: true, wasReleased: true, restored: true }), 'RESTORED');
});

test('transitions: only the declared ones, and no way from a released state back to preparation', () => {
  const ok = [['PREPARED', 'WINDOW_SHORTENED'], ['WINDOW_SHORTENED', 'STOP_RELEASED'], ['STOP_RELEASED', 'INTEGRATION_PENDING'], ['INTEGRATION_PENDING', 'INTEGRATION_ACTIVE'],
    ['INTEGRATION_ACTIVE', 'OBSERVATION_READY'], ['OBSERVATION_READY', 'OBSERVING'], ['OBSERVING', 'CLOSING'], ['CLOSING', 'CLOSED'], ['CLOSED', 'RESTORED'], ['STOP_RELEASED', 'CLOSING']];
  for (const [a, b] of ok) assert.doesNotThrow(() => L.assertTransition(a, b), a + '->' + b);
  const bad = [['STOP_RELEASED', 'OBSERVATION_READY'], ['STOP_RELEASED', 'OBSERVING'], ['INTEGRATION_PENDING', 'OBSERVATION_READY'], ['OBSERVING', 'STOP_RELEASED'], ['CLOSED', 'STOP_RELEASED'], ['RESTORED', 'PREPARED']];
  for (const [a, b] of bad) assert.throws(() => L.assertTransition(a, b), /WINDOW_TRANSITION_INVALID/, a + '->' + b);
  assert.throws(() => L.assertTransition('NOPE', 'CLOSED'), /WINDOW_STATE_UNKNOWN/);
  for (const s of L.RELEASED_STATES) assert.ok(L.canTransition(s, 'CLOSING'), s + ' can always start the safety close');
});

test('the 08:15 case with a controlled clock: 08:00 released, 08:15 not accredited → close; accredited → keep; and never an opening', () => {
  const p = L.policyFor({ startsAt: START, expiresAt: END });
  assert.equal(p.activationDeadline, T(DEADLINE));
  assert.deepEqual(L.decide('STOP_RELEASED', T('2026-12-19T14:14:59.000Z'), p), { action: 'NONE', reason: null }, 'before the deadline there is still time');
  assert.deepEqual(L.decide('STOP_RELEASED', T(DEADLINE), p), { action: 'CLOSE_SAFE', reason: 'ACTIVATION_NOT_ACCREDITED' });
  assert.deepEqual(L.decide('INTEGRATION_PENDING', T('2026-12-19T14:30:00.000Z'), p), { action: 'CLOSE_SAFE', reason: 'ACTIVATION_NOT_ACCREDITED' });
  assert.deepEqual(L.decide('INTEGRATION_ACTIVE', T(DEADLINE), p), { action: 'CLOSE_SAFE', reason: 'OBSERVATION_NOT_READY' });
  assert.deepEqual(L.decide('OBSERVATION_READY', T('2026-12-19T14:30:00.000Z'), p), { action: 'NONE', reason: null });
  assert.deepEqual(L.decide('OBSERVING', T('2026-12-19T15:30:00.000Z'), p), { action: 'NONE', reason: null });
  assert.equal(L.decide('OBSERVING', T('2026-12-19T15:50:00.000Z'), p).reason, 'CLOSE_START_REACHED');
  assert.equal(L.decide('OBSERVING', T(END), p).reason, 'WINDOW_EXPIRED');
  for (const s of ['PREPARED', 'WINDOW_SHORTENED', 'CLOSED', 'RESTORED']) assert.equal(L.decide(s, T('2026-12-19T15:00:00.000Z'), p).action, 'NONE', s + ' is never opened or closed by the decision');
  assert.throws(() => L.policyFor({ startsAt: END, expiresAt: START }), /WINDOW_POLICY_INVALID/);
});

test('an effective activation needs the cohort, the autonomous control and every member enabled under an activation operation', () => {
  assert.equal(L.integrationActive(activeNumeric(), { enabled: true }), true);
  assert.equal(L.integrationActive(shortenedNumeric(), { enabled: false }), false, 'a shortened window is not an activation');
  assert.equal(L.integrationActive(activeNumeric(), { enabled: false }), false);
  assert.equal(L.integrationActive(activeNumeric(), null), false);
  assert.equal(L.integrationActive(null, { enabled: true }), false);
  const partial = activeNumeric(); partial.windows.m2.enabled = false;
  assert.equal(L.integrationActive(partial, { enabled: true }), false, 'one member not enabled');
  const noOp = activeNumeric(); noOp.operationId = OP;
  assert.equal(L.integrationActive(noOp, { enabled: true }), false, 'not governed by an activation operation');
  assert.equal(L.integrationActive({ enabled: true, operationId: 'v2-activation-x', windows: {} }, { enabled: true }), false);
});

// ───────────────────────── independent close (T1113) ─────────────────────────
test('released at 08:00, activation not accredited at 08:15 → STOP is written by itself, verified by reading it back', async () => {
  const w = world({ [CTL]: release(), [NUM]: shortenedNumeric(), [AUTO]: { enabled: false } });
  const out = await run(w);
  assert.deepEqual(out, { outcome: 'CLOSED_NO_ACTIVATION_VERIFIED', stopEpoch: 22 });
  assert.ok(w.st.at >= T(DEADLINE), 'never before the deadline');
  assert.equal(w.st.docs[CTL].stopped, true);
  assert.equal(w.st.docs[CTL].enabled, false);
  assert.equal(w.st.docs[CTL].stopReason, 'ACTIVATION_DEADLINE_MISSED');
  assert.match(w.st.docs[CTL].stopReason, /^[A-Z0-9_]{8,80}$/);
  assert.equal(w.st.docs[CTL].endedRelease.releaseReason, 'W3_COHORT_03_WINDOW');
  assert.equal(w.st.writes, 1);
  assert.deepEqual(Object.keys(w.st.docs).sort(), [AUTO, CTL, NUM].sort(), 'no other document is touched or created');
});

test('an effective activation before the deadline keeps the window, and nothing is written', async () => {
  const w = world({ [CTL]: release(), [NUM]: shortenedNumeric(), [AUTO]: { enabled: false } });
  w.st.hook = (s) => { if (s.at >= T('2026-12-19T14:05:00.000Z')) { s.docs[NUM] = activeNumeric(); s.docs[AUTO] = { enabled: true }; } };
  const out = await run(w);
  assert.equal(out.outcome, 'ACTIVATION_CONFIRMED');
  assert.equal(w.st.writes, 0);
  assert.equal(w.st.docs[CTL].stopped, false);
});

test('an activation landing after the first read but before the transaction wins; a lost race never closes an active window', async () => {
  const w = world({ [CTL]: release(), [NUM]: shortenedNumeric(), [AUTO]: { enabled: false } });
  let reads = 0;
  const realDoc = w.db.doc;
  w.db.doc = (p) => { const r = realDoc(p); if (p === NUM) { const g = r.get; r.get = async () => { reads++; const s = await g(); if (reads === 1) { w.st.docs[NUM] = activeNumeric(); w.st.docs[AUTO] = { enabled: true }; } return s; }; } return r; };
  const out = await run(w);
  assert.equal(out.outcome, 'ACTIVATION_CONFIRMED');
  assert.equal(w.st.writes, 0);
  assert.equal(w.st.docs[CTL].stopped, false);
});

test('already stopped, not released, a different window or a different cohort: nothing is rewritten', async () => {
  const stopped = world({ [CTL]: { enabled: false, stopped: true, stopEpoch: 22 } });
  assert.deepEqual(await run(stopped), { outcome: 'ALREADY_STOPPED', stopEpoch: 22 });
  const early = world({ [CTL]: release() });
  early.st.hook = (s) => { s.docs[CTL] = { enabled: false, stopped: true, stopEpoch: 22 }; };
  assert.equal((await run(early)).outcome, 'ALREADY_STOPPED');
  const never = world({ [CTL]: { enabled: false, stopped: false, stopEpoch: 5 } });
  assert.equal((await run(never)).outcome, 'NOT_RELEASED');
  const other = world({ [CTL]: release({ releaseScope: { cohortId: 'cohort-03', windowOperationId: 'another-window-1', startsAt: START, expiresAt: END } }) });
  assert.equal((await run(other)).outcome, 'RELEASE_CHANGED');
  const otherCohort = world({ [CTL]: release({ releaseScope: { cohortId: 'cohort-02', windowOperationId: OP, startsAt: START, expiresAt: END } }) });
  assert.equal((await run(otherCohort)).outcome, 'RELEASE_CHANGED');
  for (const w of [stopped, early, never, other, otherCohort]) assert.equal(w.st.writes, 0);
  const replaced = world({ [CTL]: release() });
  replaced.st.hook = (s) => { s.docs[CTL] = release({ stopEpoch: 22, releaseScope: { cohortId: 'cohort-03', windowOperationId: 'another-window-2', startsAt: START, expiresAt: END } }); };
  assert.equal((await run(replaced)).outcome, 'RELEASE_CHANGED');
  assert.equal(replaced.st.writes, 0);
});

test('a window that already lapsed is left to the lapse closer, and a deadline that is not a precise UTC instant or is too far is refused', async () => {
  const lapsed = world({ [CTL]: release() });
  lapsed.st.at = T('2026-12-19T16:30:00.000Z');
  assert.equal((await run(lapsed, { deadlineIso: '2026-12-19T16:20:00.000Z' })).outcome, 'WINDOW_ALREADY_LAPSED');
  assert.equal(lapsed.st.writes, 0);
  const w = world({ [CTL]: release() });
  await assert.rejects(run(w, { deadlineIso: '' }), /ACTIVATION_DEADLINE_REQUIRED/);
  await assert.rejects(run(w, { deadlineIso: '2026-12-19 14:15' }), /ACTIVATION_DEADLINE_REQUIRED/);
  await assert.rejects(run(w, { expect: null }), /ACTIVATION_DEADLINE_WINDOW_REQUIRED/);
  await assert.rejects(run(w, { expect: { windowOperationId: 'bad id', cohortId: 'cohort-03' } }), /ACTIVATION_DEADLINE_WINDOW_REQUIRED/);
  await assert.rejects(run(w, { expect: { windowOperationId: OP, cohortId: 'ALL' } }), /ACTIVATION_DEADLINE_WINDOW_REQUIRED/);
  assert.equal((await run(w, { deadlineIso: '2026-12-19T20:00:00.000Z' })).outcome, 'DEADLINE_TOO_FAR');
  assert.equal(w.st.writes, 0);
});

test('it can only close: no output of the closer is an opening, and the write always leaves enabled=false stopped=true with a higher epoch', async () => {
  const w = world({ [CTL]: release({ stopEpoch: 40 }), [NUM]: shortenedNumeric(), [AUTO]: { enabled: false } });
  await run(w);
  assert.equal(w.st.docs[CTL].stopEpoch, 41);
  assert.equal(w.st.docs[CTL].releaseScope, undefined, 'the release scope is dropped when it closes');
  assert.ok(w.st.docs[CTL].stoppedAt);
});

// ───────────────────────── wiring ─────────────────────────
test('the protected lane offers it as a close-only action with its own queue, waits before asking for a token and needs no release switch or approval', () => {
  const yml = fs.readFileSync('.github/workflows/vdsen-numeric-pilot.yml', 'utf8');
  assert.match(yml, /- activation-deadline-stop/);
  assert.match(yml, /vdsen-numeric-activation-closer/);
  assert.ok(yml.indexOf('Wait until the activation deadline') < yml.indexOf('- id: google'), 'the token is requested after waiting');
  assert.match(yml, /node scripts\/pilot\/numeric-cohort-ops\.cjs activation-deadline-stop/);
  const ops = fs.readFileSync('scripts/pilot/numeric-pilot-ops.cjs', 'utf8');
  assert.match(ops, /action === 'activation-deadline-stop'\) \{/);
  const cohortOps = fs.readFileSync('scripts/pilot/numeric-cohort-ops.cjs', 'utf8');
  assert.match(cohortOps, /cmd === 'activation-deadline-stop'/);
  assert.match(cohortOps, /SAFE\.has\(report\.outcome\)/);
  const pilot = require('../scripts/pilot/numeric-pilot-ops.cjs');
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next', GITHUB_RUN_ATTEMPT: '2' };
  assert.deepEqual(pilot.invocation({ ...env, VDSEN_NUMERIC_PILOT_STOP_ENABLED: 'true' }, 'activation-deadline-stop'), { authorized: true, action: 'activation-deadline-stop' }, 'no release switch, no approval, reruns are harmless for a close');
  assert.throws(() => pilot.invocation({ ...env, VDSEN_NUMERIC_PILOT_STOP_ENABLED: 'false' }, 'activation-deadline-stop'), /NUMERIC_PILOT_STOP_BLOCKED/);
});
