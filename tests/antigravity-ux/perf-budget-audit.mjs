// Wave 4 (T993) Headless Performance Budget, CLS & Idempotency Audit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const BUDGET_BYTES = 140 * 1024;
const UX_FILES = [
  'vdsen-tokens.css',
  'vdsen-components.css',
  'vdsen-training-ergonomics.js',
  'vdsen-rest-timer.js',
  'vdsen-coach-ux.js',
  'vdsen-renewal-ux.js',
];

function measureBundleBudget() {
  const perFile = {};
  let totalBytes = 0;
  for (const name of UX_FILES) {
    const size = fs.statSync(path.join(ROOT, 'assets/ux', name)).size;
    perFile[name] = size;
    totalBytes += size;
  }
  assert.ok(totalBytes <= BUDGET_BYTES, `assets/ux bundle ${totalBytes} exceeds budget ${BUDGET_BYTES}`);
  return { totalBytes, budgetBytes: BUDGET_BYTES, perFile };
}

async function attachClsObserver(page) {
  await page.addInitScript(() => {
    window.__uxClsTotal = 0;
    if (typeof PerformanceObserver === 'function') {
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) window.__uxClsTotal += entry.value || 0;
          }
        }).observe({ type: 'layout-shift', buffered: true });
      } catch (_) {}
    }
  });
}

async function main() {
  const bundle = measureBundleBudget();
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();
  const surfaces = [];

  try {
    // 1. Cliente
    {
      const clientDoc = fixtures.docs['clients/ux-client-active'];
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        seedDocs: fixtures.docs,
        authUser: { uid: 'ux-client-active', email: clientDoc.email, displayName: clientDoc.displayName },
        blockFontsAndCdn: true,
      });
      const page = await ctx.newPage();
      const uxErrors = [];
      page.on('pageerror', (e) => { if (/ux|ergonomics|timer/i.test(String(e))) uxErrors.push(e.message); });
      await attachClsObserver(page);
      await page.goto(srv.origin + '/cliente', { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => typeof window.goTab === 'function' && !!document.getElementById('scrApp')?.classList.contains('on'), null, { timeout: 20000 });
      await page.evaluate(() => {
        localStorage.setItem('vdsen_wn_v7', '1');
        for (const id of ['wnModal', 'biModal']) {
          const m = document.getElementById(id);
          if (m) m.style.display = 'none';
        }
        window.goTab(1);
      });
      await page.waitForTimeout(250);
      const metrics = await page.evaluate(() => {
        const t0 = performance.now();
        if (window.VDSEN_UX_ERGONOMICS_RUNTIME) {
          window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
          window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
        }
        const initMs = Number((performance.now() - t0).toFixed(2));
        const ids = ['uxNetStatusBanner', 'uxSessionProgressBar', 'uxRestMiniBar'];
        const singletonsOk = ids.every((id) => document.querySelectorAll('#' + id).length <= 1);
        return { cls: Number((window.__uxClsTotal || 0).toFixed(4)), initMs, singletonsOk };
      });
      assert.ok(metrics.cls <= 0.1, `cliente CLS ${metrics.cls} > 0.1`);
      assert.ok(metrics.initMs <= 250, `cliente UX initMs ${metrics.initMs} > 250`);
      assert.equal(metrics.singletonsOk, true, 'cliente duplicate UX singletons');
      assert.deepEqual(uxErrors, [], `cliente UX errors: ${uxErrors.join('; ')}`);
      surfaces.push({ surface: 'cliente', ...metrics, uxErrors: uxErrors.length });
      await ctx.close();
    }

    // 2. Coach
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        seedDocs: fixtures.docs,
        authUser: { uid: fixtures.coach.uid, email: fixtures.coach.email, displayName: fixtures.coach.displayName },
      });
      const page = await ctx.newPage();
      const uxErrors = [];
      page.on('pageerror', (e) => { if (/ux|coach/i.test(String(e))) uxErrors.push(e.message); });
      await attachClsObserver(page);
      await page.goto(srv.origin + '/coach', { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 20000 });
      await page.waitForTimeout(250);
      const metrics = await page.evaluate(() => {
        const t0 = performance.now();
        const inp = document.getElementById('clientSearchInput');
        if (inp) {
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        window.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('scroll'));
        const initMs = Number((performance.now() - t0).toFixed(2));
        const ids = ['uxCoachNetBanner', 'uxCoachBackToTop', 'uxCoachFilterCount', 'uxCoachEmptyState'];
        const singletonsOk = ids.every((id) => document.querySelectorAll('#' + id).length <= 1);
        return { cls: Number((window.__uxClsTotal || 0).toFixed(4)), initMs, singletonsOk };
      });
      assert.ok(metrics.cls <= 0.1, `coach CLS ${metrics.cls} > 0.1`);
      assert.ok(metrics.initMs <= 250, `coach UX initMs ${metrics.initMs} > 250`);
      assert.equal(metrics.singletonsOk, true, 'coach duplicate UX singletons');
      assert.deepEqual(uxErrors, [], `coach UX errors: ${uxErrors.join('; ')}`);
      surfaces.push({ surface: 'coach', ...metrics, uxErrors: uxErrors.length });
      await ctx.close();
    }

    // 3. Renovación
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        seedDocs: fixtures.docs,
        blockFontsAndCdn: true,
      });
      const page = await ctx.newPage();
      const uxErrors = [];
      page.on('pageerror', (e) => { if (/ux|renewal/i.test(String(e))) uxErrors.push(e.message); });
      await attachClsObserver(page);
      await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 20000 });
      await page.waitForTimeout(250);
      const metrics = await page.evaluate(() => {
        const t0 = performance.now();
        const fv = document.getElementById('formView');
        if (fv) {
          fv.dispatchEvent(new Event('input', { bubbles: true }));
          fv.dispatchEvent(new Event('input', { bubbles: true }));
        }
        const initMs = Number((performance.now() - t0).toFixed(2));
        const ids = ['uxRenewalPhotosGuide', 'uxRenewalProgress', 'uxRenewalFeedback', 'uxRenewalReadiness'];
        const singletonsOk = ids.every((id) => document.querySelectorAll('#' + id).length <= 1);
        return { cls: Number((window.__uxClsTotal || 0).toFixed(4)), initMs, singletonsOk };
      });
      assert.ok(metrics.cls <= 0.1, `renovacion CLS ${metrics.cls} > 0.1`);
      assert.ok(metrics.initMs <= 250, `renovacion UX initMs ${metrics.initMs} > 250`);
      assert.equal(metrics.singletonsOk, true, 'renovacion duplicate UX singletons');
      assert.deepEqual(uxErrors, [], `renovacion UX errors: ${uxErrors.join('; ')}`);
      surfaces.push({ surface: 'renovacion', ...metrics, uxErrors: uxErrors.length });
      await ctx.close();
    }

    console.log('PERF_BUDGET_AUDIT_PASS', JSON.stringify({ ...bundle, surfaces }));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('PERF_BUDGET_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
