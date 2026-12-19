'use strict';
// Child process of the multi-process recovery test: a separate OS process with its own Admin SDK and clock, observing the same sealed exposure.
const admin = require('firebase-admin');
const { createObservationLane } = require('../../scripts/engine-continuity/observation.cjs');
(async () => {
  const [collection, keyJson, identityKey, startAt] = process.argv.slice(2);
  const app = admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT }, 'child-' + process.pid);
  const lane = createObservationLane(admin.firestore(app), collection);
  while (Date.now() < Number(startAt)) await new Promise(r => setTimeout(r, 2));   // release every process on the same instant
  const out = await lane.observe(JSON.parse(keyJson), { identityKey });
  process.stdout.write(JSON.stringify({ status: out.status, reason: out.reason || null, numericAuthority: out.numericAuthority }));
  await app.delete();
})().catch(e => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
