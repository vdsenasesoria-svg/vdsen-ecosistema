// Self-contained ES-module Firebase stubs (app / auth / firestore / storage) for fast deterministic
// UX visual captures, performance benchmarks, offline indicator simulations and before/after comparison.
// NOTE: Genuine Firestore/Auth acceptance E2E runs against real Firebase Emulators via --mode emulator.

export function renderStubAppJs() {
  return `
const APPS = new Map();
export function initializeApp(config, name = '[DEFAULT]') {
  const app = { name, options: { ...(config || {}) }, _uxStub: true };
  APPS.set(name, app);
  return app;
}
export async function deleteApp(app) {
  if (app && app.name) APPS.delete(app.name);
}
export function getApp(name = '[DEFAULT]') { return APPS.get(name); }
`;
}

export function renderStubAuthJs() {
  return `
const state = (typeof window !== 'undefined' && (window.__UX_AUTH_STATE__ = window.__UX_AUTH_STATE__ || {
  currentUser: null,
  listeners: [],
  users: Object.create(null),
  failNextSignIn: null,
}));

function emit() {
  const u = state.currentUser;
  for (const fn of [...state.listeners]) {
    try { fn(u); } catch (_) {}
  }
}

if (typeof window !== 'undefined') {
  window.__UX_SET_AUTH_USER = (user) => {
    state.currentUser = user || null;
    emit();
  };
  window.__UX_SEED_AUTH_USERS = (map) => {
    Object.assign(state.users, map || {});
  };
}

export const browserLocalPersistence = { type: 'LOCAL' };
export const indexedDBLocalPersistence = { type: 'INDEXEDDB' };
export function getAuth(app) {
  return {
    app,
    get currentUser() { return state.currentUser; },
    set currentUser(v) { state.currentUser = v; },
  };
}
export async function setPersistence() { return undefined; }
export function onAuthStateChanged(auth, cb, _errCb) {
  state.listeners.push(cb);
  queueMicrotask(() => { try { cb(state.currentUser); } catch (_) {} });
  return () => {
    const i = state.listeners.indexOf(cb);
    if (i >= 0) state.listeners.splice(i, 1);
  };
}
export async function signInWithEmailAndPassword(auth, email, _password) {
  if (state.failNextSignIn) {
    const err = state.failNextSignIn;
    state.failNextSignIn = null;
    throw err;
  }
  const match = state.users[String(email || '').toLowerCase()];
  if (!match) {
    const e = new Error('auth/invalid-credential');
    e.code = 'auth/invalid-credential';
    throw e;
  }
  state.currentUser = { uid: match.uid, email: match.email, displayName: match.displayName || '' };
  emit();
  return { user: state.currentUser };
}
export async function createUserWithEmailAndPassword(_auth, email) {
  const uid = 'ux-created-' + Math.random().toString(36).slice(2, 8);
  const user = { uid, email };
  state.users[String(email).toLowerCase()] = user;
  return { user };
}
export async function signOut() {
  state.currentUser = null;
  emit();
}
export async function sendPasswordResetEmail() { return undefined; }
export async function verifyBeforeUpdateEmail() { return undefined; }
export async function updatePassword() { return undefined; }
export const EmailAuthProvider = { credential: (email, password) => ({ email, password }) };
export async function reauthenticateWithCredential(user) { return { user }; }
`;
}

