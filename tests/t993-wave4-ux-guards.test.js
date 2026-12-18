'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ergonomics = require('../assets/ux/vdsen-training-ergonomics.js');
const coachUx = require('../assets/ux/vdsen-coach-ux.js');
const renewalUx = require('../assets/ux/vdsen-renewal-ux.js');

const UX_FILES = [
  'assets/ux/vdsen-tokens.css',
  'assets/ux/vdsen-components.css',
  'assets/ux/vdsen-training-ergonomics.js',
  'assets/ux/vdsen-rest-timer.js',
  'assets/ux/vdsen-coach-ux.js',
  'assets/ux/vdsen-renewal-ux.js',
];

test('Wave 4 pure helpers compute history collapse, session completion, coach counts, lightbox stepping and renewal readiness', () => {
  const col = ergonomics.computeHistoryCollapseState(5, true, false);
  assert.equal(col.collapsible, true);
  assert.equal(col.collapsed, true);
  assert.equal(col.visibleCount, 2);
  assert.match(col.label, /5/);
  assert.equal(ergonomics.computeHistoryCollapseState(5, true, true).collapsed, false);

  assert.equal(ergonomics.isSessionComplete({ totalExercises: 3, completedExercises: 3 }), true);
  assert.equal(ergonomics.isSessionComplete({ totalExercises: 3, completedExercises: 2 }), false);
  assert.equal(ergonomics.isSessionComplete({ totalExercises: 0, completedExercises: 0 }), false);

  assert.equal(coachUx.formatCoachFilterCount(12, 54), 'Mostrando 12 de 54 clientes');
  assert.equal(coachUx.shouldShowCoachEmptySearch(0, 54, 'xyz'), true);
  assert.equal(coachUx.shouldShowCoachEmptySearch(3, 54, 'xyz'), false);
  assert.equal(coachUx.stepLightboxIndex(0, 3, -1), 2);
  assert.equal(coachUx.stepLightboxIndex(2, 3, 1), 0);

  const rd = renewalUx.summarizeRequiredReadiness([{ ready: true }, { ready: false }, { ready: true }]);
  assert.equal(rd.ready, 2);
  assert.equal(rd.pending, 1);
  assert.equal(rd.total, 3);
  assert.equal(rd.percent, 67);

  const fSmall = renewalUx.summarizeSelectedFileMeta({ name: 'foto.jpg', size: 250 * 1024 });
  assert.equal(fSmall.oversizeWarning, false);
  const fBig = renewalUx.summarizeSelectedFileMeta({ name: 'nombre_archivo_demasiado_largo_para_card.jpg', size: 9 * 1024 * 1024 });
  assert.equal(fBig.oversizeWarning, true);
  assert.ok(fBig.displayName.length <= 32);
});

test('Wave 4 UX assets stay within 140 KB total budget and contain zero Firestore/IndexedDB/network calls', () => {
  let totalBytes = 0;
  for (const rel of UX_FILES) {
    const full = path.join(ROOT, rel);
    totalBytes += fs.statSync(full).size;
    if (rel.endsWith('.js')) {
      const src = fs.readFileSync(full, 'utf8');
      assert.doesNotMatch(src, /\b(setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction|indexedDB\.open|XMLHttpRequest)\b/, `${rel} must not write Firestore/IndexedDB or use XHR`);
      assert.doesNotMatch(src, /\bfetch\s*\(/, `${rel} must not invoke fetch()`);
    }
  }
  assert.ok(totalBytes <= 140 * 1024, `assets/ux total ${totalBytes} exceeds 140 KB (${140 * 1024})`);
});

test('Waves 1-4 invariants hold across Cliente, Coach, Renewals, SW, CSS and Design System demo', () => {
  const cliente = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
  const coach = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
  const renewals = fs.readFileSync(path.join(ROOT, 'assets/coach-renewals.js'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const tokens = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-tokens.css'), 'utf8');
  const components = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-components.css'), 'utf8');
  const demo = fs.readFileSync(path.join(ROOT, 'docs/antigravity-t969-t985/design-system-demo.html'), 'utf8');
  const e2e = fs.readFileSync(path.join(ROOT, 'tests/antigravity-ux/e2e-matrix.mjs'), 'utf8');

  assert.match(cliente, /document\.documentElement/);
  assert.match(cliente, /_historyBehind/);
  assert.match(cliente, /_rootLagged/);
  assert.match(cliente, /async function _ensureClientJsPDF\s*\(timeoutMs\)/);

  assert.match(coach, /COACH_BUILD\s*=\s*['"]17dic-a['"]/);
  assert.ok(coach.indexOf('assets/ux/vdsen-coach-ux.js') < coach.indexOf('assets/coach-client-list.js'));
  assert.match(coach, /_setServerReads/);
  assert.match(coach, /¿Falta un cliente\?/);

  assert.match(renewals, /deps\.confirm/);
  assert.match(renewals, /consentAt/);
  assert.match(renewals, /exercise-media/);
  assert.match(e2e, /NOT_SUPPORTED_BY_SECURITY_CONTRACT/);

  assert.match(sw, /legacy-v13/);
  const precacheBlock = sw.slice(sw.indexOf('const PRECACHE'), sw.indexOf('];', sw.indexOf('const PRECACHE')));
  assert.doesNotMatch(precacheBlock, /cdnjs/);

  assert.match(tokens, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(tokens, /:focus-visible/);
  assert.match(components, /color:\s*#0A0A0A\s*!important/);
  assert.match(components, /@media\s+print\s*\{/);
  assert.match(components, /font-variant-numeric:\s*tabular-nums/);
  assert.match(demo, /El esfuerzo no es negociable/i);
});
