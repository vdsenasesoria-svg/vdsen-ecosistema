#!/usr/bin/env node
'use strict';
// T1262: builds a PRIVATE, navigable HTML gallery from the hosted-gallery output (after) and its --without-ux run (before). Synthetic data only.
// Usage: node scripts/staging/build-gallery-html.cjs --after <dir> --before <dir> --dest <dir>
const fs = require('node:fs'), path = require('node:path');
const a = Object.fromEntries(process.argv.slice(2).reduce((x, v, i, all) => (v.startsWith('--') ? x.concat([[v.slice(2), all[i + 1]]]) : x), []));
const latest = (d) => fs.readdirSync(d).filter((f) => /^hosted-gallery-.*\.json$/.test(f)).map((f) => path.join(d, f)).sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs)[0];
const ev = JSON.parse(fs.readFileSync(latest(a.after), 'utf8'));
fs.mkdirSync(path.join(a.dest, 'img'), { recursive: true });
const find = (root, name) => { for (const sub of fs.readdirSync(root, { withFileTypes: true })) { if (!sub.isDirectory()) continue; for (const d of [sub.name, path.join(sub.name, '')]) { const f = path.join(root, d, name + '.png'); if (fs.existsSync(f)) return f; } } const f = path.join(root, 'failed', name + '.png'); return fs.existsSync(f) ? f : null; };
const copy = (src, dst) => { if (!src) return null; fs.copyFileSync(src, path.join(a.dest, 'img', dst)); return 'img/' + dst; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const BEFORE_AFTER = [['coach-d-01-inicio-sin-plan', 'Coach · Inicio: cola de prioridades'], ['coach-d-02-expediente-plan-activo', 'Coach · Expediente: estado del expediente'], ['coach-d-06-inicio-con-plan', 'Coach · Inicio tras importar plan'], ['client-m-a-03-nutricion', 'Cliente · Nutrición: título sin sufijo interno'], ['client-m-a-11-checkin-semana2-comparativa', 'Cliente · Check-in: comparativa de semanas']];
const pairs = BEFORE_AFTER.map(([n, t]) => ({ t, n, before: copy(find(a.before, n), 'before-' + n + '.png'), after: copy(find(a.after, n), 'after-' + n + '.png') }));
const rows = ev.views.map((v) => ({ ...v, img: copy(find(a.after, v.name), v.name + '.png') }));
const html = `<!doctype html><meta charset="utf-8"><title>VDSEN staging · galería autenticada (privada)</title>
<style>body{font:14px system-ui;background:#0a0a0a;color:#eee;margin:24px}h1,h2{font-weight:800}a{color:#c6ff00}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}.c{background:#141414;border:1px solid #2a2a2a;border-radius:8px;padding:8px}.c img{width:100%;border-radius:4px}.p{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:28px}.p img{width:100%;border:1px solid #2a2a2a}small{color:#999}code{color:#c6ff00}</style>
<h1>Galería autenticada · staging hospedado</h1>
<p>Entorno <code>${esc(ev.base)}</code> · ${esc(ev.startedAt)} · ${ev.views.length} vistas acreditadas, ${ev.failures.length} rechazadas. Cada captura pasó el verificador: sin pantalla de login, identidad de sesión esperada (sintética), ruta/pestaña, elementos característicos visibles, sin errores de consola y distinta de las demás. Datos 100 % sintéticos; privado, no publicar.</p>
<p><b>Veredicto:</b> ${esc(ev.verdict)} · Auditoría de caché del dispositivo: ${esc(JSON.stringify(ev.cacheAudit))}</p>
<nav>${['Antes / después', 'Todas las vistas', 'Manifiesto'].map((x, i) => `<a href="#s${i}">${x}</a>`).join(' · ')}</nav>
<h2 id="s0">Antes / después</h2>${pairs.map((p) => `<h3>${esc(p.t)}</h3><div class="p"><div><small>ANTES (módulos UX bloqueados)</small>${p.before ? `<img src="${p.before}" loading="lazy">` : '<p>sin captura</p>'}</div><div><small>DESPUÉS</small>${p.after ? `<img src="${p.after}" loading="lazy">` : '<p>sin captura</p>'}</div></div>`).join('')}
<h2 id="s1">Todas las vistas</h2><div class="grid">${rows.map((r) => `<div class="c"><a href="${r.img}"><img src="${r.img}" loading="lazy"></a><div><b>${esc(r.name)}</b><br><small>${esc(r.app)} · ${esc(r.viewport ? r.viewport.w + '×' + r.viewport.h : '')} · ${esc(r.tab || r.view || '')}</small></div></div>`).join('')}</div>
<h2 id="s2">Manifiesto</h2><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>vista</th><th>app</th><th>pestaña</th><th>sha256</th></tr>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.app)}</td><td>${esc(r.tab || '')}</td><td><code>${esc(r.sha256.slice(0, 16))}</code></td></tr>`).join('')}</table>`;
fs.writeFileSync(path.join(a.dest, 'index.html'), html);
fs.copyFileSync(latest(a.after), path.join(a.dest, 'manifest.json'));
console.log('gallery', rows.length, 'views;', pairs.filter((p) => p.before && p.after).length, 'before/after pairs ->', path.join(a.dest, 'index.html'));
