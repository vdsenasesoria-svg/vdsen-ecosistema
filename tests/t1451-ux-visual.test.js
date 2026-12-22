'use strict';
// T1451 UX (visual pass): readability, touch size, one palette, brand type, visible disabled state. CSS/markup only: no handler or data path.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const CLIENT = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
const both = [['coach', COACH], ['client', CLIENT]];
const count = (s, re) => (s.match(re) || []).length;

test('V0: the pass left no template placeholder behind (a literal $1 in CSS silently invalidates the rule)', () => {
  for (const [n, s] of both) { assert.equal(count(s, /(font-size|color|font-family):\$1/g), 0, n + ' placeholder'); assert.ok(count(s, /font-size:11px/g) > 100, n + ' real 11px rules exist'); }
});

test('V1: no text smaller than 11px in either app', () => {
  for (const [n, s] of both) assert.equal(count(s, /font-size:\s*(9|9\.5|10|10\.5)px/g), 0, n + ' inline/CSS font-size');
  assert.equal(count(COACH, /text-\[(9|10)px\]/g), 0, 'coach tailwind arbitrary sizes');
});

test('V2: one lime, no retired gold', () => {
  for (const [n, s] of both) {
    assert.equal(count(s, /#C4FF00/gi), 0, n + ' stray lime');
    assert.equal(count(s, /#C8A54A/gi), 0, n + ' retired gold');
    assert.equal(count(s, /rgba\(200,\s?165,\s?74/g), 0, n + ' retired gold tint');
  }
});

test('V3: Coach status palette collapsed and brand type only', () => {
  assert.equal(count(COACH, /#(?:FF4444|E05555|EF4444|FF6060|C94A3A|22C55E|3A9460|6ACC7E|FF8844|F0A500|E0A020|F59E0B)\b/gi), 0);
  assert.equal(count(COACH, /JetBrains Mono/g), 0);
  assert.equal(count(COACH, /font-family:\s*monospace/g), 0);
});

test('V4: dim gray text no longer used for reading text', () => {
  assert.equal(count(COACH, /(?<![-\w])color:\s*#(?:555|666)(?:555|666)?\b/gi), 0, 'coach #555/#666 text');
  assert.equal(count(CLIENT, /(?<![-\w])color:\s*var\(--ink\)/g), 0, 'client --ink as text color');
  assert.ok(/--red:#D0645A/.test(CLIENT), 'client error red legible on dark');
});

test('V5: disabled state, 44px touch targets (coarse pointers) and reduced motion exist', () => {
  for (const [n, s] of both) assert.ok(/<style id="vdsen-ux-visual">[\s\S]*button:disabled[\s\S]*opacity:\.45[\s\S]*<\/style>/.test(s), n + ' disabled style');
  assert.ok(/@media \(pointer:coarse\)\{\.btn-primary,\.btn-secondary,\.btn-danger,\.btn-ghost\{min-height:44px!important\}\}/.test(COACH));
  assert.ok(/@media \(prefers-reduced-motion:reduce\)/.test(COACH));
  for (const [n, s] of both) { const i = s.indexOf('<style id="vdsen-ux-visual">'); assert.ok(i > 0 && i < s.indexOf('<body'), n + ' block inside the document head'); }
});
