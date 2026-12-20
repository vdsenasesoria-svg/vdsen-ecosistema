'use strict';
// T1249: minimal Firestore REST access to the STAGING project with a short-lived identity (never a stored key).
// The token comes from `gcloud auth print-access-token` (the owner's own signed-in session) or from VDSEN_STAGING_ADMIN_TOKEN; it lives in memory only.
// Every call is pinned to the staging project; a different project id is refused before any request is made.
const { execFileSync } = require('node:child_process');
const STAGING = 'vdsen-ecosistema-staging';
const BASE = 'https://firestore.googleapis.com/v1/projects/' + STAGING + '/databases/(default)/documents';

const enc = (v) => v === null || v === undefined ? { nullValue: null }
  : typeof v === 'boolean' ? { booleanValue: v }
  : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
  : typeof v === 'string' ? { stringValue: v }
  : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } }
  : { mapValue: { fields: Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, enc(x)])) } };
const dec = (v) => !v ? undefined
  : 'nullValue' in v ? null : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue)
  : 'doubleValue' in v ? v.doubleValue : 'stringValue' in v ? v.stringValue : 'timestampValue' in v ? v.timestampValue
  : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec)
  : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)])) : undefined;
const unfields = (d) => Object.fromEntries(Object.entries((d && d.fields) || {}).map(([k, v]) => [k, dec(v)]));
const toFields = (obj) => enc(obj).mapValue.fields;

function adminToken() {
  if (process.env.VDSEN_STAGING_ADMIN_TOKEN) return process.env.VDSEN_STAGING_ADMIN_TOKEN;
  return execFileSync(process.env.ComSpec || 'cmd.exe', ['/c', 'gcloud', 'auth', 'print-access-token'], { encoding: 'utf8' }).trim();
}

function createAdmin({ token = adminToken(), fetchImpl = fetch } = {}) {
  let cached = { token, at: Date.now() };
  const bearer = () => { if (Date.now() - cached.at > 40 * 60 * 1000) cached = { token: adminToken(), at: Date.now() }; return cached.token; };
  async function call(method, path, body, query = '') {
    const r = await fetchImpl(BASE + '/' + path + query, { method, headers: { authorization: 'Bearer ' + bearer(), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* leave null */ }
    return { status: r.status, body: json };
  }
  return {
    project: STAGING,
    async get(path) { const r = await call('GET', path); return r.status === 200 ? { exists: true, data: unfields(r.body), updateTime: r.body.updateTime, createTime: r.body.createTime } : { exists: false, status: r.status }; },
    async set(path, data) { const r = await call('PATCH', path, { fields: toFields(data) }); if (r.status !== 200) throw new Error('ADMIN_SET_FAILED ' + r.status + ' ' + path); return r.body.updateTime; },
    async delete(path) { const r = await call('DELETE', path); return r.status === 200 || r.status === 404; },
    async list(path, pageSize = 100) { const r = await call('GET', path, undefined, '?pageSize=' + pageSize); return ((r.body && r.body.documents) || []).map((d) => ({ id: d.name.split('/').pop(), name: d.name.split('/documents/')[1], data: unfields(d), updateTime: d.updateTime })); },
  };
}

// "2026-12-20T04:04:46.123456Z" -> the { seconds, nanoseconds } shape the contract hashes (C.snapshotVersion).
function timestampOf(iso) { const ms = Date.parse(iso); const frac = /\.(\d+)Z$/.exec(iso); return { seconds: Math.floor(ms / 1000), nanoseconds: frac ? Number((frac[1] + '000000000').slice(0, 9)) : 0 }; }

module.exports = { createAdmin, adminToken, enc, dec, unfields, toFields, timestampOf, STAGING };
