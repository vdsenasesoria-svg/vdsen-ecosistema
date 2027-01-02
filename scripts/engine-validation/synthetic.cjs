'use strict';

const T0 = Date.parse('2026-09-27T12:00:00Z');

function fixture(days = [0, 2], weeks = 6) {
  const pid = 'synthetic-pid', clientId = 'synthetic-client', planId = 'synthetic-plan';
  const sets = [0, 1, 2].map(setIndex => ({ setIndex, repsTarget: 10, rirTarget: 1, restSeconds: 90 }));
  const prescription = { prescriptionExerciseId: pid, muscleGroup: 'back', sets, repsRange: { min: 8, max: 12 } };
  const plan = { clientId, updatedAt: '2026-09-20T00:00:00.000Z', weeks,
    days: days.map(dayIndex => ({ dayIndex, exercises: [prescription] })) };
  return { pid, clientId, planId, plan, prescription };
}

function exposure({ week = 1, dayIndex = 0, pid = 'synthetic-pid', load = 100, reps = 12, rir = 1, unit = 'KG', sets = {}, setCount = 3 } = {}) {
  return {
    week, dayIndex, exerciseIndex: 0, prescriptionExerciseId: pid,
    sets: Array.from({ length: setCount }, (_, setIndex) => ({
      setIndex, load, unit, rirReal: rir, rirPrescribed: 1, done: true, ics: 7,
      reps: Array.isArray(reps) ? reps[setIndex] : reps, ts: T0 + (week - 1) * 604800000 + dayIndex * 86400000 + setIndex,
      ...sets[setIndex],
    })),
  };
}

function appendExposure(entries, options) {
  const item = exposure(options);
  for (const set of item.sets) {
    entries[`log_${item.week}_${item.dayIndex}_0_s${set.setIndex}`] = {
      ...set, carga: set.load, rir_real: set.rirReal, rir: set.rirPrescribed, prescriptionExerciseId: item.prescriptionExerciseId,
    };
  }
  return item;
}

module.exports = { fixture, exposure, appendExposure };
