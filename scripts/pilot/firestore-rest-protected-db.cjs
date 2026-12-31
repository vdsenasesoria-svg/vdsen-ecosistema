'use strict';
// T1451: the smallest Firestore driver the protected lane needs to ISSUE one individual permit: collection/doc paths, get, and real transactions (get + set, merge optional).
// Production: authenticates ONLY with the short-lived access token the protected workflow obtained through Workload Identity (GOOGLE_ACCESS_TOKEN); it never reads a key file.
// Tests: against the Firestore EMULATOR only (FIRESTORE_EMULATOR_HOST on 127.0.0.1 + a demo-* project). Refuses everything else.
const PROD_PROJECT = 'vdsen-ecosistema', STAGING_PROJECT = 'vdsen-ecosistema-staging';   // the lane's own token pins which one; anything else is refused

const enc = (v) => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : typeof v === 'string' ? { stringValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) => 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : 'nullValue' in v ? null
  : 'timestampValue' in v ? v.timestampValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : null;
const decDoc = (d) => Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, dec(v)]));
const esc = (k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? k : '`' + k.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`';
function leafPaths(obj, prefix) { const out = []; for (const [k, v] of Object.entries(obj)) { const p = (prefix ? prefix + '.' : '') + esc(k); if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) out.push(...leafPaths(v, p)); else out.push(p); } return out; }

// RFC3339 ("2026-12-21T12:20:42.968912Z") -> the Admin SDK's { seconds, nanoseconds }, so snapshot versions compare byte for byte with the live ones.
function timeOf(t) {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(String(t || ''));
  return m ? { seconds: Math.floor(Date.parse(m[1] + 'Z') / 1000), nanoseconds: Number((m[2] || '0').padEnd(9, '0')) } : undefined;
}

function create(env = process.env, fetchImpl = globalThis.fetch) {
  let origin, project, token;
  if (env.FIRESTORE_EMULATOR_HOST) {
    if (!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(env.FIRESTORE_EMULATOR_HOST) || !/^demo-[a-z0-9-]+$/.test(env.GCLOUD_PROJECT || '')) throw new Error('REST_DB_EMULATOR_REFUSED');
    origin = 'http://' + env.FIRESTORE_EMULATOR_HOST; project = env.GCLOUD_PROJECT; token = 'owner';
  } else {
    if (!env.GOOGLE_ACCESS_TOKEN || ![PROD_PROJECT, STAGING_PROJECT].includes(env.GCP_PROJECT_ID)) throw new Error('REST_DB_PROTECTED_LANE_ONLY');
    origin = 'https://firestore.googleapis.com'; project = env.GCP_PROJECT_ID; token = env.GOOGLE_ACCESS_TOKEN;
  }
  const DOCS = origin + '/v1/projects/' + project + '/databases/(default)/documents', DBPATH = 'projects/' + project + '/databases/(default)/documents';
  const call = async (method, url, body) => {
    const r = await fetchImpl(url, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch (_) { /* not json */ }
    return { s: r.status, b };
  };
  const snap = (r) => ({ exists: r.s === 200, data: () => (r.s === 200 ? decDoc(r.b) : undefined), updateTime: r.s === 200 ? timeOf(r.b.updateTime) : undefined, createTime: r.s === 200 ? r.b.createTime : undefined });
  // T1489: the roster action needs one equality filter on a top-level collection; nothing else is offered.
  const where = (collection) => (field, op, value) => ({ get: async () => {
    if (op !== '==' || collection.includes('/')) throw new Error('REST_DB_QUERY_UNSUPPORTED');
    const r = await call('POST', DOCS + ':runQuery', { structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: esc(field) }, op: 'EQUAL', value: enc(value) } } } });
    if (r.s !== 200 || !Array.isArray(r.b)) throw new Error('REST_DB_QUERY_FAILED ' + r.s);
    return { docs: r.b.filter((x) => x.document).map((x) => ({ id: x.document.name.split('/').pop(), data: () => decDoc(x.document) })) };
  } });
  const ref = (p) => ({ path: p, collection: (n) => ref(p + '/' + n), doc: (id) => ref(p + '/' + id), get: async () => snap(await call('GET', DOCS + '/' + p)), where: where(p) });
  return {
    collection: (n) => ref(n),
    runTransaction: async (fn) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const begin = await call('POST', DOCS + ':beginTransaction', { options: { readWrite: {} } });
        if (begin.s !== 200 || !begin.b || !begin.b.transaction) throw new Error('REST_DB_BEGIN_FAILED ' + begin.s);
        const txId = begin.b.transaction, writes = [];
        const tx = {
          // batchGet is the documented way to read inside a transaction (a GET with ?transaction= stalls on the emulator for missing documents).
          get: async (r) => {
            const x = await call('POST', DOCS + ':batchGet', { documents: [DBPATH + '/' + r.path], transaction: txId });
            const row = x.s === 200 && Array.isArray(x.b) ? x.b[0] : null;
            if (!row) throw new Error('REST_DB_READ_FAILED ' + x.s);
            return row.found ? { exists: true, data: () => decDoc(row.found), updateTime: timeOf(row.found.updateTime), createTime: row.found.createTime } : { exists: false, data: () => undefined };
          },
          set: (r, data, opts) => {
            const name = DBPATH + '/' + r.path, fields = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, enc(v)]));
            writes.push(opts && opts.merge ? { update: { name, fields }, updateMask: { fieldPaths: leafPaths(data) } } : { update: { name, fields } });
          },
        };
        let out;
        try { out = await fn(tx); } catch (e) { await call('POST', DOCS + ':rollback', { transaction: txId }); throw e; }
        if (!writes.length) { await call('POST', DOCS + ':rollback', { transaction: txId }); return out; }
        const c = await call('POST', DOCS + ':commit', { writes, transaction: txId });
        if (c.s === 200) return out;
        if (c.s !== 409 && c.s !== 400) throw new Error('REST_DB_COMMIT_FAILED ' + c.s);
      }
      throw new Error('REST_DB_RETRIES_EXHAUSTED');
    },
  };
}
module.exports = { create, timeOf, enc, dec, decDoc, leafPaths };
