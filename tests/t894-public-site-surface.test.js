'use strict';
// The static deploy uploads the whole repository, so repository-internal files (roster, docs, scripts,
// tests) were downloadable from the public site. vercel.json redirects them to a 404 page. Redirects run
// before the filesystem, so this also proves no served product file is caught by them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const patterns = (config.redirects || []).map(r => new RegExp('^' + r.source + '$'));
const blocked = url => patterns.some(p => p.test(url));
const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
const served = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, '.release/deployed-product.json'), 'utf8')).files);

test('internal repository folders and root documents are not downloadable', () => {
  const internal = tracked.filter(f => /^(\.release|\.claude|\.github|docs|tests|scripts|services)\//.test(f) || /^[^/]+\.(md|txt)$/.test(f));
  assert.ok(internal.length > 100, 'expected the internal file set');
  assert.deepEqual(internal.filter(f => !blocked('/' + f)), []);
});

test('every released product file and intentionally public folder stays reachable', () => {
  const product = served.concat(tracked.filter(f => /^(assets|fonts|references|peds|config)\//.test(f)));
  assert.deepEqual(product.filter(f => blocked('/' + f)), []);
  assert.deepEqual(['/coach', '/cliente', '/ficha', '/api/autonomous-progression-trigger', '/sw.js', '/404'].filter(blocked), []);
});

test('the pages do not load anything from a blocked path', () => {
  const pages = tracked.filter(f => /^[^/]+\.(html)$|^sw\.js$|^manifest\.json$|^assets\/.*\.js$/.test(f));
  const loads = [];
  for (const file of pages) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const m of text.matchAll(/(?:fetch\(|import\(|src=|href=)\s*["'`]\/?((?:\.release|\.github|docs|tests|scripts|services)\/[^"'`\s)]*)/g)) loads.push(file + ' -> ' + m[1]);
  }
  assert.deepEqual(loads, []);
});
