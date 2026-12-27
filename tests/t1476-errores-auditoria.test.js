'use strict';
// T1476: personal records show exercise names and bests, loads keep their unit, dates are local, a gym-less exercise stays gym-less. Synthetic data only.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const vm = require('node:vm');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8');
function fnSrc(name) {
  const i = SRC.indexOf('function ' + name + '('); assert.ok(i > -1, 'missing function ' + name);
  let d = 0, q = null, esc = false;
  for (let k = SRC.indexOf('{', i); k < SRC.length; k++) { const c = SRC[k];
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
    if (c === '/' && SRC[k + 1] === '/') { k = SRC.indexOf('\n', k); continue; }
    if (c === '/' && '(,=:[!&|?{};'.includes(SRC.slice(0, k).trimEnd().slice(-1))) { let cls = false; for (k++; k < SRC.length; k++) { const r = SRC[k]; if (r === '\\') k++; else if (r === '[') cls = true; else if (r === ']') cls = false; else if (r === '/' && !cls) break; } continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') d++; else if (c === '}' && --d === 0) return SRC.slice(i, k + 1); }
  throw new Error('unbalanced ' + name);
}
const load = (names, ctx) => { vm.createContext(ctx); vm.runInContext(names.map(fnSrc).join('\n'), ctx); return ctx; };
const COACH = fs.readFileSync('vdsen-coach.html', 'utf8');

test('T1476.1 records use the plan name and the personal best; internal ids are never shown', () => {
  const s = (load_, unit, at) => ({ load: String(load_), reps: '8', unit, updatedAt: at });
  const ctx = load(['_historySnapshot', '_historyPersonalBest', '_personalRecordRows'], {
    _convertCarga: (v, from) => String(from === 'LB' ? parseFloat(v) * 0.453592 : parseFloat(v)),
    PLAN: { entrenamiento: { sesiones: [{ exercises: [{ prescriptionExerciseId: 'p1', nombre: 'Press sintetico' }, { prescriptionExerciseId: 'p2', nombre: 'Press sintetico' }] }] } },
    EXERCISE_HISTORY: {
      '__pid__p1': { last: s(80, 'KG', 3), personalBest: s(100, 'KG', 1) },
      '__pid__p2': { last: s(150, 'LB', 2), personalBest: s(150, 'LB', 2) },   // 68 kg: not the best of this exercise
      '__pid__gone': s(50, 'KG', 9),
      'press-sintetico': s(120, 'KG', 1),                                      // legacy row for the same name
      'remo-cuádriceps': s(40, 'KG', 1),
    } });
  const rows = ctx._personalRecordRows();
  assert.deepEqual(Array.from(rows, r => r.name).sort(), ['Press sintetico', 'Remo Cuádriceps']);
  assert.equal(rows.find(r => r.name === 'Press sintetico').best.load, '100');
});

test('T1476.2 per-exercise evolution is labelled in the exercise unit, not always kg', () => {
  const set = (carga, unit) => ({ carga: String(carga), reps: '8', done: true, unit });
  const exercises = [{ nombre: 'Press sintetico' }];
  const ctx = load(['_removedFromAthleteApp', '_athleteName', '_getExType', '_escHTml', '_avgArr', '_e1rmApplies', '_bestE1rmKg', '_e1rmChartHtml', '_buildExerciseWeekMap', 'buildHistorialWidget'], {
    window: {}, CURRENT_WEEK: 2, PLAN: { entrenamiento: {} }, getTotalWeeks: () => 6, getExUnit: () => 'LB',
    LOGS: { log_1_0_0_s0: set(150, 'LB'), log_2_0_0_s0: set(160, 'LB') },
    getSesiones: () => [{ contenido: '1. Press sintetico | 3x8 | RIR 2', exercises }] });
  const html = ctx.buildHistorialWidget();
  assert.ok(html.includes('+10 lb') && !html.includes('+10 kg'));
});

test('T1476.3 record dates are the local day, never the UTC one', () => {
  assert.ok(!/fecha(Medicion)?\s*[:=][^\n]*toISOString\(\)\.(slice|split)/.test(SRC));
  assert.ok(SRC.includes("function _todayKey() { return new Date().toLocaleDateString('en-CA'); }"));
});

test('T1476.4 the visual editor offers "Todas las sedes" and does not assign a gym by itself', () => {
  assert.ok(COACH.includes('<option value="">Todas las sedes</option>'));
  assert.ok(COACH.includes("document.getElementById('vm-gym').value = exercise.gym || '';"));
});

test('T1476.5 the refused legacy mirror does not tell the athlete the Coach has not received the check-in', () => {
  assert.ok(SRC.includes("_coachHistoryPending = !(histErr && histErr.code === 'permission-denied');"));
  assert.ok(!/match \/expedientes/.test(fs.readFileSync('firestore.rules', 'utf8')), 'if the path is ever allowed, revisit this');
});
