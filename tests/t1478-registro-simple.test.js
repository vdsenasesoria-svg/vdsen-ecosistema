'use strict';
// Simple set logging: same data as before with fewer taps; the RIR saves; technique / pump are optional, behind Ver más.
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

test('ICS stays in sight before the RIR row; pump waits behind Ver más unless the set already has it', () => {
  const card = fn('function _buildExCard(');
  const ics = card.indexOf('_icsHtml+\n'), pump = card.indexOf('(saved.pump ? _pumpHtml : _xm(di, ei, _pumpHtml))+');
  assert.ok(ics > 0 && pump > ics && pump < card.indexOf('aria-label="RIR real"', pump), 'both are asked before the row that saves');
  assert.doesNotMatch(card, /_xm\(di, ei, _icsHtml/, 'the engine uses ICS: it is never hidden');
});

function tap(fields, onetap) {
  let saved = 0;
  const panel = { querySelector: (s) => s === '[data-onetap]' ? (onetap ? {} : null) : { click: () => { saved++; } } };
  const all = Object.assign({ ics_k: field('7') }, fields);
  const ctx = { document: { getElementById: (id) => id === 'rir_k' ? { value: '2', closest: () => panel } : all[id] }, Date, showToast() {} };
  vm.runInNewContext(['function _faltaEnSerie(', 'function _textoFalta(', 'function _avisarFalta('].map(fn).join('\n') + fn('function _oneTapSave(key)').replace(/^/, 'var _oneTapAt = 0;\n') + 'this.f = _oneTapSave;', ctx);
  ctx.f('k'); ctx.f('k');
  return saved;
}
const field = (value, same, optional) => ({ value, getAttribute: (n) => n === 'data-same' ? same : n === 'data-optional' ? optional : null });

test('choosing the RIR saves whenever load and reps are there, typed or grey, once even on a double tap', () => {
  assert.equal(tap({ carga_k: field('', '120'), reps_k: field('', '8') }, true), 1, 'grey values');
  assert.equal(tap({ carga_k: field('125'), reps_k: field('', '8') }, true), 1, 'typed load, grey reps');
  assert.equal(tap({ carga_k: field('125'), reps_k: field('9') }, true), 1, 'both typed');
  assert.equal(tap({ carga_k: field(''), reps_k: field('9') }, true), 0, 'no load: nothing is saved');
  assert.equal(tap({ carga_k: field(''), reps_k: field('9', undefined), }, true), 0);
  assert.equal(tap({ carga_k: field('', undefined, '1'), reps_k: field('12') }, true), 1, 'bodyweight load is optional');
  assert.equal(tap({ carga_k: field('125'), reps_k: field('') }, true), 0, 'no reps: nothing is saved');
  assert.equal(tap({ carga_k: field('125'), reps_k: field('9') }, false), 0, 'a correction keeps its button');
  assert.equal(tap({ carga_k: field('125'), reps_k: field('9'), ics_k: field('') }, true), 0, 'T1497: no ICS, nothing is saved');
});

test('the save button stays out of sight until a RIR tap, except on a correction', () => {
  const card = fn('function _buildExCard(');
  assert.ok(card.includes('var _rirSaves = _prefill;'));
  assert.ok(card.includes("'<div class=\"set-actions\"'+(_rirSaves ? ' hidden' : '')+"));
  assert.ok(fn('function setRirReal(').includes('actions.hidden = false;'), 'a tap that cannot save shows the button');
  assert.ok(SRC.includes('.set-actions[hidden]{display:none!important}'));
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
