'use strict';
// T1469: the athlete app has no cardio log and no ab wheel. The exercise keeps its position in the plan; it is only hidden, never counted and never filled in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8').replace(/\r\n/g, '\n');
const fn = (name) => { const a = html.indexOf('\nfunction ' + name + '('); assert.ok(a >= 0, name); return html.slice(a + 1, html.indexOf('\n}\n', a) + 2); };
const sandbox = (on) => {
  const ctx = { window: { VDSEN_HIDE_CARDIO_AND_AB_WHEEL: on }, PLAN: { totalWeeks: 6 }, _getExType: (e) => e.exerciseType || 'fuerza' };
  vm.createContext(ctx);
  vm.runInContext(fn('_removedFromAthleteApp') + '\n' + fn('isTechniqueActive') + '\n' + fn('_dayTotals'), ctx);
  return ctx;
};
const day = { exercises: [{ nombre: 'Press militar', numSeries: 3 }, { nombre: 'Rueda abdominal', numSeries: 3 }, { nombre: 'Caminata', exerciseType: 'cardio' }, { exerciseName: 'Ab wheel rollout', numSeries: 3 }] };

test('T1469 cardio and the ab wheel are neither shown nor counted; everything else is untouched', () => {
  const on = sandbox(true);
  assert.deepEqual(day.exercises.map((e) => on.isTechniqueActive(e, 2)), [true, false, false, false]);
  assert.deepEqual(JSON.parse(JSON.stringify(on._dayTotals(day, 2))), { sets: 3, cardio: 0 });
});

test('T1469 the switch belongs to the athlete app: without it (server engine) nothing changes', () => {
  const off = sandbox(false);
  assert.deepEqual(day.exercises.map((e) => off.isTechniqueActive(e, 2)), [true, true, true, true]);
  assert.match(html, /window\.VDSEN_HIDE_CARDIO_AND_AB_WHEEL = true;/);
});

test('T1469 auto-finalize never fills in a hidden exercise', () => {
  assert.match(html, /_removedFromAthleteApp\(ej\)\) return;   \/\/ T1469: nothing is filled in/);
});

test('T1470 an entry that combines the ab wheel with other work stays; only the wheel part is not read', () => {
  const ctx = { window: { VDSEN_HIDE_CARDIO_AND_AB_WHEEL: true }, _getExType: (e) => e.exerciseType || 'fuerza' };
  vm.createContext(ctx);
  vm.runInContext(fn('_removedFromAthleteApp') + '\n' + fn('_athleteName'), ctx);
  const cases = [
    ['Plancha con lastre 45 s + rueda abdominal', false, 'Plancha con lastre 45 s'],
    ['Rueda abdominal + elevaciones de piernas colgado', false, 'Elevaciones de piernas colgado'],
    ['Rueda abdominal', true, 'Rueda abdominal'],
    ['Rueda abdominal (de rodillas + banda)', true, 'Rueda abdominal (de rodillas + banda)'],
    ['Press militar + encogimientos', false, 'Press militar + encogimientos']
  ];
  for (const [nombre, hidden, read] of cases) {
    assert.equal(ctx._removedFromAthleteApp({ nombre }), hidden, nombre);
    assert.equal(ctx._athleteName(nombre), read, nombre);
  }
  ctx.window.VDSEN_HIDE_CARDIO_AND_AB_WHEEL = false;
  assert.equal(ctx._athleteName(cases[0][0]), cases[0][0]);
});
