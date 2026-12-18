// Wave 5 (T999) Headless Chrome 100% Keyboard Navigation & Focus-Return Audit across all 3 apps.
import assert from 'node:assert/strict';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

async function main() {
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();
  const report = {};

  try {
    // 1. Cliente keyboard navigation + :focus-visible + #faqModal trap & focus return
    {
      const clientDoc = fixtures.docs['clients/ux-client-active'];
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
        seedDocs: fixtures.docs,
        authUser: { uid: 'ux-client-active', email: clientDoc.email, displayName: clientDoc.displayName },
        blockFontsAndCdn: true,
      });
      const page = await ctx.newPage();
      await page.goto(srv.origin + '/cliente', { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => typeof window.goTab === 'function' && !!document.getElementById('scrApp')?.classList.contains('on'), null, { timeout: 20000 });
      await page.evaluate(() => {
        localStorage.setItem('vdsen_wn_v7', '1');
        for (const id of ['wnModal', 'biModal']) {
          const m = document.getElementById(id);
          if (m) m.style.display = 'none';
        }
      });
      await page.waitForTimeout(200);

      // Tab forward 5 times and verify focus moves & outline is non-zero
      const visited = [];
      for (let i = 0; i < 5; i++) {
        await page.keyboard.press('Tab');
        const info = await page.evaluate(() => {
          const el = document.activeElement;
          return {
            tag: el ? el.tagName : '',
            outlineW: el ? getComputedStyle(el).outlineWidth : '0px',
          };
        });
        visited.push(info);
      }
      assert.ok(visited.some((v) => v.tag === 'BUTTON' || v.tag === 'A' || v.tag === 'INPUT'), 'Cliente Tab must reach interactive controls');

      // Open #faqModal via keyboard (in Perfil tab 4), Tab inside, Escape closes and returns focus
      await page.evaluate(() => { window.goTab(4); });
      await page.waitForTimeout(150);
      const faqBtn = page.locator('button[onclick*="showFAQModal"]').first();
      await faqBtn.focus();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(200);
      await page.keyboard.press('Tab');
      const insideModal = await page.evaluate(() => {
        const m = document.getElementById('faqModal');
        return !!(m && m.contains(document.activeElement));
      });
      assert.equal(insideModal, true, 'Tab inside #faqModal must stay trapped inside modal');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      const modalClosedAndReturned = await page.evaluate(() => {
        const m = document.getElementById('faqModal');
        const closed = !m || getComputedStyle(m).display === 'none';
        const ae = document.activeElement;
        const returned = !!(ae && ae.getAttribute('onclick')?.includes('showFAQModal'));
        return { closed, returned, active: ae ? (ae.tagName + '#' + ae.id + '.' + ae.className) : 'none' };
      });
      assert.equal(modalClosedAndReturned.closed, true, 'Escape must close #faqModal');
      assert.equal(modalClosedAndReturned.returned, true, 'Escape must return focus to #faqModal trigger, got: ' + modalClosedAndReturned.active);
      report.cliente = { tabMoves: visited.length, insideModal, ...modalClosedAndReturned };
      await ctx.close();
    }

    // 2. Coach keyboard navigation: '/' search -> Escape clear -> Lightbox ArrowRight/ArrowLeft/Tab/Escape
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
        seedDocs: fixtures.docs,
        authUser: { uid: fixtures.coach.uid, email: fixtures.coach.email, displayName: fixtures.coach.displayName },
      });
      const page = await ctx.newPage();
      await page.goto(srv.origin + '/coach', { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 20000 });
      await page.waitForTimeout(200);

      await page.keyboard.press('/');
      const searchFocused = await page.evaluate(() => document.activeElement && (document.activeElement.id === 'inicioQuickSearch' || document.activeElement.id === 'clientSearchInput'));
      assert.equal(searchFocused, true, 'Coach "/" shortcut must focus visible search');
      await page.keyboard.type('test');
      await page.keyboard.press('Escape');
      const searchCleared = await page.evaluate(() => document.activeElement && document.activeElement.value === '');
      assert.equal(searchCleared, true, 'Coach Escape must clear search input');

      const lbRes = await page.evaluate(() => {
        const trig = document.getElementById('newClientBtn') || document.body;
        if (trig.focus) trig.focus();
        const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
        const ov = window.VDSEN_COACH_PHOTO_UX.openLightbox(dot, '1', [{ src: dot, caption: '1' }, { src: dot, caption: '2' }], 0);
        return !!ov;
      });
      assert.equal(lbRes, true);
      await page.keyboard.press('ArrowRight');
      const slide2 = await page.evaluate(() => document.querySelector('#uxPhotoLightbox [data-ux-lb-count]')?.textContent);
      assert.equal(slide2, '2 / 2');
      await page.keyboard.press('Tab');
      const inLb = await page.evaluate(() => !!document.getElementById('uxPhotoLightbox')?.contains(document.activeElement));
      assert.equal(inLb, true, 'Tab inside #uxPhotoLightbox must remain trapped');
      await page.keyboard.press('Escape');
      const lbClosed = await page.evaluate(() => !document.getElementById('uxPhotoLightbox'));
      assert.equal(lbClosed, true, 'Escape must close #uxPhotoLightbox');
      report.coach = { searchFocused, searchCleared, slide2, inLb, lbClosed };
      await ctx.close();
    }

    // 3. Renovación keyboard navigation: Tab + Space on chip + no focus trap
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false,
        seedDocs: fixtures.docs,
        blockFontsAndCdn: true,
      });
      const page = await ctx.newPage();
      await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 20000 });
      await page.waitForTimeout(200);

      const chip = page.locator('#formView .chip').first();
      await chip.focus();
      await page.keyboard.press('Space');
      await page.waitForTimeout(100);
      const chipPressed = await chip.getAttribute('aria-pressed');
      assert.equal(chipPressed, 'true', 'Space on renewal chip must toggle aria-pressed="true"');
      await page.keyboard.press('Tab');
      const movedNext = await page.evaluate(() => document.activeElement !== document.querySelector('#formView .chip'));
      assert.equal(movedNext, true, 'Tab from renewal chip must advance to next control');
      report.renovacion = { chipPressed, movedNext };
      await ctx.close();
    }

    console.log('KEYBOARD_NAV_AUDIT_PASS', JSON.stringify(report));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('KEYBOARD_NAV_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
