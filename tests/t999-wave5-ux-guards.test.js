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

test('Wave 5 overlap, observer coalescing and keyboard/modal guards hold', () => {
  const components = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-components.css'), 'utf8');
  const ergonomics = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-training-ergonomics.js'), 'utf8');
  const coachUx = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-coach-ux.js'), 'utf8');

  assert.match(components, /scroll-margin-top:\s*168px/);
  assert.match(components, /scroll-margin-bottom:\s*112px/);
  assert.match(components, /scroll-padding-bottom:\s*108px/);

  assert.match(ergonomics, /dataset\.uxSig/);
  assert.match(ergonomics, /enhanceAccessibleModals/);
  assert.match(coachUx, /dataset\.uxCountObs/);
  assert.match(coachUx, /ArrowLeft/);
  assert.match(coachUx, /ArrowRight/);
});

test('Wave 5 UX assets keep <= 140 KB budget and zero Firestore/IndexedDB/network calls', () => {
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
  assert.ok(totalBytes <= 140 * 1024, `assets/ux total ${totalBytes} exceeds 140 KB`);
});
