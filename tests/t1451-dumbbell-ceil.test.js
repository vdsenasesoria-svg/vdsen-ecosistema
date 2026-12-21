'use strict';
// T1451 (owner decision 2026-12-21): individual-lane dumbbells round UP to the next available load; everything else keeps the resolver's default (NEAREST).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const permit = require('../api/_individualPermit.js');
const resolver = require('../assets/progression-equipment-resolver.js');

const loads = Array.from({ length: 20 }, (_, i) => 2 * (i + 1));
const DUMBBELLS = { kind: 'AVAILABLE_LOADS', unit: 'KG', loads, source: 'COACH_CONFIGURED' };
const STEP = { kind: 'STEP', unit: 'KG', step: 4.5, source: 'COACH_CONFIGURED' };
const resolve = (current, desired, loadIncrement, mode, direction = 'UP') => resolver.resolveLoad({ currentLoad: current, desiredLoad: desired, direction, unit: 'KG', equipment: { equipmentId: 'x', loadIncrement }, roundingMode: mode });
const modeFor = (individual, loadIncrement, direction) => permit.loadRoundingModeFor({ individual, loadIncrement, direction });

test('C1 the mode is CEIL only for the individual lane, upward, on a list of available loads', () => {
  assert.equal(modeFor(true, DUMBBELLS, 'UP'), 'CEIL');
  assert.equal(modeFor(false, DUMBBELLS, 'UP'), undefined, 'cohort lanes and every other caller keep NEAREST');
  assert.equal(modeFor(undefined, DUMBBELLS, 'UP'), undefined);
  assert.equal(modeFor(true, DUMBBELLS, 'DOWN'), undefined, 'downward moves are unchanged');
  assert.equal(modeFor(true, STEP, 'UP'), undefined, 'selectorized stacks and other kinds are unchanged');
  assert.equal(modeFor(true, null, 'UP'), undefined);
  assert.equal(modeFor(true, undefined, undefined), undefined);
});

test('C2 before: 20 kg with a 2.5 % (20.5) or 5 % (21) candidate stays at 20 under the default; with CEIL it moves to 22', () => {
  for (const raw of [20.5, 21]) {
    const before = resolve(20, raw, DUMBBELLS, undefined);
    assert.equal(before.resolutionState, 'DIRECTION_NOT_REALIZABLE'); assert.equal(before.realizableLoad, 20);
    const after = resolve(20, raw, DUMBBELLS, 'CEIL');
    assert.equal(after.resolutionState, 'RESOLVED'); assert.equal(after.realizableLoad, 22); assert.equal(after.delta, 2);
  }
});

test('C3 exact steps stay exact, the next step above is chosen in between, and the list maximum is the per-hand ceiling', () => {
  assert.equal(resolve(30, 32, DUMBBELLS, 'CEIL').realizableLoad, 32);
  assert.equal(resolve(32, 32.8, DUMBBELLS, 'CEIL').realizableLoad, 34);
  assert.equal(resolve(38, 38.95, DUMBBELLS, 'CEIL').realizableLoad, 40);
  assert.equal(resolve(40, 41, DUMBBELLS, 'CEIL').resolutionState, 'OUT_OF_RANGE', 'nothing above 40 kg per hand');
  assert.equal(resolve(39, 40.5, DUMBBELLS, 'CEIL').resolutionState, 'OUT_OF_RANGE');
});

test('C4 the cap is the permit\'s, not the rounding\'s: a step above +10 % or +4 kg is a step the permit denies', () => {
  const up = resolve(12, 12.6, DUMBBELLS, 'CEIL');
  assert.equal(up.realizableLoad, 14);   // +16.7 %: verifyPermit answers LOAD_PCT_LIMIT for maxLoadPct 10 (emulator test T1451.8)
  assert.ok((up.realizableLoad - 12) / 12 * 100 > 10);
  const ok = resolve(20, 21, DUMBBELLS, 'CEIL');
  assert.ok(Math.abs(ok.realizableLoad - 20) / 20 * 100 <= 10 + 1e-9 && ok.realizableLoad - 20 <= 4);
});

test('C5 the call site passes the mode only through the helper, and only the load resolution of the progression consumer uses it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'api', '_autonomousProgression.js'), 'utf8');
  assert.match(src, /roundingMode: individualPermit\.loadRoundingModeFor\(\{ individual: requireIndividualPermit, loadIncrement: ref\.loadIncrement, direction: precord\.magnitude\.direction \}\)/);
  assert.equal((src.match(/roundingMode/g) || []).length, 1, 'no other rounding override in the progression module');
  assert.doesNotMatch(src, /roundingMode: *'CEIL'/);
});
