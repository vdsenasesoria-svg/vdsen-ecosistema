// Wave 6 (T1006) Headless Chrome CDP Slow-3G + 10x Rapid Offline/Online Resilience Audit.
import assert from 'node:assert/strict';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

async function attachErrorTrackers(page) {
  await page.addInitScript(() => {
    window.__uxUnhandled = [];
    window.addEventListener('unhandledrejection', (e) => {
      window.__uxUnhandled.push(String(e && e.reason ? e.reason : 'unhandledrejection'));
    });
  });
}

async function enableSlow3G(ctx, page) {
  const client = await ctx.newCDPSession(page);
  await client.send('Network.enable');
  await client.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 500,
    downloadThroughput: 50 * 1024,
    uploadThroughput: 50 * 1024,
  });
  return client;
}

async function main() {
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();
  const report = {};

  try {
    // 1. Cliente under Slow-3G + 10x offline<->online flips + active rest timer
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
      const uxErrs = [];
      page.on('pageerror', (e) => { if (/ux|ergonomics|timer/i.test(String(e))) uxErrs.push(e.message); });
      await attachErrorTrackers(page);
      await enableSlow3G(ctx, page);
      await page.goto(srv.origin + '/cliente', { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => typeof window.goTab === 'function' && !!document.getElementById('scrApp')?.classList.contains('on'), null, { timeout: 30000 });
      await page.evaluate(() => {
        localStorage.setItem('vdsen_wn_v7', '1');
        ['wnModal', 'biModal'].forEach((id) => { const m = document.getElementById(id); if (m) m.style.display = 'none'; });
        window.goTab(1);
        if (typeof window.startRestTimer === 'function') window.startRestTimer(60);
      });
      await page.waitForTimeout(200);

      for (let i = 0; i < 10; i++) {
        await ctx.setOffline(true);
        await page.waitForTimeout(30);
        await ctx.setOffline(false);
        await page.waitForTimeout(30);
      }
      await ctx.setOffline(true);
      await page.waitForTimeout(100);
      const offOk = await page.evaluate(() => {
        const b = document.getElementById('uxNetStatusBanner');
        return !!(b && !b.hidden && b.getAttribute('data-net-state') === 'offline');
      });
      await ctx.setOffline(false);
      await page.waitForTimeout(100);
      const res = await page.evaluate(() => {
        const b = document.getElementById('uxNetStatusBanner');
        const onOk = !!(b && !b.hidden && b.getAttribute('data-net-state') === 'online');
        const singletons = document.querySelectorAll('#uxNetStatusBanner').length === 1;
        const timerCtx = JSON.parse(localStorage.getItem('vdsen_rest_ctx_v1') || 'null');
        return { onOk, singletons, hasTimerCtx: !!(timerCtx && timerCtx.endAt > Date.now()), unhandled: window.__uxUnhandled.length };
      });
      assert.equal(offOk, true, 'Cliente banner must reflect offline after 10x flaps');
      assert.equal(res.onOk, true, 'Cliente banner must reflect online recovery');
      assert.equal(res.singletons, true, 'Cliente network banner must remain singleton');
      assert.equal(res.unhandled, 0, 'Cliente must have 0 unhandled rejections');
      assert.deepEqual(uxErrs, [], `Cliente UX errors: ${uxErrs.join('; ')}`);
      report.cliente = { offOk, ...res };
      await ctx.close();
    }

    // 2. Coach under Slow-3G + 10x offline<->online flips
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
      const uxErrs = [];
      page.on('pageerror', (e) => { if (/ux|coach/i.test(String(e))) uxErrs.push(e.message); });
      await attachErrorTrackers(page);
      await enableSlow3G(ctx, page);
      await page.goto(srv.origin + '/coach', { waitUntil: 'load', timeout: 90000 });
      await page.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 30000 });
      await page.waitForTimeout(200);

      for (let i = 0; i < 10; i++) {
        await ctx.setOffline(true);
        await page.waitForTimeout(30);
        await ctx.setOffline(false);
        await page.waitForTimeout(30);
      }
      await ctx.setOffline(true);
      await page.waitForTimeout(100);
      const offOk = await page.evaluate(() => {
        const b = document.getElementById('uxCoachNetBanner');
        return !!(b && !b.hidden && b.getAttribute('data-net-state') === 'offline');
      });
      await ctx.setOffline(false);
      await page.waitForTimeout(100);
      const res = await page.evaluate(() => {
        const b = document.getElementById('uxCoachNetBanner');
        return {
          onOk: !!(b && !b.hidden && b.getAttribute('data-net-state') === 'online'),
          singletons: document.querySelectorAll('#uxCoachNetBanner').length === 1,
          unhandled: window.__uxUnhandled.length,
        };
      });
      assert.equal(offOk, true, 'Coach banner must reflect offline after 10x flaps');
      assert.equal(res.onOk, true, 'Coach banner must reflect online recovery');
      assert.equal(res.singletons, true, 'Coach network banner must remain singleton');
      assert.equal(res.unhandled, 0, 'Coach must have 0 unhandled rejections');
      assert.deepEqual(uxErrs, [], `Coach UX errors: ${uxErrs.join('; ')}`);
      report.coach = { offOk, ...res };
      await ctx.close();
    }

    // 3. Renovación under Slow-3G + 10x offline<->online flips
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
      const uxErrs = [];
      page.on('pageerror', (e) => { if (/ux|renewal/i.test(String(e))) uxErrs.push(e.message); });
      await attachErrorTrackers(page);
      await enableSlow3G(ctx, page);
      await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load', timeout: 30000 });
      await page.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 25000 });
      await page.waitForTimeout(200);

      for (let i = 0; i < 10; i++) {
        await ctx.setOffline(true);
        await page.waitForTimeout(30);
        await ctx.setOffline(false);
        await page.waitForTimeout(30);
      }
      await ctx.setOffline(true);
      await page.waitForTimeout(100);
      const offOk = await page.evaluate(() => {
        const fb = document.getElementById('uxRenewalFeedback');
        return !!(fb && !fb.hidden && fb.getAttribute('data-ux-fb-kind') === 'offline');
      });
      await ctx.setOffline(false);
      await page.waitForTimeout(100);
      const res = await page.evaluate(() => {
        const fb = document.getElementById('uxRenewalFeedback');
        return {
          onOk: !!(fb && !fb.hidden && fb.getAttribute('data-ux-fb-kind') === 'ok'),
          singletons: document.querySelectorAll('#uxRenewalFeedback').length === 1,
          unhandled: window.__uxUnhandled.length,
        };
      });
      assert.equal(offOk, true, 'Renovación feedback must reflect offline after 10x flaps');
      assert.equal(res.onOk, true, 'Renovación feedback must reflect online recovery');
      assert.equal(res.singletons, true, 'Renovación feedback must remain singleton');
      assert.equal(res.unhandled, 0, 'Renovación must have 0 unhandled rejections');
      assert.deepEqual(uxErrs, [], `Renovación UX errors: ${uxErrs.join('; ')}`);
      report.renovacion = { offOk, ...res };
      await ctx.close();
    }

    console.log('FLAKY_NETWORK_AUDIT_PASS', JSON.stringify(report));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('FLAKY_NETWORK_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
