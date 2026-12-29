'use strict';
// T1484: the athlete asked for the "copy previous set" button back.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8').replace(/\r\n/g, '\n');
const fn = (name) => { const at = SRC.indexOf('function ' + name + '('); assert.ok(at >= 0, name); return SRC.slice(at, SRC.indexOf('\n}\n', at) + 3); };

test('the active set shows the copy button once the previous set is saved', () => {
  assert.ok(SRC.includes("(_hasPrevSes ? '<button type=\"button\" class=\"q-copy\" onclick=\"copiarSerie("));
  assert.match(SRC, /var _hasPrevSes\s+= _prefill && s > 0 && !!_prevSesDat\.done;/);
});

test('copying fills the draft in the unit on screen and never saves by itself', () => {
  const els = {}, calls = [];
  for (const id of ['carga_k', 'reps_k', 'rir_k', 'ics_k']) els[id] = { value: '', style: {}, focus() {} };
  const ctx = { CURRENT_WEEK: 3, LOGS: { log_3_0_1_s0: { done: true, carga: '10', reps: '12', rir_real: '2', ics: 9, unit: 'KG' } },
    document: { getElementById: (id) => els[id] || null, querySelector: () => null }, setTimeout: () => 0,
    getExUnit: () => 'LB', _convertCarga: (v, from, to) => from + '>' + to + ':' + v,
    setRirReal: (k, v, draft) => calls.push([k, v, draft]), updateICSColor: () => {}, setPump: () => {}, bcProgHint: () => {} };
  vm.runInNewContext(fn('copiarSerie') + 'this.f = copiarSerie;', ctx);
  ctx.f('k', 1, 0, 1);
  assert.deepEqual([els.carga_k.value, els.reps_k.value, els.ics_k.value], ['KG>LB:10', '12', 9]);
  assert.deepEqual(calls, [['k', 2, true]]);
});

test('a copied RIR does not trigger the one-tap save; a tapped one does', () => {
  let saved = 0;
  const ctx = { navigator: {}, document: { getElementById: () => null }, _oneTapSave: () => { saved++; } };
  vm.runInNewContext(fn('setRirReal') + 'this.f = setRirReal;', ctx);
  ctx.f('k', 2, true); assert.equal(saved, 0);
  ctx.f('k', 2); assert.equal(saved, 1);
});
