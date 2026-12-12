'use strict';
// T894 carry-over removal against the Firestore Emulator through the same raw REST transport used in production.
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const PBR = require('../scripts/pilot/pilot-binding-recovery.cjs');
const CR = require('../scripts/pilot/plan-carryover-recovery.cjs');
const F = require('./helpers/carryover-fixture.cjs');

const projectId = process.env.GCLOUD_PROJECT, emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const app = admin.apps.length ? admin.apps[0] : admin.initializeApp({ projectId });
const sdk = admin.firestore(app);

test('T894 carry-over: remove and restore keep every value and type; the archive is never written', async () => {
  for (const [p, d] of Object.entries(F.docs())) await sdk.doc(p).set(d);
  const db = PBR.createRawFirestore({ projectId, emulatorHost });
  const root = 'logs/' + F.clientId, meso = root + '/mesos/' + F.planId, archive = root + '/mesos/' + F.archivePlanId;
  const read = async (p) => (await sdk.doc(p).get()).data();
  const before = { root: await read(root), meso: await read(meso), archive: await read(archive) };
  const run = (req, action) => CR.runCarryover(db, CR.parseRequest(req, action), { action, operationId: 'carryover-emu-1', barrierProbe: F.probe });

  const dry = await run(F.request(), CR.ACTIONS.REMOVE);
  assert.equal(dry.status, 'READY', JSON.stringify(dry.blockers));
  const commit = (d) => F.request({ mode: 'commit', keysDigest: dry.keysDigest, expected: { rootUpdateTime: d.rootUpdateTime, mesoUpdateTime: d.mesoUpdateTime } });
  const out = await run(commit(dry), CR.ACTIONS.REMOVE);
  assert.equal(out.status, 'REMOVED', JSON.stringify(out.blockers));
  const after = await read(root);
  assert.deepEqual(Object.keys(after.entries).sort(), ['done_1_1', 'done_2_0', 'log_1_1_0_s0', 'log_2_0_0_s0']);
  assert.ok(after.entries.log_2_0_0_s0.sts instanceof admin.firestore.Timestamp);
  assert.deepEqual(after.exerciseHistory, before.root.exerciseHistory);
  assert.deepEqual(await read(archive), before.archive);

  const back = await run(F.request(), CR.ACTIONS.RESTORE);
  const restored = await run(commit(back), CR.ACTIONS.RESTORE);
  assert.equal(restored.status, 'RESTORED', JSON.stringify(restored.blockers));
  assert.deepEqual((await read(root)).entries, before.root.entries);
  assert.deepEqual((await read(meso)).entries, before.meso.entries);
  assert.ok((await read(root)).entries.log_1_0_0_s0.sts instanceof admin.firestore.Timestamp);
});
