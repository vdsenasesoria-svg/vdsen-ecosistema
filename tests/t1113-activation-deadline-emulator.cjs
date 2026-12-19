'use strict';
// T1113 on the Firestore emulator, through the same REST adapter the protected lane uses. Synthetic documents only; no production window.
const test = require('node:test');
const assert = require('node:assert/strict');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const admin = require('firebase-admin');
const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
const { activationDeadlineStop } = require('../scripts/pilot/activation-deadline-stop.cjs');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
const app = admin.initializeApp({ projectId: PROJECT }, 't1113');
const fs = admin.firestore(app);
const ctl = fs.doc('releaseControl/autoCohortRenewalControl'), num = fs.doc('releaseControl/numericPilot_cohort_cohort-03'), auto = fs.doc('releaseControl/autonomousProgression_cohort_cohort-03');
const OP = 'w-window-t1113';
const quick = (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 400)));
const scope = (op, expiresAt) => ({ cohortId: 'cohort-03', windowOperationId: op, startsAt: new Date(Date.now() - 60000).toISOString(), expiresAt });
const released = (op) => ({ enabled: true, stopped: false, stopEpoch: 30, releasedAt: new Date().toISOString(), releasedBy: 'synthetic', releaseReason: 'W3_COHORT_03_WINDOW', releaseScope: scope(op, new Date(Date.now() + 3600000).toISOString()) });
const deadline = (ms) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, '.000Z');
const run = (over) => activationDeadlineStop({ db: createFirestoreRestTxDb({ projectId: PROJECT }), sleep: quick, expect: { windowOperationId: OP, cohortId: 'cohort-03' }, ...over });
test.beforeEach(async () => { await Promise.all([ctl.delete(), num.delete(), auto.delete()]); });
test.after(async () => { await Promise.all([ctl.delete(), num.delete(), auto.delete()]); await app.delete(); });

test('released and never activated: STOP is written when the deadline passes and verified by reading it back', async () => {
  await ctl.set(released(OP));
  await num.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
  const out = await run({ deadlineIso: deadline(1500) });
  assert.deepEqual(out, { outcome: 'CLOSED_NO_ACTIVATION_VERIFIED', stopEpoch: 31 });
  const doc = (await ctl.get()).data();
  assert.equal(doc.stopped, true); assert.equal(doc.enabled, false); assert.equal(doc.stopReason, 'ACTIVATION_DEADLINE_MISSED');
});

test('an effective activation is left running, and a different window is never touched', async () => {
  await ctl.set(released(OP));
  await num.set({ enabled: true, operationId: 'v2-activation-' + 'b'.repeat(64), windows: { m1: { enabled: true } } });
  await auto.set({ enabled: true });
  assert.equal((await run({ deadlineIso: deadline(800) })).outcome, 'ACTIVATION_CONFIRMED');
  assert.equal((await ctl.get()).data().stopped, false);
  await ctl.set(released('another-window'));
  assert.equal((await run({ deadlineIso: deadline(800) })).outcome, 'RELEASE_CHANGED');
  assert.equal((await ctl.get()).data().stopped, false);
});
