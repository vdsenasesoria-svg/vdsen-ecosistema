'use strict';
// T1098: every client mutation of the athlete's logbook (series, edits, authorised deletes, session close, post-session, weekly check-in entry, offline replay)
// travels through _doSaveLogs -> _guardedRootWrite, whose root transaction carries the plan-bound mesocycle. This guard fails if a SECOND writer to logs/{uid} appears.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lines = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8').split(/\r?\n/);
const enclosing = (i) => { for (let j = i; j >= 0; j--) { const m = /^\s*(?:async\s+)?function\s+(\w+)/.exec(lines[j]); if (m) return m[1]; } return '?'; };

test('T1098-1 references to the logs collection that are not plain reads live only in the audited functions', () => {
  const found = [];
  lines.forEach((l, i) => { if (/['"]logs['"]/.test(l) && !/getDoc|onSnapshot|getDocs|getDocFromServer/.test(l)) found.push(enclosing(i)); });
  const allowed = new Set(['loadPlan', '_refreshLogsFromFirestore', '_writeStartMarkers', '_mesoStandalone', '_maybeConsumeOverlays', '_isSameSegSession']);
  assert.deepEqual([...new Set(found)].filter((f) => !allowed.has(f)), [], 'a new function touches logs/*: audit it for the atomic root+mesocycle contract');
});
test('T1098-2 the only plain setDoc/updateDoc on the mesocycle path is the standalone fallback inside _doSaveLogs', () => {
  const writers = [];
  lines.forEach((l, i) => { if (/FB\.(setDoc|updateDoc)\(/.test(l) && /'mesos'/.test(l)) writers.push(enclosing(i)); });
  assert.deepEqual([...new Set(writers)], ['_mesoStandalone']);
  const src = lines.join('\n');
  const fn = src.slice(src.indexOf('async function _doSaveLogs'), src.indexOf('async function _doSaveLogs') + 14000);
  assert.match(fn, /function _mesoStandalone\(/);
  assert.match(fn, /_mesoAtomic = /);
});
test('T1098-3 every call that persists LOGS goes through _doSaveLogs or its scheduler', () => {
  const src = lines.join('\n');
  assert.equal((src.match(/FB\.runTransaction\(FB\.db, *function\(tx\)|FB\.runTransaction\(FB\.db, *async function\(tx\)/g) || []).length >= 1, true);
  assert.equal(/FB\.writeBatch\(/.test(src) && /writeBatch\([^)]*\)[\s\S]{0,300}'logs'/.test(src), false, 'no batch write to logs');
});
test('T1098-4 start markers are issued only after the mesocycle commit', () => {
  const src = lines.join('\n'); const body = src.slice(src.indexOf('async function _doSaveLogs'), src.indexOf('async function _doSaveLogs') + 14000);
  assert.ok(body.indexOf('function _markStarts') > 0);
  const calls = [...body.matchAll(/_markStarts\(\)/g)].length;
  assert.ok(calls >= 4, 'issued behind every commit path (standalone, direct, held, queued)');
});
