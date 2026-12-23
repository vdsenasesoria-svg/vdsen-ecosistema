'use strict';
// T1452: pestaña "Mediciones" del expediente (Coach): InBody (ampliado) + circunferencias US Navy.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const fx = require('./helpers/client-export-fixture.js');
const NORM = require('../assets/client-export/normalize.js');
const COL = require('../assets/client-export/collect.js');

const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const block = (src, a, b) => { const i = src.indexOf(a); assert.ok(i >= 0, 'missing ' + a); const j = src.indexOf(b, i); assert.ok(j > i, 'missing ' + b); return src.slice(i, j); };

function loadNavy() {
  const code = block(COACH, '// NAVY-CALC-START', '// NAVY-CALC-END');
  const ctx = {}; vm.createContext(ctx); vm.runInContext(code + '\nthis.f = _navyBodyFat;', ctx);
  return ctx.f;
}

test('T1452-1 US Navy: valores de referencia (métrico, hombre y mujer)', () => {
  const f = loadNavy();
  assert.deepEqual({ ...f({ sexo: 'hombre', estatura: 180, cuello: 38, cintura: 85 }) }, { ok: true, pbf: 16.1 });
  assert.deepEqual({ ...f({ sexo: 'mujer', estatura: 165, cuello: 32, cintura: 72, cadera: 98 }) }, { ok: true, pbf: 27.4 });
});

test('T1452-2 US Navy: más cintura = más grasa; más cuello = menos grasa', () => {
  const f = loadNavy();
  const base = { sexo: 'hombre', estatura: 178, cuello: 38, cintura: 84 };
  assert.ok(f({ ...base, cintura: 92 }).pbf > f(base).pbf);
  assert.ok(f({ ...base, cuello: 42 }).pbf < f(base).pbf);
});

test('T1452-3 US Navy: rechaza entradas inválidas sin lanzar', () => {
  const f = loadNavy();
  const bad = [
    {}, { sexo: 'otro', estatura: 170, cuello: 38, cintura: 85 },
    { sexo: 'hombre', estatura: 100, cuello: 38, cintura: 85 },
    { sexo: 'hombre', estatura: 170, cuello: 38, cintura: 38 },
    { sexo: 'hombre', estatura: 170, cuello: 38, cintura: 30 },
    { sexo: 'hombre', estatura: 170, cuello: NaN, cintura: 85 },
    { sexo: 'mujer', estatura: 165, cuello: 32, cintura: 72 },
    { sexo: 'mujer', estatura: 165, cuello: 32, cintura: 72, cadera: 20 },
    { sexo: 'hombre', estatura: 170, cuello: 20, cintura: 199 }
  ];
  for (const b of bad) { const r = f(b); assert.equal(r.ok, false, JSON.stringify(b)); assert.ok(r.error); }
  assert.equal(f(null).ok, false);
});

test('T1452-4 pestaña Mediciones: botón, enrutado y panel único de InBody', () => {
  assert.match(COACH, /id="ctab_mediciones"[^>]*onclick="_switchClientTab\('mediciones'\)">Mediciones</);
  const sw = block(COACH, 'async function _switchClientTab(tab)', '  window._switchClientTab = _switchClientTab;');
  assert.match(sw, /requestedTab === 'inbody' \? 'mediciones'/);
  assert.match(sw, /targetTab === 'mediciones'/);
  assert.ok(sw.includes("['ficha','plan','seguimiento','mediciones','monitor']"));
  assert.equal((COACH.match(/id="seguimientoInBodyPanel"/g) || []).length, 0, 'el panel InBody ya no vive dentro de Seguimiento');
  assert.equal((COACH.match(/id="medicionesInBodyPanel"/g) || []).length, 1);
  assert.equal((COACH.match(/id="medicionesNavyPanel"/g) || []).length, 1);
  const seg = block(COACH, 'async function _renderClientTabSeguimiento', 'window._renderClientTabSeguimiento =');
  assert.ok(seg.includes("_switchClientTab('mediciones')"), 'Seguimiento enlaza a Mediciones');
});

test('T1452-5 InBody: campos ampliados (masa grasa y agua) sin quitar los anteriores', () => {
  const fields = block(COACH, 'const _INBODY_FIELDS = [', '];');
  for (const id of ['peso', 'smm', 'bfm', 'pbf', 'tbw', 'vfl']) assert.ok(fields.includes("id:'" + id + "'"), id);
});

test('T1452-6 US Navy: guarda en navyResults por lectura-modificación-escritura y borra por ts', () => {
  const save = block(COACH, 'async function _navySave(clientId)', 'window._navySave = _navySave;');
  assert.ok(save.includes("updateDoc(ref, { navyResults: existing })"));
  assert.ok(save.includes("doc(db, 'clients', clientId)"));
  assert.ok(save.includes('_navyBodyFat(i)') && save.includes('if (!r.ok)'), 'valida antes de escribir');
  assert.ok(!/inbodyResults/.test(save), 'no toca inbodyResults');
  const del = block(COACH, 'async function _navyDelete(clientId, ts)', 'window._navyDelete = _navyDelete;');
  assert.ok(del.includes('_askConfirm') && del.includes('r.ts !== ts'));
});

test('T1452-7 UI nueva: objetivos táctiles de 44 px, texto >=11 px y notas escapadas', () => {
  const ui = block(COACH, 'function _renderClientTabMediciones(cont)', 'function _navyRead()');
  assert.ok(!/font-size:\s*(?:[0-9]|10)(?:\.\d+)?px/.test(ui), 'sin fuentes menores de 11 px');
  const buttons = ui.match(/<button[^>]*>/g) || [];
  assert.ok(buttons.length >= 5);
  for (const b of buttons) assert.ok(/min-height:44px/.test(b) || /min-height:44px/.test(b.replace(/\s+/g, '')), 'botón sin 44 px: ' + b.slice(0, 80));
  assert.ok(/_medEsc\(latest\.nota\)/.test(ui) && /_medEsc\(r\.nota\)/.test(ui), 'notas escapadas');
  assert.ok(!/\$\{(?:latest|r)\.nota\}/.test(ui), 'ninguna nota sin escapar');
});

test('T1452-8 exportación: navyResults sale como body_metrics us_navy', async () => {
  const db = fx.build();
  const holder = db.clients;
  assert.ok(holder && holder[fx.A1], 'cliente del fixture');
  holder[fx.A1].navyResults = [{ ts: Date.parse('2026-12-01T10:00:00Z'), pbf: 18.2, metodo: 'us_navy' }];
  const raw = await COL.collect(fx.makeIo(db, fx.COACH_A), { clientId: fx.A1, coachUid: fx.COACH_A });
  const model = NORM.normalize(raw, {});
  const hit = (model.body_metrics || []).filter(x => x.type === 'us_navy');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].source, 'clients.navyResults[0]');
  assert.equal(hit[0].values.pbf, 18.2);
});
