'use strict';
// T915 on the Firestore emulator: a real transaction that commits after the window it was authorised in.
const test = require('node:test');
const assert = require('node:assert/strict');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const admin = require('firebase-admin');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');
const { who, grant, request, world, effect } = F;

const app = admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow' }, 't915');
const db = admin.firestore(app);
test.after(async () => { await app.delete(); });

async function fresh(collection, window) {
  await db.recursiveDelete(db.collection(collection));
  for (const [k, v] of Object.entries(world())) await db.collection(collection).doc(k).set({ v: k === 'grant:grant-1' ? grant({ window }) : v });
  return A.createLedger({ store: A.firestoreStore(db, collection), clock: Date.now, macKey: 'emulator-ledger-key' });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('authorised before the end, committed after it: written, but void', async () => {
  const ledger = await fresh('t915late', { from: Date.now() - 60000, to: Date.now() + 4000 });
  assert.equal((await ledger.reserve(request(), who)).allow, true);
  const slow = { read: async (tx, r, p) => { const data = await effect.read(tx, r, p); await wait(5000); return data; }, write: effect.write };
  assert.equal((await ledger.execute(request(), who, slow)).allow, true, 'the reading before writing was still inside');
  const out = await ledger.confirm('request-0001', who);
  assert.deepEqual([out.usable, out.reasons], [false, ['COMMITTED_OUTSIDE_WINDOW']]);
});

test('committed inside the window: usable, with the date the store assigned', async () => {
  const ledger = await fresh('t915ok', { from: Date.now() - 60000, to: Date.now() + 3600000 });
  await ledger.reserve(request(), who);
  await ledger.execute(request(), who, effect);
  assert.deepEqual(await ledger.pending(), [{ identityKey: 'synthetic-a', requestId: 'request-0001' }]);
  assert.equal((await ledger.confirm('request-0001', who)).usable, true);
});
