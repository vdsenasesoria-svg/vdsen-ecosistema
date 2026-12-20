'use strict';
// T1255-T1258: three previously view-model-only UX modules are now CONSUMED by the real screens. These tests pin (1) that the screens call them,
// (2) that the consuming code is read-only / presentation-only, and (3) the behaviour the screens rely on.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const coach = fs.readFileSync(path.join(root, 'vdsen-coach.html'), 'utf8');
const client = fs.readFileSync(path.join(root, 'vdsen-cliente.html'), 'utf8');
const PQ = require('../assets/ux/vdsen-coach-priorities.js');
const NC = require('../assets/ux/vdsen-nutrition-checkin.js');
const EX = require('../assets/ux/vdsen-coach-expediente-ux.js');

const slice = (src, from, to) => { const a = src.indexOf(from); assert.ok(a >= 0, 'anchor missing: ' + from); const b = src.indexOf(to, a); assert.ok(b > a, 'end anchor missing: ' + to); return src.slice(a, b); };
const WRITES = /\b(setDoc|updateDoc|addDoc|deleteDoc|runTransaction|writeBatch|localStorage\.setItem|indexedDB)\b|fetch\(/;

test('T1255: the Coach home consumes the priority queue and it is read-only', () => {
  const block = slice(coach, '// T1255: the ranked priority queue', 'cont.innerHTML = `');
  assert.match(block, /window\.VDSEN_COACH_PRIORITIES/);
  assert.match(block, /buildPriorityQueue\(prioInput, now\)/);
  assert.match(block, /renderPriorityQueueHtml\(shown\)/);
  assert.doesNotMatch(block, WRITES, 'the priority block must not write anything');
  assert.match(coach, /\$\{prioHtml\}/);
});

test('T1255: priority queue behaviour the home relies on (severity order, archived skipped, no automatic status change)', () => {
  const q = PQ.buildPriorityQueue([
    { id: 'a', displayName: 'A', hasPlan: false, activePlanId: null },
    { id: 'b', displayName: 'B', hasPlan: true, activePlanId: 'p', renewalDueSoon: true },
    { id: 'c', displayName: 'C', archived: true, hasPlan: false },
    { id: 'd', displayName: 'D', hasPlan: true, activePlanId: 'p', lastLogAtMs: 1, hasPendingReview: false },
  ], 1000 * 86400000);
  assert.ok(!q.some((x) => x.clientId === 'c'), 'archived records are never queued');
  assert.ok(q.every((x, i, a) => i === 0 || ['high', 'medium', 'info'].indexOf(a[i - 1].severity) <= ['high', 'medium', 'info'].indexOf(x.severity)));
  assert.ok(q.find((x) => x.kind === 'sin_actividad_reciente' && /solo informativo/.test(x.detail)));
  assert.ok(PQ.renderPriorityQueueHtml([]).includes('Sin asuntos pendientes'));
});

test('T1255: a row opens the same client detail the existing blocks open (no new destination)', () => {
  const handler = slice(coach, 'cont.onclick = (ev) => {', 'cont.innerHTML = `');
  assert.match(handler, /showClientDetail\(cid, opts\)/);
  assert.match(handler, /openImport: 'json'/);
  assert.match(handler, /openRenewal: true/);
  assert.doesNotMatch(handler, WRITES);
});

test('T1256: the client nutrition cards use the client-facing title sanitizer; macros and foods are untouched', () => {
  const block = slice(client, '// T1256: client-facing title', 'var tituloNombre =');
  assert.match(block, /sanitizeClientFacingNutritionTitle\(cm\.titulo\)/);
  assert.doesNotMatch(block, WRITES);
  assert.strictEqual(NC.sanitizeClientFacingNutritionTitle('COMIDA 2 — GAP 3'), 'COMIDA 2');
  assert.strictEqual(NC.sanitizeClientFacingNutritionTitle('DESAYUNO (7:00am)'), 'DESAYUNO (7:00am)');
});

test('T1257: the client check-in tab shows previous vs current week and never saves or recalculates', () => {
  const fn = slice(client, 'function _buildCheckinComparisonCard', 'function renderCheckin()');
  assert.match(fn, /buildCheckinComparison\(prev, cur \|\| \{\}\)/);
  assert.doesNotMatch(fn, WRITES);
  assert.match(client, /\+ _buildCheckinComparisonCard\(sem, d\)/);
  const rows = NC.buildCheckinComparison({ peso: 80, sueno: 7 }, { peso: 79.5 });
  assert.deepStrictEqual(rows.find((r) => r.key === 'peso'), { key: 'peso', label: 'Peso', previous: '80 kg', current: '79.5 kg' });
  assert.strictEqual(rows.find((r) => r.key === 'energia').previous, 'Sin registro previo');
  assert.strictEqual(rows.find((r) => r.key === 'sueno').current, 'Pendiente');
});

test('T1258: the Coach expediente shows state badges derived from already-loaded fields, presentation only', () => {
  const block = slice(coach, '// T1258: expediente state badges', 'body.innerHTML = `');
  assert.match(block, /classifyClientExpedienteStates\(/);
  assert.doesNotMatch(block, WRITES);
  const codes = (c) => EX.classifyClientExpedienteStates(c).map((b) => b.code);
  assert.deepStrictEqual(codes({ activePlanId: 'p' }), ['ACTIVE_PLAN']);
  assert.deepStrictEqual(codes({ hasPlan: false }), ['NO_PLAN']);
  assert.deepStrictEqual(codes({ archived: true, hasPlan: false }), ['ARCHIVED', 'NO_PLAN']);
});

test('T1255-T1258: the consumed modules are loaded by the pages that consume them', () => {
  assert.match(coach, /assets\/ux\/vdsen-coach-priorities\.js/);
  assert.match(coach, /assets\/ux\/vdsen-coach-expediente-ux\.js/);
  assert.match(client, /assets\/ux\/vdsen-nutrition-checkin\.js/);
});
