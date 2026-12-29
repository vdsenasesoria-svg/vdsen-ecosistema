'use strict';
// The set card shows what to do today without opening anything, with the engine's values where it has applied any.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8').replace(/\r\n/g, '\n');
const fn = (head) => { const a = SRC.indexOf(head); assert.ok(a >= 0, head); return SRC.slice(a, SRC.indexOf('\n}\n', a) + 3); };
const card = fn('function _buildExCard(');
const spec = card.slice(card.indexOf('var headerHtml ='), card.indexOf('_autoAdjustHtml(ej)+'));

test('the structure is in the header, above Ver más and never inside it', () => {
  assert.ok(spec.indexOf('class="spec"') > 0 && spec.indexOf('class="spec"') < spec.indexOf('_exMoreBtnHtml('));
  assert.doesNotMatch(spec.slice(0, spec.indexOf('_exMoreBtnHtml(')), /_xm(Open)?\(di, ei/);
});

test('a load is shown only when the engine applied one, and carried reps replace the plan range', () => {
  assert.ok(card.includes('var _specLoad = (_ovEff && _specAuth && _specAuth.hasAppliedLoad) ? Number(_specSet.load) : NaN;'));
  assert.ok(card.includes('if (Number.isFinite(_specLoad) && _specLoad > 0) _cells.splice(1, 0,'));
  assert.ok(card.includes('else if (_ovEff && _ovEff.carried && _ovEff.carried.REPS) repsTarget = _ovEff.carried.REPS.value;'));
});

test('keep-the-load is said plainly and never over a safety signal; the set note of today is in sight', () => {
  assert.ok(card.includes("indexOf('NO_ADJUSTMENT_NEEDED') >= 0") && card.includes('/SAFETY|PAIN/.test(x)'));
  assert.ok(spec.includes('MOTOR VDSEN: repite la misma carga.'));
  assert.doesNotMatch(card, /_isActive \? _xm\(di, ei, _setNoteBlockHtml/);
});
