#!/usr/bin/env node
'use strict';
// T1087: A/B visual-equivalence measurement for the Coach page. Baseline = the page as published (Tailwind Play CDN, real network for that host only);
// candidate = the page with the compiled static stylesheet. For (1) every element already in the page (including hidden sections and modals) and
// (2) one probe element per class token found in the Coach sources (covers the markup that JavaScript builds later), the computed style is compared
// property by property. Measurement tool, not a CI gate: it needs network access to the CDN.
// usage: node scripts/coach-static-tailwind-equivalence.cjs [--baseline-html <path>]   (VDSEN_CHROMIUM=<chrome.exe>, NODE_PATH with playwright-core)
const fs = require('node:fs'), http = require('node:http'), path = require('node:path'), { execFileSync } = require('node:child_process');
const repo = path.resolve(__dirname, '..');
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const { chromium } = require('playwright-core');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function serve(root, overrides) {
  return new Promise(res => {
    const s = http.createServer((q, r) => {
      const u = decodeURIComponent(q.url.split('?')[0]); if (overrides[u]) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(overrides[u]); }
      const f = path.join(root, u === '/' ? 'vdsen-coach.html' : u);
      if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
    }).listen(0, '127.0.0.1', () => res(s));
  });
}
const SOURCES = () => ['vdsen-coach.html'].concat(fs.readdirSync(path.join(repo, 'assets'), { recursive: true }).map(String).filter(f => /\.js$/.test(f) && /(^|[\\/])(coach-|exercise-visual-|sra-context|renewals|engine-diagnostics|progression-|equipment-|ux[\\/]vdsen-(coach-ux|photo-comparator)|client-export)/.test(f)).map(f => 'assets/' + f.replace(/\\/g, '/')));
function tokens() {
  const set = new Set();
  for (const f of SOURCES()) for (const m of fs.readFileSync(path.join(repo, f), 'utf8').matchAll(/[A-Za-z0-9_:\/\[\]\.%#!\-]+/g)) { const t = m[0]; if (t.length > 1 && t.length < 60 && /[a-z]/.test(t) && !/^\d/.test(t)) set.add(t); }
  // Measurement artifacts, verified by hand (see docs): "h-2.5" and "w-2" occur only as JS arithmetic ("y+h-2.5"), never as a class, so only the CDN, which generates CSS for
  // whatever the probe carries, styles them (and that changes the probe host's height, hence the "bottom" of the absolutely positioned probes); "spinner" and
  // "ux-skeleton-line" are animated, so their computed transform / background-position depend on the instant of reading.
  ['h-2.5', 'w-2', 'spinner', 'ux-skeleton-line', 'absolute', 'vdsen-nav-count-dot'].forEach(t => set.delete(t));
  return [...set].sort();
}
const PROPS = null; // all computed properties
async function measure(browser, url, toks, cdn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.route(u => !/^http:\/\/127\.0\.0\.1/.test(u.href) && !/^https:\/\/cdn\.tailwindcss\.com/.test(u.href), r => r.abort());
  const p = await ctx.newPage(); await p.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => {});
  if (cdn) await p.waitForFunction(() => window.tailwind || document.querySelector('style[data-tw], style'), null, { timeout: 20000 }).catch(() => {});
  await p.waitForTimeout(cdn ? 2500 : 800);
  const out = await p.evaluate(async (toks) => {
    // Custom properties (--tw-*) are compared by value, not by spelling: the CDN keeps "rgb(59 130 246 / 0.5)" where the minified build keeps "rgba(59,130,246,.5)".
    const norm = v => v.trim().replace(/rgb\((\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\)/g, 'rgba($1,$2,$3,$4)').replace(/\s*,\s*/g, ',').replace(/(^|[^\d])0\./g, '$1.').replace(/\s+/g, ' ');
    const sig = el => { const cs = getComputedStyle(el), o = []; for (const k of cs) { if (/^(animation|transition|-webkit-(?!text))/.test(k)) continue; const v = cs.getPropertyValue(k); o.push(k + ':' + (k.startsWith('--') ? norm(v) : v)); } return o; };
    const existing = {}; let i = 0;
    document.querySelectorAll('body *').forEach(el => { if (/^(SCRIPT|STYLE|LINK|META|TITLE|HEAD)$/.test(el.tagName)) return; existing[(el.id ? '#' + el.id : el.tagName + '[' + (i++) + ']') + '|' + (el.getAttribute('class') || '')] = sig(el).join(';'); });
    const host = document.createElement('div'); host.id = '__probe'; host.style.cssText = 'position:absolute;left:0;top:0;width:400px'; document.body.appendChild(host);
    const probes = {}; const els = toks.map(t => { const d = document.createElement('div'); d.className = t; host.appendChild(d); return [t, d]; });
    await new Promise(r => setTimeout(r, window.tailwind ? 2500 : 300));
    for (const [t, d] of els) probes[t] = sig(d).join(';');
    return { existing, probes };
  }, toks);
  await ctx.close(); return out;
}
(async () => {
  const toks = tokens(); const baseHtmlPath = arg('--baseline-html');
  const candidate = fs.readFileSync(path.join(repo, 'vdsen-coach.html'), 'utf8');
  if (!candidate.includes('assets/ux/vdsen-coach-tailwind.css')) throw new Error('candidate does not use the static stylesheet');
  const baseline = baseHtmlPath ? fs.readFileSync(baseHtmlPath, 'utf8') : execFileSync('git', ['show', 'origin/codex/client-app-next:vdsen-coach.html'], { cwd: repo, maxBuffer: 1 << 28 }).toString();
  if (!baseline.includes('cdn.tailwindcss.com')) throw new Error('baseline does not use the CDN');
  const A = await serve(repo, { '/baseline.html': baseline }), B = await serve(repo, {});
  const browser = await chromium.launch(process.env.VDSEN_CHROMIUM ? { executablePath: process.env.VDSEN_CHROMIUM } : {});
  const a = await measure(browser, 'http://127.0.0.1:' + A.address().port + '/baseline.html', toks, true);
  const b = await measure(browser, 'http://127.0.0.1:' + B.address().port + '/vdsen-coach.html', toks, false);
  await browser.close(); A.close(); B.close();
  const diff = (x, y) => { const px = Object.fromEntries(x.split(';').map(s => [s.slice(0, s.indexOf(':')), s])), py = Object.fromEntries(y.split(';').map(s => [s.slice(0, s.indexOf(':')), s])); return Object.keys(Object.assign({}, px, py)).filter(k => px[k] !== py[k]); };
  const rep = { tokens: toks.length, existingBaseline: Object.keys(a.existing).length, existingCandidate: Object.keys(b.existing).length, existingDifferent: [], probesDifferent: [] };
  for (const k of Object.keys(a.existing)) if (b.existing[k] === undefined) rep.existingDifferent.push({ k, why: 'missing in candidate' }); else if (diff(a.existing[k], b.existing[k]).length) rep.existingDifferent.push({ k: k.slice(0, 90), props: diff(a.existing[k], b.existing[k]).slice(0, 6) });
  for (const t of toks) if (diff(a.probes[t], b.probes[t]).length) rep.probesDifferent.push({ token: t, props: diff(a.probes[t], b.probes[t]).slice(0, 6) });
  const props = new Set(); [].concat(rep.existingDifferent, rep.probesDifferent).forEach(d => (d.props || []).forEach(x => props.add(x)));
  const sample = []; for (const k of Object.keys(a.existing).slice(0, 3)) { const pa = a.existing[k].split(';').find(s => s.startsWith('--tw-ring-color')), pb = (b.existing[k] || '').split(';').find(s => s.startsWith('--tw-ring-color')); sample.push([pa, pb]); }
  rep.differingProperties = [...props]; rep.sampleRingColor = sample; rep.existingDifferentCount = rep.existingDifferent.length; rep.probesDifferentCount = rep.probesDifferent.length;
  rep.existingDifferent = rep.existingDifferent.slice(0, 5); rep.probesDifferent = rep.probesDifferent.slice(0, 25);
  console.log(JSON.stringify(rep, null, 1).slice(0, 6000)); process.exit(rep.existingDifferent.length || rep.probesDifferent.length ? 1 : 0);
})().catch(e => { console.error(e.stack || e.message); process.exit(2); });