export function renderStubFirestoreJs() {
  return `
const store = (typeof window !== 'undefined' && (window.__UX_FS_STORE__ = window.__UX_FS_STORE__ || {
  docs: new Map(),
  listeners: [],
  pendingWrites: false,
  fromCache: false,
  failNextWrite: null,
  failNextRead: null,
}));

function makeTs(iso) {
  const ms = Date.parse(iso);
  return {
    __uxTs: iso,
    seconds: Math.floor(ms / 1000),
    nanoseconds: (ms % 1000) * 1e6,
    toMillis: () => ms,
    toDate: () => new Date(ms),
    valueOf: () => ms,
  };
}

function clone(v) {
  if (v === null || v === undefined || typeof v !== 'object') return v;
  if (typeof v.__uxTs === 'string') return makeTs(v.__uxTs);
  if (v instanceof Date) return makeTs(v.toISOString());
  if (Array.isArray(v)) return v.map(clone);
  const out = {};
  for (const k of Object.keys(v)) out[k] = clone(v[k]);
  return out;
}

const DELETE_TOKEN = { __uxDeleteField: true };
const SERVER_TS_TOKEN = { __uxServerTimestamp: true };

function resolveValue(raw) {
  if (raw && raw.__uxDeleteField) return DELETE_TOKEN;
  if (raw && raw.__uxServerTimestamp) return makeTs(new Date().toISOString());
  if (raw === null || raw === undefined || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(resolveValue);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const rv = resolveValue(v);
    if (rv !== DELETE_TOKEN) out[k] = rv;
  }
  return out;
}

function getAtPath(obj, segs) {
  let cur = obj;
  for (const s of segs) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[s];
  }
  return cur;
}

function setAtPath(root, segs, raw) {
  let cur = root;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!cur[segs[i]] || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {};
    cur = cur[segs[i]];
  }
  const leaf = segs[segs.length - 1];
  if (raw && raw.__uxDeleteField) delete cur[leaf];
  else cur[leaf] = resolveValue(raw);
}

function applyPatch(target, patch, opts = {}) {
  const mergeFields = Array.isArray(opts.mergeFields) ? opts.mergeFields : null;
  const merge = !!(opts && opts.merge);
  if (mergeFields) {
    const base = target && typeof target === 'object' ? clone(target) : {};
    for (const fp of mergeFields) {
      const segs = Array.isArray(fp && fp._segments) ? fp._segments : String(fp).split('.');
      const val = getAtPath(patch, segs);
      if (val !== undefined) setAtPath(base, segs, val);
    }
    return base;
  }
  const base = merge && target && typeof target === 'object' ? clone(target) : {};
  for (const [k, raw] of Object.entries(patch || {})) {
    if (k.includes('.')) {
      setAtPath(base, k.split('.'), raw);
    } else if (raw && raw.__uxDeleteField) {
      delete base[k];
    } else if (merge && raw && typeof raw === 'object' && !Array.isArray(raw) && !(raw && raw.__uxServerTimestamp) && !(raw && raw.__uxTs) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      base[k] = applyPatch(base[k], raw, { merge: true });
    } else {
      const rv = resolveValue(raw);
      if (rv === DELETE_TOKEN) delete base[k];
      else base[k] = rv;
    }
  }
  return base;
}

function makeDocSnap(path, data) {
  const existsVal = data !== undefined && data !== null;
  const id = path.split('/').pop();
  return {
    id,
    ref: { path, id, type: 'document' },
    exists: () => existsVal,
    data: () => (existsVal ? clone(data) : undefined),
    metadata: {
      fromCache: !!store.fromCache,
      hasPendingWrites: !!store.pendingWrites,
    },
  };
}

function matchConstraints(docId, data, constraints) {
  for (const c of constraints || []) {
    if (c.kind === 'where') {
      const val = c.field === '__name__' ? docId : c.field.split('.').reduce((a, k) => (a == null ? undefined : a[k]), data);
      if (c.op === '==' && val !== c.value) return false;
      if (c.op === '!=' && val === c.value) return false;
      if (c.op === 'in' && (!Array.isArray(c.value) || !c.value.includes(val))) return false;
      if (c.op === 'array-contains' && (!Array.isArray(val) || !val.includes(c.value))) return false;
      if (c.op === '>' && !(val > c.value)) return false;
      if (c.op === '>=' && !(val >= c.value)) return false;
      if (c.op === '<' && !(val < c.value)) return false;
      if (c.op === '<=' && !(val <= c.value)) return false;
    }
  }
  return true;
}

function queryDocs(colRef) {
  const basePath = colRef.path;
  const depth = basePath.split('/').length + 1;
  let items = [];
  for (const [p, v] of store.docs.entries()) {
    const segs = p.split('/');
    if (segs.length === depth && p.startsWith(basePath + '/')) {
      if (matchConstraints(segs[segs.length - 1], v, colRef.constraints)) {
        items.push({ path: p, id: segs[segs.length - 1], data: v });
      }
    }
  }
  for (const c of colRef.constraints || []) {
    if (c.kind === 'orderBy') {
      const dir = c.dir === 'desc' ? -1 : 1;
      items.sort((a, b) => {
        const av = c.field.split('.').reduce((x, k) => (x == null ? undefined : x[k]), a.data);
        const bv = c.field.split('.').reduce((x, k) => (x == null ? undefined : x[k]), b.data);
        return av === bv ? 0 : av > bv ? dir : -dir;
      });
    }
  }
  for (const c of colRef.constraints || []) {
    if (c.kind === 'limit') items = items.slice(0, c.value);
  }
  const snaps = items.map((x) => makeDocSnap(x.path, x.data));
  return {
    empty: snaps.length === 0,
    size: snaps.length,
    docs: snaps,
    metadata: { fromCache: !!store.fromCache, hasPendingWrites: !!store.pendingWrites },
    forEach: (fn) => snaps.forEach(fn),
  };
}

function notifyAll() {
  for (const sub of [...store.listeners]) {
    try {
      if (sub.target.type === 'document') sub.cb(makeDocSnap(sub.target.path, store.docs.get(sub.target.path)));
      else sub.cb(queryDocs(sub.target));
    } catch (_) {}
  }
}

if (typeof window !== 'undefined') {
  window.__UX_SEED_DOCS = (map, replace = true) => {
    if (replace) store.docs.clear();
    for (const [k, v] of Object.entries(map || {})) store.docs.set(k, clone(v));
    notifyAll();
  };
  window.__UX_GET_DOC = (path) => clone(store.docs.get(path));
  window.__UX_SET_CACHE_STATE = ({ fromCache = false, pendingWrites = false } = {}) => {
    store.fromCache = !!fromCache;
    store.pendingWrites = !!pendingWrites;
    notifyAll();
  };
}

export function initializeFirestore(app) { return { app, type: 'firestore' }; }
export function getFirestore(app) { return { app, type: 'firestore' }; }
export function persistentLocalCache() { return { kind: 'persistent' }; }
export function memoryLocalCache() { return { kind: 'memory' }; }
export function doc(parent, ...segments) {
  const parts = [];
  if (parent && parent.path) parts.push(parent.path);
  for (const s of segments) if (s) parts.push(String(s).replace(/^\\/+|\\/+$/g, ''));
  const path = parts.join('/').replace(/\\/+/g, '/');
  return { type: 'document', path, id: path.split('/').pop() };
}
export function collection(parent, ...segments) {
  const parts = [];
  if (parent && parent.path) parts.push(parent.path);
  for (const s of segments) if (s) parts.push(String(s).replace(/^\\/+|\\/+$/g, ''));
  return { type: 'collection', path: parts.join('/').replace(/\\/+/g, '/'), constraints: [] };
}
export function query(colRef, ...constraints) {
  return { type: 'collection', path: colRef.path, constraints: [...(colRef.constraints || []), ...constraints] };
}
export function where(field, op, value) {
  const f = field && field.__documentId ? '__name__' : String(field);
  return { kind: 'where', field: f, op, value };
}
export function orderBy(field, dir = 'asc') { return { kind: 'orderBy', field: String(field), dir }; }
export function limit(value) { return { kind: 'limit', value }; }
export class FieldPath {
  constructor(...segments) {
    this._segments = segments;
  }
  static documentId() {
    return { __documentId: true };
  }
}
export function deleteField() { return DELETE_TOKEN; }
export function serverTimestamp() { return SERVER_TS_TOKEN; }

export async function getDoc(ref) {
  if (store.failNextRead) { const err = store.failNextRead; store.failNextRead = null; throw err; }
  return makeDocSnap(ref.path, store.docs.get(ref.path));
}
export async function getDocFromServer(ref) { return getDoc(ref); }
export async function getDocs(colRef) {
  if (store.failNextRead) { const err = store.failNextRead; store.failNextRead = null; throw err; }
  return queryDocs(colRef);
}
export async function getDocsFromServer(colRef) { return getDocs(colRef); }

export async function setDoc(ref, data, opts = {}) {
  if (store.failNextWrite) { const err = store.failNextWrite; store.failNextWrite = null; throw err; }
  const next = applyPatch(store.docs.get(ref.path), data, opts || {});
  store.docs.set(ref.path, next);
  notifyAll();
}
export async function updateDoc(ref, dataOrField, ...rest) {
  if (store.failNextWrite) { const err = store.failNextWrite; store.failNextWrite = null; throw err; }
  if (!store.docs.has(ref.path)) throw new Error('No document to update: ' + ref.path);
  let next = clone(store.docs.get(ref.path));
  if (typeof dataOrField === 'string' || (dataOrField && dataOrField._segments)) {
    const args = [dataOrField, ...rest];
    for (let i = 0; i < args.length; i += 2) {
      const segs = Array.isArray(args[i] && args[i]._segments) ? args[i]._segments : String(args[i]).split('.');
      setAtPath(next, segs, args[i + 1]);
    }
  } else {
    next = applyPatch(next, dataOrField, { merge: true });
  }
  store.docs.set(ref.path, next);
  notifyAll();
}
export async function deleteDoc(ref) {
  if (store.failNextWrite) { const err = store.failNextWrite; store.failNextWrite = null; throw err; }
  store.docs.delete(ref.path);
  notifyAll();
}
export async function addDoc(colRef, data) {
  const id = 'ux-' + Math.random().toString(36).slice(2, 10);
  const r = doc(colRef, id);
  await setDoc(r, data);
  return r;
}
export function onSnapshot(target, cb, _errCb) {
  const sub = { target, cb };
  store.listeners.push(sub);
  queueMicrotask(() => {
    try {
      if (target.type === 'document') cb(makeDocSnap(target.path, store.docs.get(target.path)));
      else cb(queryDocs(target));
    } catch (_) {}
  });
  return () => {
    const i = store.listeners.indexOf(sub);
    if (i >= 0) store.listeners.splice(i, 1);
  };
}
export async function runTransaction(_db, fn) {
  const tx = {
    get: async (ref) => makeDocSnap(ref.path, store.docs.get(ref.path)),
    set: (ref, data, opts) => { store.docs.set(ref.path, applyPatch(store.docs.get(ref.path), data, opts || {})); },
    update: (ref, data) => { store.docs.set(ref.path, applyPatch(store.docs.get(ref.path), data, { merge: true })); },
    delete: (ref) => { store.docs.delete(ref.path); },
  };
  const res = await fn(tx);
  notifyAll();
  return res;
}
export function writeBatch() {
  const ops = [];
  return {
    set: (ref, data, opts) => ops.push(() => setDoc(ref, data, opts)),
    update: (ref, data) => ops.push(() => updateDoc(ref, data)),
    delete: (ref) => ops.push(() => deleteDoc(ref)),
    commit: async () => { for (const op of ops) await op(); },
  };
}
export async function waitForPendingWrites() { return undefined; }
`;
}

