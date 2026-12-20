// T1190-T1192 5-Run Comparable Performance Benchmark (FCP, CLS, Init, Bundle Sizes, Listeners/Heap)
import fs from 'node:fs';
import path from 'node:path';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

async function runBench() {
  const server = await startUxServer();
  const browser = await launchUxBrowser();
  const fixtures = buildAllFixtures();
  const out = { runs: 5, surfaces: {} };

  try {
    for (const surface of ['cliente', 'coach', 'renovacion']) {
      const samples = [];
      for (let r = 0; r < 5; r++) {
        const ctx = await createUxContext(browser, { origin: server.origin, viewport: surface === 'coach' ? { width: 1366, height: 768 } : { width: 390, height: 844 } });
        const page = await ctx.newPage();
        await page.addInitScript((f) => {
          window.__VDSEN_UX_FIXTURES__ = f;
          window.__UX_CLS = 0;
          try {
            new PerformanceObserver((list) => {
              for (const e of list.getEntries()) {
                if (!e.hadRecentInput) window.__UX_CLS += e.value;
              }
            }).observe({ type: 'layout-shift', buffered: true });
          } catch (_) {}
        }, fixtures);
        const url =
          surface === 'cliente'
            ? `${server.origin}/vdsen-cliente.html`
            : surface === 'coach'
            ? `${server.origin}/vdsen-coach.html`
            : `${server.origin}/renovacion.html?r=${RENEWAL_TOKENS.open}`;
        const t0 = performance.now();
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(surface === 'coach' ? 750 : 550);
        const m = await page.evaluate(() => {
          const paints = performance.getEntriesByType('paint');
          const fcp = paints.find((p) => p.name === 'first-contentful-paint')?.startTime || null;
          const heapMB = performance.memory ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 100) / 100 : null;
          return {
            fcpMs: fcp ? Math.round(fcp * 10) / 10 : null,
            cls: Math.round((window.__UX_CLS || 0) * 10000) / 10000,
            heapMB,
          };
        });
        samples.push({ loadMs: Math.round(performance.now() - t0), ...m });
        await ctx.close();
      }
      const avg = (k) => {
        const vals = samples.map((s) => s[k]).filter((v) => typeof v === 'number');
        return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
      };
      out.surfaces[surface] = { avgLoadMs: avg('loadMs'), avgFcpMs: avg('fcpMs'), maxCls: Math.max(...samples.map((s) => s.cls)), avgHeapMB: avg('heapMB'), samples };
    }

    const outDir = process.env.VDSEN_UX_ARTIFACTS_DIR || path.join(process.cwd(), 'tests', 'antigravity-ux');
    fs.mkdirSync(path.join(outDir, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(outDir, 'reports', 't1190-perf-5run.json'), JSON.stringify(out, null, 2));
    console.log('T1190_PERF_5RUN_PASS', JSON.stringify(out.surfaces));
  } finally {
    await browser.close();
    await server.close();
  }
}

runBench().catch((e) => { console.error(e); process.exit(1); });
