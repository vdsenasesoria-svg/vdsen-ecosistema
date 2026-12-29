'use strict';
// T1481: la App Coach en el telefono deja a la vista lo de uso diario. Nada se elimina: lo duplicado se oculta y lo ocasional queda a un toque.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
const block = (from, to) => { const i = COACH.indexOf(from); assert.ok(i >= 0, from); const j = COACH.indexOf(to, i); assert.ok(j > i, to); return COACH.slice(i, j); };
const mobile = block('/* T1481:', '/* ── BOTTOM NAV MOBILE');
const actions = block('<details id="clientMoreActions"', '<div class="vdsen-tab-bar"');

test('T1481-1 los ocultamientos viven solo en el bloque de telefono', () => {
  assert.match(mobile, /@media \(max-width: 768px\)/);
  for (const sel of ['#clientModal #clientNavBar', '#inicio .vdsen-page-header > .flex', '#clientes .vdsen-page-header > .flex > .btn-primary',
    '#dashSummary .vdsen-kpi-grid', '#pendientes .vdsen-page-header [onclick="copyFichaLink()"]']) assert.ok(mobile.includes(sel), sel);
});

test('T1481-2 lo oculto conserva otra via: + de la cabecera, barra inferior y Fichas publicas', () => {
  assert.match(COACH, /onclick="createClientModal\(\)" aria-label="Nuevo cliente"/);
  assert.match(COACH, /data-section="pendientes"/);
  assert.ok(COACH.split('onclick="copyFichaLink()"').length > 2, 'el link de ficha sigue en otra pantalla');
});

test('T1481-3 en el expediente quedan a la vista WhatsApp, Copiar expediente y Avisar plan', () => {
  const head = block('<p class="text-sm text-[#888]">${_escH(c.email', '<details id="clientMoreActions"');
  for (const fn of ['sendCustomWhatsApp', '_vdsenCopyExpedienteForGenerator', 'notifyPlanReady']) assert.ok(head.includes(fn), fn);
  for (const fn of ['editClientInfo', 'generateAccessMessage', 'clientEngineDiag']) assert.ok(!head.includes(fn), fn);
});

test('T1481-4 editar, acceso, onboarding y diagnostico siguen en «Más acciones»', () => {
  assert.match(actions, /editClientInfo\('\$\{clientId\}'\)/);
  assert.match(actions, /generateAccessMessage\('\$\{clientId\}'\)/);
  assert.match(actions, /generateAccessMessage\('\$\{clientId\}','onboarding'\)/);
  assert.match(actions, /<details id="clientEngineDiag"/);
});

test('T1481-5 Expediente TXT vive en el menu ⋯', () => {
  const menu = block('<div id="modalMoreMenu"', '<div id="clientNavBar"');
  assert.ok(menu.includes('id="modalExpedienteTxtBtn"'));
});

test('T1481-6 un bloque de Inicio sin pendientes no se dibuja', () => {
  assert.match(COACH, /const _opBlock = \(title, itemsHtml, borderCss\) => itemsHtml \? `/);
  assert.ok(!COACH.includes('Sin actualizaciones periódicas pendientes.'));
});
