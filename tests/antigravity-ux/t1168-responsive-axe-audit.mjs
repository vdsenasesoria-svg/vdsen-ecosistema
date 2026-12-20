// T1168 & T1193 Responsive (14 viewports + landscape + zoom), axe-core & Coach Expediente <44px Audit
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const require = createRequire(import.meta.url);
const toolsDir = process.env.VDSEN_UX_TOOLS_DIR || '';
const axePath = toolsDir && fs.existsSync(path.join(toolsDir, 'node_modules', 'axe-core', 'axe.min.js'))
  ? path.join(toolsDir, 'node_modules', 'axe-core', 'axe.min.js')
  : require.resolve('axe-core/axe.min.js');
const axeSource = fs.readFileSync(axePath, 'utf8');

const VIEWPORTS_14 = [
  { id: '320x568', width: 320, height: 568, isMobile: true, hasTouch: true },
  { id: '360x740', width: 360, height: 740, isMobile: true, hasTouch: true },
  { id: '360x800', width: 360, height: 800, isMobile: true, hasTouch: true },
  { id: '375x812', width: 375, height: 812, isMobile: true, hasTouch: true },
  { id: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
  { id: '393x873', width: 393, height: 873, isMobile: true, hasTouch: true },
  { id: '412x915', width: 412, height: 915, isMobile: true, hasTouch: true },
  { id: '430x932', width: 430, height: 932, isMobile: true, hasTouch: true },
  { id: '480x960', width: 480, height: 960, isMobile: true, hasTouch: true },
  { id: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true },
  { id: '1024x768', width: 1024, height: 768, isMobile: false, hasTouch: false },
  { id: '1366x768', width: 1366, height: 768, isMobile: false, hasTouch: false },
  { id: '1440x900', width: 1440, height: 900, isMobile: false, hasTouch: false },
  { id: '1920x1080', width: 1920, height: 1080, isMobile: false, hasTouch: false },
  { id: '844x390-land', width: 844, height: 390, isMobile: true, hasTouch: true },
];

async function runAudit() {
  const server = await startUxServer();
  const browser = await launchUxBrowser();
  const fixtures = buildAllFixtures();
  const report = { viewports: [], zoomOverflow: [], axe: {}, coachSmallControls: [] };

  try {
    for (const surface of ['cliente', 'coach', 'renovacion']) {
      const ctx = await createUxContext(browser, {
        origin: server.origin,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const page = await ctx.newPage();
      await page.addInitScript((f) => { window.__VDSEN_UX_FIXTURES__ = f; }, fixtures);
      const url =
        surface === 'cliente'
          ? `${server.origin}/vdsen-cliente.html`
          : surface === 'coach'
          ? `${server.origin}/vdsen-coach.html`
          : `${server.origin}/renovacion.html?r=${RENEWAL_TOKENS.open}`;
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(surface === 'coach' ? 950 : 750);

      if (surface === 'cliente') {
        await page.evaluate(() => { if (typeof window.goTab === 'function') window.goTab(1); });
        await page.waitForTimeout(200);
      }

      for (const vp of VIEWPORTS_14) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.waitForTimeout(80);
        const overflowPx = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        report.viewports.push({ surface, viewport: vp.id, overflowPx });
      }

      // Zoom 125%, 150%, 200%
      await page.setViewportSize(surface === 'coach' ? { width: 1366, height: 768 } : { width: 390, height: 844 });
      for (const zoom of [1.25, 1.5, 2.0]) {
        const ov = await page.evaluate((z) => {
          document.documentElement.style.zoom = String(z);
          return Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
        }, zoom);
        report.zoomOverflow.push({ surface, zoom, overflowPx: ov });
      }
      await page.evaluate(() => { document.documentElement.style.zoom = ''; });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(120);

      if (surface === 'coach') {
        await page.evaluate(() => {
          const row = document.querySelector('#viewClientes [data-cid], #inicioClients [data-cid], .client-card, [onclick*="openClient"]');
          if (row) row.click();
        });
        await page.waitForTimeout(400);
        report.coachSmallControls = await page.evaluate(() => {
          const out = [];
          const root = document.getElementById('clientModal') || document.getElementById('viewClientes') || document.body;
          const els = root.querySelectorAll('button, a.btn-secondary, a.btn-primary, [role="button"], input[type="button"], input[type="submit"]');
          for (const el of els) {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || el.offsetParent === null) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (r.height < 43.5 || r.width < 43.5) {
              out.push({ id: el.id || '', text: (el.textContent || '').trim().slice(0, 28), w: Math.round(r.width), h: Math.round(r.height) });
            }
          }
          return out;
        });
      }

      await page.addScriptTag({ content: axeSource });
      const axeRes = await page.evaluate(async () => {
        return await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] } });
      });
      report.axe[surface] = {
        violationsCount: axeRes.violations.length,
        violations: axeRes.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
      };
      await ctx.close();
    }

    const outDir = process.env.VDSEN_UX_ARTIFACTS_DIR || path.join(process.cwd(), 'tests', 'antigravity-ux');
    fs.mkdirSync(path.join(outDir, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'reports', 't1168-responsive-axe.json'), JSON.stringify(report, null, 2));

    console.log('VIEWPORT_OVERFLOWS:', JSON.stringify(report.viewports.filter((v) => v.overflowPx > 0)));
    console.log('ZOOM_OVERFLOWS:', JSON.stringify(report.zoomOverflow.filter((z) => z.overflowPx > 0)));
    console.log('COACH_SMALL_CONTROLS:', JSON.stringify(report.coachSmallControls));
    console.log('AXE_SUMMARY:', JSON.stringify(report.axe));
  } finally {
    await browser.close();
    await server.close();
  }
}

runAudit().catch((e) => { console.error(e); process.exit(1); });
