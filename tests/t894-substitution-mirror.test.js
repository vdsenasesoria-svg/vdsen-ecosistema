'use strict';
// T894 línea C — sustituciones legítimas frente a registros ajenos al plan (espejo de bitácora: motor y Coach).
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../api/_numericPilotContract.js');
const VI = require('../assets/progression-variant-identity.js');
const { isValidLogMirrorPair } = require('../scripts/pilot/operational-source-migration.cjs');

const plan = { days: [{ dayIndex: 0, exercises: [
  { prescriptionExerciseId: 'pid-1', exerciseName: 'Press banca', alternatives: ['Press mancuernas'] },
  { prescriptionExerciseId: 'pid-2', exerciseName: 'Remo' },
  { prescriptionExerciseId: 'pid-cardio', exerciseType: 'cardio' }] }] };
const PIDS = ['pid-1', 'pid-2', 'pid-cardio'];
// exactamente lo que escribe App Cliente (vdsen-cliente.html): sustitución => sin prescriptionExerciseId
const substituted = (slot, name) => ({ done: true, carga: '40', reps: '10',
  executionExerciseId: VI.deriveExecutionId(slot, name, plan.days[0].exercises.find(x => x.prescriptionExerciseId === slot)?.alternatives, 'Press banca'),
  exerciseNameSnapshot: name, substitutedFrom: { prescriptionExerciseId: slot, exerciseName: 'Press banca' } });
const coachForeign = (() => {
  // extrae la función real del Coach para que ambos contratos no puedan divergir
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
  const a = src.indexOf('const _foreignExecutionKeys'), b = src.indexOf('if (!clientId || !planId', a);
  assert.ok(a > 0 && b > a);
  return new Function(src.slice(a, b) + 'return _foreignExecutionKeys;')();
})();
const both = entries => {
  const engine = C.foreignExecutionEntries(entries, PIDS), coach = coachForeign(entries, plan).sort();
  assert.deepEqual(coach, engine, 'Coach y motor deben coincidir');
  return engine;
};
const ok = (name, rec) => test('aceptada: ' + name, () => assert.deepEqual(both({ log_1_0_0_s0: rec }), []));
const bad = (name, rec) => test('rechazada: ' + name, () => assert.deepEqual(both({ log_1_0_0_s0: rec }), ['log_1_0_0_s0']));

ok('variante autorizada (:var:)', substituted('pid-1', 'Press mancuernas'));
ok('sustitución no autorizada del mismo ejercicio del plan (historial veraz)', substituted('pid-1', 'Flexiones'));
ok('sustitución sin nombre distinto (executionExerciseId = PID)', { done: true, executionExerciseId: 'pid-1', substitutedFrom: { prescriptionExerciseId: 'pid-1' } });
ok('serie normal', { done: true, prescriptionExerciseId: 'pid-2', executionExerciseId: 'pid-2' });
ok('cardio', { done: true, prescriptionExerciseId: 'pid-cardio' });
bad('PID ajeno', { done: true, prescriptionExerciseId: 'pid-x' });
bad('sustitución desde un PID ajeno', substituted('pid-x', 'Flexiones'));
bad('identidad manipulada: base de ejecución distinta de substitutedFrom', { done: true, executionExerciseId: 'pid-2:var:press-mancuernas', substitutedFrom: { prescriptionExerciseId: 'pid-1' } });
bad('identidad manipulada: base ajena con substitutedFrom del plan', { done: true, executionExerciseId: 'pid-x:var:otro', substitutedFrom: { prescriptionExerciseId: 'pid-1' } });
bad('identidad derivada sin ancla', { done: true, executionExerciseId: 'pid-1:var:press-mancuernas' });
bad('token mal formado', { done: true, executionExerciseId: 'pid-1:var:', substitutedFrom: { prescriptionExerciseId: 'pid-1' } });
bad('executionExerciseId de catálogo (no derivado, ajeno)', { done: true, prescriptionExerciseId: 'pid-1', executionExerciseId: 'catalog-ex-99' });
bad('ejecución en otro hueco del plan distinto del sustituido', { done: true, executionExerciseId: 'pid-2', substitutedFrom: { prescriptionExerciseId: 'pid-1' } });
bad('recomendación con PID ajeno', { recommendations: [{ prescriptionExerciseId: 'pid-x' }] });

test('mesociclo de otro plan sigue siendo inválido aunque las sustituciones sean legítimas', () => {
  const entries = { log_1_0_0_s0: substituted('pid-1', 'Press mancuernas') };
  const doc = planId => ({ planId, currentWeek: 1, entries: structuredClone(entries), exerciseHistory: {}, exerciseUnits: {} });
  assert.equal(isValidLogMirrorPair('plan-a', doc('plan-a'), doc('plan-a'), PIDS), true);
  assert.equal(isValidLogMirrorPair('plan-a', doc('plan-a'), doc('plan-old'), PIDS), false);
});

test('el historial no se toca: la validación es de solo lectura', () => {
  const entries = { a: substituted('pid-1', 'Flexiones') }, before = JSON.stringify(entries);
  both(entries); assert.equal(JSON.stringify(entries), before);
});

test('separación de autoridad: la pertenencia al plan no concede autoridad de progresión a una sustitución no autorizada', () => {
  const unauth = substituted('pid-1', 'Flexiones').executionExerciseId;
  assert.equal(VI.validateExecutionAuthorization(plan, 'pid-1', unauth).ok, false);
  assert.equal(VI.validateExecutionAuthorization(plan, 'pid-1', 'pid-1:var:flexiones').ok, false, ':var: falsificado no autoriza');
  assert.equal(VI.entryMatchesTarget(substituted('pid-1', 'Flexiones'), 'pid-1'), false, 'no cuenta como evidencia del ejercicio prescrito');
  assert.equal(VI.validateExecutionAuthorization(plan, 'pid-1', substituted('pid-1', 'Press mancuernas').executionExerciseId).ok, true);
});
