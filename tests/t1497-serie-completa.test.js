'use strict';
// T1497 (Coach): a set is registered only with load, reps, RIR and ICS, and a set without ICS never moves the progression up.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(root, 'vdsen-cliente.html'), 'utf8').replace(/\r\n/g, '\n');
const policy = require(path.join(root, 'assets/progression-magnitude-policy.js'));
const { fixture, exposure } = require(path.join(root, 'scripts/engine-validation/synthetic.cjs'));

function fn(decl) {
  const a = SRC.indexOf(decl); assert.ok(a >= 0, decl);
  let depth = 0;
  for (let i = SRC.indexOf('{', a); i < SRC.length; i++) { depth += (SRC[i] === '{') - (SRC[i] === '}'); if (!depth) return SRC.slice(a, i + 1); }
  throw new Error('unbalanced ' + decl);
}
const rule = () => { const ctx = {}; vm.runInNewContext(['function _faltaEnSerie(', 'function _textoFalta('].map(fn).join('\n') + '\nthis.falta = _faltaEnSerie; this.texto = _textoFalta;', ctx); return ctx; };

test('the four fields are required and the message names what is missing', () => {
  const { falta, texto } = rule();
  const full = { carga: '80', reps: '8', rir: '2', ics: '9' };
  assert.equal(falta(full).length, 0);
  for (const field of ['carga', 'reps', 'rir', 'ics']) assert.equal(falta(Object.assign({}, full, { [field]: '' })).map((x) => x.campo).join(), field);
  assert.equal(falta(Object.assign({}, full, { rir: '0' })).length, 0, 'RIR 0 is a real answer');
  assert.equal(texto(falta({ carga: '80', reps: '8', rir: '', ics: '' })), 'Falta: RIR y calidad de la serie (ICS).');
  assert.equal(texto(falta({})), 'Falta: carga, repeticiones, RIR y calidad de la serie (ICS).');
  assert.equal(falta({ reps: '30', rir: '2', ics: '7', sinCarga: true }).length, 0, 'bodyweight and isometric load is optional');
});

test('every way of registering a set goes through the rule', () => {
  for (const decl of ['async function completeSet(', 'function _oneTapSave(key)', 'function markExpressDone(', 'function markExpressSSDone(', 'function _ssReadStep(',
    'function ssCompleteRound(', 'function ssCompleteLastRound(', 'function completeCalisteniaSet(']) assert.ok(fn(decl).includes('_faltaEnSerie('), decl);
  // T1499: the three superset steps read and check the step through one function.
  for (const decl of ['function ssMoveNextMember(', 'function ssCompleteRound(', 'function ssCompleteLastRound(']) assert.match(fn(decl), /var read = _ssReadStep\([^\n]*\n\s*if \(!read\) return;/, decl);
  assert.ok(!fn('function _icsLabelHtml(').includes('opcional'), 'ICS is no longer shown as optional');
});

test('copying the previous set never carries an empty ICS over a chosen one', () => {
  assert.ok(fn('function copiarSerie(').includes('if (icsEl && ics)'));
});

test('an exercise with a set without ICS never gets more load, sets or reps', () => {
  const src = fn('function calculateProgression(');
  assert.ok(src.includes('if (newLoad > load || newSets > numSets || newReps > repsTarget) {'));
  assert.ok(src.includes("newLoad = load; newSets = numSets; newReps = repsTarget; action = 'maintain'; reasons.length = 0;"));
  assert.ok(src.includes('s.express === true && _expressConIcs'), 'express echo sets count with their final set');
});

test('server policy: one working set without ICS leaves the exposure out, and an older one does not stand in', () => {
  const evaluate = (latest) => {
    const f = fixture();
    const exposures = [exposure({ week: 1, dayIndex: 0 }), exposure(Object.assign({ week: 1, dayIndex: 2 }, latest))];
    return policy.evaluate({ clientId: f.clientId, planId: f.planId, prescriptionExerciseId: f.pid, plan: f.plan, prescription: f.prescription, exposures, context: {} });
  };
  const complete = evaluate({});
  assert.ok(!complete.reasonCodes.includes('ICS_EVIDENCE_MISSING'));
  assert.equal(complete.comparableExposureCount, 2);
  const missing = evaluate({ sets: { 1: { ics: undefined } } });
  assert.ok(missing.reasonCodes.includes('ICS_EVIDENCE_MISSING'), missing.reasonCodes.join());
  assert.equal(missing.candidates.length, 0);
  assert.equal(missing.eligible, false);
});
