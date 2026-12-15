// T897: Firestore RULES for advisory renewals (real emulator + repository firestore.rules, synthetic identities).
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, collection, query, where, serverTimestamp, Timestamp } = require('firebase/firestore');
const { initializeApp: initAdmin, deleteApp: deleteAdmin } = require('firebase-admin/app');
const { getFirestore: getAdminFirestore, Timestamp: AdminTimestamp } = require('firebase-admin/firestore');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
// Its own emulator project: the shared runner loads a rules candidate, these cases need the repository firestore.rules.
const projectId = 'demo-vdsen-t897';
const adminApp = initAdmin({ projectId }, 't897-admin');
const adminDb = getAdminFirestore(adminApp);
const apps = [];
test.after(async () => { await Promise.all(apps.map(deleteApp)); await deleteAdmin(adminApp); });

test.before(() => new Promise((resolve, reject) => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  const body = JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: source }] } });
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const req = http.request({ host, port, method: 'PUT', path: '/emulator/v1/projects/' + projectId + ':securityRules',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
    let text = '';
    res.on('data', c => { text += c; });
    res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error('rules load failed: ' + res.statusCode + ' ' + text))));
  });
  req.on('error', reject);
  req.end(body);
}));

async function as(uid) {
  const app = initializeApp({ apiKey: 'demo-key', authDomain: projectId + '.firebaseapp.com', projectId }, 't897-' + apps.length);
  apps.push(app);
  const db = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(db, host, Number(port), uid ? { mockUserToken: { sub: uid } } : {});
  return db;
}
const denied = async (p, why) => { try { await p; } catch (e) { assert.match(String(e.code || e.message), /permission|PERMISSION/i, why); return; } assert.fail('expected PERMISSION_DENIED: ' + why); };
const allowed = async (p, why) => { try { return await p; } catch (e) { assert.fail('expected ALLOWED (' + why + '): ' + e.code + ' ' + e.message); } };
const DAY = 86400000;
const newToken = () => randomBytes(32).toString('hex');

async function world() {
  const id = randomUUID().slice(0, 8), C = 'cli-' + id, C2 = 'cli2-' + id, O = 'own-' + id, U = 'oth-' + id;
  await adminDb.doc('coaches/' + O).set({ role: 'coach' });
  await adminDb.doc('coaches/' + U).set({ role: 'coach' });
  await adminDb.doc('clients/' + C).set({ coachId: O });
  await adminDb.doc('clients/' + C2).set({ coachId: U });
  return { id, C, C2, O, U, db: { C: await as(C), O: await as(O), U: await as(U), anon: await as(null) } };
}
const linkDoc = (coachId, extra) => Object.assign({ coachId, greeting: 'Cliente', createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + 14 * DAY), revoked: false }, extra || {});
const answer = (coachId, extra) => Object.assign({ coachId, submittedAt: serverTimestamp(), answers: { adherencia: 'buena', objetivos: 'sintético' } }, extra || {});
function submit(db, token, payload) {
  const batch = writeBatch(db);
  batch.set(doc(db, 'renewal_responses', token), payload);
  batch.update(doc(db, 'renewal_links', token), { submittedAt: serverTimestamp() });
  return batch.commit();
}
async function openLink(w, extra) {
  const token = newToken();
  await allowed(setDoc(doc(w.db.O, 'renewal_links', token), linkDoc(w.O, extra)), 'owner creates link');
  return token;
}

