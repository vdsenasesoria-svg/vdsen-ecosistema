'use strict';
// Simple set logging: same data as before with fewer taps; technique / pump asked on the last set and optional on the rest.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const vm = require('node:vm');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8').replace(/\r\n/g, '\n');
const fn = (head) => { const a = SRC.indexOf(head); assert.ok(a >= 0, head); return SRC.slice(a, SRC.indexOf('\n}\n', a) + 3); };
const input = (value, same) => ({ value, dataset: same === undefined ? {} : { same }, getAttribute: () => same, dispatchEvent() {} });

test('blank fields take the grey value on GUARDAR; typed values win', () => {
  const ctx = {}; vm.runInNewContext(fn('function _fillSameFields(panel)') + 'this.f = _fillSameFields;', ctx);
  const a = input('', '120'), b = input('10', '8');
  ctx.f({ querySelectorAll: () => [a, b] });
  assert.equal(a.value, '120'); assert.equal(b.value, '10');
});

test('the steppers start from the grey value', () => {
  const els = { carga_k: input('', '120'), reps_k: input('', '8') };
  const ctx = { document: { getElementById: (id) => els[id] }, Event: function () {}, bcProgHint() {} };
  vm.runInNewContext(fn('function adjCarga(key, delta)') + fn('function adjReps(key, delta)') + 'adjCarga("k", 2.5); adjReps("k", -1);', ctx);
  assert.equal(els.carga_k.value, '122.5'); assert.equal(els.reps_k.value, 7);
});

test('technique and pump: before the RIR row and GUARDAR; open on the last set, collapsed and optional on the others', () => {
  const card = fn('function _buildExCard(');
  const last = card.indexOf("(_lastSet ? '<div class=\"sp-gl q-last\">"), actions = card.indexOf("'<div class=\"set-actions\"", last);
  assert.ok(last > 0 && last < actions, 'last set asks before saving');
  assert.ok(card.indexOf(": '<button type=\"button\" class=\"q-more q-toggle\"", last) < card.indexOf('aria-label="RIR real"', last), 'collapsed on the other sets, still before the RIR row');
  assert.ok(card.includes('var _lastSet = s === numSeries - 1;'));
});

function tap(fields, onetap) {
  let saved = 0;
  const panel = { querySelector: (s) => s === '[data-onetap]' ? (onetap ? {} : null) : { click: () => { saved++; } } };
  const ctx = { document: { getElementById: (id) => id === 'rir_k' ? { closest: () => panel } : fields[id] }, Date };
  vm.runInNewContext(fn('function _oneTapSave(key)').replace(/^/, 'var _oneTapAt = 0;\n') + 'this.f = _oneTapSave;', ctx);
  ctx.f('k'); ctx.f('k');
  return saved;
}

test('one tap: choosing the RIR saves only when both fields are left blank, once even on a double tap', () => {
  assert.equal(tap({ carga_k: input(''), reps_k: input('') }, true), 1);
  assert.equal(tap({ carga_k: input('125'), reps_k: input('') }, true), 0, 'a typed load keeps the GUARDAR button');
  assert.equal(tap({ carga_k: input(''), reps_k: input('9') }, true), 0);
  assert.equal(tap({ carga_k: input(''), reps_k: input('') }, false), 0, 'without grey values nothing is saved');
});

test('first set hint: applied load, else last week when its reps match the target, never on the deload week', () => {
  const ctx = { _prevWeekReuse: () => ({ load: "120", unit: "KG", reps: "8" }), _convertCarga: (v) => v, getTotalWeeks: () => 6 };
  vm.runInNewContext(fn('function _firstSetHint(') + 'this.f = _firstSetHint;', ctx);
  const spec = { repsTarget: '10', load: 122.5 };
  const run = (...a) => JSON.parse(JSON.stringify(ctx.f(...a)));
  assert.deepEqual(run(spec, { hasAppliedLoad: true }, {}, {}, 'KG', 4), { c: '122.5', r: '10', from: 'lo ajustado para hoy' });
  assert.equal(run(spec, { hasAppliedLoad: false }, {}, {}, 'KG', 4), null, 'the reps target changed: nothing is suggested');
  assert.deepEqual(run({ repsTarget: 8 }, null, {}, {}, 'KG', 4), { c: '120', r: '8', from: 'la carga de la semana pasada' });
  assert.equal(run({ repsTarget: 8 }, null, {}, {}, 'KG', 6), null);
});
