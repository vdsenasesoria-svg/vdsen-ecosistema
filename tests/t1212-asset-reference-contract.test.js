'use strict';
// T1212 — a browser reference to a file that the publication package does not carry is a SILENT failure
// (404 on a <script>/<link>, or a service-worker install that rejects as a whole because cache.addAll is atomic).
// This contract makes that impossible to merge: every local asset an app page references must exist, be part of the
// explicit served surface, and every precached path must exist and be served.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { SERVED, CANDIDATE_ONLY, DEPLOYED } = require(path.join(root, 'scripts/release/deployed-product.cjs'));
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const PAGES = ['vdsen-cliente.html', 'vdsen-coach.html', 'renovacion.html'];
function localRefs(html) {
  const out = new Set();
  const re = /<(?:script|link)\b[^>]*?(?:src|href)=["']([^"'#?]+)(?:\?[^"']*)?["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const ref = m[1];
    if (/^(?:[a-z]+:)?\/\//i.test(ref) || ref.startsWith('data:') || ref.startsWith('mailto:')) continue;
    out.add(ref.replace(/^\.?\//, ''));
  }
  return [...out];
}

test('T1212.1 every local script/stylesheet an app page references exists and is in the served surface', () => {
  const served = new Set(SERVED);
  for (const page of PAGES) {
    for (const ref of localRefs(read(page))) {
      if (!/\.(?:js|css)$/.test(ref)) continue;
      assert.ok(fs.existsSync(path.join(root, ref)), page + ' references a missing file: ' + ref);
      assert.ok(served.has(ref), page + ' references a file the package does not serve: ' + ref);
    }
  }
});

test('T1212.2 the service worker precache is atomic: every entry exists and is served', () => {
  const sw = read('sw.js');
  const block = /const PRECACHE = \[([\s\S]*?)\];/.exec(sw);
  assert.ok(block, 'PRECACHE not found');
  const entries = [...block[1].matchAll(/'([^']+)'/g)].map(m => m[1]);
  const served = new Set(SERVED);
  const routes = { '/cliente': 'vdsen-cliente.html', '/coach': 'vdsen-coach.html' };
  for (const e of entries) {
    const file = routes[e] || e.replace(/^\//, '');
    assert.ok(fs.existsSync(path.join(root, file)), 'precached but missing: ' + e);
    assert.ok(served.has(file), 'precached but not served by the package: ' + e);
  }
  assert.equal(new Set(entries).size, entries.length, 'duplicate precache entry');
});

test('T1212.3 the Client page works offline: every local asset of the Client shell is precached', () => {
  const sw = read('sw.js');
  const pre = new Set([...(/const PRECACHE = \[([\s\S]*?)\];/.exec(sw)[1]).matchAll(/'([^']+)'/g)].map(m => m[1].replace(/^\//, '')));
  const missing = localRefs(read('vdsen-cliente.html'))
    .filter(r => /^assets\/(?:ux\/)?[^/]+\.(?:js|css)$/.test(r) && !pre.has(r));
  // Coach-only and renewal-only assets are never referenced by the Client shell; anything the Client shell
  // loads from assets/ must be available offline too.
  assert.deepEqual(missing, [], 'Client shell assets not precached: ' + missing.join(', '));
});

test('T1212.4 the new UX layer is candidate-only (served by the candidate, not claimed as deployed)', () => {
  const ux = ['vdsen-product-ux.css', 'vdsen-workout-flow.js', 'vdsen-nutrition-checkin.js',
    'vdsen-coach-priorities.js', 'vdsen-photo-comparator.js', 'vdsen-coach-expediente-ux.js'].map(f => 'assets/ux/' + f);
  for (const f of ux) {
    assert.ok(SERVED.includes(f), f + ' must be served');
    assert.ok(CANDIDATE_ONLY.includes(f), f + ' must be candidate-only until an authorized release deploys it');
    assert.ok(!DEPLOYED.includes(f), f + ' must not appear in the deployed surface');
  }
});

test('T1212.5 load order: stylesheet after components and before the coach tailwind layer; coach modules before the client list', () => {
  const coach = read('vdsen-coach.html');
  const i = n => coach.indexOf(n);
  assert.ok(i('vdsen-components.css') < i('vdsen-product-ux.css') && i('vdsen-product-ux.css') < i('vdsen-coach-tailwind.css'));
  assert.ok(i('vdsen-coach-ux.js') < i('vdsen-coach-priorities.js') && i('vdsen-coach-expediente-ux.js') < i('coach-client-list.js'));
  const cli = read('vdsen-cliente.html');
  assert.ok(cli.indexOf('vdsen-training-ergonomics.js') < cli.indexOf('vdsen-workout-flow.js'));
  // Each module installs one namespaced global once and never replaces an existing one.
  for (const f of ['workout-flow', 'nutrition-checkin', 'coach-priorities', 'photo-comparator', 'coach-expediente-ux']) {
    const src = read('assets/ux/vdsen-' + f + '.js');
    assert.equal((src.match(/root\.VDSEN_[A-Z_]+ = api/g) || []).length, 1, f + ' must define exactly one global');
  }
});

test('T1212.6 the new modules never persist, fetch or touch another account\'s data by themselves', () => {
  for (const f of ['workout-flow', 'nutrition-checkin', 'coach-priorities', 'photo-comparator', 'coach-expediente-ux']) {
    const src = read('assets/ux/vdsen-' + f + '.js').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\b(?:localStorage|sessionStorage|indexedDB|caches)\b/.test(src), f + ' must not persist by itself');
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon|firebase/i.test(src), f + ' must not use the network by itself');
  }
});
