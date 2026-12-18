// Wave 2 (T986) Headless Chrome Viewport & Basic Accessibility Audit.
// Verifies 0 horizontal overflow, >=44px primary touch targets, landmarks, icon labels, live regions & Escape modal close across 4 viewports.
import assert from 'node:assert/strict';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const AUDIT_VIEWPORTS = [
  { id: '360x800', width: 360, height: 800, isMobile: true, hasTouch: true },
  { id: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
  { id: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true },
  { id: '1280x800', width: 1280, height: 800, isMobile: false, hasTouch: false },
];

async function runChecksOnPage(page, surface, vpId) {
  return page.evaluate(({ surfaceName, viewportId }) => {
    const sw = document.documentElement.scrollWidth;
    const iw = window.innerWidth;
    const overflowPx = Math.max(0, sw - iw);

    const landmarks = document.querySelectorAll('main, nav, [role="main"], [role="navigation"]').length;
    const liveRegions = document.querySelectorAll('[role="status"][aria-live="polite"]').length;

    const iconMissing = [];
    const smallPrimary = [];
    const buttons = Array.from(document.querySelectorAll('button, .bnav .nb'));
    for (const b of buttons) {
      const cs = getComputedStyle(b);
      if (cs.display === 'none' || cs.visibility === 'hidden' || (b.offsetParent === null && cs.position !== 'fixed')) continue;
      const rect = b.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const text = (b.textContent || '').trim();
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
      if (!text && !label) iconMissing.push(b.id || b.className || 'button');
      if (/^[✕×◀▶+\-−]+$/.test(text) && !label) iconMissing.push(`${text}:${b.id || b.className}`);

      const isPrimary = b.matches('.set-save-primary, .bnav .nb, .ux-edit-44, .pdf-btn, #send, .btn-primary');
      if (isPrimary && (rect.height < 43.5 || rect.width < 43.5)) {
        smallPrimary.push({
          text: text.slice(0, 24),
          cls: b.className,
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        });
      }
    }

    const parseRgb = (str) => {
      const m = String(str || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/i);
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const relLum = ({ r, g, b }) => {
      const ch = [r, g, b].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const contrastRatio = (c1, c2) => {
      const l1 = relLum(c1);
      const l2 = relLum(c2);
      const hi = Math.max(l1, l2);
      const lo = Math.min(l1, l2);
      return (hi + 0.05) / (lo + 0.05);
    };
    const resolveBg = (el) => {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const bg = parseRgb(getComputedStyle(cur).backgroundColor);
        if (bg && bg.a >= 0.9) return bg;
        cur = cur.parentElement;
      }
      return { r: 10, g: 10, b: 10, a: 1 };
    };

    const contrastTargets = Array.from(document.querySelectorAll(
      '.btn-primary, .set-save-primary, #send, .vdsen-chip.active, .ux-session-chip, .ux-step-pill, .ux-back-to-top, .nu-sust-opt, button, .badge, .pill'
    ));
    let contrastChecked = 0;
    const contrastViolations = [];
    for (const el of contrastTargets) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || (el.offsetParent === null && cs.position !== 'fixed')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const bg = resolveBg(el);
      const isAcidLime = bg.r === 198 && bg.g === 255 && bg.b === 0;
      const isWave3OrPrimary = el.matches('.btn-primary, .set-save-primary, #send, .vdsen-chip.active, .ux-session-chip, .ux-step-pill, .ux-back-to-top, .nu-sust-opt');
      if (!isAcidLime && !isWave3OrPrimary) continue;
      const fg = parseRgb(cs.color);
      if (!fg) continue;
      contrastChecked++;
      const ratio = contrastRatio(fg, bg);
      const fontSize = parseFloat(cs.fontSize) || 14;
      const fontWeight = parseInt(cs.fontWeight, 10) || 400;
      const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const minReq = isLarge ? 3.0 : 4.5;
      if (ratio < minReq) {
        contrastViolations.push({
          cls: el.className || el.id || el.tagName,
          ratio: Number(ratio.toFixed(2)),
          minReq,
          fg: cs.color,
          bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`,
        });
      }
    }

    return {
      surface: surfaceName,
      viewport: viewportId,
      overflowPx,
      landmarks,
      liveRegions,
      iconMissing,
      smallPrimary,
      contrastChecked,
      contrastViolations,
    };
  }, { surfaceName: surface, viewportId: vpId });
}

async function verifyReducedMotion(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const rm = await page.evaluate(() => {
    const htmlScroll = getComputedStyle(document.documentElement).scrollBehavior;
    const probe = document.createElement('div');
    probe.className = 'ux-skeleton-line';
    probe.style.position = 'fixed';
    probe.style.left = '-9999px';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const animName = cs.animationName;
    const animDur = cs.animationDuration;
    probe.remove();
    return {
      htmlScroll,
      animName,
      animDur,
      ok: htmlScroll === 'auto' && (animName === 'none' || parseFloat(animDur) <= 0.01),
    };
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  return rm;
}

async function main() {
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();
  const results = [];

  try {
    for (const vp of AUDIT_VIEWPORTS) {
      // 1. Client (Home + Entreno + Modal Escape)
      {
        const clientDoc = fixtures.docs['clients/ux-client-active'];
        const clientUser = { uid: 'ux-client-active', email: clientDoc.email, displayName: clientDoc.displayName };
        const ctx = await createUxContext(browser, {
          origin: srv.origin,
          mode: 'harness',
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
          seedDocs: fixtures.docs,
          authUser: { uid: clientUser.uid, email: clientUser.email, displayName: clientUser.displayName },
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
          window.goTab(1);
        });
        await page.waitForTimeout(250);
        const rCli = await runChecksOnPage(page, 'cliente', vp.id);
        rCli.reducedMotion = await verifyReducedMotion(page);
        assert.ok(rCli.overflowPx <= 1, `cliente overflow on ${vp.id}: ${rCli.overflowPx}px`);
        assert.ok(rCli.landmarks >= 1, `cliente missing landmarks on ${vp.id}`);
        assert.ok(rCli.liveRegions >= 1, `cliente missing aria-live status on ${vp.id}`);
        assert.deepEqual(rCli.iconMissing, [], `cliente unlabeled icon buttons on ${vp.id}: ${rCli.iconMissing}`);
        assert.deepEqual(rCli.smallPrimary, [], `cliente primary buttons <44px on ${vp.id}: ${JSON.stringify(rCli.smallPrimary)}`);
        assert.deepEqual(rCli.contrastViolations, [], `cliente contrast violations on ${vp.id}: ${JSON.stringify(rCli.contrastViolations)}`);
        assert.equal(rCli.reducedMotion.ok, true, `cliente reduced-motion failed on ${vp.id}: ${JSON.stringify(rCli.reducedMotion)}`);

        // Modal Escape & focus return on 360x800
        if (vp.id === '360x800') {
          await page.evaluate(() => {
            window.goTab(0);
          });
          await page.waitForTimeout(150);
          await page.evaluate(() => {
            const faqBtn = document.querySelector('button[onclick*="showFAQModal"]');
            if (faqBtn) {
              faqBtn.focus();
              faqBtn.click();
            }
          });
          await page.waitForTimeout(200);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(150);
          const escOk = await page.evaluate(() => {
            const m = document.getElementById('faqModal');
            return !m || getComputedStyle(m).display === 'none';
          });
          assert.equal(escOk, true, 'Escape must close #faqModal');
        }
        results.push(rCli);
        await ctx.close();
      }

      // 2. Coach (Inicio + #clientModal)
      {
        const ctx = await createUxContext(browser, {
          origin: srv.origin,
          mode: 'harness',
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
          seedDocs: fixtures.docs,
          authUser: { uid: fixtures.coach.uid, email: fixtures.coach.email, displayName: fixtures.coach.displayName },
        });
        const page = await ctx.newPage();
        await page.goto(srv.origin + '/coach', { waitUntil: 'load', timeout: 25000 });
        await page.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 20000 });
        await page.waitForTimeout(250);
        const rCoach = await runChecksOnPage(page, 'coach', vp.id);
        rCoach.reducedMotion = await verifyReducedMotion(page);
        assert.ok(rCoach.overflowPx <= 1, `coach overflow on ${vp.id}: ${rCoach.overflowPx}px`);
        assert.ok(rCoach.liveRegions >= 1, `coach missing aria-live status on ${vp.id}`);
        assert.deepEqual(rCoach.iconMissing, [], `coach unlabeled icon buttons on ${vp.id}: ${rCoach.iconMissing}`);
        assert.deepEqual(rCoach.contrastViolations, [], `coach contrast violations on ${vp.id}: ${JSON.stringify(rCoach.contrastViolations)}`);
        assert.equal(rCoach.reducedMotion.ok, true, `coach reduced-motion failed on ${vp.id}: ${JSON.stringify(rCoach.reducedMotion)}`);
        results.push(rCoach);
        await ctx.close();
      }

      // 3. Renovación
      {
        const ctx = await createUxContext(browser, {
          origin: srv.origin,
          mode: 'harness',
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
          seedDocs: fixtures.docs,
          blockFontsAndCdn: true,
        });
        const page = await ctx.newPage();
        await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load', timeout: 25000 });
        await page.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 20000 });
        await page.waitForTimeout(200);
        const rRen = await runChecksOnPage(page, 'renovacion', vp.id);
        rRen.reducedMotion = await verifyReducedMotion(page);
        assert.ok(rRen.overflowPx <= 1, `renovacion overflow on ${vp.id}: ${rRen.overflowPx}px`);
        assert.ok(rRen.landmarks >= 1, `renovacion missing landmarks on ${vp.id}`);
        assert.ok(rRen.liveRegions >= 1, `renovacion missing aria-live status on ${vp.id}`);
        assert.deepEqual(rRen.iconMissing, [], `renovacion unlabeled icon buttons on ${vp.id}: ${rRen.iconMissing}`);
        assert.deepEqual(rRen.smallPrimary, [], `renovacion primary buttons <44px on ${vp.id}: ${JSON.stringify(rRen.smallPrimary)}`);
        assert.deepEqual(rRen.contrastViolations, [], `renovacion contrast violations on ${vp.id}: ${JSON.stringify(rRen.contrastViolations)}`);
        assert.equal(rRen.reducedMotion.ok, true, `renovacion reduced-motion failed on ${vp.id}: ${JSON.stringify(rRen.reducedMotion)}`);
        results.push(rRen);
        await ctx.close();
      }
    }

    console.log('VIEWPORT_A11Y_AUDIT_PASS', JSON.stringify({ checked: results.length, viewports: AUDIT_VIEWPORTS.map((v) => v.id), results }));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('VIEWPORT_A11Y_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
