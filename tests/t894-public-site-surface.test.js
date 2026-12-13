'use strict';
// The static deploy uploads the whole repository. The public surface is therefore an explicit allowlist:
// vercel.json redirects every other path to a 404 page. Redirects run before the filesystem, so a file that
// is not named here cannot be downloaded, whatever folder it lands in or how its path is encoded.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const patterns = (config.redirects || []).map(r => new RegExp('^' + r.source + '$', 'i'));
const blocked = url => patterns.some(p => p.test(url));
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const served = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, '.release/deployed-product.json'), 'utf8')).files);

const PUBLIC_DIRS = /^(assets|fonts|references|peds)\//;
const PUBLIC_FILES = new Set([...served.filter(f => f !== 'vercel.json'), 'ficha-publica.html']);

test('every tracked file is blocked unless it is part of the declared public surface', () => {
  const open = tracked.filter(f => !blocked('/' + f) && !PUBLIC_DIRS.test(f) && !PUBLIC_FILES.has(f) && !f.startsWith('api/'));
  assert.deepEqual(open, []);
});

test('the released product and the app routes stay reachable', () => {
  const product = [...PUBLIC_FILES, ...tracked.filter(f => PUBLIC_DIRS.test(f))];
  assert.deepEqual(product.filter(f => blocked('/' + f)), []);
  const routes = ['/coach', '/cliente', '/ficha', '/api/autonomous-progression-trigger', '/sw.js', '/404', '/.well-known/x', '/peds'];
  assert.deepEqual(routes.filter(blocked), []);
});

test('internal folders, new files and encoded spellings are blocked', () => {
  const probes = ['/.release/commercial-roster-t876.json', '/%2Erelease/commercial-roster-t876.json', '/.release%2Fcommercial-roster-t876.json',
    '/docs/x.md', '/docs%2Fx.md', '/DOCS/x.md', '/%41GENTS.md', '/AGENTS%2Emd', '//AGENTS.md', '/tests/x.js', '/scripts/x.cjs', '/services/x',
    '/.github/workflows/x.yml', '/config/firebase-staging.config.json', '/package.json', '/firestore.t603.rules', '/storage.rules',
    '/nueva-carpeta/dato.json', '/coachx', '/sw.js.bak'];
  assert.deepEqual(probes.filter(p => !blocked(p)), []);
});

test('everything the pages load is reachable', () => {
  const pages = tracked.filter(f => /^[^/]+\.html$|^sw\.js$|^manifest\.json$|^assets\/.*\.js$/.test(f));
  const loads = [];
  for (const file of pages) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const m of text.matchAll(/(?:fetch\(|import\(|importScripts\(|src=|href=)\s*["'`](\/(?!\/)[^"'`?#\s)$]*)/g)) if (blocked(m[1])) loads.push(file + ' -> ' + m[1]);
    for (const m of text.matchAll(/["'`](\/(?:assets|fonts|references|peds|config|docs|scripts|tests)\/[^"'`?#\s)$]*)["'`]/g)) if (blocked(m[1])) loads.push(file + ' -> ' + m[1]);
  }
  assert.deepEqual(loads, []);
});
