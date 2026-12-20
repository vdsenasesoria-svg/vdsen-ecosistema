'use strict';
// T1231 — runs the REAL sw.js in a vm with a fake Cache API and proves which responses may be stored on the device.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function boot() {
  const stored = new Map(), listeners = {};
  const cache = { put: async (r, res) => { stored.set(r.url, res); }, addAll: async () => {}, };
  const caches = { open: async () => cache, match: async r => stored.get(r.url), keys: async () => [], delete: async () => true };
  class Headers_ { constructor(o) { this.m = new Map(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v])); } has(k) { return this.m.has(k.toLowerCase()); } }
  const self_ = { location: { href: 'https://app.example/sw.js?build=t', hostname: 'app.example', origin: 'https://app.example' }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() {}, clients: { claim() {} } };
  const ctx = { self: self_, caches, URL, Response: class { constructor(b, i) { this.ok = !(i && i.status >= 400); } clone() { return this; } }, fetch: async () => ({ ok: true, clone() { return this; } }), Promise };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8'), ctx);
  async function request(url, { method = 'GET', headers = {} } = {}) {
    let responded = null;
    listeners.fetch({ request: { url, method, headers: new Headers_(headers) }, respondWith: p => { responded = p; } });
    if (responded) await responded;
    await new Promise(r => setImmediate(r));
    return { intercepted: responded !== null, stored: stored.has(url) };
  }
  return { request };
}

test('T1231 same-origin static assets and HTML are still cached (offline works)', async () => {
  const sw = boot();
  for (const u of ['https://app.example/vdsen-cliente.html', 'https://app.example/assets/ux/vdsen-workout-flow.js', 'https://app.example/sw.js']) {
    const r = await sw.request(u); assert.deepEqual([u, r.intercepted, r.stored], [u, true, true]);
  }
});
test('T1231 API responses, authorized requests and cross-origin photos are never stored', async () => {
  const sw = boot();
  const cases = [
    ['https://app.example/api/autonomous-progression-trigger', {}],
    ['https://app.example/api/anything?x=1', {}],
    ['https://app.example/data.json', { headers: { Authorization: 'Bearer x' } }],
    ['https://firebasestorage.googleapis.com/v0/b/b/o/photos%2Fclient?alt=media&token=secret', {}],
    ['https://other.example/img.jpg', {}],
  ];
  for (const [u, o] of cases) { const r = await sw.request(u, o); assert.equal(r.stored, false, 'must not be stored: ' + u); assert.equal(r.intercepted, false, 'must go straight to the network: ' + u); }
});
test('T1231 non-GET and Firestore/Auth traffic are not intercepted', async () => {
  const sw = boot();
  assert.equal((await sw.request('https://app.example/x', { method: 'POST' })).intercepted, false);
  assert.equal((await sw.request('https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen')).intercepted, false);
  assert.equal((await sw.request('https://identitytoolkit.googleapis.com/v1/accounts:lookup')).intercepted, false);
});
