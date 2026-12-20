'use strict';
// T1324 (Release A0 candidate): upgrade from the PREVIOUS service worker. Runs the REAL sw.js in a vm with a fake Cache API that already holds what the old worker stored on a device
// (including private API responses and tokenized photos). After install+activate nothing from the old caches survives; the worker never touches the app's own storage (pending series, drafts).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

function boot(initial) {
  const store = new Map(Object.entries(initial)), listeners = {}; let claimed = false, skipped = false;
  const caches = {
    open: async (name) => { if (!store.has(name)) store.set(name, new Map()); const m = store.get(name); return { put: async (r, res) => { m.set(r.url || r, res); }, addAll: async (urls) => { urls.forEach((u) => m.set(u, 'precached')); } }; },
    keys: async () => [...store.keys()], delete: async (k) => store.delete(k), match: async () => undefined
  };
  const ctx = { self: { location: { href: 'https://app.example/sw.js?build=A0', hostname: 'app.example', origin: 'https://app.example' }, addEventListener: (t, f) => { listeners[t] = f; }, skipWaiting() { skipped = true; }, clients: { claim() { claimed = true; return Promise.resolve(); } } },
    caches, URL, Response: class {}, fetch: async () => ({ ok: true, clone() { return this; } }) };
  vm.runInNewContext(SRC, ctx);
  const lifecycle = async (ev) => { let p; listeners[ev]({ waitUntil: (x) => { p = x; } }); await p; };
  return { store, lifecycle, flags: () => ({ claimed, skipped }) };
}

test('T1324.1 upgrading from the previous worker deletes EVERY old cache (private API responses and tokenized photos included) and keeps only the new build', async () => {
  const old = new Map([['https://app.example/api/progress?uid=someone', 'private-json'], ['https://storage.example/photo?token=abc', 'tokenized-photo'], ['https://app.example/vdsen-cliente.html', 'old shell']]);
  const w = boot({ 'vdsen-legacy-v13': old, 'vdsen-build-previous': new Map([['https://app.example/api/x', 'private']]) });
  await w.lifecycle('install'); await w.lifecycle('activate');
  assert.deepEqual([...w.store.keys()], ['vdsen-A0'], 'only the current build cache remains');
  const keep = [...w.store.get('vdsen-A0').values()];
  assert.ok(!keep.includes('private-json') && !keep.includes('tokenized-photo'));
  assert.ok(w.flags().claimed && w.flags().skipped, 'the new worker takes control at once (no stale controller)');
});

test('T1324.2 the worker never reads or writes the app\'s own storage: pending series and drafts live outside it', () => {
  assert.doesNotMatch(SRC, /indexedDB|localStorage|sessionStorage|openDatabase/, 'sw.js must not touch app storage');
  const deletes = SRC.match(/caches\.delete\(/g) || [];
  assert.equal(deletes.length, 1, 'the only deletion is the cache sweep in activate');
});

test('T1324.3 the pre-cache list contains no per-user or API path', () => {
  const list = /const PRECACHE = \[([\s\S]*?)\];/.exec(SRC)[1];
  assert.doesNotMatch(list, /\/api\/|token=|uid=|photo|logs|clients/i);
});

test('T1324.4 every pre-cached path exists in this build (one missing file makes cache.addAll reject and the NEW worker never installs, leaving the old one in control)', () => {
  const list = [...(/const PRECACHE = \[([\s\S]*?)\];/.exec(SRC)[1]).matchAll(/'([^']+)'/g)].map((m) => m[1]);
  const routes = new Set(['/cliente']);   // rewrites in vercel.json, not files
  const missing = list.filter((p) => !routes.has(p) && !fs.existsSync(path.join(__dirname, '..', p.replace(/^\//, ''))));
  assert.deepEqual(missing, []);
});
