'use strict';
// T1499 (Coach) — in a superset, every set of every round needs load, reps, RIR and ICS before it is registered, and the recommendation treats a set without its own ICS as incomplete.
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
  for (let i = CLIENT.indexOf(') {', start); i < CLIENT.length; i++) {
    if (CLIENT[i] === '{') depth++;
    else if (CLIENT[i] === '}' && --depth === 0) return CLIENT.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + decl);
}
const SS = 'ss_0_0';
function app() {
  const fields = {};
  const warned = [];
  const ctx = {
    window: {}, LOGS: {}, CURRENT_WEEK: 1, REAL_WEEK: 1,
    document: { getElementById: id => id in fields ? { id, value: fields[id], getAttribute: () => null } : null },
    getExUnit: () => 'KG', saveLogs() {}, _refreshExPanelOnly() {}, startRestTimer() {}, showToast() {}, _lbwTrack() {},
    _getCatalogData: () => null, _expressPrescribedRir: () => 2, _avisarFalta: (panel, ids, faltan) => warned.push(faltan.map(x => x.texto).join(',')),
    _EJERCICIOS_DIA: [0, 1].map(() => ({ nombre: 'Ejercicio', numSeries: 2, sets: [{ restSeconds: 60 }, { restSeconds: 60 }] }))
  };
  vm.createContext(ctx);
  vm.runInContext(['function _faltaEnSerie(', 'function _expressObs(', 'function _isExpressLog(', 'function _expressSetEntries(', 'function _expressRecord(',
    'function _ssSetCount(', 'function _ssReadStep(', 'function ssMoveNextMember(', 'function ssCompleteRound(', 'function ssCompleteLastRound('].map(fnSource).join('\n'), ctx);
  const type = (idx, over) => {
    const o = Object.assign({ carga: '20', reps: '12', rir: '1', ics: '9' }, over || {});
    Object.assign(fields, { ['xss_carga_0_' + idx]: o.carga, ['xss_reps_0_' + idx]: o.reps, ['xrir_val_' + SS]: o.rir, ['xics_' + SS]: o.ics, ['xpump_val_' + SS]: '' });
  };
  const steps = () => Object.keys(ctx.LOGS).filter(k => k.startsWith('ss_step_')).length;
  return { ctx, type, warned, steps };
}

test('T1499-1 no step of any round registers without load, reps, RIR and ICS', () => {
  const a = app();
  for (const [field, name] of [['carga', 'carga'], ['reps', 'repeticiones'], ['rir', 'RIR'], ['ics', 'calidad']]) {
    a.type(0, { [field]: '' });
    a.ctx.ssMoveNextMember(0, [0, 1], 'a', 0, 0);
    a.ctx.ssCompleteRound(0, [0, 1], 'a', 0, 1);
    a.ctx.ssCompleteLastRound(0, [0, 1], 'a', 1);
    assert.equal(a.steps(), 0, 'registered without ' + field);
    assert.ok(a.warned.at(-1).toLowerCase().includes(name.toLowerCase()), a.warned.at(-1));
  }
});
test('T1499-2 every set keeps the RIR and ICS of its own step', () => {
  const a = app(), rounds = [[{ rir: '3', ics: '9' }, { rir: '2', ics: '7' }], [{ rir: '1', ics: '5' }, { rir: '0', ics: '9' }]];
  a.type(0, rounds[0][0]); a.ctx.ssMoveNextMember(0, [0, 1], 'a', 0, 0);
  a.type(1, rounds[0][1]); a.ctx.ssCompleteRound(0, [0, 1], 'a', 0, 1);
  a.ctx.window._ssStep['0_a'] = { round: 1, memberIdx: 0 };
  a.type(0, rounds[1][0]); a.ctx.ssMoveNextMember(0, [0, 1], 'a', 1, 0);
  a.type(1, rounds[1][1]); a.ctx.ssCompleteLastRound(0, [0, 1], 'a', 1);
  for (const m of [0, 1]) for (const r of [0, 1]) {
    const e = a.ctx.LOGS['log_1_0_' + m + '_s' + r];
    assert.equal(e.rir_real, Number(rounds[r][m].rir), 'rir m' + m + ' r' + r);
    assert.equal(e.ics, Number(rounds[r][m].ics), 'ics m' + m + ' r' + r);
    assert.ok(e.express === true || e.expressFinal === true, 'superset sets stay out of canonical evidence, as before');
  }
  assert.equal(a.ctx.LOGS.exexpress_1_0_0.ics, 5, 'each member keeps its own last step');
});
test('T1499-3 a step saved without observations never borrows another step\'s', () => {
  const a = app();
  a.ctx.LOGS['ss_step_1_0_a_r0_m0'] = { carga: '20', reps: '12', unit: 'KG' };   // saved by the previous version mid-superset
  a.ctx.window._ssStep = { '0_a': { round: 0, memberIdx: 1 } };
  a.ctx._EJERCICIOS_DIA = [0, 1].map(() => ({ numSeries: 1, sets: [{}] }));
  a.type(1); a.ctx.ssCompleteLastRound(0, [0, 1], 'a', 1);
  assert.equal(a.ctx.LOGS.log_1_0_0_s0.ics, undefined);
  assert.equal(a.ctx.LOGS.log_1_0_0_s0.rir_real, undefined);
  assert.equal(a.ctx.LOGS.log_1_0_1_s0.ics, 9);
});
test('T1499-4 the panel asks for RIR and ICS on every step, and the recommendation requires ICS on each superset set', () => {
  const p = fnSource('function _buildExpressSupersetPanel(');
  const obs = p.indexOf('html += _ssObsHtml;');
  assert.ok(obs > 0 && obs < p.indexOf('if (!isLastMember)'), 'the controls come before the branch that picks the button');
  assert.match(CLIENT, /var _expressConIcs = !_ssEx && sets\.some/);
});
