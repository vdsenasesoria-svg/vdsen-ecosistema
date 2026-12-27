'use strict';
// T1473 — real emulator allow/deny matrix for firestore.rules + storage.rules of the progress photos. Synthetic accounts and bytes only.
// Run inside: firebase emulators:exec --only "auth,firestore,storage" --project demo-vdsen-client-e2e "node tests/t1473-progress-photos-rules-emulator.cjs"
const assert = require('node:assert/strict');
const test = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require('firebase/auth');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, serverTimestamp, terminate } = require('firebase/firestore');
const { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes, deleteObject, listAll } = require('firebase/storage');
const P = require('../assets/fotos-avance.js');

const projectId = process.env.GCLOUD_PROJECT;
assert.match(projectId || '', /^demo-[a-z0-9-]+$/);
const [fsHost, fsPort] = String(process.env.FIRESTORE_EMULATOR_HOST).split(':');
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const [stHost, stPort] = String(process.env.FIREBASE_STORAGE_EMULATOR_HOST).split(':');
for (const h of [fsHost, stHost]) assert.match(h, /^(127\.0\.0\.1|localhost)$/);

const adminApp = admin.initializeApp({ projectId }, 't1473-seed');
const RUN = Date.now().toString(36);
const apps = [];

async function actor(name, signedIn = true) {
  const app = initializeApp({ apiKey: 'demo-key', authDomain: projectId + '.firebaseapp.com', projectId, storageBucket: projectId + '.appspot.com' }, name + RUN);
  apps.push(app);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://' + authHost, { disableWarnings: true });
  const db = getFirestore(app); connectFirestoreEmulator(db, fsHost, Number(fsPort));
  const storage = getStorage(app); connectStorageEmulator(storage, stHost, Number(stPort));
  storage.maxUploadRetryTime = 4000; storage.maxOperationRetryTime = 4000;
  const uid = signedIn ? (await createUserWithEmailAndPassword(auth, name + '.' + RUN + '@example.com', 'synthetic-pass-123')).user.uid : null;
  return { uid, db, storage };
}

