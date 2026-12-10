'use strict';
// T891 atomicity against the real Firestore Emulator through the same REST transport used in production.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../scripts/pilot/pilot-binding-recovery.cjs');
const F = require('./helpers/t891-pilot-binding-fixture.js');

const projectId = process.env.GCLOUD_PROJECT, host = process.env.FIRESTORE_EMULATOR_HOST;
const sealed = () => ({ status: 'ENCRYPTED' });

async function reset() {
  const res = await fetch('http://' + host + '/emulator/v1/projects/' + projectId + '/databases/(default)/documents', { method: 'DELETE' });
  assert.ok(res.ok, 'emulator reset failed');
}
async function seed(db, docs = F.docs()) {
  await db.commit(undefined, Object.entries(docs).map(([p, d]) => ({ update: { name: db.name(p), fields: F.toFields(d) } })));
}
async function snapshot(db) {
  const paths = [...await db.listDocumentNames('clients'), ...await db.listDocumentNames('plans'), ...await db.listDocumentNames('coaches'),
    ...await db.listDocumentNames('logs'), ...await db.listDocumentNames('logs/' + F.UID + '/mesos'), ...await db.listDocumentNames('releaseControl')];
  const got = await db.batchGet(paths, null);
  return new Map([...got.entries()].map(([p, d]) => [p, d ? { fields: d.fields, updateTime: d.updateTime } : null]));
}
const fresh = () => M.createRawFirestore({ projectId, emulatorHost: host });
const dataOf = async (db, p) => M.decodeFields((await db.batchGet([p], null)).get(p).fields);
const WRITTEN = ['clients/' + F.UID, 'logs/' + F.UID, 'logs/' + F.UID + '/mesos/' + F.NEW];

test('T891-EMU emulator: recovery, retry, exact rollback and multi-document atomicity', { timeout: 60000 }, async () => {
  assert.match(projectId || '', /^demo-/);
  assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  await reset();
  const db = fresh();
  await seed(db);
  const original = await snapshot(db);

  // Dry-run: read-only transaction, nothing changes.
  const dry = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.equal(dry.status, 'READY', JSON.stringify(dry.blockers));
  assert.deepEqual(await snapshot(db), original);

  // Partial failure: one stale precondition among the three writes rejects the whole commit.
  const failing = fresh();
  const commit = failing.commit;
  failing.commit = (tx, writes) => commit(tx, writes.map((w, i) => i === 2 ? { ...w, currentDocument: { updateTime: '2020-01-01T00:00:00.000001Z' } } : w));
  await assert.rejects(M.runRecovery(failing, M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed))), { custody: sealed }),
    /PBR_FIRESTORE_COMMIT_FAILED_(400|409):(FAILED_PRECONDITION|ABORTED)/);
  assert.deepEqual(await snapshot(db), original, 'no document changed after the rejected commit');

  // Valid recovery.
  const rec = await M.runRecovery(db, M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed))), { custody: sealed, now: () => 1765400000000 });
  assert.equal(rec.status, 'RECOVERED');
  assert.equal(rec.post.status, 'VERIFIED', JSON.stringify(rec.post.checks));
  const after = await snapshot(db);
  for (const [p, d] of original) if (!WRITTEN.includes(p)) assert.deepEqual(after.get(p), d, 'untouched: ' + p);
  const root = await dataOf(db, 'logs/' + F.UID);
  assert.equal(root.planId, F.NEW);
  assert.equal(root.currentWeek, 1);
  assert.deepEqual(root.entries, {});
  assert.deepEqual(root.exerciseHistory, F.HISTORY);
  assert.equal((await dataOf(db, 'clients/' + F.UID)).activePlanId, F.NEW);

  // Retry of the completed operation: recognised, no write.
  const retry = await M.runRecovery(db, M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed))), { custody: sealed });
  assert.equal(retry.status, 'ALREADY_RECOVERED');
  assert.deepEqual(await snapshot(db), after);

  // Exact rollback with the digest-sealed material.
  const rbReq = M.parseRollbackRequest({ schema: M.ROLLBACK_SCHEMA, mode: 'commit', clientId: F.UID, coachId: F.COACH, newPlanId: F.NEW,
    archivePlanId: F.OLD, recoveryRunId: '777', materialSha256: rec.rollbackMaterialSha256 });
  const rb = await M.runRollback(db, rbReq, rec.rollbackMaterial);
  assert.equal(rb.status, 'ROLLED_BACK');
  const restored = await snapshot(db);
  for (const p of WRITTEN) assert.deepEqual(restored.get(p).fields, original.get(p).fields, 'byte-exact pre-image: ' + p);
  for (const [p, d] of original) if (!WRITTEN.includes(p)) assert.deepEqual(restored.get(p), d, 'untouched by rollback: ' + p);
  // A second rollback with the same material is refused (versions moved on).
  const again = await M.runRollback(db, rbReq, rec.rollbackMaterial);
  assert.equal(again.status, 'BLOCKED');
});

test('T891-EMU emulator: a record written concurrently with the recovery is never lost', { timeout: 60000 }, async () => {
  await reset();
  const db = fresh();
  await seed(db);
  const dry = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  const writer = fresh();
  const record = { carga: 40, reps: 10, done: true, prescriptionExerciseId: 'new-pid-1' };
  let concurrent;
  const outcome = await M.runRecovery(db, M.parseRecoveryRequest(F.request('commit', F.expectedFrom(dry.observed))), {
    custody: sealed,
    beforeCommit: async () => {
      concurrent = writer.commit(undefined, [{ update: { name: writer.name('logs/' + F.UID), fields: { entries: { mapValue: { fields: { log_1_0_0_s9: F.toWire(record) } } } } },
        updateMask: { fieldPaths: ['entries.log_1_0_0_s9'] } }]);
      await new Promise(r => setTimeout(r, 300));
    },
  }).then(r => ({ ok: true, r }), e => ({ ok: false, e }));
  await concurrent.catch(() => {});
  const root = await dataOf(db, 'logs/' + F.UID);
  const client = await dataOf(db, 'clients/' + F.UID);
  if (outcome.ok) {
    // The recovery committed first; the concurrent record landed after it on the recovered logbook. When it lands
    // before the post-verification read, the evidence must say so instead of claiming a clean state.
    assert.equal(client.activePlanId, F.NEW);
    assert.equal(Object.keys(root.entries).length, 1);
    if (outcome.r.status === 'RECOVERED_VERIFICATION_FAILED') {
      const failed = Object.entries(outcome.r.post.checks).filter(([, v]) => !v).map(([k]) => k).sort();
      assert.deepEqual(failed, ['versionsAreCommitVersions', 'weekOneEmpty']);
    } else {
      assert.equal(outcome.r.status, 'RECOVERED');
    }
  } else {
    // The concurrent record won; the recovery was rejected atomically.
    assert.equal(client.activePlanId, null);
    assert.equal(Object.keys(root.entries).length, 8);
  }
  assert.deepEqual(root.entries.log_1_0_0_s9, record, 'the concurrent record survives either ordering');
  // A new dry-run refuses to rebuild over real training.
  const later = await M.runRecovery(db, M.parseRecoveryRequest(F.request('dry-run')));
  assert.equal(later.status, 'BLOCKED');
});