test('RN01 the owner coach keeps validity and renewal history; nobody else reads or writes them', { timeout: 60000 }, async () => {
  const w = await world();
  await allowed(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, validUntil: '2030-01-31', updatedAt: 1 }), 'owner sets validity');
  await allowed(getDocs(query(collection(w.db.O, 'advisory'), where('coachId', '==', w.O))), 'owner lists validity');
  await denied(setDoc(doc(w.db.U, 'advisory', w.C), { coachId: w.U, validUntil: '2030-01-31' }), 'other coach writes validity');
  await denied(getDoc(doc(w.db.C, 'advisory', w.C)), 'athlete reads validity');
  await denied(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, validUntil: 'mañana' }), 'not a date');
  await allowed(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, status: 'ACTIVO', updatedAt: 2 }), 'T899 a classification without a date');
  await allowed(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, status: 'INACTIVO', validUntil: '2030-01-31', updatedAt: 3 }), 'T899 both');
  await denied(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, status: 'PREMIUM' }), 'T899 unknown classification');
  await denied(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, updatedAt: 4 }), 'T899 neither date nor classification');
  await denied(setDoc(doc(w.db.U, 'advisory', w.C), { coachId: w.U, status: 'ACTIVO' }), 'T899 another coach classifies');
  await denied(setDoc(doc(w.db.C, 'advisory', w.C), { coachId: w.C, status: 'ACTIVO' }), 'T899 the athlete classifies itself');
  await denied(setDoc(doc(w.db.O, 'advisory', w.C), { coachId: w.O, status: 'ACTIVO', numericApply: true }), 'T899 no extra field');
  await allowed(setDoc(doc(w.db.O, 'renewals', 'r-' + w.id), { coachId: w.O, clientId: w.C, createdAt: 1 }), 'owner creates renewal');
  await denied(setDoc(doc(w.db.O, 'renewals', 'x-' + w.id), { coachId: w.O, clientId: w.C2, createdAt: 1 }), 'renewal of a foreign client');
  await denied(getDoc(doc(w.db.U, 'renewals', 'r-' + w.id)), 'other coach reads history');
  await denied(getDoc(doc(w.db.C, 'renewals', 'r-' + w.id)), 'athlete reads history');
  await denied(updateDoc(doc(w.db.O, 'renewals', 'r-' + w.id), { clientId: w.C2 }), 're-pointing a renewal');
  await denied(deleteDoc(doc(w.db.O, 'renewals', 'r-' + w.id)), 'history is not deleted');
});

test('RN02 a link opens one document without a session and reveals nothing else', { timeout: 60000 }, async () => {
  const w = await world();
  const token = await openLink(w);
  const snap = await allowed(getDoc(doc(w.db.anon, 'renewal_links', token)), 'holder reads the link');
  assert.deepEqual(Object.keys(snap.data()).sort(), ['coachId', 'createdAt', 'expiresAt', 'greeting', 'revoked']);
  await denied(getDocs(collection(w.db.anon, 'renewal_links')), 'listing links');
  await denied(getDoc(doc(w.db.anon, 'renewal_links', newToken())), 'guessing a token');
  await denied(getDoc(doc(w.db.anon, 'clients', w.C)), 'the file behind the link');
  await denied(getDoc(doc(w.db.anon, 'renewal_responses', token)), 'reading an answer');
  await denied(setDoc(doc(w.db.anon, 'renewal_links', newToken()), linkDoc(w.O)), 'a visitor creating links');
  await denied(setDoc(doc(w.db.U, 'renewal_links', newToken()), linkDoc(w.O)), 'a link in another coach name');
  await denied(setDoc(doc(w.db.O, 'renewal_links', 'corto'), linkDoc(w.O)), 'a guessable token');
  await denied(setDoc(doc(w.db.O, 'renewal_links', newToken()), linkDoc(w.O, { expiresAt: Timestamp.fromMillis(Date.now() + 90 * DAY) })), 'a link that lives too long');
  await denied(setDoc(doc(w.db.O, 'renewal_links', newToken()), linkDoc(w.O, { clientId: w.C })), 'an identifier inside the link');
});

