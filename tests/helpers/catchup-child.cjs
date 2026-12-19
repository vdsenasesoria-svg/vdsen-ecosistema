'use strict';
// T1143: a SEPARATE OS process running the evidence catch-up against the same emulator (real multi-process concurrency). Synthetic only.
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { catchUpCohortEvidence } = require('../../scripts/pilot/evidence-catchup.cjs');
const a = JSON.parse(process.argv[2]);
(async () => {
  const app = initializeApp({ projectId: a.projectId }, 'child-' + process.pid);
  const out = await catchUpCohortEvidence({ db: getFirestore(app), cohortId: a.cohortId, runtime: a.runtime, causeRef: a.causeRef });
  console.log('CHILD_RESULT ' + JSON.stringify(out));
  await deleteApp(app);
})().catch(e => { console.error('CHILD_FAIL ' + String(e && e.message).slice(0, 200)); process.exit(1); });
