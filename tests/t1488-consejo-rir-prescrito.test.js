'use strict';
// T1488: el consejo de progresión juzga el esfuerzo contra el RIR que el atleta tenía prescrito en la serie (el del Coach), no contra el del calendario de la semana.
// Se ejecuta el motor del Cliente (assets/progression-engine-core.js, generado de vdsen-cliente.html) con datos sintéticos.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const core = require(path.resolve(__dirname, '..', 'assets/progression-engine-core.js'));

const PID = 'pid-sintetico-1';
const CALENDAR = { 1: 2, 2: 2, 3: 2, 4: 2 };

function advice({ planRir, loggedRir = planRir, rirReal, reps = 8 }) {
  const sets = [0, 1, 2].map((i) => Object.assign({ setIndex: i, repsTarget: 8, restSeconds: 120 }, planRir === undefined ? {} : { rirTarget: planRir }));
  const planData = { weeks: 8, rirByWeek: CALENDAR, updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ dayIndex: 0, label: 'Empuje', exercises: [{ exerciseName: 'Press de prueba', prescriptionExerciseId: PID, technique: 'straight', sets }] }] };
  const logs = { done_1_0: true, postsession_1_0: { eimd: 1, articular: 'no', sleep: 7, rpe: 8 } };
  for (let s = 0; s < 3; s++) {
    logs['log_1_0_0_s' + s] = Object.assign({ carga: '20', reps: String(reps), unit: 'KG', done: true, rir_real: String(rirReal), ics: '7', pump: '1', prescriptionExerciseId: PID, ts: '2026-01-11' },
      loggedRir === undefined ? {} : { rir: loggedRir });
  }
  const r = core.evaluateSession({ week: 1, dayIndex: 0, logs, planData, planId: 'plan-sintetico', now: '2026-01-13T00:00:00.000Z' });
  assert.equal(r.status, 'EVALUATED', JSON.stringify(r));
  return r.progrec.recommendations[0];
}

test('RIR 0 prescrito y 2 reales con las reps cumplidas: es margen y sube carga (antes lo daba por "en objetivo")', () => {
  const rec = advice({ planRir: 0, rirReal: 2 });
  assert.equal(rec.action, 'increase_load');
  assert.match(rec.reason, /vs objetivo 0\)/);
  assert.equal(rec.prescribedRIR, 0);
  assert.equal(rec.rirTarget, 0, 'la siguiente sesión sigue con el RIR del Coach');
});

test('RIR 0 prescrito y 0 reales: es lo pedido, no un esfuerzo excesivo ni un fallo fuera de rango', () => {
  const rec = advice({ planRir: 0, rirReal: 0 });
  assert.doesNotMatch(rec.reason, /Esfuerzo por encima del objetivo|fuera del rango prescripto/);
  assert.notEqual(rec.action, 'freeze_load');
  assert.equal(rec.prescribedRIR, 0);
});

test('manda el RIR registrado con la serie aunque el plan se haya editado después', () => {
  const rec = advice({ planRir: 3, loggedRir: 1, rirReal: 3 });
  assert.equal(rec.prescribedRIR, 1);
  assert.equal(rec.action, 'increase_load');
  assert.equal(rec.rirTarget, 3, 'el objetivo siguiente es el que el plan prescribe ahora');
});

test('registros sin RIR prescrito: se usa el del plan', () => {
  const sinDato = advice({ planRir: 1, loggedRir: undefined, rirReal: 3 });
  assert.equal(sinDato.prescribedRIR, 1);
});

test('plan sin RIR: sigue mandando el calendario del bloque, como antes', () => {
  const rec = advice({ planRir: undefined, rirReal: 2 });
  assert.equal(rec.prescribedRIR, 2);
  assert.equal(rec.rirTarget, 2);
  assert.doesNotMatch(rec.reason, /quedaron reps en el tanque/);
});
