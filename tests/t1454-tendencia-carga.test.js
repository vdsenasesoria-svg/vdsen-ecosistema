'use strict';
// T1454: "Tendencia de carga por ejercicio" drew the SAME series for every exercise (max of the whole week). Each exercise now uses only its own logs.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const code = COACH.slice(COACH.indexOf('// LOAD-TREND-START'), COACH.indexOf('// LOAD-TREND-END'));
const ctx = {}; vm.createContext(ctx); vm.runInContext(code + '\nthis.f = _loadTrendSeries;', ctx);
const series = (...a) => JSON.parse(JSON.stringify(ctx.f(...a)));
const plan = { days: [
  { dayIndex: 0, exercises: [{ exerciseName: 'Hip thrust' }, { exerciseName: 'Prensa' }] },
  { dayIndex: 2, exercises: [{ exerciseName: 'Prensa' }, { exerciseName: 'Extensiones' }] }] };
const s = (w, d, e, carga, extra) => ({ ['log_' + w + '_' + d + '_' + e + '_s1']: Object.assign({ carga: String(carga), done: true }, extra || {}) });

test('T1454-1 two exercises with different loads no longer share one series (hip thrust != prensa)', () => {
  const entries = Object.assign({}, s(1, 0, 0, 46), s(2, 0, 0, 15), s(1, 0, 1, 115), s(2, 0, 1, 120), s(2, 2, 1, 190));
  const out = series(plan, entries, 2), by = Object.fromEntries(out.map((x) => [x.name, x.pts]));
  assert.deepEqual(by['Hip thrust'], [{ w: 1, v: 46 }, { w: 2, v: 15 }]);
  assert.deepEqual(by['Prensa'].map((p) => p.v), [115, 120]);
  assert.ok(!by['Extensiones'], 'extensions has a single week of data: no chart');
});

test('T1454-2 same-name exercise in several days is joined and the best week load wins', () => {
  const entries = Object.assign({}, s(1, 0, 1, 100), s(1, 2, 0, 110), s(2, 2, 0, 120), s(2, 0, 1, 90));
  assert.deepEqual(series(plan, entries, 2)[0], { name: 'Prensa', pts: [{ w: 1, v: 110 }, { w: 2, v: 120 }] });
});

test('T1454-3 lb is shown in kg; unfinished sets, zero and non-numbers are ignored', () => {
  const entries = Object.assign({}, s(1, 0, 0, 100, { unit: 'lb' }), s(2, 0, 0, 50), { log_2_0_0_s2: { carga: '200', done: false } }, { log_3_0_0_s1: { carga: 'abc', done: true } }, { log_3_0_0_s2: { carga: '0', done: true } });
  const pts = series(plan, entries, 3)[0].pts;
  assert.deepEqual(pts, [{ w: 1, v: 45.4 }, { w: 2, v: 50 }]);
});

test('T1454-4 week 1 key does not leak into week 10 and other keys are ignored', () => {
  const entries = Object.assign({}, s(1, 0, 0, 40), s(10, 0, 0, 60), { done_1_0: true, postsession_1_0: {}, 'log_1_0_0': { carga: '999', done: true } });
  assert.deepEqual(series(plan, entries, 10)[0].pts, [{ w: 1, v: 40 }, { w: 10, v: 60 }]);
});

test('T1454-5 the Coach calls the helper and no longer scans the whole week for every exercise', () => {
  assert.match(COACH, /_loadTrendSeries\(p, entries, currentWeek\)\.map\(/);
  assert.ok(!COACH.includes("if (!k.startsWith('log_'+w+'_')) return;"), 'old whole-week scan removed');
  assert.ok(COACH.includes('function _buildMiniTrendChart('));
});
