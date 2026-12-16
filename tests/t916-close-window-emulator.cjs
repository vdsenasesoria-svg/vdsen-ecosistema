'use strict';
// T916 on the Firestore emulator, through the same REST adapter the protected lane uses.
const test = require('node:test');
const assert = require('node:assert/strict');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const admin = require('firebase-admin');
const { createFirestoreRestTxDb } = require('../scripts/pilot/v2-transition-runner.cjs');
const { closeWindowStop } = require('../scripts/pilot/close-window-stop.cjs');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
const app = admin.initializeApp({ projectId: PROJECT }, 't916');
const ref = admin.firestore(app).doc('releaseControl/autoCohortRenewalControl');
test.after(async () => { await ref.delete(); await app.delete(); });

test('a window that ends is persisted as STOP by a process that only holds the database', async () => {
  const startsAt = new Date(Date.now() - 60000).toISOString(), expiresAt = new Date(Date.now() + 2500).toISOString();
  await ref.set({ enabled: true, stopped: false, stopEpoch: 40, releaseScope: { cohortId: 'cohort-01', windowOperationId: 'w', startsAt, expiresAt } });
  const out = await closeWindowStop({ db: createFirestoreRestTxDb({ projectId: PROJECT }), sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 500))) });
  assert.deepEqual(out, { outcome: 'CLOSED_VERIFIED', stopEpoch: 41 });
  const doc = (await ref.get()).data();
  assert.equal(doc.stopped, true);
  assert.equal(doc.enabled, false);
});
