'use strict';
// T1455 · official VDSEN logos in both apps and in the PDFs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const coach = read('vdsen-coach.html');
const cliente = read('vdsen-cliente.html');

test('T1455-1 both logo variants exist, are pure vector and carry the brand colours', () => {
  const dark = read('assets/brand/vdsen-logo-oscuro.svg');
  const light = read('assets/brand/vdsen-logo-claro.svg');
  for (const t of [dark, light]) {
    assert.match(t, /viewBox="211 164 1755 403"/);
    assert.ok(!/<script|<image|href=|<style|onload/i.test(t), 'no scripts, images, links or styles');
    assert.ok(/#C6FF00/i.test(t), 'lime accent');
  }
  assert.ok(/#F4F4F0/i.test(dark) && !/#0A0A0A/i.test(dark), 'dark-background logo has light letters');
  assert.ok(/#0A0A0A/i.test(light) && !/#F4F4F0/i.test(light), 'light-background logo has dark letters');
  assert.ok(fs.existsSync(path.join(root, 'assets/brand/vdsen-disciplina-fondo-oscuro.svg')), 'original artwork kept');
  assert.ok(fs.existsSync(path.join(root, 'assets/brand/vdsen-disciplina-fondo-claro.svg')));
});

test('T1455-2 the Coach shows the official logo in sidebar, mobile header and login', () => {
  const n = coach.split('/assets/brand/vdsen-logo-oscuro.svg').length - 1;
  assert.ok(n >= 3, 'sidebar + mobile header + login use the logo (found ' + n + ')');
  assert.ok(!/>VDSEN<span style="display:inline-block;width:[67]px;height:[67]px;background:var\(--accent\)/.test(coach), 'old typeset wordmark gone');
});

test('T1455-3 the Cliente uses the vector logo on login (dark/light) and in the header', () => {
  assert.match(cliente, /class="vd-brand vd-on-dark" src="assets\/brand\/vdsen-logo-oscuro\.svg"/);
  assert.match(cliente, /class="vd-brand vd-on-light" src="assets\/brand\/vdsen-logo-claro\.svg"/);
  assert.match(cliente, /\.brand-word\{[^}]*vdsen-logo-oscuro\.svg/);
  assert.match(cliente, /:root\.light-mode \.brand-word\{[^}]*vdsen-logo-claro\.svg/);
  assert.ok(!/<img class="vd-brand" src="assets\/vdsen-logo-official\.jpg"/.test(cliente), 'login no longer uses the JPG');
});

test('T1455-4 the PDFs draw the logo with a text fallback, on the right background', () => {
  for (const [name, src] of [['coach', coach], ['cliente', cliente]]) {
    assert.match(src, /_vdsenLogoPrep/, name + ' preloads the raster');
    assert.match(src, /_vdsenLogoDraw\(\w+, ?'claro'/, name + ' light logo on light paper');
  }
  assert.match(coach, /_vdsenLogoDraw\(doc, 'oscuro'/, 'mesocycle report: dark band => light letters');
  assert.match(coach, /_vdsenLogoDraw\(pdf, 'oscuro'/, 'integral report cover: dark band => light letters');
  assert.match(cliente, /_vdsenLogoDraw\(doc,'claro'/, 'client plan PDF header on light paper');
  assert.ok(!/doc\.text\('VDSEN — Reporte de Mesociclo'/.test(coach), 'old dark-on-dark title removed');
});

test('T1455-5 the logos are precached and registered as served product assets', () => {
  const sw = read('sw.js');
  assert.ok(sw.includes("'/assets/brand/vdsen-logo-oscuro.svg'") && sw.includes("'/assets/brand/vdsen-logo-claro.svg'"));
  const dp = read('scripts/release/deployed-product.cjs');
  assert.ok(dp.includes("'assets/brand/vdsen-logo-oscuro.svg'") && dp.includes("'assets/brand/vdsen-logo-claro.svg'"));
});
