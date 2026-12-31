'use strict';
// T1494 — one exercise catalog for every athlete: no gym on it, and linking a plan name to a catalog entry moves photo and video only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const core = require(path.join(root, 'assets/progression-engine-core.js'));
const EDITOR = require('../assets/exercise-visual-metadata-editor.js');
const ADAPTER = require('../assets/coach-image-upload/firebase-adapter.js');

test('neither app offers or writes a gym on the exercise catalog', () => {
  const coach = read('vdsen-coach.html');
  for (const gone of ['vm-gym', 'planPhotoGymInput', 'planPhotoLibGym', '_coachGymMatches', 'Todas las sedes', 'Filtrar biblioteca por sede']) {
    assert.ok(!coach.includes(gone), gone);
  }
  assert.ok(!read('vdsen-cliente.html').includes('_catalogEntryMatchesGym'));
  assert.equal('gym' in EDITOR.buildPatch({ gym: 'Cualquiera' }), false);
  assert.ok(!ADAPTER.ALLOWED_VISUAL_FIELDS.includes('gym'));
  assert.ok(!read('assets/coach-image-upload/mount.js').includes('vm-gym'));
});

test('the progression engine never reads mediaNames', () => {
  assert.ok(!read('assets/progression-engine-core.js').includes('mediaNames'));
});

test('linking names to a catalog entry changes no recommendation', () => {
  const names = ['Ejercicio nombrado solo en el plan', 'Otro ejercicio del plan'];
  const plan = { weeks: 6, days: [{ dayIndex: 0, label: 'D1', exercises: names.map((exerciseName, i) => ({ exerciseName, prescriptionExerciseId: 'pid-' + i,
    sets: [0, 1, 2].map((setIndex) => ({ setIndex, repsTarget: 10, rirTarget: 2, restSeconds: 90 })) })) }] };
  const logs = {};
  plan.days[0].exercises.forEach((e, ei) => e.sets.forEach((s, si) => {
    logs['log_1_0_' + ei + '_s' + si] = { carga: '60', reps: '12', rir_real: '4', ics: '9', pump: '1', unit: 'KG', done: true, ts: 1 };
  }));
  logs.done_1_0 = { ts: 2 };
  logs.postsession_1_0 = { eimd: 1, articularPain: { present: false, pattern: '' }, sleepHours: 8, rpeAverage: 7, ts: 3 };
  // An entry with very different fatigue/curve/fiber data: if its link leaked into the engine, the load step would move.
  const entry = { name: 'Press guiado', fatigueCost: 1, resistanceCurve: 'elongated', muscleType: 'typeI', motorPattern: 'Empuje' };
  const run = (coachExercises) => core.evaluateSession({ planData: plan, planId: 'p', uid: 'u', week: 1, dayIndex: 0, logs, coachExercises, now: '2026-10-01T12:00:00.000Z' });
  const before = run([{ id: 'x', data: entry }]);
  const after = run([{ id: 'x', data: Object.assign({ mediaNames: names }, entry) }]);
  assert.equal(before.status, 'EVALUATED');
  assert.deepEqual(after.progrec, before.progrec);
});
