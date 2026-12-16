'use strict';
// T916: the persisted closure does not depend on who opened the window, and it can only close.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { closeWindowStop, waitUntil } = require('../scripts/pilot/close-window-stop.cjs');

const T0 = Date.parse('2026-12-16T23:30:00.000Z');
const END = '2026-12-17T01:30:00.000Z';
const release = (over) => Object.assign({ enabled: true, stopped: false, stopEpoch: 20, releasedAt: '2026-12-16T23:30:00.000Z',
  releaseScope: { cohortId: 'cohort-03', windowOperationId: 'window-synthetic', startsAt: '2026-12-16T23:30:00.000Z', expiresAt: END } }, over);
function world(doc) {
  const state = { doc, writes: 0, at: T0 };
  const snap = () => ({ exists: !!state.doc, data: () => structuredClone(state.doc) });
  const ref = { get: async () => snap() };
  const db = { collection: () => ({ doc: () => ref }), runTransaction: async (fn) => fn({ get: async () => snap(), set: (_, v) => { state.writes++; state.doc = v; } }) };
  return { state, db, now: () => state.at, sleep: async (ms) => { state.at += ms; if (state.hook) state.hook(state); } };
}

test('a release left open is written closed at its end and verified by reading it back', async () => {
  const w = world(release());
  const out = await closeWindowStop(w);
  assert.deepEqual(out, { outcome: 'CLOSED_VERIFIED', stopEpoch: 21 });
  assert.ok(w.state.at >= Date.parse(END), 'never before the end');
  assert.equal(w.state.doc.stopped, true);
  assert.equal(w.state.doc.stopReason, 'RELEASE_WINDOW_LAPSED');
});

test('closed, replaced, unbound or too far releases are never rewritten', async () => {
  const early = world(release());
  early.state.hook = (s) => { s.doc = { enabled: false, stopped: true, stopEpoch: 21 }; };
  assert.equal((await closeWindowStop(early)).outcome, 'ALREADY_STOPPED');
  const replaced = world(release());
  replaced.state.hook = (s) => { s.doc = release({ stopEpoch: 22 }); };
  assert.equal((await closeWindowStop(replaced)).outcome, 'RELEASE_CHANGED');
  const unbound = world(release({ releaseScope: undefined }));
  assert.equal((await closeWindowStop(unbound)).outcome, 'RELEASE_NOT_BOUND');
  const far = world(release({ releaseScope: { cohortId: 'cohort-03', windowOperationId: 'x', startsAt: '2026-12-16T23:30:00.000Z', expiresAt: '2026-12-17T20:00:00.000Z' } }));
  assert.equal((await closeWindowStop(far)).outcome, 'WINDOW_TOO_FAR');
  const idle = world({ enabled: false, stopped: true, stopEpoch: 13 });
  assert.equal((await closeWindowStop(idle)).outcome, 'ALREADY_STOPPED');
  for (const w of [early, replaced, unbound, far, idle]) assert.equal(w.state.writes, 0);
});

test('an unreadable window is closed at once', async () => {
  const w = world(release({ releaseScope: { cohortId: 'cohort-03' } }));
  assert.equal((await closeWindowStop(w)).outcome, 'CLOSED_VERIFIED');
});

test('the credential-free wait needs a near and well formed end', async () => {
  let at = T0;
  const clock = { now: () => at, sleep: async (ms) => { at += ms; } };
  await waitUntil(END, clock);
  assert.ok(at >= Date.parse(END));
  await assert.rejects(waitUntil('', clock), /EXPIRY_REQUIRED/);
  at = T0;
  await assert.rejects(waitUntil('2026-12-18T01:30:00Z', clock), /TOO_FAR/);
});

test('the protected lane offers it as a close-only action with its own queue and no release switch', () => {
  const yml = fs.readFileSync('.github/workflows/vdsen-numeric-pilot.yml', 'utf8');
  assert.match(yml, /- close-window-stop/);
  assert.match(yml, /vdsen-numeric-window-closer/);
  assert.ok(yml.indexOf('Wait until the temporary window ends') < yml.indexOf('- id: google'), 'the token is requested after waiting');
  const ops = require('../scripts/pilot/numeric-pilot-ops.cjs');
  assert.equal(typeof ops.invocation, 'function');
});

// T927: the closure names the window it was scheduled for, so it can be scheduled before STOP is released.
test('a different running window is reported at once, and an already lapsed one is closed whatever was expected', async () => {
  const other = world(release());
  const out = await closeWindowStop(Object.assign({ expect: { expiresAt: '2026-12-17T01:00:00.000Z' } }, other));
  assert.equal(out.outcome, 'RELEASE_CHANGED');
  assert.equal(out.cohortId, 'cohort-03');
  assert.equal(other.state.at, T0, 'it does not wait for a window it was not asked about');
  assert.equal(other.state.writes, 0);
  const same = world(release());
  assert.equal((await closeWindowStop(Object.assign({ expect: { expiresAt: END, cohortId: 'cohort-03' } }, same))).outcome, 'CLOSED_VERIFIED');
  const lapsed = world(release());
  lapsed.state.at = Date.parse(END) + 1;
  assert.equal((await closeWindowStop(Object.assign({ expect: { expiresAt: '2026-12-18T00:00:00.000Z' } }, lapsed))).outcome, 'CLOSED_VERIFIED');
});

test('a release made after the closure was scheduled, for a later window, is left running', async () => {
  const w = world({ enabled: false, stopped: true, stopEpoch: 19 });
  assert.equal((await closeWindowStop(Object.assign({ expect: { expiresAt: END } }, w))).outcome, 'ALREADY_STOPPED');
  w.state.doc = release({ stopEpoch: 24, releaseScope: { cohortId: 'cohort-03', windowOperationId: 'later', startsAt: '2026-12-16T23:30:00.000Z', expiresAt: '2026-12-17T03:00:00.000Z' } });
  assert.equal((await closeWindowStop(Object.assign({ expect: { expiresAt: END } }, w))).outcome, 'RELEASE_CHANGED');
  assert.equal(w.state.writes, 0);
});
