'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const UX_FILES = [
  'assets/ux/vdsen-tokens.css',
  'assets/ux/vdsen-components.css',
  'assets/ux/vdsen-training-ergonomics.js',
  'assets/ux/vdsen-rest-timer.js',
  'assets/ux/vdsen-coach-ux.js',
  'assets/ux/vdsen-renewal-ux.js',
];

test('Wave 6 UX bundle stays cleanly under 115 KB and contains zero Firestore/IndexedDB/network calls', () => {
  let totalBytes = 0;
  for (const rel of UX_FILES) {
    const full = path.join(ROOT, rel);
    totalBytes += fs.statSync(full).size;
    if (rel.endsWith('.js')) {
      const src = fs.readFileSync(full, 'utf8');
      assert.doesNotMatch(src, /\b(setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction|indexedDB\.open|XMLHttpRequest)\b/);
      assert.doesNotMatch(src, /\bfetch\s*\(/);
    }
  }
  assert.ok(totalBytes < 115 * 1024, `assets/ux total ${totalBytes} must be < 115 KB (${115 * 1024})`);
});

test('Waves 1-6 invariants and zero-PII overnight report hold', () => {
  const reportPath = path.join(ROOT, 'docs/antigravity-t969-t985/ANTIGRAVITY-OVERNIGHT-REPORT.md');
  assert.equal(fs.existsSync(reportPath), true, 'ANTIGRAVITY-OVERNIGHT-REPORT.md must exist');
  const report = fs.readFileSync(reportPath, 'utf8');
  assert.doesNotMatch(report, /bonaf|C:\\Users|\/Users\/|@gmail\.com|@hotmail\.com|@yahoo\.com|\+52\s?\d{8,}/i);
  assert.match(report, /#411/);
  assert.match(report, /#412/);
  assert.match(report, /116,?550|113\.82/);

  const cliente = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
  const coach = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  assert.match(cliente, /document\.documentElement/);
  assert.match(coach, /COACH_BUILD\s*=\s*['"]17dic-a['"]/);
  assert.match(sw, /legacy-v13/);
});