export function renderStubStorageJs() {
  return `
const objects = (typeof window !== 'undefined' && (window.__UX_STORAGE_OBJECTS__ = window.__UX_STORAGE_OBJECTS__ || new Map()));
export function getStorage(app, bucket) { return { app, bucket: bucket || 'demo-vdsen-ux.appspot.com' }; }
export function ref(storage, path) { return { storage, path: String(path || '') }; }
export async function uploadBytes(r, blob, metadata) {
  if (typeof window !== 'undefined' && window.__UX_FAIL_NEXT_STORAGE) {
    const msg = window.__UX_FAIL_NEXT_STORAGE;
    window.__UX_FAIL_NEXT_STORAGE = null;
    throw new Error(typeof msg === 'string' ? msg : 'storage/upload-failed');
  }
  const buf = blob && blob.arrayBuffer ? await blob.arrayBuffer() : new ArrayBuffer(0);
  objects.set(r.path, { bytes: buf, type: (metadata && metadata.contentType) || (blob && blob.type) || 'image/jpeg', size: buf.byteLength || (blob && blob.size) || 0 });
  return { ref: r, metadata: { size: objects.get(r.path).size, contentType: objects.get(r.path).type } };
}
export async function getBlob(r) {
  const o = objects.get(r.path);
  if (!o) throw new Error('storage/object-not-found');
  return new Blob([o.bytes], { type: o.type });
}
export async function getDownloadURL(r) {
  if (!objects.has(r.path)) throw new Error('storage/object-not-found');
  return 'http://127.0.0.1:4179/__ux_blob/' + encodeURIComponent(r.path);
}
export async function deleteObject(r) {
  objects.delete(r.path);
}
`;
}
