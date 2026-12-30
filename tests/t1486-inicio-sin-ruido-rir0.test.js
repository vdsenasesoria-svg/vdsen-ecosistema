'use strict';
// T1486 (owner decision 2026-12-29): the athlete app shows no fixed or empty blocks, adherence counts only what was due,
// and a prescribed RIR 0 with reps left over is progressed by Rule A.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const CLIENT = read('vdsen-cliente.html');
const ERGO = read('assets/ux/vdsen-training-ergonomics.js');

function fn(name) {
  const i = CLIENT.indexOf('function ' + name + '(');
  assert.ok(i >= 0, 'missing ' + name);
  let depth = 0;
  for (let j = CLIENT.indexOf('{', i); j < CLIENT.length; j++) {
    if (CLIENT[j] === '{') depth++;
    else if (CLIENT[j] === '}' && --depth === 0) return CLIENT.slice(i, j + 1);
  }
  throw new Error('unbalanced ' + name);
}

test('the fixed "disabled" banner, the review counter, the streak and the version footer are gone', () => {
  for (const text of ['Los ajustes automáticos permanecen desactivados', 'por revisar\'', 'Motor científico', 'uxHomeClarityStrip', 'Comparativa aislada']) assert.ok(!ERGO.includes(text), text);
  for (const text of ['RACHA DE CUMPLIMIENTO', 'buildStreakWidget', 'PROGRESO DEL MESOCICLO', 'Modo oscuro permanente', 'SOLO USO DEL CLIENTE', 'Aún no hay check-ins previos']) assert.ok(!CLIENT.includes(text), text);
});

test('adherence counts closed weeks plus what is already done this week, never the whole programme', () => {
  const run = (states, week) => {
    const ctx = { CURRENT_WEEK: week, LOGS: {}, getSesiones: () => [0, 1, 2], getTotalWeeks: () => 29, _getSessionLifecycleState: (_l, w, d) => states[w + '_' + d] || 'NOT_STARTED' };
    vm.createContext(ctx);
    vm.runInContext(fn('_adherenceToDate'), ctx);
    return JSON.parse(JSON.stringify(ctx._adherenceToDate()));
  };
  const allW1 = { '1_0': 'COMPLETE', '1_1': 'PARTIAL', '1_2': 'COMPLETE' };
  assert.deepEqual(run(Object.assign({ '2_0': 'COMPLETE' }, allW1), 2), { done: 4, due: 4, pct: 100 });
  assert.deepEqual(run({ '1_0': 'COMPLETE', '1_1': 'SKIPPED' }, 2), { done: 1, due: 3, pct: 33 });
  assert.equal(run({}, 1), null, 'nothing due yet: no figure instead of 0 %');
});

test('recovery summary appears only when persisted evidence asks for a review', () => {
  const render = (trace) => {
    const ctx = { window: { VDSEN_SRA: { buildContext: () => trace, renderTrace: () => 'TECH' } }, PLAN: {}, USER: { uid: 'u' }, ACTIVE_PLAN_ID: 'p',
      _sraPersisted: { entries: {} }, getSesiones: () => [{ exercises: [{ prescriptionExerciseId: 'a' }] }] };
    vm.createContext(ctx);
    vm.runInContext(fn('_renderClientSra'), ctx);
    return ctx._renderClientSra();
  };
  assert.equal(render({ dataStatus: 'INSUFFICIENT_DATA', reviewRequired: true, reason: 'sin datos' }), '');
  assert.equal(render({ dataStatus: 'PERSISTED_COMPARABLE_EVIDENCE', reviewRequired: false, reason: 'sin patrón' }), '');
  const html = render({ dataStatus: 'PERSISTED_COMPARABLE_EVIDENCE', reviewRequired: true, reason: 'requiere revisión Coach' });
  assert.ok(html.includes('requiere revisión Coach') && !html.includes('TECH'));
});

test('a server record for a RIR 0 exercise with reps left over now carries an eligible Rule A candidate', () => {
  const magnitude = require('../assets/progression-magnitude-policy.js');
  const PID = 'pid-1', T0 = Date.parse('2026-12-01T00:00:00Z');
  const prescription = { prescriptionExerciseId: PID, repsRange: { min: 8, max: 12 }, sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 0, restSeconds: 90 }] };
  const plan = { updatedAt: '2026-11-01T00:00:00Z', days: [{ dayIndex: 0, exercises: [prescription] }] };
  const entries = { log_1_0_0_s0: { done: true, carga: '50', reps: '10', unit: 'KG', rir: '0', rir_real: '2', ics: 8, prescriptionExerciseId: PID, ts: T0 } };
  const exposures = magnitude.extractExposures(entries, PID, {});
  const result = magnitude.evaluate({ plan, prescription, prescriptionExerciseId: PID, exposures, context: {} });
  assert.equal(result.ruleId, 'A');
  assert.equal(result.dimension, 'REPS');
  assert.equal(result.candidates[0].previousValue, 10);
  assert.ok(result.candidates[0].rawCandidate > 10);
  assert.ok(!result.reasonCodes.includes('RULE_A_TARGET_RIR_UNDEFINED'));
});

test('the rest timer only runs the prescribed rest: no fixed presets and no +/- buttons (T1487)', () => {
  assert.ok(!/rt-presets|rt-adj|adjustRestTimer\((-15|15|30)\)|resetRestTimer\('\+p/.test(CLIENT));
  const TIMER = read('assets/ux/vdsen-rest-timer.js');
  assert.ok(!/data-ux-timer-adj|data-ux-timer-min|data-ux-timer-quick|[−+](15|30)s/.test(TIMER), 'the enhancer does not put them back');
  for (const kept of ['minimizeTimer()', '_continueNextWorkoutAction()', 'id="restRing"']) assert.ok(CLIENT.includes(kept), kept);
});
