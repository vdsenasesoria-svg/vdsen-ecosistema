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
vm.runInNewContext(extract('_expressTargetLabel') + '\n' + extract('_expressTargetHtml') + '\n' + extract('_sessionViewLabel') + '\nthis.target = _expressTargetHtml; this.session = _sessionViewLabel;', ctx);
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
  assert.equal(ctx.session(3, 2, 'NOT_STARTED'), 'SESIÓN SELECCIONADA · ');
  assert.match(src, /_sessionViewLabel\(CURRENT_WEEK, REAL_WEEK, _lifecycleState\)/);
  assert.match(src, /_expressTargetHtml\(_ovEff, repsTarget, baseRIR\)/);
});
