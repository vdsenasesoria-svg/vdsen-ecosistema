'use strict';
// Lean set card: routine detail waits behind "Ver más" in its own place; what changes how the set is done stays in sight.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const vm = require('node:vm');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8').replace(/\r\n/g, '\n');
const fn = (head) => { const a = SRC.indexOf(head); assert.ok(a >= 0, head); return SRC.slice(a, SRC.indexOf('\n}\n', a) + 3); };

test('Ver más hides by default, opens its own exercise only and stays open across re-renders', () => {
  const boxes = { '0_0': [{ hidden: true }, { hidden: true }], '0_1': [{ hidden: true }] };
  const btn = { attrs: {}, firstChild: { textContent: 'Ver más' }, setAttribute(k, v) { this.attrs[k] = v; } };
  const ctx = { window: {}, document: { querySelectorAll: (q) => boxes[q.match(/data-x="(.+)"/)[1]], getElementById: () => btn } };
  vm.runInNewContext('var _exMoreOpen = {};\n' + SRC.slice(SRC.indexOf('function _xmOpen(di, ei)'), SRC.indexOf('window.toggleExMore = toggleExMore;')) + 'this.open = _xmOpen; this.xm = _xm; this.toggle = toggleExMore;', ctx);
  assert.match(ctx.open(0, 0), /data-x="0_0" hidden>$/);
  assert.equal(ctx.xm(0, 0, ''), '', 'nothing to hide, no empty box');
  ctx.toggle(0, 0);
  assert.deepEqual(boxes['0_0'].map((b) => b.hidden), [false, false]);
  assert.equal(boxes['0_1'][0].hidden, true);
  assert.equal(btn.attrs['aria-expanded'], 'true');
  assert.doesNotMatch(ctx.open(0, 0), /hidden/, 're-render keeps it open');
  ctx.toggle(0, 0);
  assert.equal(boxes['0_0'][0].hidden, true);
});

test('numbers of an applied adjustment live in the structure; a safety signal and the reference without grey values are never hidden', () => {
  const card = fn('function _buildExCard(');
  assert.ok(card.includes('(_isActive && (!_ovEff || _oneBlock) ? _xm(di, ei, _setTargetHtml) : _setTargetHtml)+'), 'the per-set copy of the target waits behind Ver más');
  assert.ok(card.includes("(_isActive && _oneTap ? _xmOpen(di, ei) : '<div>')+"), 'the reference is hidden only when the grey values already show the load');
  assert.ok(card.includes("var _quietAuthority = (_oneBlock || !(_authority && _authority.applied)) && !((_authority && _authority.reasons) || []).some(function(x) { return /SAFETY|PAIN/.test(x); });"), 'an adjustment the structure does not show, or a safety reason, stays in sight');
});

test('the set header carries series x of y and this set goal; the form itself is never behind Ver más', () => {
  const card = fn('function _buildExCard(');
  assert.ok(card.includes("' '+(s+1)+' de '+numSeries+_setSubLabel"));
  assert.ok(card.includes('data-quick-target="1"'));
  for (const piece of ['sp-fields', 'aria-label="RIR real"', 'set-save-primary']) assert.ok(!new RegExp('_xm(Open)?\\(di, ei[^\\n]*' + piece).test(card), piece);
});

test('nothing to change reads as keeping the load, not as blocked; a safety signal is never relabelled', () => {
  const ctx = { _escHTml: (x) => x, _ruleReason: () => '', _fmtLoadForUi: (x) => x };
  vm.runInNewContext(fn('function _seriesAuthorityHtml(view, si)') + 'this.f = _seriesAuthorityHtml;', ctx);
  const view = (reasons) => ({ state: 'BLOCKED', reasons, applied: false });
  const keep = ctx.f(view(['NUMERIC_ACTIVATION_DISABLED', 'NO_ADJUSTMENT_NEEDED']), 0);
  assert.match(keep, /SE MANTIENE TU CARGA/);
  assert.doesNotMatch(keep, /BLOQUEADO/);
  assert.match(ctx.f(view(['NO_ADJUSTMENT_NEEDED', 'PAIN_SIGNAL']), 0), /BLOQUEADO[\s\S]*seguridad/);
  assert.match(ctx.f(view(['INSUFFICIENT_EVIDENCE']), 0), /BLOQUEADO/);
});

