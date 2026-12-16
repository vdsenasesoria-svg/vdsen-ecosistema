'use strict';
// T912: the published firestore.rules never let a password be written to a client record. Runs only against the
// repository rules (the canonical gate loads a frozen variant), from scripts/test-t761-t764-emulator.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, deleteField } = require('firebase/firestore');
const { initializeApp: initAdmin, deleteApp: deleteAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminFirestore } = require('firebase-admin/firestore');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const projectId = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
assert.match(projectId, /^demo-/);
const adminApp = initAdmin({ projectId }, 't912-admin');
const adminDb = getAdminFirestore(adminApp);

const denied = async (p, why) => { try { await p; } catch (e) { assert.match(String(e.code || e.message), /permission|PERMISSION/i, why); return; } assert.fail('expected PERMISSION_DENIED: ' + why); };
const allowed = async (p, why) => { try { return await p; } catch (e) { assert.fail('expected ALLOWED (' + why + '): ' + e.code + ' ' + e.message); } };

test('T912 no writer can put a password on a client record; a legacy copy can only stay or be removed', { timeout: 60000 }, async (t) => {
  const id = randomUUID().slice(0, 8), owner = 'own-' + id, client = 'cli-' + id, fresh = 'new-' + id;
  const app = initializeApp({ apiKey: 'demo-key', authDomain: projectId + '.firebaseapp.com', projectId }, 't912-' + id);
  t.after(async () => { await deleteApp(app); await deleteAdmin(adminApp); });
  const db = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: owner } });
  await adminDb.doc('coaches/' + owner).set({ role: 'coach' });
  await adminDb.doc('clients/' + client).set({ coachId: owner, displayName: 'Synthetic' });

  for (const key of ['tempPassword', 'password', 'contrasena']) {
    await denied(setDoc(doc(db, 'clients', fresh), { coachId: owner, displayName: 'N', [key]: 'synthetic' }), 'create with ' + key);
    await denied(updateDoc(doc(db, 'clients', client), { [key]: 'synthetic' }), 'add ' + key);
  }
  await allowed(setDoc(doc(db, 'clients', fresh), { coachId: owner, displayName: 'N' }), 'create without');
  await adminDb.doc('clients/' + client).update({ tempPassword: 'synthetic-legacy' });
  await allowed(updateDoc(doc(db, 'clients', client), { displayName: 'Renamed' }), 'other edits of a record that still holds one');
  await denied(updateDoc(doc(db, 'clients', client), { tempPassword: 'another' }), 'rewrite');
  await allowed(updateDoc(doc(db, 'clients', client), { tempPassword: deleteField() }), 'removal');
});
