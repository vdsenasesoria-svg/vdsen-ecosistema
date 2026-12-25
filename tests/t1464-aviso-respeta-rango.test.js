'use strict';
// T1464: el aviso de progresión usa el techo del rango que declara el plan ({min,max}), no el objetivo por serie.
// Se ejecuta el motor del Cliente (el texto generado en assets/progression-engine-core.js) con datos sintéticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const core = require(path.join(root, 'assets/progression-engine-core.js'));
const shadow = require(path.join(root, 'assets/progression-auto-apply-shadow.js'));

const PID = 'pid-sintetico-1';
function plan(extra) {
  return { weeks: 8, updatedAt: '2026-01-01T00:00:00.000Z', days: [{ dayIndex: 0, label: 'Empuje', exercises: [Object.assign({
    exerciseName: 'Press de prueba', prescriptionExerciseId: PID, technique: 'straight',
    sets: [0, 1, 2, 3].map((i) => ({ setIndex: i, repsTarget: 8, rirTarget: 2, restSeconds: 120 })) }, extra || {})] }] };
}
const RANGE = { repsRange: { min: 8, max: 10 } };
function logs(reps, rir) {
  const out = { done_2_0: true, postsession_2_0: { eimd: 1, articular: 'no', sleep: 7, rpe: 8 } };
  for (const [week, load] of [[1, 20], [2, 22]]) {
    for (let s = 0; s < 4; s++) out['log_' + week + '_0_0_s' + s] = { carga: String(load), reps: String(week === 2 ? reps : 8), unit: 'KG', done: true,
      rir: 2, rir_real: String(week === 2 ? rir : 2), ics: '7', prescriptionExerciseId: PID, pump: '1', ts: '2026-01-1' + week };
  }
  return out;
}
function advice(planData, reps, rir) {
  const r = core.evaluateSession({ week: 2, dayIndex: 0, logs: logs(reps, rir), planData, planId: 'plan-sintetico', now: '2026-01-13T00:00:00.000Z' });
  assert.equal(r.status, 'EVALUATED', JSON.stringify(r));
  return r.progrec.recommendations[0];
}

test('rango 8-10 con 8 reps y RIR en objetivo: no pide subir carga, pide 9 reps', () => {
  const rec = advice(plan(RANGE), 8, 2);
  assert.equal(rec.action, 'maintain');
  assert.equal(rec.newLoad, 22);
  assert.equal(rec.newReps, 9);
  assert.match(rec.reason, /apuntá a 10 reps \(techo del rango\)/);
  assert.doesNotMatch(rec.reason, /subimos carga/);
});

test('rango 8-10 con 10 reps y RIR en objetivo: sube carga (doble progresión)', () => {
  const rec = advice(plan(RANGE), 10, 2);
  assert.equal(rec.action, 'increase_load');
  assert.ok(rec.newLoad > 22);
  assert.match(rec.reason, /Techo de reps del rango alcanzado/);
});

test('rango 8-10 con 8 reps pero RIR 1 por encima: sigue subiendo carga, como la regla A del motor', () => {
  const rec = advice(plan(RANGE), 8, 3);
  assert.equal(rec.action, 'increase_load');
  assert.ok(rec.newLoad > 22);
});

test('rango 8-10 con RIR claramente alto: sin cambios respecto a antes', () => {
  const rec = advice(plan(RANGE), 8, 4);
  assert.equal(rec.action, 'increase_load');
});

test('sin rango en el plan (reps fijas) o rango contradictorio: comportamiento anterior', () => {
  for (const extra of [{}, { repsRange: { min: 5, max: 6 } }, { repsRange: { min: 8, max: 8 } }, { repsRange: '8-10' }]) {
    const rec = advice(plan(extra), 8, 2);
    assert.equal(rec.action, 'increase_load', JSON.stringify(extra));
  }
});

test('el aviso nuevo sigue llegando al motor como registro pendiente (no se pierde la evaluación)', () => {
  const planData = plan(RANGE);
  const rec = advice(planData, 8, 2);
  const record = shadow.buildRecord({ clientId: 'c', planId: 'plan-sintetico', activePlanId: 'plan-sintetico', plan: planData, entries: logs(8, 2),
    interventions: [], week: 2, dayIndex: 0, calculatedAt: '2026-01-13T00:00:00.000Z', recommendation: rec, sourceMatches: true, sourcePidCount: 1 }, '2026-01-13T00:00:01.000Z');
  assert.equal(record.state, 'PENDING');
  assert.equal(record.magnitude.ruleId, 'MAINTAIN');
});
