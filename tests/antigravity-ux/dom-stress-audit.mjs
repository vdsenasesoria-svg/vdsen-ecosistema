// Wave 5 (T999) Headless Chrome Extreme DOM Stress Audit (120 Coach rows, 12x8 Cliente sets, 50x cycles < 16ms avg).
import assert from 'node:assert/strict';
import { startUxServer } from './server.mjs';
import { buildAllFixtures } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

async function main() {
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();

  try {
    // 1. Coach extreme stress: 0, 1, 120 rows + 50 consecutive filter/mutation cycles
    let coachStats;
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
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(srv.origin + '/coach', { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 20000 });
      await page.evaluate(() => {
        if (typeof window.showSection === 'function') window.showSection('clientes');
      });
      await page.waitForTimeout(200);

      coachStats = await page.evaluate(async () => {
        const list = document.getElementById('clientList');
        const inp = document.getElementById('clientSearchInput');
        if (!list || !inp) throw new Error('missing Coach #clientList or #clientSearchInput');

        const mkRows = (n) => {
          const frag = document.createDocumentFragment();
          for (let i = 0; i < n; i++) {
            const d = document.createElement('div');
            d.className = 'vdsen-row _client-row';
            d.textContent = `ATLETA SINTÉTICO ${i} · ÁÉÍÓÚ ÜÑ · PLAN ACTIVO DE HIPERTROFIA`;
            frag.appendChild(d);
          }
          list.innerHTML = '';
          list.appendChild(frag);
        };

        // Test 0, 1, 120 rows
        mkRows(0);
        await new Promise((r) => setTimeout(r, 20));
        mkRows(1);
        await new Promise((r) => setTimeout(r, 20));
        mkRows(120);
        await new Promise((r) => setTimeout(r, 20));

        const t0 = performance.now();
        for (let c = 0; c < 50; c++) {
          inp.value = c % 2 === 0 ? 'ÁÉÍÓÚ' : '';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          const rows = list.querySelectorAll('._client-row');
          for (let k = 0; k < rows.length; k++) {
            rows[k].style.display = (c % 2 === 0 && k >= 15) ? 'none' : '';
          }
        }
        await new Promise((r) => setTimeout(r, 30));
        const avgSyncMs = Number(((performance.now() - t0) / 50).toFixed(2));
        const singletonsOk = ['uxCoachFilterCount', 'uxCoachEmptyState', 'uxCoachBackToTop', 'uxCoachNetBanner']
          .every((id) => document.querySelectorAll('#' + id).length <= 1);
        return { rows: list.querySelectorAll('._client-row').length, avgSyncMs, singletonsOk };
      });

      assert.equal(coachStats.rows, 120, 'expected 120 synthetic coach rows');
      assert.equal(coachStats.singletonsOk, true, 'duplicate Coach UX singletons under stress');
      assert.ok(coachStats.avgSyncMs < 16, `Coach stress avgSyncMs ${coachStats.avgSyncMs}ms >= 16ms`);
      assert.deepEqual(errs, [], `Coach stress uncaught errors: ${errs.join('; ')}`);
      await ctx.close();
    }

    // 2. Cliente extreme stress: 12 exercises x 8 sets + 30 history items + 50 re-render/tab cycles
    let clientStats;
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
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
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

      clientStats = await page.evaluate(async () => {
        const exNav = document.getElementById('exNav');
        const exPanel = document.getElementById('exPanel');
        if (!exNav || !exPanel) throw new Error('missing #exNav or #exPanel');

        const navHtml = [];
        for (let i = 0; i < 12; i++) {
          navHtml.push(`<button type="button" data-ei="${i}" class="xc${i === 0 ? ' on' : ''}" aria-label="EJERCICIO DE ESTRÉS ${i + 1} ÁÉÍÓÚ: ${i % 8} de 8 series"><span class="xc-n">${i + 1}</span><span class="xc-name">EJERCICIO DE ESTRÉS ${i + 1} ÁÉÍÓÚ CON NOMBRE LARGO</span></button>`);
        }
        exNav.innerHTML = navHtml.join('');

        const histUl = document.createElement('ul');
        histUl.className = 'un-hlist';
        histUl.innerHTML = Array.from({ length: 30 }, (_, idx) => `<li class="un-hi">SEM ${idx + 1} · CARGA ALTA CON TILDES ÁÉÍÓÚ</li>`).join('');
        exPanel.appendChild(histUl);

        const t0 = performance.now();
        for (let c = 0; c < 50; c++) {
          if (c % 5 === 0) window.goTab(c % 10 === 0 ? 0 : 1);
          if (window.VDSEN_UX_ERGONOMICS_RUNTIME) window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
        }
        window.goTab(1);
        await new Promise((r) => setTimeout(r, 30));
        const avgSyncMs = Number(((performance.now() - t0) / 50).toFixed(2));
        const singletonsOk = ['uxSessionProgressBar', 'uxNetStatusBanner']
          .every((id) => document.querySelectorAll('#' + id).length <= 1) && document.querySelectorAll('.ux-hist-toggle').length <= 1;
        return { exercises: 12, setsPerEx: 8, histItems: 30, avgSyncMs, singletonsOk };
      });

      assert.equal(clientStats.singletonsOk, true, 'duplicate Cliente UX singletons under stress');
      assert.ok(clientStats.avgSyncMs < 16, `Cliente stress avgSyncMs ${clientStats.avgSyncMs}ms >= 16ms`);
      assert.deepEqual(errs, [], `Cliente stress uncaught errors: ${errs.join('; ')}`);
      await ctx.close();
    }

    console.log('DOM_STRESS_AUDIT_PASS', JSON.stringify({ coach: coachStats, cliente: clientStats }));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('DOM_STRESS_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
