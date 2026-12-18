'use strict';
// T1087: guards for the compiled static Tailwind stylesheet of the Coach. The byte-for-byte drift gate runs in the Coach list e2e (it installs the pinned Tailwind);
// these dependency-free checks pin the page contract that the real-browser A/B measurement found necessary.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'vdsen-coach.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'assets/ux/vdsen-coach-tailwind.css'), 'utf8');
const head = html.slice(html.indexOf('<head>'), html.indexOf('</head>'));

test('T1087-1 the Coach no longer loads the Tailwind Play CDN and links the static stylesheet', () => {
  assert.equal(/cdn\.tailwindcss\.com/.test(html), false);
  assert.equal((head.match(/<link rel="stylesheet" href="assets\/ux\/vdsen-coach-tailwind\.css">/g) || []).length, 1);
});
test('T1087-2 the static stylesheet is the LAST style in <head>, where the CDN used to inject its own (utilities must keep beating same-specificity component rules)', () => {
  const at = head.indexOf('assets/ux/vdsen-coach-tailwind.css');
  const others = [...head.matchAll(/<link rel="stylesheet" href="[^"]+">|<style[\s>]/g)].filter(m => m.index !== head.lastIndexOf('<link', at));
  assert.ok(others.length >= 3, 'the page has other stylesheets');
  assert.ok(others.every(m => m.index < at), 'no stylesheet or <style> after the Tailwind link');
});
test('T1087-3 the stylesheet is minified, carries the preflight reset and the Coach identity utilities, and stays small', () => {
  assert.ok(css.length > 5000 && css.length < 60000, String(css.length));
  assert.equal(css.includes('\n\n'), false);
  assert.ok(/\*,:after,:before\{[^}]*box-sizing:border-box/.test(css) || /box-sizing:border-box/.test(css), 'preflight');
  for (const cls of ['.hidden{', '.flex{', '.grid{', '.text-sm{', '.rounded-lg{']) assert.ok(css.includes(cls), cls);
});
test('T1087-4 no JavaScript of the Coach composes Tailwind class names dynamically (a static build cannot see them)', () => {
  const files = ['vdsen-coach.html'].concat(fs.readdirSync(path.join(root, 'assets')).filter(f => /^(coach-.*|sra-context|renewals|engine-diagnostics|exercise-visual-.*|progression-.*|equipment-.*)\.js$/.test(f)).map(f => 'assets/' + f));
  const prefix = /['"`](?:bg|text|border|ring|from|to|via|p|px|py|m|mx|my|w|h|gap|rounded|shadow|opacity|space-x|space-y|divide|fill|stroke|z)-['"`]\s*\+/;
  for (const f of files) assert.equal(prefix.test(fs.readFileSync(path.join(root, f), 'utf8')), false, f + ' builds a utility class by concatenation');
});
test('T1087-5 the stylesheet is part of the served product and of the candidate list', () => {
  const dp = require('../scripts/release/deployed-product.cjs');
  assert.ok([...dp.SERVED].includes('assets/ux/vdsen-coach-tailwind.css'));
  assert.ok([...dp.CANDIDATE_ONLY].includes('assets/ux/vdsen-coach-tailwind.css'));
});
