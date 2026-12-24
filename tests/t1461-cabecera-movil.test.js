'use strict';
// T1461: el hallazgo 10 de la revision visual movil que T1458 no pudo reproducir a 375 px: a 320 px la accion secundaria de la cabecera del Coach
// ("Ver pendientes") caia sola a una 2a fila, mas baja y con otra fuente que "+ Nuevo cliente". Solo CSS: ningun manejador ni dato cambia.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const mobile = (() => { const i = COACH.indexOf('@media (max-width: 768px) {'); assert.ok(i > 0); const j = COACH.indexOf('/* ── BOTTOM NAV MOBILE', i); assert.ok(j > i); return COACH.slice(i, j); })();

test('T1461-1 cabecera de pagina: acciones en cuadricula de dos columnas dentro del bloque movil', () => {
  assert.match(mobile, /\.vdsen-page-header > \.flex \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); gap: 8px; width: 100%; \}/);
});

test('T1461-2 con tres acciones la primera ocupa todo el ancho; una sola tambien', () => {
  assert.match(mobile, /\.vdsen-page-header > \.flex > :first-child:nth-last-child\(3\), \.vdsen-page-header > \.flex > :only-child \{ grid-column: 1 \/ -1; \}/);
});

test('T1461-3 primario y secundario comparten ancho, fuente y relleno (antes 14 px contra 12 px)', () => {
  assert.match(mobile, /\.vdsen-page-header > \.flex > \.btn-primary, \.vdsen-page-header > \.flex > \.btn-secondary \{ width: 100%; font-size: 13px; line-height: 1\.2; padding-left: 10px; padding-right: 10px; \}/);
});

test('T1461-4 la regla no toca escritorio y respeta el objetivo tactil de 44 px', () => {
  const before = COACH.slice(0, COACH.indexOf('@media (max-width: 768px) {'));
  assert.ok(!/\.vdsen-page-header > \.flex/.test(before), 'solo dentro del bloque movil');
  assert.match(mobile, /\.btn-primary, \.btn-secondary, \.btn-danger \{ min-height: 44px; \}/);
});

test('T1461-5 las cabeceras con acciones siguen usando el contenedor .flex directo (el selector las alcanza)', () => {
  const n = (COACH.match(/<div class="vdsen-page-header">[\s\S]{0,400}?<div class="flex gap-2 flex-wrap">/g) || []).length;
  assert.ok(n >= 3, 'inicio, clientes y fichas: ' + n);
});
