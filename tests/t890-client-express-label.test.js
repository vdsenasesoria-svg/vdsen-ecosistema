'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const src = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
const fn = src.match(/function _expressTargetLabel\(overlay\) \{[\s\S]*?\n\}/)[0];

test('express target distinguishes coach prescription from confirmed effective overlay', () => {
  const ctx = {}; vm.runInNewContext(fn + '; this.render = _expressTargetLabel;', ctx);
  assert.equal(ctx.render(null), 'OBJETIVO COACH');
  assert.equal(ctx.render({ dimension: 'REPS' }), 'OBJETIVO VDSEN APLICADO');
  const card = src.slice(src.indexOf('function _buildExCard('), src.indexOf('function _buildExCard(') + 60000);
  assert.match(card, /_expressTargetLabel\(_ovEff\)/);
  assert.match(card, /_resolveOverlayForExercise/);
});

test('historical week is labeled as a view, not current execution', () => {
  assert.match(src, /CURRENT_WEEK<REAL_WEEK \|\| isDone \|\| _isPartialClosed \|\| _isSkipped \? 'HISTORIAL · ' : 'SESIÓN SELECCIONADA · '/);
});
