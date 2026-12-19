// T1196 Local Before/After Visual Gallery (20 Real Browser Screens, Synthetic Data, Zero PII)
import fs from 'node:fs';
import path from 'node:path';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const SCREENS = [
  { id: '01-cliente-inicio', title: '1. Cliente inicio', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab0' },
  { id: '02-cliente-sin-plan', title: '2. Cliente sin plan', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'noPlan' },
  { id: '03-entrenamiento', title: '3. Entrenamiento', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab1' },
  { id: '04-registro-serie', title: '4. Registro de serie', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'setInput' },
  { id: '05-teclado-abierto', title: '5. Teclado abierto', surface: 'cliente', vp: { width: 390, height: 600 }, action: 'kbdFocus' },
  { id: '06-descanso', title: '6. Descanso', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'restBar' },
  { id: '07-historial', title: '7. Historial', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab1' },
  { id: '08-sustituciones', title: '8. Sustituciones', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab1' },
  { id: '09-nutricion', title: '9. Nutrición', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab2' },
  { id: '10-checkin', title: '10. Check-in', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab3' },
  { id: '11-cierre-sesion', title: '11. Cierre de sesión', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'tab4' },
  { id: '12-sin-conexion', title: '12. Estado sin conexión', surface: 'cliente', vp: { width: 390, height: 844 }, action: 'offline' },
  { id: '13-coach-inicio', title: '13. Coach inicio', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'inicio' },
  { id: '14-coach-clientes', title: '14. Coach clientes', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'clientes' },
  { id: '15-coach-expediente', title: '15. Coach expediente', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'expediente' },
  { id: '16-coach-seguimiento', title: '16. Coach seguimiento', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'pendientes' },
  { id: '17-coach-renovaciones', title: '17. Coach renovaciones', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'pendientes' },
  { id: '18-coach-diagnostico', title: '18. Coach diagnóstico visual experimental', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'priorities' },
  { id: '19-coach-comparador', title: '19. Comparador de fotografías experimental', surface: 'coach', vp: { width: 1366, height: 768 }, action: 'comparator' },
  { id: '20-ficha-renovacion', title: '20. Ficha de renovación', surface: 'renovacion', vp: { width: 390, height: 844 }, action: 'open' },
];

async function runGallery() {
  const outRoot = process.env.VDSEN_UX_ARTIFACTS_DIR || path.join(process.cwd(), 'tests', 'antigravity-ux');
  const galDir = path.join(outRoot, 'gallery');
  fs.mkdirSync(galDir, { recursive: true });

  const server = await startUxServer();
  const browser = await launchUxBrowser();
  const fixtures = buildAllFixtures();
  const items = [];

  try {
    for (const s of SCREENS) {
      const ctx = await createUxContext(browser, { origin: server.origin, viewport: s.vp });
      const page = await ctx.newPage();
      await page.addInitScript((f) => { window.__VDSEN_UX_FIXTURES__ = f; }, fixtures);
      const url =
        s.surface === 'cliente'
          ? `${server.origin}/vdsen-cliente.html`
          : s.surface === 'coach'
          ? `${server.origin}/vdsen-coach.html`
          : `${server.origin}/renovacion.html?r=${RENEWAL_TOKENS.open}`;
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(s.surface === 'coach' ? 900 : 700);
      await page.addStyleTag({ url: `${server.origin}/assets/ux/vdsen-product-ux.css` });
      if (s.surface === 'coach') {
        await page.addScriptTag({ url: `${server.origin}/assets/ux/vdsen-coach-priorities.js` });
        await page.addScriptTag({ url: `${server.origin}/assets/ux/vdsen-photo-comparator.js` });
        await page.addScriptTag({ url: `${server.origin}/assets/ux/vdsen-coach-expediente-ux.js` });
      } else if (s.surface === 'cliente') {
        await page.addScriptTag({ url: `${server.origin}/assets/ux/vdsen-workout-flow.js` });
        await page.addScriptTag({ url: `${server.origin}/assets/ux/vdsen-nutrition-checkin.js` });
      }

      await page.evaluate((act) => {
        if (act === 'tab0' && window.goTab) window.goTab(0);
        else if (act === 'tab1' && window.goTab) window.goTab(1);
        else if (act === 'tab2' && window.goTab) window.goTab(2);
        else if (act === 'tab3' && window.goTab) window.goTab(3);
        else if (act === 'tab4' && window.goTab) window.goTab(4);
        else if (act === 'kbdFocus' && window.goTab) {
          window.goTab(1);
          const inp = document.querySelector('#tabEntr input');
          if (inp) inp.focus();
        } else if (act === 'offline') {
          window.dispatchEvent(new Event('offline'));
        } else if (act === 'priorities' && window.VDSEN_COACH_PRIORITIES) {
          const host = document.createElement('div');
          host.style.cssText = 'position:fixed;inset:20px;z-index:9999;background:#0A0A0A;padding:16px;overflow:auto';
          const q = window.VDSEN_COACH_PRIORITIES.buildPriorityQueue([
            { id: '1', displayName: 'Atleta Sintético A', renewalOverdue: true, hasPlan: true },
            { id: '2', displayName: 'Atleta Sintético B', hasSyncIssue: true, pendingWrites: 2, hasPlan: true },
            { id: '3', displayName: 'Atleta Sintético C', hasPlan: false },
          ], Date.now());
          host.innerHTML = '<h2 style="color:#C6FF00;margin-bottom:8px">Prioridades del Coach (Experimental)</h2>' + window.VDSEN_COACH_PRIORITIES.renderPriorityQueueHtml(q, 'all');
          document.body.appendChild(host);
        } else if (act === 'comparator' && window.VDSEN_PHOTO_COMPARATOR) {
          const host = document.createElement('div');
          host.style.cssText = 'position:fixed;inset:20px;z-index:9999;background:#0A0A0A;padding:16px;overflow:auto';
          document.body.appendChild(host);
          const svg = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="180" height="240"><rect width="180" height="240" fill="#161616"/><circle cx="90" cy="60" r="26" fill="#C6FF00"/><rect x="60" y="95" width="60" height="100" fill="#F4F4F0"/></svg>');
          window.VDSEN_PHOTO_COMPARATOR.mount(host, [
            { id: 'f1', angle: 'frente', dateLabel: '01 nov', src: svg },
            { id: 'f2', angle: 'frente', dateLabel: '15 dic', src: svg },
          ], { angle: 'frente', zoom: 1.5 });
        }
      }, s.action);
      await page.waitForTimeout(200);

      const fileName = `${s.id}.png`;
      await page.screenshot({ path: path.join(galDir, fileName), fullPage: false });
      items.push({ id: s.id, title: s.title, file: fileName, viewport: `${s.vp.width}x${s.vp.height}` });
      await ctx.close();
    }

    const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>VDSEN T1196 Galería Visual</title>
<style>body{background:#0A0A0A;color:#F4F4F0;font-family:Inter,system-ui,sans-serif;margin:0;padding:24px}
h1{color:#C6FF00} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}
.card{background:#161616;border:1px solid rgba(244,244,240,.16);padding:12px} img{width:100%;height:auto;display:block;border:1px solid #2a2a26}</style>
</head><body><h1>VDSEN T1166–T1200 · Galería Visual Local (20 Pantallas Sintéticas)</h1>
<p>Base canónica: 725a323 + capa modular T1166-T1200. Cero datos reales.</p>
<div class="grid">${items.map((it) => `<div class="card"><h3>${it.title}</h3><small>${it.viewport}</small><img src="${it.file}" alt="${it.title}"></div>`).join('')}</div></body></html>`;
    fs.writeFileSync(path.join(galDir, 'gallery.html'), html);
    console.log('T1196_VISUAL_GALLERY_PASS', JSON.stringify({ count: items.length, html: path.join(galDir, 'gallery.html') }));
  } finally {
    await browser.close();
    await server.close();
  }
}

runGallery().catch((e) => { console.error(e); process.exit(1); });