test('RN03 the answer is accepted once, is bound to the link and only the owner reads it', { timeout: 60000 }, async () => {
  const w = await world();
  const token = await openLink(w);
  await denied(submit(w.db.anon, token, answer(w.U)), 'answer redirected to another coach');
  await denied(submit(w.db.anon, token, answer(w.O, { extra: 1 })), 'unexpected field');
  await denied(submit(w.db.anon, token, answer(w.O, { answers: { peso_secreto: 'x' } })), 'unexpected answer');
  await denied(submit(w.db.anon, token, answer(w.O, { answers: { objetivos: 'x'.repeat(1501) } })), 'oversized answer');
  await denied(submit(w.db.anon, token, answer(w.O, { answers: { objetivos: 5 } })), 'answer that is not text');
  await denied(updateDoc(doc(w.db.anon, 'renewal_links', token), { submittedAt: serverTimestamp() }), 'marking answered without an answer');
  await allowed(submit(w.db.anon, token, answer(w.O)), 'first answer');
  await denied(submit(w.db.anon, token, answer(w.O)), 'a retry does not duplicate');
  await denied(setDoc(doc(w.db.anon, 'renewal_responses', token), answer(w.O)), 'overwriting the answer');
  const mine = await allowed(getDocs(query(collection(w.db.O, 'renewal_responses'), where('coachId', '==', w.O))), 'owner lists answers');
  assert.equal(mine.size, 1);
  await denied(getDoc(doc(w.db.U, 'renewal_responses', token)), 'other coach reads the answer');
  await denied(getDoc(doc(w.db.C, 'renewal_responses', token)), 'athlete session reads the answer');
});

test('RN04 revoked and expired links are refused', { timeout: 60000 }, async () => {
  const w = await world();
  const token = await openLink(w);
  await denied(updateDoc(doc(w.db.U, 'renewal_links', token), { revoked: true }), 'other coach revokes');
  await allowed(updateDoc(doc(w.db.O, 'renewal_links', token), { revoked: true }), 'owner revokes');
  await denied(updateDoc(doc(w.db.O, 'renewal_links', token), { revoked: false }), 'a revoked link stays revoked');
  await denied(getDoc(doc(w.db.anon, 'renewal_links', token)), 'revoked link read');
  await denied(submit(w.db.anon, token, answer(w.O)), 'revoked link answered');
  const old = newToken();
  await adminDb.doc('renewal_links/' + old).set({ coachId: w.O, greeting: 'Cliente', createdAt: AdminTimestamp.fromMillis(Date.now() - 20 * DAY), expiresAt: AdminTimestamp.fromMillis(Date.now() - DAY), revoked: false });
  await denied(getDoc(doc(w.db.anon, 'renewal_links', old)), 'expired link read');
  await denied(submit(w.db.anon, old, answer(w.O)), 'expired link answered');
  await denied(setDoc(doc(w.db.anon, 'renewal_responses', old), answer(w.O)), 'expired link answered without the mark');
  await allowed(getDoc(doc(w.db.O, 'renewal_links', old)), 'owner still sees it');
});

test('RN05 the photo index belongs to the owner coach; the earlier image collection is closed', { timeout: 60000 }, async () => {
  const w = await world();
  const entry = { coachId: w.O, clientId: w.C, kind: 'renewal', renewalId: 'r', path: 'exercise-media/x', consentAt: 1, createdAt: 1 };
  const path = 'clients/' + w.C + '/exercise_photos/p1';
  await allowed(setDoc(doc(w.db.O, path), entry), 'owner indexes a photo');
  await allowed(getDocs(query(collection(w.db.O, 'clients/' + w.C + '/exercise_photos'), where('kind', '==', 'renewal'), where('renewalId', '==', 'r'))), 'owner lists by renewal');
  await allowed(getDoc(doc(w.db.C, path)), 'the athlete sees its own entry');
  await denied(getDoc(doc(w.db.U, path)), 'other coach reads');
  await denied(getDoc(doc(w.db.anon, path)), 'visitor reads');
  await denied(setDoc(doc(w.db.C, 'clients/' + w.C + '/exercise_photos/p2'), entry), 'the athlete writes an entry');
  await denied(setDoc(doc(w.db.U, 'clients/' + w.C + '/exercise_photos/p3'), Object.assign({}, entry, { coachId: w.U })), 'foreign upload');
  await denied(setDoc(doc(w.db.O, 'clients/' + w.C + '/renewal_photos/p1'), { coachId: w.O, clientId: w.C, image: 'data:image/jpeg;base64,AAAA' }), 'image bytes in the database');
});

