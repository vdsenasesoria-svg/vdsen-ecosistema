'use strict';
// T1497 — the superset panel shows the prescribed reps and RIR of the current round and the Coach's text about the pair. Display only: nothing is logged from it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CLIENT = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
function fnSource(decl) {
  const start = CLIENT.indexOf(decl);
  assert.ok(start >= 0, 'not found: ' + decl);
  let depth = 0;
  for (let i = CLIENT.indexOf('{', start); i < CLIENT.length; i++) {
    if (CLIENT[i] === '{') depth++;
    else if (CLIENT[i] === '}' && --depth === 0) return CLIENT.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + decl);
}
function sandbox(over) {
  const ctx = Object.assign({ window: {}, LOGS: {}, CURRENT_WEEK: 1, getTotalWeeks: () => 6, getExUnit: () => 'KG', isY3TExercise: () => false,
    getEffectiveSets: ej => ej.sets, _resolveOverlayForExercise: () => null, _seriesAuthority: () => null, _fmtLoadForUi: String,
    _escHTml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;') }, over || {});
  vm.createContext(ctx);
  vm.runInContext(['function _ssCoachNoteHtml(', 'function _ssRoundTarget(', 'function _ssRoundTargetHtml(', 'function _effectiveSetTargetHtml('].map(fnSource).join('\n'), ctx);
  return ctx;
}
const ex = over => Object.assign({ nombre: 'Ejercicio A', prescriptionExerciseId: 'synthetic-pid', planRepsRange: { min: 12, max: 15 },
  sets: [{ repsTarget: 12, rirTarget: 1, load: 0 }, { repsTarget: 12, rirTarget: 0, load: 0 }] }, over || {});

test('T1497-1 each round shows the range and its own RIR, RIR 0 included', () => {
  const c = sandbox();
  assert.match(c._ssRoundTargetHtml(c._ssRoundTarget(ex(), 0, 0, 0)), /12–15<\/b> reps.*RIR 1</);
  assert.match(c._ssRoundTargetHtml(c._ssRoundTarget(ex(), 0, 0, 1)), /12–15<\/b> reps.*RIR 0</);
});
test('T1497-2 no range: the prescribed reps; no set for the round: nothing', () => {
  const c = sandbox();
  assert.match(c._ssRoundTargetHtml(c._ssRoundTarget(ex({ planRepsRange: undefined }), 0, 0, 0)), /<b>12<\/b> reps/);
  assert.equal(c._ssRoundTarget(ex(), 0, 0, 2), null);
  assert.equal(c._ssRoundTargetHtml(null), '');
});
test('T1497-3 an applied adjustment wins over the plan; its load shows only when it was applied', () => {
  const ov = { dimension: 'REPS', sets: [{ effective: { repsTarget: 14, rirTarget: 1, load: 40 } }] };
  let c = sandbox({ _resolveOverlayForExercise: () => ov });
  let h = c._ssRoundTargetHtml(c._ssRoundTarget(ex(), 0, 0, 0));
  assert.match(h, /AUTOAJUSTE VDSEN/); assert.match(h, /<b>14<\/b> reps/); assert.doesNotMatch(h, /CARGA/);
  c = sandbox({ _resolveOverlayForExercise: () => Object.assign({}, ov, { dimension: 'LOAD', sets: [{ effective: { repsTarget: 12, rirTarget: 1, load: 40 } }] }), _seriesAuthority: () => ({ hasAppliedLoad: true }) });
  h = c._ssRoundTargetHtml(c._ssRoundTarget(ex(), 0, 0, 0));
  assert.match(h, /CARGA 40 KG/); assert.match(h, /12–15/);
});
test('T1497-4 an unauthorized substitution never takes the adjustment', () => {
  let asked = 0;
  const c = sandbox({ LOGS: { exsub_1_0_0: { nombre: 'Otro' } }, _resolveOverlayForExercise: () => { asked++; return null; },
    window: { VDSEN_VARIANT_IDENTITY: { deriveExecutionId: () => 'x', parseExecutionId: () => ({ isAuthorized: false }) } } });
  assert.equal(c._ssRoundTarget(ex(), 0, 0, 0).source, 'COACH');
  assert.equal(asked, 0);
});
test('T1497-5 the pair text is the Coach\'s, once, escaped; absent stays absent', () => {
  const c = sandbox(), n = 'Biserie no competitiva <b>';
  const h = c._ssCoachNoteHtml([ex({ techniqueNote: n }), ex({ techniqueNote: n })], [0, 1]);
  assert.equal(h.split('no competitiva').length - 1, 1);
  assert.match(h, /&lt;b>/);
  assert.equal(c._ssCoachNoteHtml([ex(), ex()], [0, 1]), '');
});
test('T1497-6 the panel uses the target for the current round and for the suggested RIR', () => {
  const p = fnSource('function _buildExpressSupersetPanel(');
  assert.match(p, /_ssRoundTarget\(ejM, di, curIdx, state\.round\)/);
  assert.match(p, /_ssStepRIR = _ssStepT \? parseInt\(_ssStepT\.rir\)/);   // T1499: every step suggests the RIR of the target it shows
  assert.match(p, /id="xrir_val_'\+_ssk\+'" value=""/);
});
