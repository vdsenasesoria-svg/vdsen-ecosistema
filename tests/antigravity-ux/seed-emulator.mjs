// Pure REST seeder for the isolated Firebase Auth (9179) & Firestore (8979) Emulators on demo-vdsen-ux-t969.
// Zero dependency on firebase-admin or shared repo ports. Creates 100% synthetic users & documents only.
import crypto from 'node:crypto';
import { buildAllFixtures } from './fixtures.mjs';

const AUTH_BASE = process.env.VDSEN_UX_AUTH_URL || 'http://127.0.0.1:9179';
const FS_BASE = process.env.VDSEN_UX_FS_URL || 'http://127.0.0.1:8979';
const PROJECT = process.env.VDSEN_UX_PROJECT_ID || 'demo-vdsen-ux-t969';

function encValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === 'object' && typeof v.__uxTs === 'string') return { timestampValue: v.__uxTs };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { nullValue: null };
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encValue) } };
  const fields = {};
  for (const [k, val] of Object.entries(v)) {
    if (val !== undefined) fields[k] = encValue(val);
  }
  return { mapValue: { fields } };
}

export async function clearEmulators() {
  const rAuth = await fetch(`${AUTH_BASE}/emulator/v1/projects/${PROJECT}/accounts`, { method: 'DELETE' });
  if (!rAuth.ok) throw new Error(`Auth clear failed: ${rAuth.status}`);
  const rFs = await fetch(`${FS_BASE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!rFs.ok) throw new Error(`Firestore clear failed: ${rFs.status}`);
}

export async function createAuthUser({ email, displayName }) {
  const password = 'UxDemo_' + crypto.randomBytes(8).toString('hex') + '1!';
  const r = await fetch(`${AUTH_BASE}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, displayName, returnSecureToken: true }),
  });
  if (!r.ok) {
    throw new Error(`signUp ${email} failed: ${r.status} ${await r.text()}`);
  }
  const json = await r.json();
  return { uid: json.localId, email, password, displayName };
}

export async function putFirestoreDoc(docPath, data) {
  const fields = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) fields[k] = encValue(v);
  }
  const r = await fetch(
    `${FS_BASE}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}`,
    {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: 'Bearer owner' },
      body: JSON.stringify({ fields }),
    }
  );
  if (!r.ok) {
    throw new Error(`Firestore PATCH ${docPath} failed: ${r.status} ${await r.text()}`);
  }
  return r.json();
}

export async function getFirestoreDocRaw(docPath) {
  const r = await fetch(
    `${FS_BASE}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}`,
    { headers: { authorization: 'Bearer owner' } }
  );
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Firestore GET ${docPath} failed: ${r.status}`);
  return r.json();
}

function remapIdsDeep(val, uidMap) {
  if (typeof val === 'string') return uidMap[val] || val;
  if (Array.isArray(val)) return val.map((x) => remapIdsDeep(x, uidMap));
  if (val && typeof val === 'object' && !(val instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = remapIdsDeep(v, uidMap);
    return out;
  }
  return val;
}

export async function seedAllToEmulator() {
  await clearEmulators();
  const { coach, docs } = buildAllFixtures();
  const coachCred = await createAuthUser({ email: coach.email, displayName: coach.displayName });
  const uidMap = { [coach.uid]: coachCred.uid };
  const credentials = { coach: coachCred, clients: {}, uidMap };

  for (const [docPath, data] of Object.entries(docs)) {
    if (docPath.startsWith('clients/')) {
      const alias = docPath.slice('clients/'.length);
      const cred = await createAuthUser({ email: data.email, displayName: data.displayName });
      uidMap[alias] = cred.uid;
      credentials.clients[alias] = cred;
    }
  }

  for (const [rawPath, rawData] of Object.entries(docs)) {
    const segs = rawPath.split('/').map((s) => uidMap[s] || s);
    const remappedPath = segs.join('/');
    const remappedData = remapIdsDeep(rawData, uidMap);
    await putFirestoreDoc(remappedPath, remappedData);
  }

  return credentials;
}
