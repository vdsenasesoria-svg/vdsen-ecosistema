'use strict';
// The set card shows what to do today without opening anything, with the engine's values where it has applied any.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8').replace(/\r\n/g, '\n');
const fn = (head) => { const a = SRC.indexOf(head); assert.ok(a >= 0, head); return SRC.slice(a, SRC.indexOf('\n}\n', a) + 3); };
const card = fn('function _buildExCard(');
const spec = card.slice(card.indexOf('var headerHtml ='), card.indexOf('_autoAdjustHtml(ej))+'));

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

test('with an applied adjustment the numbers appear in one block: the structure', () => {
  assert.ok(card.includes('var _oneBlock = !!_ovEff && !_isY3T && numSeries > 0;'));
  assert.ok(spec.includes("(_oneBlock ? _autoAdjustHtml(ej, true) : '')+"), 'the change note sits inside the structure');
  assert.ok(card.includes("(_oneBlock ? '' : _autoAdjustHtml(ej))+"), 'and the separate target block is not repeated');
  assert.ok(card.includes("(_ovEff && !_oneBlock ? '<div"), 'pending sets do not repeat it either');
  assert.ok(fn('function _autoAdjustHtml(ej, compact)').includes("var main = compact ? '' : _autoAdjustSummary(ej);"));
});

test('the load caveats stay in sight next to the numbers', () => {
  const ctx = { _autoAdjustSummary: () => '10 kg', _escHTml: (x) => x };
  require('node:vm').runInNewContext(fn('function _autoAdjustHtml(ej, compact)') + 'this.f = _autoAdjustHtml;', ctx);
  const ej = (extra) => ({ _overlay: Object.assign({ presentation: { label: 'Autoajuste', text: '10 → 10.5 kg' } }, extra) });
  assert.match(ctx.f(ej({ equipmentSnapshot: { source: 'ADVISORY_GENERIC' } }), true), /Carga orientativa/);
  assert.match(ctx.f(ej({ dimension: 'DELOAD', components: { LOAD: 90 } }), true), /descarga calculada/);
  assert.doesNotMatch(ctx.f(ej({}), true), /autoadj-w|OBJETIVO APLICADO/);
  assert.match(ctx.f(ej({})), /OBJETIVO APLICADO/);
});