test('RN06 T898: an answer and the use of its link cannot happen separately', { timeout: 60000 }, async () => {
  const w = await world();
  const token = await openLink(w);
  await denied(setDoc(doc(w.db.anon, 'renewal_responses', token), answer(w.O)), 'an answer that leaves the link open');
  await allowed(submit(w.db.anon, token, answer(w.O)), 'answer and mark together');
  const used = newToken();
  await adminDb.doc('renewal_links/' + used).set({ coachId: w.O, greeting: 'Cliente', createdAt: AdminTimestamp.now(), expiresAt: AdminTimestamp.fromMillis(Date.now() + DAY), revoked: false, submittedAt: AdminTimestamp.now() });
  await denied(setDoc(doc(w.db.anon, 'renewal_responses', used), answer(w.O)), 'a used link without its answer stays used');
});

test('RN07 T898: two devices answering at once leave one answer and one used link', { timeout: 60000 }, async () => {
  const w = await world();
  const token = await openLink(w);
  const phone = await as(null), laptop = await as(null);
  const results = await Promise.allSettled([submit(phone, token, answer(w.O)), submit(laptop, token, answer(w.O))]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  const stored = await adminDb.doc('renewal_responses/' + token).get(), link = await adminDb.doc('renewal_links/' + token).get();
  assert.equal(stored.data().submittedAt.toMillis(), link.data().submittedAt.toMillis());
});

// T898: a confirmed recovery address. The account may copy it onto its own record, and nothing else.
test('T898 RC01: only the verified owner copies its own new address onto its record; the index stays closed', async () => {
  const id = randomUUID().slice(0, 8), athlete = 'athlete-' + id, other = 'other-' + id, coach = 'coach-' + id;
  const phone = '52999' + Math.floor(Math.random() * 1e7).toString().padStart(7, '0'), mine = id + '@example.com';
  await adminDb.doc('coaches/' + coach).set({ role: 'coach' });
  await adminDb.doc('clients/' + athlete).set({ coachId: coach, email: phone + '@phone.vdsen.invalid', activePlanId: 'plan-' + id });
  await adminDb.doc('phone_index/' + phone).set({ uid: athlete, email: phone + '@phone.vdsen.invalid' });
  const session = async (uid, claims) => {
    const app = initializeApp({ apiKey: 'demo-key', authDomain: projectId + '.firebaseapp.com', projectId }, 't898-' + apps.length);
    apps.push(app);
    const db = getFirestore(app);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: uid, ...claims } });
    return db;
  };
  const verified = await session(athlete, { email: mine, email_verified: true });
  const unverified = await session(athlete, { email: mine, email_verified: false });
  const stranger = await session(other, { email: mine, email_verified: true });
  const record = (db) => doc(db, 'clients', athlete);
  await denied(updateDoc(record(unverified), { email: mine }), 'unverified address');
  await denied(updateDoc(record(stranger), { email: mine }), 'another record');
  await denied(updateDoc(record(verified), { email: 'someone-else@example.com' }), 'an address that is not its own');
  await denied(updateDoc(record(verified), { email: mine, activePlanId: null }), 'nothing but the address');
  await denied(updateDoc(doc(verified, 'phone_index', phone), { email: mine }), 'the athlete never writes the index');
  await denied(getDoc(doc(verified, 'phone_index', phone)), 'nor reads it');
  await allowed(updateDoc(record(verified), { email: mine }), 'own record');
  assert.deepEqual((await adminDb.doc('clients/' + athlete).get()).data(), { coachId: coach, email: mine, activePlanId: 'plan-' + id });
});
