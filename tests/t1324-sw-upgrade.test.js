'use strict';
// T1324 (Release A0 candidate): upgrade from the PREVIOUS service worker. Runs the REAL sw.js in a vm with a fake Cache API that already holds what the old worker stored on a device
// (including private API responses and tokenized photos). After install+activate nothing from the old caches survives; the worker never touches the app's own storage (pending series, drafts).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

function boot(initial) {
  const store = new Map(Object.entries(initial)), listeners = {}; let claimed = false, skipped = false;
  const caches = {
    open: async (name) => { if (!store.has(name)) store.set(name, new Map()); const m = store.get(name); return { put: async (r, res) => { m.set(r.url || r, res); }, addAll: async (urls) => { urls.forEach((u) => m.set(u, 'precached')); },
      keys: async () => [...m.keys()].map((u) => ({ url: u, headers: { has: (h) => /authorization/i.test(h) && /#auth$/.test(u) } })), delete: async (r) => m.delete(r.url || r) }; },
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

test('T1386.1 the build id did not change between releases: an older worker\'s cache of the SAME name keeps its private entries unless activate purges them', async () => {
  // Real devices: previous worker, same build id => same cache name. Private entries must go, static assets and CDN assets must stay.
  const same = new Map([
    ['https://app.example/api/progress?uid=someone', 'private-json'],
    ['https://app.example/api/autonomous-progression-trigger', 'private-json-2'],
    ['https://firebasestorage.googleapis.com/v0/b/b/o/photos%2Fclient?alt=media&token=secret', 'tokenized-photo'],
    ['https://other.example/img.jpg', 'foreign'],
    ['https://app.example/data.json#auth', 'authorized-request'],
    ['https://app.example/photo.jpg?token=abc', 'tokenized-same-origin'],
    ['https://app.example/vdsen-cliente.html', 'shell'],
    ['https://app.example/assets/ux/vdsen-workout-flow.js', 'asset'],
    ['https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js', 'cdn'],
  ]);
  const w = boot({ 'vdsen-A0': same, 'vdsen-older-build': new Map([['https://app.example/api/x', 'private']]) });
  await w.lifecycle('install'); await w.lifecycle('activate');
  assert.deepEqual([...w.store.keys()], ['vdsen-A0']);
  const left = [...w.store.get('vdsen-A0').keys()];
  for (const gone of ['/api/progress', '/api/autonomous', 'firebasestorage', 'other.example', '#auth', 'photo.jpg?token']) assert.ok(!left.some((u) => u.includes(gone)), 'must be purged: ' + gone);
  for (const kept of ['https://app.example/vdsen-cliente.html', 'https://app.example/assets/ux/vdsen-workout-flow.js', 'https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js']) assert.ok(left.includes(kept), 'must stay (offline works): ' + kept);
});

test('T1386.2 the purge only deletes cache entries; it never touches app storage', () => {
  assert.doesNotMatch(SRC, /indexedDB|localStorage|sessionStorage|openDatabase/);
  assert.match(SRC, /function purgePrivateEntries\(\)/);
});
