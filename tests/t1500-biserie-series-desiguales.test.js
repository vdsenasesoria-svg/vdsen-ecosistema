'use strict';
// T1500 (Coach) — a superset whose exercises have different set counts asks each one for exactly its planned sets, the extra ones included, with load, reps, RIR and ICS.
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

// Renders the real panel and presses the button it draws, typing only into the exercise it asks for.
function app(counts) {
  const fields = {};
  const exercises = counts.map((n, i) => ({ nombre: 'Ejercicio ' + i, numSeries: n, supersetGroup: 'a', sets: Array.from({ length: n }, () => ({ repsTarget: 10, restSeconds: 60 })) }));
  const rests = [];
  const ctx = {
    window: {}, LOGS: {}, CURRENT_WEEK: 2, REAL_WEEK: 2, PLAN: {},
    document: { getElementById: id => id in fields ? { id, value: fields[id], getAttribute: () => null } : null },
    getExUnit: () => 'KG', saveLogs() {}, _refreshExPanelOnly() {}, startRestTimer: s => rests.push(s), showToast() {}, _lbwTrack() {}, _getCatalogData: () => null,
    _expressPrescribedRir: () => 2, _avisarFalta: () => {}, _ssCoachNoteHtml: () => '', _athleteName: n => n, getTotalWeeks: () => 6, isTechniqueActive: () => true,
    _getExerciseHistoryEntry: () => ({}), _convertCarga: v => v, _ssRoundTarget: () => null, _ssRoundTargetHtml: () => '', _icsLabelHtml: () => '', _icsChoiceHtml: () => '', _icsHelpHtml: () => '',
    _EJERCICIOS_DIA: exercises
  };
  vm.createContext(ctx);
  vm.runInContext(['function _faltaEnSerie(', 'function _expressObs(', 'function _isExpressLog(', 'function _expressSetEntries(', 'function _expressRecord(',
    'function _ssSetCount(', 'function _ssNextMember(', 'function _buildExpressSupersetPanel(', 'function _ssReadStep(', 'function ssMoveNextMember(', 'function ssCompleteRound(', 'function ssCompleteLastRound(']
    .map(fnSource).join('\n'), ctx);
  const render = () => ctx._buildExpressSupersetPanel(exercises, 0, counts.map((_, i) => i), 'a');
  const step = (observed = true) => {
    const html = render();
    const call = (html.match(/onclick="(ss(?:MoveNextMember|CompleteRound|CompleteLastRound)\([^"]*\))"/) || [])[1];
    if (!call) return null;
    const member = Number(html.match(/id="xss_carga_0_(\d+)"/)[1]);
    Object.assign(fields, { ['xss_carga_0_' + member]: '20', ['xss_reps_0_' + member]: '10', xrir_val_ss_0_0: observed ? '1' : '', xics_ss_0_0: observed ? '9' : '', xpump_val_ss_0_0: '' });
    const round = Number(html.match(/RONDA (\d+) DE/)[1]);
    vm.runInContext(call.replace(/\\'/g, "'"), ctx);
    return { member, round, html };
  };
  const run = () => { const seen = []; for (let i = 0; i < 30; i++) { const s = step(); if (!s) return seen; seen.push(s); } throw new Error('the superset never finishes'); };
  return { ctx, render, step, run, rests };
}
const asked = (seen, m) => seen.filter(s => s.member === m).map(s => s.round);

for (const counts of [[3, 4], [4, 3], [2, 4], [4, 2], [3, 3], [4, 3, 4]]) {
  test('T1500-1 sets ' + counts.join('/') + ': each exercise is asked for its own sets and every one keeps RIR and ICS', () => {
    const a = app(counts), seen = a.run();
    counts.forEach((n, m) => {
      assert.deepEqual(asked(seen, m), Array.from({ length: n }, (_, i) => i + 1), 'rounds asked of member ' + m);
      for (let s = 0; s < n; s++) {
        const e = a.ctx.LOGS['log_2_0_' + m + '_s' + s];
        assert.ok(e && e.done, 'set ' + s + ' of member ' + m);
        assert.deepEqual([e.carga, String(e.reps), e.rir_real, e.ics], ['20', '10', 1, 9]);
      }
      assert.equal(a.ctx.LOGS['log_2_0_' + m + '_s' + n], undefined, 'no set past the plan');
      assert.equal(a.ctx.LOGS['exexpress_2_0_' + m].ics, 9, 'record of a member that may have finished earlier');
    });
    assert.ok(a.render().includes('BISERIE REGISTRADA'));
  });
}
test('T1500-2 the extra set is not registered without RIR and ICS, and the round says who it is for', () => {
  const a = app([3, 4]);
  for (let i = 0; i < 6; i++) a.step();
  assert.match(a.render(), /RONDA 4 DE 4 · SOLO A2/);
  a.step(false);
  assert.equal(a.ctx.LOGS.log_2_0_1_s3, undefined);
  assert.ok(!a.render().includes('BISERIE REGISTRADA'));
  a.step();
  assert.equal(a.ctx.LOGS.log_2_0_1_s3.ics, 9);
});
test('T1500-3 reopening the app in the middle resumes at the same exercise and round', () => {
  for (const counts of [[3, 4], [4, 2]]) {
    const whole = app(counts).run().map(s => s.member + ':' + s.round);
    for (let cut = 1; cut < whole.length; cut++) {
      const a = app(counts);
      for (let i = 0; i < cut; i++) a.step();
      a.ctx.window._ssStep = {};
      assert.deepEqual(a.run().map(s => s.member + ':' + s.round), whole.slice(cut), counts.join('/') + ' cut after ' + cut);
    }
  }
});
