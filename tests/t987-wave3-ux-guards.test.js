'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const ergonomics = require('../assets/ux/vdsen-training-ergonomics.js');
const coachUx = require('../assets/ux/vdsen-coach-ux.js');
const renewalUx = require('../assets/ux/vdsen-renewal-ux.js');

test('Frente 1/2/3 Wave 3 pure helpers compute session progress, skeletons, Escape, back-to-top and inline validation', () => {
  const prog = ergonomics.computeSessionProgressFromItems([
    { ei: '0', name: 'Press banca', doneSets: 3, totalSets: 3, allDone: true, active: false },
    { ei: '1', name: 'Remo con barra', doneSets: 1, totalSets: 3, allDone: false, active: true },
  ]);
  assert.equal(prog.totalExercises, 2);
  assert.equal(prog.completedExercises, 1);
  assert.equal(prog.completedSets, 4);
  assert.equal(prog.totalSets, 6);
  assert.equal(prog.percent, 67);
  assert.equal(prog.activeIndex, 1);
  assert.equal(prog.activeName, 'Remo con barra');

  const skCard = ergonomics.buildSkeletonMarkup('card', 2);
  assert.match(skCard, /ux-skeleton-card/);
  assert.match(skCard, /aria-hidden="true"/);
  const skRow = coachUx.buildSkeletonMarkup('row', 3);
  assert.match(skRow, /ux-skeleton-row/);

  assert.equal(ergonomics.prefersReducedMotion({ matchMedia: () => ({ matches: true }) }), true);
  assert.equal(ergonomics.prefersReducedMotion({ matchMedia: () => ({ matches: false }) }), false);

  assert.equal(coachUx.shouldClearSearchOnEscape('Escape', 'inicioQuickSearch', 'abc'), true);
  assert.equal(coachUx.shouldClearSearchOnEscape('Escape', 'clientSearchInput', 'xyz'), true);
  assert.equal(coachUx.shouldClearSearchOnEscape('Escape', 'clientSearchInput', ''), false);
  assert.equal(coachUx.shouldClearSearchOnEscape('Enter', 'clientSearchInput', 'xyz'), false);
  assert.equal(coachUx.shouldShowBackToTop(601, 600), true);
  assert.equal(coachUx.shouldShowBackToTop(400, 600), false);

  assert.equal(renewalUx.validateRenewalFieldInline('', true).valid, false);
  assert.equal(renewalUx.validateRenewalFieldInline('listo', true).valid, true);
  assert.equal(renewalUx.validateRenewalFieldInline('', false).valid, true);
});

test('Wave 3 UX modules contain zero Firestore/IndexedDB/sync writes', () => {
  const uxFiles = [
    'assets/ux/vdsen-training-ergonomics.js',
    'assets/ux/vdsen-rest-timer.js',
    'assets/ux/vdsen-coach-ux.js',
    'assets/ux/vdsen-renewal-ux.js',
  ];
  for (const rel of uxFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /\b(setDoc|addDoc|updateDoc|deleteDoc|writeBatch|runTransaction|indexedDB\.open)\b/, `${rel} must not write Firestore or IndexedDB`);
  }
});

test('Wave 1, 2 & 3 invariants hold across Cliente, Coach, Renewals, SW and CSS tokens', () => {
  const cliente = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
  const coach = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
  const renewals = fs.readFileSync(path.join(ROOT, 'assets/coach-renewals.js'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const tokens = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-tokens.css'), 'utf8');
  const components = fs.readFileSync(path.join(ROOT, 'assets/ux/vdsen-components.css'), 'utf8');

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
  assert.match(renewals, /kind:\s*['"]renewal['"]/);
  const e2e = fs.readFileSync(path.join(ROOT, 'tests/antigravity-ux/e2e-matrix.mjs'), 'utf8');
  assert.match(e2e, /NOT_SUPPORTED_BY_SECURITY_CONTRACT/);

  assert.match(sw, /legacy-v13/);
  const precacheBlock = sw.slice(sw.indexOf('const PRECACHE'), sw.indexOf('];', sw.indexOf('const PRECACHE')));
  assert.doesNotMatch(precacheBlock, /cdnjs/);

  assert.match(tokens, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(tokens, /:focus-visible/);
  assert.match(components, /color:\s*#0A0A0A\s*!important/);
  assert.match(components, /content-visibility:\s*auto/);
});
