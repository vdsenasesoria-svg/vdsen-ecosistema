'use strict';
// T1460: Mediciones v2 (Coach): perimetros adicionales, tendencia, edicion, fechas validas y rangos InBody.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const block = (src, a, b) => { const i = src.indexOf(a); assert.ok(i >= 0, 'missing ' + a); const j = src.indexOf(b, i); assert.ok(j > i, 'missing ' + b); return src.slice(i, j); };

function loadCalc() {
  const code = block(COACH, '// NAVY-CALC-START', '// NAVY-CALC-END');
  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(code + '\nthis.api = { navy: _navyBodyFat, extras: _navyCheckExtras, date: _navyCheckDate, today: _navyToday, inbody: _inbodyCheck, list: _NAVY_EXTRAS };', ctx);
  return ctx.api;
}
const NOW = new Date(2026, 11, 24, 15, 0, 0).getTime(); // instante inyectado: ninguna prueba lee el reloj real

test('T1460-1 fecha: acepta hoy y pasado, rechaza futuro, formato malo y fechas imposibles', () => {
  const a = loadCalc();
  assert.equal(a.today(NOW), '2026-12-24');
  assert.equal(a.date('2026-12-24', NOW).ok, true);
  assert.equal(a.date('2026-01-05', NOW).ok, true);
  for (const bad of ['', null, undefined, '24/12/2026', '2026-12-25', '2027-01-01', '2026-02-30', '2026-13-01', '1999-12-31', 'abc']) {
    const r = a.date(bad, NOW); assert.equal(r.ok, false, String(bad)); assert.ok(r.error);
  }
});

test('T1460-2 perimetros adicionales: opcionales, rango 10-200 y solo los conocidos', () => {
  const a = loadCalc();
  assert.deepEqual(Array.from(a.list, x => x[0]), ['pecho', 'brazo', 'antebrazo', 'muslo', 'pantorrilla']);
  assert.deepEqual({ ...a.extras({}) .values }, {});
  const ok = a.extras({ pecho: '102.5', brazo: 38, muslo: 60, intruso: 5 });
  assert.equal(ok.ok, true);
  assert.deepEqual({ ...ok.values }, { pecho: 102.5, brazo: 38, muslo: 60 });
  for (const bad of [{ brazo: 5 }, { muslo: 250 }, { pecho: 'x' }, { pantorrilla: -3 }]) {
    const r = a.extras(bad); assert.equal(r.ok, false, JSON.stringify(bad)); assert.ok(r.error);
  }
});

test('T1460-3 InBody: valida fecha y rangos plausibles sin lanzar', () => {
  const a = loadCalc();
  assert.equal(a.inbody({ fecha: '2026-12-20', peso: 82.4, smm: 38, bfm: 14, pbf: 17, tbw: 50, vfl: 6 }, NOW).ok, true);
  assert.equal(a.inbody({ fecha: '2026-12-20' }, NOW).ok, true, 'todos los valores son opcionales');
  assert.equal(a.inbody({ fecha: '2026-12-30', peso: 80 }, NOW).ok, false, 'futuro');
  assert.equal(a.inbody({ fecha: '', peso: 80 }, NOW).ok, false, 'sin fecha');
  for (const bad of [{ peso: 10 }, { pbf: 75 }, { smm: -4 }, { vfl: 0 }, { tbw: NaN }, { bfm: 500 }]) {
    const r = a.inbody({ fecha: '2026-12-20', ...bad }, NOW); assert.equal(r.ok, false, JSON.stringify(bad)); assert.ok(r.error);
  }
});

test('T1460-4 US Navy sigue igual: referencias de T1452 sin cambios', () => {
  const a = loadCalc();
  assert.deepEqual({ ...a.navy({ sexo: 'hombre', estatura: 180, cuello: 38, cintura: 85 }) }, { ok: true, pbf: 16.1 });
  assert.deepEqual({ ...a.navy({ sexo: 'mujer', estatura: 165, cuello: 32, cintura: 72, cadera: 98 }) }, { ok: true, pbf: 27.4 });
});

test('T1460-5 guardado US Navy: valida fecha/extras, edita por ts y conserva push + lectura-modificacion-escritura', () => {
  const save = block(COACH, 'async function _navySave(clientId)', 'window._navySave = _navySave;');
  assert.ok(save.includes('_navyCheckDate(i.fecha)') && save.includes('_navyCheckExtras(i)'));
  assert.ok(save.includes('Object.assign(entry, xchk.values)'));
  assert.ok(save.includes('existing.findIndex(x => x && x.ts === i.editTs)'));
  assert.ok(save.includes('entry.ts = i.editTs') && save.includes('entry.editado = Date.now()'), 'la edicion conserva el ts y marca editado');
  assert.ok(save.includes('existing.push(entry)') && save.includes("updateDoc(ref, { navyResults: existing })"));
  assert.ok(!/inbodyResults/.test(save), 'no toca inbodyResults');
  assert.ok(save.includes('Ya hay una medición con esa fecha'), 'avisa de fecha repetida');
  assert.ok(save.indexOf('_navyCheckDate') < save.indexOf('_savingNavy = true'), 'valida antes de bloquear el guardado');
});

