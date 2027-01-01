'use strict';
// T1496 — fixes from the Client and Coach audit: wording, layout and display only (no loads, sets, progression or stored data).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const CLIENT = read('vdsen-cliente.html');
const COACH = read('vdsen-coach.html');

function fnSource(src, decl) {
  const start = src.indexOf(decl);
  assert.ok(start >= 0, 'not found: ' + decl);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('unbalanced: ' + decl);
}
const between = (src, from, to) => {
  const a = src.indexOf(from), b = src.indexOf(to, a);
  assert.ok(a >= 0 && b > a, 'block not found: ' + from);
  return src.slice(a, b);
};

test('T1496-1 "Día 1 - Empuje" is titled "Empuje" everywhere the day word is removed', () => {
  const lines = CLIENT.split('\n').filter(l => /\.replace\(\/\^\((SESI|SESION|DÍA)/.test(l));
  assert.ok(lines.length >= 5, 'title cleanups found: ' + lines.length);
  for (const line of lines) {
    const regexes = [...line.matchAll(/\.replace\((\/\^\((?:SESI|SESION|DÍA)[\s\S]*?\/i)\s*,/g)].map(m => vm.runInNewContext(m[1]));
    assert.ok(regexes.length, line.trim().slice(0, 80));
    const clean = label => regexes.reduce((s, re) => s.replace(re, ''), label).trim();
    assert.equal(clean('Día 1 - Empuje'), 'Empuje', line.trim().slice(0, 80));
    assert.equal(clean('Día 2: Tirón'), 'Tirón', line.trim().slice(0, 80));
  }
});

test('T1496-2 macro percentages are shares of calories, not of grams', () => {
  const block = between(CLIENT, 'const kcalMacros =', 'const macroPanel');
  const out = vm.runInNewContext(block + ';[pctP, pctC, pctG]', { prot: '170', carb: '320', gras: '70', Math });
  assert.deepEqual([...out], [26, 50, 24]);
});

test('T1496-3 the plan total is not presented as eaten', () => {
  assert.doesNotMatch(CLIENT, /EN RANGO|Real <strong>/);
  assert.match(CLIENT, /las comidas de tu plan suman/);
});

test('T1496-4 one window per opening and no cardio in the weekly check-in', () => {
  assert.match(CLIENT, /if \(!_askPhone\) showWhatsNew\(\);/);
  assert.doesNotMatch(CLIENT, /_ciOptionalNumber\('cardio_min'/);
  const shows = (adv, week) => vm.runInNewContext(fnSource(CLIENT, 'function _ciShowsPosing(') + ';_ciShowsPosing(week)', { CLIENT_ADVANCED: adv, week });
  assert.equal(shows(null, {}), false);
  assert.equal(shows({ competitivePhysique: {} }, {}), true);
  assert.equal(shows({ posing: {} }, {}), true);
  assert.equal(shows(null, { posing_min: 30 }), true, 'minutes already logged stay editable');
});

test('T1496-5 the help names only what the app shows today', () => {
  const help = between(CLIENT, 'function showFAQModal()', 'Problemas comunes');
  assert.doesNotMatch(help, /MARCAR COMPLETA|Ajustar|🔄 Cambiar|\(1-10\)|ICS, RPE|dorado|naranja/);
  assert.match(help, /Mal, Regular o Bien/);
  assert.doesNotMatch(CLIENT, /Índice de Calidad de Serie \(1–10\)|¿CÓMO CALIFICAR CADA SERIE\?|la referencia no es una progresión/);
});

test('T1496-6 every nutrition reason has words for the Coach', () => {
  const decide = fnSource(COACH, 'function _decideNutrition');
  const codes = [...decide.matchAll(/reasons\.push\('([a-z_]+)'\)/g)].map(m => m[1]);
  codes.push('adherence_insufficient_data', 'adherence_low');
  assert.ok(codes.length >= 10);
  const labels = between(COACH, 'const _NUTRI_REASON272 = {', '};');
  for (const code of codes.filter(c => !c.endsWith('_'))) assert.match(labels, new RegExp('\\b' + code + ':'), code);
});

test('T1496-7 internal wording is gone from the Coach', () => {
  assert.doesNotMatch(COACH, /Lectura raíz activa|Fuente de lectura|patch de fichas|Inmutables por diseño|Documento técnico VDSEN en Firestore/);
  assert.match(COACH, /straight: 'Normal'/);
});

test('T1496-8 the catalogue shows two names and a count, search match first, rows in pages', () => {
  const short = (names, term) => vm.runInNewContext(fnSource(COACH, 'function _shortNames(') + ';_shortNames(names, term)', { names, term, Number, String });
  assert.equal(short(['A', 'B'], ''), 'A, B');
  assert.equal(short(['A', 'B', 'C'], ''), 'A, B y +1 nombre');
  assert.equal(short(['A', 'B', 'C', 'Press Z'], 'press'), 'Press Z, A y +2 nombres');
  assert.match(COACH, /const _CATALOG_PAGE = 100;/);
  assert.match(COACH, /Mostrar más \(/);
});

test('T1496-9 on a phone the plan editor opens one exercise at a time with named buttons', () => {
  assert.match(COACH, /\.exrow-item:not\(\.exrow-open\) > :not\(\.exrow-head\) \{ display: none !important; \}/);
  for (const label of ['Subir', 'Bajar', 'Sustituir', 'Eliminar']) assert.ok(COACH.includes('<span class="exbtn-lbl">' + label + '</span>'), label);
  const row = fields => ({ querySelector: sel => { const k = sel.match(/data-field="(\w+)"/)[1]; return k in fields ? { value: fields[k] } : null; } });
  const summary = fields => vm.runInNewContext(fnSource(COACH, 'function _exRowSummary(') + ';_exRowSummary(row)', { row: row(fields) });
  assert.equal(summary({ sets: '3', reps: '8', rir: '0' }), '3 × 8 · RIR 0');
  assert.equal(summary({ sets: '3', reps: '', rir: '2' }), '3 × mix · RIR 2');
  assert.equal(summary({ extype: 'cardio' }), 'Cardio');
});
