// Wave 5 (T999) Headless Chrome Visual Overlap & Viewport Clipping Audit (4 viewports x 3 surfaces = 12 checks).
import assert from 'node:assert/strict';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import { launchUxBrowser, createUxContext } from './browser-helper.mjs';

const VIEWPORTS = [
  { id: '360x800', width: 360, height: 800, isMobile: true, hasTouch: true },
  { id: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true },
  { id: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true },
  { id: '1280x800', width: 1280, height: 800, isMobile: false, hasTouch: false },
];

async function main() {
  const fixtures = buildAllFixtures();
  const srv = await startUxServer({ mode: 'harness' });
  const browser = await launchUxBrowser();
  const results = [];

  try {
    for (const vp of VIEWPORTS) {
      // 1. Cliente
      {
        const clientDoc = fixtures.docs['clients/ux-client-active'];
        const ctx = await createUxContext(browser, {
          origin: srv.origin,
          mode: 'harness',
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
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
          window.goTab(1);
        });
        await page.waitForTimeout(250);
        await ctx.setOffline(true);
        await page.waitForTimeout(120);
        const res = await page.evaluate(() => {
          const rectsOverlap = (a, b, tol = 1) => {
            if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
            return !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol);
          };
          const isVis = (el) => {
            if (!el || el.hidden) return false;
            const cs = getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
          };
          const inp = document.querySelector('#exPanel input[id^="carga_"]') || document.querySelector('#exPanel input');
          if (inp) {
            inp.scrollIntoView({ block: 'center', behavior: 'auto' });
            inp.focus();
          }
          const saveBtn = document.querySelector('#exPanel .set-save-primary');
          const bnav = document.querySelector('.bnav');
          const bar = document.getElementById('uxSessionProgressBar');
          const net = document.getElementById('uxNetStatusBanner');
          const overlaps = [];
          const floaters = [
            { name: 'bnav', el: bnav },
            { name: 'netBanner', el: net },
          ];
          if (bar && getComputedStyle(bar).position === 'fixed') floaters.push({ name: 'sessionBar', el: bar });
          const targets = [
            { name: 'cargaInput', el: inp },
            { name: 'saveBtn', el: saveBtn },
          ];
          for (const t of targets) {
            if (!isVis(t.el)) continue;
            t.el.scrollIntoView({ block: 'center', behavior: 'auto' });
            const tr = t.el.getBoundingClientRect();
            for (const f of floaters) {
              if (!isVis(f.el)) continue;
              const fr = f.el.getBoundingClientRect();
              if (tr.top >= 0 && tr.bottom <= window.innerHeight && rectsOverlap(fr, tr, 1)) {
                overlaps.push(`${f.name}<->${t.name}`);
              }
            }
          }
          const clipped = [];
          for (const t of targets) {
            if (!isVis(t.el)) continue;
            const r = t.el.getBoundingClientRect();
            if (r.left < -1 || r.right > window.innerWidth + 1) clipped.push(t.name);
          }
          return { surface: 'cliente', overlaps, clipped };
        });
        assert.deepEqual(res.overlaps, [], `cliente overlaps on ${vp.id}: ${res.overlaps}`);
        assert.deepEqual(res.clipped, [], `cliente clipped on ${vp.id}: ${res.clipped}`);
        results.push({ viewport: vp.id, ...res });
        await ctx.close();
      }

      // 2. Coach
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
        await page.evaluate(() => {
          if (typeof window.showSection === 'function') window.showSection('clientes');
        });
        await page.waitForTimeout(200);
        await ctx.setOffline(true);
        await page.waitForTimeout(120);
        const res = await page.evaluate(() => {
          const rectsOverlap = (a, b, tol = 1) => {
            if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
            return !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol);
          };
          const isVis = (el) => {
            if (!el || el.hidden) return false;
            const cs = getComputedStyle(el);
            return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().height > 0;
          };
          const search = document.getElementById('clientSearchInput');
          if (search) {
            search.scrollIntoView({ block: 'center', behavior: 'auto' });
            search.focus();
          }
          const newBtn = document.getElementById('newClientBtn');
          const net = document.getElementById('uxCoachNetBanner');
          const back = document.getElementById('uxCoachBackToTop');
          const overlaps = [];
          const clipped = [];
          for (const f of [{ name: 'coachNet', el: net }, { name: 'backTop', el: back }]) {
            if (!isVis(f.el)) continue;
            const fr = f.el.getBoundingClientRect();
            for (const t of [{ name: 'clientSearch', el: search }, { name: 'newClientBtn', el: newBtn }]) {
              if (!isVis(t.el)) continue;
              const tr = t.el.getBoundingClientRect();
              if (rectsOverlap(fr, tr, 1)) overlaps.push(`${f.name}<->${t.name}`);
              if (tr.left < -1 || tr.right > window.innerWidth + 1) clipped.push(t.name);
            }
          }
          // Check lightbox button wrapping & non-overlap
          const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
          const ov = window.VDSEN_COACH_PHOTO_UX.openLightbox(dot, 'Vista', [{ src: dot, caption: '1' }, { src: dot, caption: '2' }], 0);
          const lbBtns = Array.from(ov.querySelectorAll('.ux-photo-lightbox-bar button'));
          for (let i = 0; i < lbBtns.length; i++) {
            const ri = lbBtns[i].getBoundingClientRect();
            if (ri.left < -1 || ri.right > window.innerWidth + 1) clipped.push('lbBtn' + i);
            for (let j = i + 1; j < lbBtns.length; j++) {
              if (rectsOverlap(ri, lbBtns[j].getBoundingClientRect(), 1)) overlaps.push(`lbBtn${i}<->lbBtn${j}`);
            }
          }
          ov.querySelector('[data-ux-lb-close]')?.click();
          return { surface: 'coach', overlaps, clipped };
        });
        assert.deepEqual(res.overlaps, [], `coach overlaps on ${vp.id}: ${res.overlaps}`);
        assert.deepEqual(res.clipped, [], `coach clipped on ${vp.id}: ${res.clipped}`);
        results.push({ viewport: vp.id, ...res });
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
        const res = await page.evaluate(() => {
          const rectsOverlap = (a, b, tol = 1) => {
            if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
            return !(a.right <= b.left + tol || a.left >= b.right - tol || a.bottom <= b.top + tol || a.top >= b.bottom - tol);
          };
          const inp = document.querySelector('#formView input, #formView textarea');
          if (inp) inp.focus();
          const send = document.getElementById('send');
          const prog = document.getElementById('uxRenewalProgress');
          const rd = document.getElementById('uxRenewalReadiness');
          const overlaps = [];
          const clipped = [];
          for (const f of [{ name: 'renProg', el: prog }, { name: 'renReadiness', el: rd }]) {
            if (!f.el || f.el.hidden) continue;
            const fr = f.el.getBoundingClientRect();
            for (const t of [{ name: 'renInput', el: inp }, { name: 'renSend', el: send }]) {
              if (!t.el) continue;
              const tr = t.el.getBoundingClientRect();
              if (rectsOverlap(fr, tr, 1)) overlaps.push(`${f.name}<->${t.name}`);
              if (tr.left < -1 || tr.right > window.innerWidth + 1) clipped.push(t.name);
            }
          }
          return { surface: 'renovacion', overlaps, clipped };
        });
        assert.deepEqual(res.overlaps, [], `renovacion overlaps on ${vp.id}: ${res.overlaps}`);
        assert.deepEqual(res.clipped, [], `renovacion clipped on ${vp.id}: ${res.clipped}`);
        results.push({ viewport: vp.id, ...res });
        await ctx.close();
      }
    }

    console.log('VISUAL_OVERLAP_AUDIT_PASS', JSON.stringify({ checked: results.length, overlaps: 0, clipped: 0 }));
  } finally {
    await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('VISUAL_OVERLAP_AUDIT_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