test('T1460-6 InBody guardado: valida antes de escribir', () => {
  const save = block(COACH, 'async function _inbodySave(clientId)', 'window._inbodySave = _inbodySave;');
  assert.ok(save.includes('_inbodyCheck(entry)'));
  assert.ok(save.indexOf('_inbodyCheck(entry)') < save.indexOf('updateDoc('), 'valida antes de updateDoc');
  assert.ok(!save.includes('toISOString().slice(0,10)'));
});

test('T1460-7 interfaz: edicion, tendencia y extras con 44 px y texto >=11 px', () => {
  const ui = block(COACH, 'function _renderClientTabMediciones(cont)', 'function _navyRead()');
  assert.ok(ui.includes('_navyEdit(') && ui.includes('Editar esta medición') && ui.includes('aria-label="Editar esta medición"'));
  assert.ok(ui.includes('_inbodySparklineSVG(vals, 140, 44'), 'tendencia con sparkline');
  assert.ok(ui.includes('role="img" aria-label="Tendencia de'), 'tendencia accesible');
  assert.ok(ui.includes('PERÍMETROS ADICIONALES') && ui.includes('_NAVY_EXTRAS.map'));
  assert.ok(ui.includes('id="navyFormPanel"') && ui.includes('id="navy_editTs"'));
  assert.ok(!/font-size:\s*(?:[0-9]|10)(?:\.\d+)?px/.test(ui), 'sin fuentes menores de 11 px');
  const buttons = ui.match(/<button[^>]*>/g) || [];
  assert.ok(buttons.length >= 7);
  for (const b of buttons) assert.ok(/min-height:44px/.test(b), 'botón sin 44 px: ' + b.slice(0, 90));
  assert.ok(!/\$\{(?:latest|r)\.nota\}/.test(ui), 'ninguna nota sin escapar');
  for (const x of ['pecho', 'brazo', 'antebrazo', 'muslo', 'pantorrilla']) assert.ok(COACH.includes("['" + x + "',"), x);
});

test('T1460-8 InBody: botones principales con 44 px', () => {
  const ui = block(COACH, 'function _renderClientTabInBody(cont)', 'var _savingInbody');
  for (const t of ['+ Agregar medición</button>', 'Guardar medición</button>']) {
    const i = ui.indexOf(t); assert.ok(i > 0, t);
    const open = ui.lastIndexOf('<button', i);
    assert.ok(/min-height:44px/.test(ui.slice(open, i)), t);
  }
});

test('T1460-9 edicion: _navyEdit precarga, abre el formulario y cerrar durante edicion lo reinicia', () => {
  const ed = block(COACH, 'function _navyOpenForm(open)', 'window._navyEdit = _navyEdit;');
  assert.ok(ed.includes("find(x => x && x.ts === ts)"));
  assert.ok(ed.includes("set('editTs', ts)") && ed.includes("'Guardar cambios'"));
  assert.ok(ed.includes('_renderNavyPanel(document.getElementById(\'medicionesNavyPanel\'))'), 'cerrar durante edicion limpia el formulario');
  assert.ok(COACH.includes('window._navyOpenForm = _navyOpenForm'));
});

test('T1460-10 exportación: las nuevas claves viajan dentro de values de us_navy', () => {
  const NORM = require('../assets/client-export/normalize.js');
  const COL = require('../assets/client-export/collect.js');
  const fx = require('./helpers/client-export-fixture.js');
  const db = fx.build();
  db.clients[fx.A1].navyResults = [{ ts: Date.parse('2026-12-01T10:00:00Z'), fecha: '2026-12-01', pbf: 18.2, metodo: 'us_navy', pecho: 101, brazo: 37.5, editado: 1 }];
  return COL.collect(fx.makeIo(db, fx.COACH_A), { clientId: fx.A1, coachUid: fx.COACH_A }).then(raw => {
    const hit = (NORM.normalize(raw, {}).body_metrics || []).filter(x => x.type === 'us_navy');
    assert.equal(hit.length, 1);
    assert.equal(hit[0].values.pecho, 101);
    assert.equal(hit[0].values.brazo, 37.5);
  });
});