const denied = promise => assert.rejects(promise, e => e.code === 'permission-denied' || e.code === 'storage/unauthorized', 'expected a rules denial');
const jpeg = (size = 2048) => { const b = new Uint8Array(size); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const JPEG = { contentType: 'image/jpeg' };

test('T1473 progress photo rules', async t => {
  const coachA = await actor('coacha'), coachB = await actor('coachb');
  const ath1 = await actor('athlete1'), ath2 = await actor('athlete2'), ath3 = await actor('athlete3');
  const anon = await actor('anon', false);
  const seed = admin.firestore(adminApp);
  await seed.doc('coaches/' + coachA.uid).set({ role: 'coach' });
  await seed.doc('coaches/' + coachB.uid).set({ role: 'coach' });
  await seed.doc('clients/' + ath1.uid).set({ coachId: coachA.uid });
  await seed.doc('clients/' + ath2.uid).set({ coachId: coachA.uid });
  await seed.doc('clients/' + ath3.uid).set({ coachId: coachB.uid });

  const fresh = (owner = ath1, coach = coachA) => {
    const id = P.newHex(12);
    const path = P.filePath(coach.uid, owner.uid, id, 'image-' + P.newHex(8));
    return { id, path, record: P.buildRecord({ uid: owner.uid, coachId: coach.uid, planId: 'synthetic-plan', week: 2 }, 'frente', path, serverTimestamp()) };
  };
  const index = (who, owner, id) => doc(who.db, 'clients', owner.uid, 'progress_photos', id);
  const file = (who, path) => ref(who.storage, path);
  const listing = (who, owner) => getDocs(collection(who.db, 'clients', owner.uid, 'progress_photos'));

  const main = fresh();

  await t.test('firestore create: only the athlete, only its own, strict shape', async () => {
    await denied(setDoc(index(ath2, ath1, main.id), main.record));
    await denied(setDoc(index(coachA, ath1, main.id), main.record));
    await denied(setDoc(index(coachB, ath1, main.id), main.record));
    await denied(setDoc(index(anon, ath1, main.id), main.record));
    const bad = async (patch, drop) => {
      const x = fresh();
      const record = Object.assign({}, x.record, patch(x));
      if (drop) delete record[drop];
      await denied(setDoc(index(ath1, ath1, x.id), record));
    };
    await bad(() => ({ extra: 1 }));
    await bad(() => ({ url: 'https://example.com/x' }));
    for (const key of ['coachId', 'clientId', 'planId', 'week', 'angle', 'path', 'consentAt', 'createdAt']) await bad(() => ({}), key);
    await bad(() => ({ angle: 'perfil' }));
    await bad(() => ({ week: 0 }));
    await bad(() => ({ week: 105 }));
    await bad(() => ({ week: '2' }));
    await bad(() => ({ planId: 'x'.repeat(129) }));
    await bad(() => ({ consentAt: new Date(2020, 0, 1) }));
    await bad(() => ({ createdAt: new Date(2020, 0, 1) }));
    await bad(() => ({ clientId: ath2.uid }));
    await bad(x => ({ coachId: coachB.uid, path: P.filePath(coachB.uid, ath1.uid, x.id, 'image-' + P.newHex(8)) }));
    await bad(x => ({ path: P.filePath(coachA.uid, ath2.uid, x.id, 'image-' + P.newHex(8)) }));
    await bad(() => ({ path: P.filePath(coachA.uid, ath1.uid, P.newHex(12), 'image-' + P.newHex(8)) }));
    await bad(x => ({ path: P.filePath(coachA.uid, ath1.uid, x.id, 'photo.jpg') }));
    await bad(x => ({ path: 'exercise-media/' + coachA.uid + '/' + ath1.uid + '/' + x.id + '/image-' + P.newHex(8) }));
    const badId = fresh();
    await denied(setDoc(index(ath1, ath1, 'not-hex'), badId.record));
  });

  await t.test('storage create without an index document is denied', async () => {
    await denied(uploadBytes(file(ath1, main.path), jpeg(), JPEG));
  });

  await t.test('athlete creates the index and the file', async () => {
    await setDoc(index(ath1, ath1, main.id), main.record);
    await denied(uploadBytes(file(ath2, main.path), jpeg(), JPEG));
    await denied(uploadBytes(file(coachA, main.path), jpeg(), JPEG));
    await denied(uploadBytes(file(coachB, main.path), jpeg(), JPEG));
    await denied(uploadBytes(file(anon, main.path), jpeg(), JPEG));
    await denied(uploadBytes(file(ath1, main.path), jpeg(), { contentType: 'image/png' }));
    await denied(uploadBytes(file(ath1, main.path), jpeg(), { contentType: 'image/svg+xml' }));
    await denied(uploadBytes(file(ath1, main.path), jpeg(), { contentType: 'text/html' }));
    await denied(uploadBytes(file(ath1, main.path), jpeg(512 * 1024 + 1), JPEG));
    await denied(uploadBytes(file(ath1, main.path.replace(/image-.*$/, 'image-' + P.newHex(8))), jpeg(), JPEG));
    await uploadBytes(file(ath1, main.path), jpeg(512 * 1024), JPEG);
    await denied(uploadBytes(file(ath1, main.path), jpeg(), JPEG));   // create-once
  });

  await t.test('read: the athlete and the owner coach only', async () => {
    assert.equal((await getDoc(index(ath1, ath1, main.id))).data().angle, 'frente');
    assert.equal((await listing(ath1, ath1)).size, 1);
    assert.equal((await listing(coachA, ath1)).size, 1);
    assert.equal((await getBytes(file(ath1, main.path))).byteLength, 512 * 1024);
    assert.equal((await getBytes(file(coachA, main.path))).byteLength, 512 * 1024);
    for (const who of [ath2, ath3, coachB, anon]) {
      await denied(getDoc(index(who, ath1, main.id)));
      await denied(listing(who, ath1));
      await denied(getBytes(file(who, main.path)));
      await denied(listAll(ref(who.storage, main.path.replace(/\/[^/]+$/, ''))));
    }
  });

  await t.test('no updates; others cannot delete', async () => {
    await denied(updateDoc(index(ath1, ath1, main.id), { angle: 'lado' }));
    await denied(updateDoc(index(coachA, ath1, main.id), { week: 3 }));
    for (const who of [ath2, ath3, coachB, anon]) {
      await denied(deleteDoc(index(who, ath1, main.id)));
      await denied(deleteObject(file(who, main.path)));
    }
  });

  await t.test('athlete deletes its own photo', async () => {
    await deleteObject(file(ath1, main.path));
    await assert.rejects(deleteObject(file(ath1, main.path)), e => e.code === 'storage/object-not-found');
    await deleteDoc(index(ath1, ath1, main.id));
    assert.equal((await listing(ath1, ath1)).size, 0);
  });

  await t.test('owner coach deletes a photo of its athlete', async () => {
    const x = fresh();
    await setDoc(index(ath1, ath1, x.id), x.record);
    await uploadBytes(file(ath1, x.path), jpeg(), JPEG);
    await deleteObject(file(coachA, x.path));
    await deleteDoc(index(coachA, ath1, x.id));
    assert.equal((await listing(coachA, ath1)).size, 0);
  });

  await t.test('a second athlete of the same coach works in its own space only', async () => {
    const x = fresh(ath2);
    await setDoc(index(ath2, ath2, x.id), x.record);
    await uploadBytes(file(ath2, x.path), jpeg(), JPEG);
    await denied(getBytes(file(ath1, x.path)));
    await denied(getDoc(index(ath1, ath2, x.id)));
  });

  for (const who of [coachA, coachB, ath1, ath2, ath3, anon]) await terminate(who.db);
});

test.after(async () => { await Promise.all(apps.map(deleteApp)); await adminApp.delete(); });
