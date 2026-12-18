'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('../scripts/engine-continuity/reconstruct.cjs');
const { sample } = require('./t986-t1005/fixture.cjs');

test('node and browser module contexts evaluate the same frozen inputs and do not alter them', () => {
  const vmBrowser = vm.createContext({});
  for (const file of ['assets/progression-variant-identity.js', 'assets/progression-structural-policy.js', 'assets/progression-magnitude-policy.js',
    'assets/progression-auto-apply-shadow.js', 'scripts/engine-continuity/reconstruct.cjs']) {
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), vmBrowser, { filename: file });
  }
  const before = sample();
  const one = JSON.stringify(engine.reconstruct(before));
  const browser = vmBrowser.VDSEN_EXPERIMENTAL_RECOVERY;
  assert.equal(JSON.stringify(browser.reconstruct(before)), one);
  assert.deepEqual(before, sample());
  const result = JSON.parse(one);
  assert.equal(result.status, 'OBSERVED');
  assert.equal(result.numericAuthority, false);
  assert.equal(result.decisions[0].rule, 'DP');
  assert.equal(result.decisions[0].status, 'PROPOSAL');
  assert.deepEqual(result.decisions[0].next, { week: 2, dayIndex: 0 });
});

for (const [description, mutate, state, reason] of [
  ['lack of trusted closure', x => { delete x.closure; }, 'INCOMPLETE_OR_UNSYNCED', 'NO_TRUSTED_CLOSURE'],
  ['original exists even when empty', x => { x.existing = { recommendations: [] }; }, 'ORIGINAL_PRESENT', 'PRESERVE_ORIGINAL'],
  ['malformed original', x => { x.existing = { spam: true }; }, 'REVIEW', 'ORIGINAL_AMBIGUOUS'],
  ['post missing', x => { delete x.entries.postsession_1_2; }, 'REVIEW', 'SESSION_CLOSURE_UNPROVEN'],
  ['only historical automatic completion', x => { x.entries.done_1_2.autoClosed = true; }, 'REVIEW', 'SESSION_CLOSURE_UNPROVEN'],
  ['unknown pain input', x => { delete x.entries.postsession_1_2.articularPain; }, 'REVIEW', 'RECOVERY_SIGNAL_MISSING'],
  ['reported pain', x => { x.entries.postsession_1_2.articularPain.present = true; }, 'REVIEW', 'PAIN_REQUIRES_REVIEW'],
  ['unsupported version', x => { x.closure.version = 'next-unknown'; }, 'REVIEW', 'VERSION_UNSUPPORTED'],
  ['closure clock is later', x => { x.closure.closedAt++; }, 'REVIEW', 'PLAN_OR_TIME_UNPROVEN'],
]) test(description, () => {
  const cfg = sample(); mutate(cfg);
  const result = engine.reconstruct(cfg);
  assert.equal(result.status, state); assert.equal(result.reason, reason);
  assert.equal(result.numericAuthority, false);
});

test('a 128-case deterministic property matrix excludes later slots and absent RIR, even with a useful prior', () => {
  for (let i = 0; i < 128; i++) {
    const cfg = sample(), before = engine.reconstruct(cfg);
    const log = cfg.entries.log_1_2_0_s2;
    cfg.entries.log_2_0_0_s0 = { ...log, reps: 20 + i };
    cfg.entries.ci_sem_1 = { ts: cfg.now + 1, who5: 10 };
    assert.deepEqual(engine.reconstruct(cfg), before);
    log.rir_real = [null, '', false, undefined][i % 4];
    const result = engine.reconstruct(cfg);
    assert.equal(result.decisions[0].status, 'REVIEW');
    assert.deepEqual(result.decisions[0].reasons, ['WORKING_EVIDENCE_INCOMPLETE']);
  }
});

test('mixed units, substitutions, and missing current real sets preserve review', () => {
  for (const [delta, code] of [
    [{ unit: 'LB' }, 'UNIT_MISMATCH'],
    [{ executionExerciseId: 'synthetic-variant' }, 'WORKING_EVIDENCE_INCOMPLETE'],
    [{ done: false }, 'WORKING_EVIDENCE_INCOMPLETE'],
    [{ ts: sample().closure.closedAt - 10 }, 'WORKING_EVIDENCE_INCOMPLETE'],
  ]) {
    const cfg = sample(); Object.assign(cfg.entries.log_1_2_0_s2, delta);
    assert.deepEqual(engine.reconstruct(cfg).decisions[0].reasons, [code]);
  }
});

test('ungranted PID is not inferred from exercise position and last week has no next target', () => {
  const cfg = sample();
  cfg.pids = ['synthetic-stranger'];
  assert.equal(engine.reconstruct(cfg).decisions[0].status, 'REVIEW');
  cfg.pids = [cfg.pid]; cfg.plan.weeks = 1;
  assert.equal(engine.reconstruct(cfg).decisions[0].status, 'NO_NEXT_EXPOSURE');
});

test('structural fatigue wins over apparently favorable reps in the recovered observation', () => {
  const cfg = sample();
  Object.assign(cfg.entries.postsession_1_2, { sleepHours: 5, rpeAverage: 10 });
  const result = engine.reconstruct(cfg);
  assert.equal(result.decisions[0].rule, 'S-DELOAD');
  assert.equal(result.numericAuthority, false);
});
