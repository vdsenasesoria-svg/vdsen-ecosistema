'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const F = require('./helpers/lifecycle-fixture.js');
const eff = require('../assets/progression-effective-prescription.js');
const src = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
function extract(name) {
  const start = src.indexOf('function ' + name + '('), open = src.indexOf('{', start);
  let level = 0; for (let i = open; i < src.length; i++) { if (src[i] === '{') level++; if (src[i] === '}' && --level === 0) return src.slice(start, i + 1); }
  throw new Error('function missing: ' + name);
}
const ctx = { _escHTml: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') };
vm.runInNewContext(extract('_expressTargetLabel') + '\n' + extract('_expressTargetHtml') + '\n' + extract('_sessionTargetTitle') + '\n' + extract('_sessionViewLabel') + '\nthis.target = _expressTargetHtml; this.session = _sessionViewLabel; this.title = _sessionTargetTitle;', ctx);
function resolved(dimension, appliedValue, extra = {}) {
  const a = F.applied(F.scenario());
  Object.assign(a.overlay, { dimension, appliedValue, unit: dimension === 'SETS' ? 'SETS' : 'KG' }, extra);
  return eff.resolveEffective(F.effectiveInput(a, { canonicalOverlayRead: true, unit: 'KG' }));
}
test('real express renderer attributes reps and RIR separately for each canonical overlay', () => {
  for (const [dimension, value, repsSource] of [['LOAD', 12.5, 'Coach'], ['SETS', 4, 'Coach'], ['REPS', 9, 'VDSEN aplicado']]) {
    const o = resolved(dimension, value), set = o.sets[0].effective;
    assert.equal(o.provenance, 'CANONICAL_OVERLAY');
    const html = ctx.target(o, set.repsTarget, set.rirTarget);
    assert.match(html, new RegExp('reps · ' + repsSource + '</span>'));
    assert.match(html, /RIR 2 · Coach<\/span>/);
  }
  const o = resolved('REPS', 9); assert.match(ctx.target(o, 10, 2), /reps · No determinado/);
  const carried = { ...o, provenance: 'CARRIED_OVERLAY' };
  assert.match(ctx.target(carried, 9, 2), /reps · VDSEN aplicado/);
  assert.match(ctx.target(null, 10, 2), /reps · Coach/);
  assert.match(ctx.target({ status: 'PENDING', sets: [] }, 10, 2), /reps · No determinado/);
  assert.doesNotMatch(ctx.target({ status: 'PENDING', sets: [] }, 10, 2), /VDSEN aplicado/);
});
test('selected historical or closed session is labeled as history', () => {
  assert.equal(ctx.session(1, 2, 'IN_PROGRESS'), 'HISTORIAL · ');
  for (const status of ['COMPLETE', 'PARTIAL', 'SKIPPED']) assert.equal(ctx.session(2, 2, status), 'HISTORIAL · ');
  assert.equal(ctx.session(2, 2, 'IN_PROGRESS'), 'SESIÓN SELECCIONADA · ');
  assert.equal(ctx.session(3, 2, 'NOT_STARTED'), 'SEMANA FUTURA · ');
  for (const status of ['COMPLETE', 'PARTIAL', 'SKIPPED']) assert.match(ctx.target(null, 8, 2, ctx.title(2, 2, status)), /REFERENCIA · SESIÓN ANTERIOR/);
  assert.match(ctx.target(null, 8, 2, ctx.title(1, 2, 'NOT_STARTED')), /REFERENCIA · SESIÓN ANTERIOR/);
  assert.match(ctx.target(null, 8, 2, ctx.title(3, 2, 'NOT_STARTED')), /REFERENCIA · SESIÓN FUTURA/);
  assert.match(src, /_sessionViewLabel\(CURRENT_WEEK, REAL_WEEK, _lifecycleState\)/);
  assert.match(src, /_expressTargetHtml\(_ovEff, repsTarget, baseRIR,\s*_sessionTargetTitle\(CURRENT_WEEK, REAL_WEEK, _getSessionLifecycleState\(LOGS, CURRENT_WEEK, di\)\)\)/);
});

test('real week and day navigation preserve logs and real week while rendered target stays contextual', () => {
  const nav = { CURRENT_WEEK: 2, REAL_WEEK: 2, DIA_ACTIVO: 1, EJ_ACTIVO: 0,
    LOGS: { done_1_0: true, log_1_0_0_s0: { done: true, ics: 7, reps: 8 } }, window: {},
    localStorage: { setItem() {} }, stopRestTimer() {}, renderResumen() { nav.CURRENT_WEEK = nav.REAL_WEEK; }, getSesiones: () => [{}, {}],
    _goTabSkipWeekReset: false, goTab() { nav.openedWeek = nav.CURRENT_WEEK; },
    _escHTml: s => String(s), rendered: [] };
  vm.createContext(nav);
  vm.runInContext(['_getSessionCompletionState', '_sessionHasRealLoggedSets', '_getSessionLifecycleState',
    '_sessionTargetTitle', '_expressTargetLabel', '_expressTargetHtml', '_autoAdvanceDia', 'setWeek', 'goToWeek', 'selDia'].map(extract).join('\n') + `
    function renderEntrenamiento() {
      rendered.push(_expressTargetHtml(null, 8, 2, _sessionTargetTitle(CURRENT_WEEK, REAL_WEEK,
        _getSessionLifecycleState(LOGS, CURRENT_WEEK, DIA_ACTIVO))));
    }`, nav);
  const before = JSON.stringify(nav.LOGS);
  nav.setWeek(1); nav.selDia(0);
  assert.equal(nav.CURRENT_WEEK, 1);
  assert.match(nav.rendered.at(-1), /REFERENCIA · SESIÓN ANTERIOR/);
  assert.doesNotMatch(nav.rendered.at(-1), /ENTRENAMIENTO A EJECUTAR/);
  assert.equal(nav.REAL_WEEK, 2);
  assert.equal(JSON.stringify(nav.LOGS), before);
  nav.goToWeek(1);
  assert.equal(nav.openedWeek, 1, 'Home navigation must open the selected historical week');
  nav.setWeek(2);
  assert.match(nav.rendered.at(-1), /OBJETIVO · SESIÓN SELECCIONADA/);
  assert.equal(nav.REAL_WEEK, 2);
  assert.equal(JSON.stringify(nav.LOGS), before);
});

test('real summary renderer keeps the historical training selection while rendering today on Home', () => {
  const home = { innerHTML: '', querySelector() { return null; } };
  const training = { style: { display: 'block' } };
  const empty = () => '';
  const s = { PLAN: {}, CURRENT_WEEK: 1, REAL_WEEK: 2, LOGS: {},
    document: { getElementById(id) { return id === 'tabEntr' ? training : home; } },
    countSessions: () => 1, countDone: () => 0, getSesiones: () => [], getTotalWeeks: () => 4,
    _computeDeloadTriggers: () => ({ isDeload: false }), _detectMissingData: () => ({}),
    _renderClientMissingHints: empty, _renderClientSra: empty, getTodaySummary: empty, buildWeekDayChips: empty,
    buildStaleSessionHomeBanner: empty, buildAdvancedClientOverview: empty, buildMesocicloReportWidget: empty,
    _adherenceToDate: () => null, buildHistorialWidget: empty, buildBodyMapWidget: empty, buildVolumenWidget: empty,
    buildVolumenMesocicloWidget: empty, buildRezagadosWidget: empty };
  vm.createContext(s); vm.runInContext(extract('renderResumen'), s);
  s.renderResumen();
  assert.match(home.innerHTML, /HOY — SEM 2/);
  assert.equal(s.CURRENT_WEEK, 1, 'background summary rendering must not redirect the selected historical session');
  training.style.display = 'none'; s.renderResumen();
  assert.equal(s.CURRENT_WEEK, 2, 'opening Home retains its active-week contract');
});

test('leaving historical training for other tabs restores the active week before rendering', () => {
  const observed = [];
  const tabs = Array.from({ length: 5 }, () => ({ style: {}, classList: { add() {}, remove() {} }, offsetWidth: 1 }));
  const ctx = { CURRENT_WEEK: 1, REAL_WEEK: 2, TABS: ['a', 'b', 'c', 'd', 'e'], _tabScrollY: {},
    localStorage: { getItem: () => '1', setItem() {} }, window: { scrollY: 0, scrollTo() {} }, setTimeout() {},
    document: { getElementById: id => tabs[['a', 'b', 'c', 'd', 'e'].indexOf(id)], querySelectorAll: () => [] },
    _acquireWakeLock() {}, _releaseWakeLock() {}, _goTabSkipWeekReset: false, _pendingSetReveal: false,
    renderNutricion() { observed.push(['nutrition', ctx.CURRENT_WEEK]); },
    renderCheckin() { observed.push(['checkin', ctx.CURRENT_WEEK]); },
    renderPerfil() { observed.push(['profile', ctx.CURRENT_WEEK]); }, renderResumen() {}, renderEntrenamiento() {} };
  vm.createContext(ctx); vm.runInContext(extract('goTab'), ctx);
  for (const tab of [2, 3, 4]) { ctx.CURRENT_WEEK = 1; ctx.goTab(tab); }
  assert.deepEqual(observed, [['nutrition', 2], ['checkin', 2], ['profile', 2]]);
});
