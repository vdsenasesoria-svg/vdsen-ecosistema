'use strict';
// T1491: the Coach screens say only what is true (same rule as the athlete cleanup).
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const between = (from, to) => { const i = COACH.indexOf(from), j = COACH.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return COACH.slice(i, j); };

async function box(payload) {
  const el = { getAttribute: () => 'c1', innerHTML: '', querySelector: () => null };
  const ctx = { auth: { currentUser: { getIdToken: async () => 't' } }, fetch: async () => ({ ok: true, json: async () => payload }),
    document: { getElementById: () => el }, _escH: (s) => String(s), _fmtAt: (s) => String(s), window: {} };
  vm.createContext(ctx);
  vm.runInContext(between("var _SUP_PERMIT = {", 'function _renderShadowAutoFeed'), ctx);
  await ctx._loadSupervisionBox('c1');
  return el.innerHTML;
}

test('T1491-1 an active mandate reads as active adjustments, without the engine STOP line that contradicted it', async () => {
  const html = await box({ permit: { state: 'ABSENT' }, engine: { stopped: true, stopEpoch: 48 }, mandate: { state: 'ACTIVE', limits: { maxLoadPct: 5 }, changes: [] } });
  assert.match(html, /Ajustes automáticos: ACTIVOS/);
  assert.match(html, /hasta \+5 % de carga/);
  assert.match(html, /Apagar ajustes automáticos/);
  assert.doesNotMatch(html, /STOP|DETENIDO|sin permiso numérico/);
});

test('T1491-2 an athlete without a mandate is told so; revoked and paused mandates are not shown as active', async () => {
  assert.match(await box({ permit: { state: 'ABSENT' }, engine: { stopped: true } }), /no activados para este cliente/);
  assert.match(await box({ permit: { state: 'ABSENT' }, mandate: { state: 'REVOKED', limits: {} } }), /APAGADOS para este cliente/);
  assert.match(await box({ permit: { state: 'ABSENT' }, mandate: { state: 'STOPPED', limits: {} } }), /EN PAUSA/);
});

test('T1491-3 a stored "no" joint-pain answer no longer flags the athlete', () => {
  const line = between('const psArticular = ', '\n');
  const run = (ps) => { const ctx = { ps }; vm.createContext(ctx); vm.runInContext(line.replace('const ', 'var '), ctx); return ctx.psArticular; };
  assert.equal(run({ articular: 'no' }), false);
  assert.equal(run({ articular: 'si' }), true);
  assert.equal(run({ articularPain: { present: false } }), false);
  assert.equal(run({ articularPain: { present: true } }), true);
});

test('T1491-4 the adjustment list shows no zero counters and no observation-mode claim', () => {
  const ctx = { _LIFECYCLE_LABEL: {}, _escH: String };
  vm.createContext(ctx);
  vm.runInContext(between('function _renderShadowAutoFeed', '// T534: transactional reversal'), ctx);
  const html = ctx._renderShadowAutoFeed({ items: [] });
  assert.match(html, /Ajustes de progresión/);
  assert.match(html, /Todavía no hay propuestas/);
  assert.doesNotMatch(html, /Modo observación|AUTO 0|Aplicados: 0/);
});

test('T1491-5 removed wording stays removed', () => {
  for (const gone of ['Modo observación · prescripción original intacta', 'Modo observación: nada se aplica', 'LISTO (desactivado)', 'sin datos suficientes</span>',
    "'Vinculado al plan activo · estado detallado en Entrenamientos'"]) assert.ok(!COACH.includes(gone), gone);
});

test('T1491-6 plans numbered from 1 are read by position, as the athlete app logs them', () => {
  assert.ok((COACH.match(/VDSEN_EFFECTIVE_PRESCRIPTION\.sessionDays\((planData|_activePlanCache|p|planCache)\)/g) || []).length >= 7);
});
