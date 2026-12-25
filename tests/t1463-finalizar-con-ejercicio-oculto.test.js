// T1463: an exercise hidden this week (techniqueFromWeek) after the last visible one must not hide the session close button.
// Runs the real navigation blocks of vdsen-cliente.html with synthetic exercises.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('vdsen-cliente.html', 'utf8').replace(/\r\n/g, '\n');

function between(from, to) {
  const i = html.indexOf(from);
  assert.ok(i >= 0, 'marker: ' + from);
  const j = html.indexOf(to, i);
  assert.ok(j > i, 'marker: ' + to);
  return html.slice(i, j);
}
const activeFn = between('function isTechniqueActive(ej, week)', '// Devuelve etiqueta de reps');
const cardBlock = between('  var _ssPartnerPending = false;', '  // Banner sesión completa — INFORMATIVO');
const ssBlock = between('    var _ssGrpLow = grp.toLowerCase();', '  } else {\n    // ── UX paso a paso');

const strength = (extra) => Object.assign({ sets: [{}, {}] }, extra || {});
const hidden = () => strength({ technique: 'lengthened_partials', techniqueFromWeek: 8 });

function card(ejercicios, ei, { week = 2, logs = {} } = {}) {
  const ctx = { ejercicios, ei, ej: ejercicios[ei], di: 3, activeSi: -1, isPartner: false, LOGS: logs, CURRENT_WEEK: week, PLAN: { totalWeeks: 29 } };
  vm.createContext(ctx);
  vm.runInContext(activeFn + '\n' + cardBlock, ctx);
  return ctx.completedBlockHtml;
}
function superset(ejercicios, ssMembers, { week = 2, logs = {} } = {}) {
  const ctx = { ejercicios, ssMembers, grp: 'a', di: 3, html: '', LOGS: logs, CURRENT_WEEK: week, PLAN: { totalWeeks: 29 } };
  vm.createContext(ctx);
  vm.runInContext(activeFn + '\n' + ssBlock, ctx);
  return ctx.html;
}

test('T1463.1 last visible exercise offers the close button when only a hidden exercise follows', () => {
  const out = card([strength(), strength(), hidden()], 1);
  assert.match(out, /markSessionDone\(3\)/);
  assert.match(out, /FINALIZAR SESIÓN/);
  assert.doesNotMatch(out, /Siguiente ejercicio/);
});

test('T1463.2 once that exercise is active it is the next destination again', () => {
  const out = card([strength(), strength(), hidden()], 1, { week: 8 });
  assert.match(out, /setEjActivo\(2\)[^>]*>Siguiente ejercicio/);
  assert.doesNotMatch(out, /FINALIZAR/);
});

test('T1463.3 next and previous jump over a hidden exercise in the middle', () => {
  const list = [strength(), hidden(), strength(), strength()];
  assert.match(card(list, 0), /setEjActivo\(2\)[^>]*>Siguiente ejercicio/);
  assert.match(card(list, 2), /setEjActivo\(0\)[^>]*>← Anterior/);
});

test('T1463.4 a closed session never offers a button that would reopen it', () => {
  const out = card([strength(), strength(), hidden()], 1, { logs: { done_2_3: { ts: 1 } } });
  assert.match(out, /openSessionRecap\(3\)/);
  assert.doesNotMatch(out, /markSessionDone/);
});

test('T1463.5 a hidden superset partner does not leave the block waiting', () => {
  const list = [strength({ supersetGroup: 'a' }), strength({ supersetGroup: 'a', technique: 'drop', techniqueFromWeek: 8 })];
  const out = card(list, 0, { logs: {} });
  assert.doesNotMatch(out, /partner del SS/);
  assert.match(out, /FINALIZAR SESIÓN/);
});

test('T1463.6 combined superset view closes the session past a hidden exercise', () => {
  const list = [strength({ supersetGroup: 'a' }), strength({ supersetGroup: 'a' }), hidden()];
  assert.match(superset(list, [0, 1]), /markSessionDone\(3\)[^>]*>FINALIZAR SESIÓN/);
  assert.match(superset(list, [0, 1], { logs: { done_2_3: { ts: 1 } } }), /openSessionRecap\(3\)/);
  assert.match(superset(list, [0, 1], { week: 8 }), /setEjActivo\(2\)/);
});
