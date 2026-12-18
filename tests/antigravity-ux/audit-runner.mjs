// Automated Visual, Responsive, Accessibility, Ergonomics & Performance Audit Runner (T969-T982).
// Usage: node tests/antigravity-ux/audit-runner.mjs --phase before|after
import fs from 'node:fs';
import path from 'node:path';
import { startUxServer } from './server.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import {
  ARTIFACTS_DIR,
  AXE_PATH,
  VIEWPORTS,
  launchUxBrowser,
  createUxContext,
} from './browser-helper.mjs';

const args = process.argv.slice(2);
const phaseIdx = args.indexOf('--phase');
const PHASE = phaseIdx >= 0 ? args[phaseIdx + 1] : 'before';
if (!['before', 'after'].includes(PHASE)) {
  console.error('Invalid --phase. Use before or after.');
  process.exit(1);
}

const SHOT_DIR = path.join(ARTIFACTS_DIR, PHASE);
const REPORT_DIR = path.join(ARTIFACTS_DIR, 'reports');
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(REPORT_DIR, { recursive: true });

function median(arr) {
  const nums = arr.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(2));
}

async function dismissClientOverlays(page) {
  await page.evaluate(() => {
    for (const ovId of ['wnModal', 'biModal', 'phoneConfirmOverlay']) {
      const ov = document.getElementById(ovId);
      if (ov) {
        const b = [...ov.querySelectorAll('button')].find((x) =>
          /Ahora no|Cerrar|Entendido|Omitir/i.test(x.textContent || '')
        );
        if (b) b.click();
        else ov.style.display = 'none';
      }
    }
    const dismiss = [...document.querySelectorAll('button')].find((b) =>
      /Ahora no|Cerrar|Entendido/i.test(b.textContent || '') && b.offsetParent
    );
    if (dismiss) dismiss.click();
  }).catch(() => {});
}

async function measureLayoutMetrics(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docOverflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - vw));
    const smallTouchTargets = [];
    const clippedControls = [];

    const interactiveSel = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], summary';
    for (const el of document.querySelectorAll(interactiveSel)) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom < 0 || r.top > vh + 1200) continue; // measure within reachable document region

      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.id || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40);
      if (r.width < 44 || r.height < 44) {
        smallTouchTargets.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: String(el.className || '').slice(0, 40),
          label,
          w: Math.round(r.width),
          h: Math.round(r.height),
        });
      }
      if (r.right > vw + 2 || r.left < -2) {
        clippedControls.push({ tag: el.tagName.toLowerCase(), id: el.id || '', label, left: Math.round(r.left), right: Math.round(r.right), vw });
      }
    }

    // Detect elements wider than viewport outside explicit horizontal scroll containers
    const overflowElements = [];
    for (const el of document.querySelectorAll('section, article, div, header, nav, button, table, form')) {
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      if (st.overflowX === 'auto' || st.overflowX === 'scroll') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 3) {
        overflowElements.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: String(el.className || '').slice(0, 45),
          right: Math.round(r.right),
          vw,
        });
        if (overflowElements.length >= 15) break;
      }
    }

    // Non-accessible <div onclick> controls
    const divOnclickCount = [...document.querySelectorAll('div[onclick], span[onclick]')].filter((el) => {
      const st = getComputedStyle(el);
      return st.display !== 'none' && el.offsetParent !== null && !el.getAttribute('role');
    }).length;

    return {
      vw,
      vh,
      docOverflowPx,
      smallTouchTargetCount: smallTouchTargets.length,
      smallTouchTargets: smallTouchTargets.slice(0, 30),
      clippedControlsCount: clippedControls.length,
      clippedControls: clippedControls.slice(0, 15),
      overflowElements,
      divOnclickCount,
    };
  });
}

async function runAxeAudit(page, surfaceName) {
  await page.addScriptTag({ path: AXE_PATH });
  const res = await page.evaluate(async () => {
    const out = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    });
    return {
      violations: out.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        description: v.description,
        nodeCount: v.nodes.length,
        samples: v.nodes.slice(0, 3).map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary || '').slice(0, 160) })),
      })),
      incompleteCount: out.incomplete.length,
    };
  });
  return { surface: surfaceName, ...res };
}

async function measurePerformanceSurface(browser, origin, { name, url, authUser, docs, readyCheck }) {
  const runs = [];
  for (let i = 0; i < 5; i++) {
    const ctx = await createUxContext(browser, {
      origin,
      mode: 'harness',
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      seedDocs: docs,
      authUser,
      recordNetwork: true,
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__uxPerf = { lcp: null, cls: 0, longTasks: [] };
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__uxPerf.lcp = e.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      } catch (_) {}
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (!e.hadRecentInput) window.__uxPerf.cls += e.value;
          }
        }).observe({ type: 'layout-shift', buffered: true });
      } catch (_) {}
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.__uxPerf.longTasks.push(e.duration);
        }).observe({ type: 'longtask', buffered: true });
      } catch (_) {}
    });

    const t0 = Date.now();
    await page.goto(origin + url, { waitUntil: 'load', timeout: 20000 });
    await page.waitForFunction(readyCheck, null, { timeout: 15000 });
    const ttiProxyMs = Date.now() - t0;
    await page.waitForTimeout(350);

    const perfData = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const fcp = performance.getEntriesByName('first-contentful-paint')[0];
      const mem = performance.memory ? +(performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2) : null;
      const lt = (window.__uxPerf && window.__uxPerf.longTasks) || [];
      return {
        domContentLoadedMs: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
        loadEventMs: nav ? Math.round(nav.loadEventEnd) : null,
        fcpMs: fcp ? Math.round(fcp.startTime) : null,
        lcpMs: window.__uxPerf && window.__uxPerf.lcp != null ? Math.round(window.__uxPerf.lcp) : null,
        cls: window.__uxPerf ? Number(window.__uxPerf.cls.toFixed(4)) : 0,
        longTaskCount: lt.length,
        longTaskTotalMs: Math.round(lt.reduce((a, b) => a + b, 0)),
        jsHeapMB: mem,
      };
    });

    const reqLog = ctx.__reqLog || [];
    const totalBytes = reqLog.reduce((a, r) => a + (r.bytes || 0), 0);
    const scriptBytes = reqLog.filter((r) => r.resourceType === 'script').reduce((a, r) => a + (r.bytes || 0), 0);
    const styleBytes = reqLog.filter((r) => r.resourceType === 'stylesheet').reduce((a, r) => a + (r.bytes || 0), 0);
    const docBytes = reqLog.filter((r) => r.resourceType === 'document').reduce((a, r) => a + (r.bytes || 0), 0);

    let tabSwitchMedianMs = null;
    if (name === 'cliente') {
      const switchTimes = [];
      for (const tabIdx of [1, 2, 3, 0, 1]) {
        const ts0 = performance.now();
        await page.evaluate((idx) => { if (typeof window.goTab === 'function') window.goTab(idx); }, tabIdx);
        await page.waitForTimeout(40);
        switchTimes.push(Math.round(performance.now() - ts0));
      }
      tabSwitchMedianMs = median(switchTimes);
    }

    runs.push({
      ...perfData,
      ttiProxyMs,
      tabSwitchMedianMs,
      requests: reqLog.length,
      totalBytes,
      docBytes,
      scriptBytes,
      styleBytes,
    });
    await ctx.close();
  }

  return {
    name,
    runs,
    median: {
      domContentLoadedMs: median(runs.map((r) => r.domContentLoadedMs)),
      loadEventMs: median(runs.map((r) => r.loadEventMs)),
      ttiProxyMs: median(runs.map((r) => r.ttiProxyMs)),
      fcpMs: median(runs.map((r) => r.fcpMs)),
      lcpMs: median(runs.map((r) => r.lcpMs)),
      cls: median(runs.map((r) => r.cls)),
      longTaskCount: median(runs.map((r) => r.longTaskCount)),
      longTaskTotalMs: median(runs.map((r) => r.longTaskTotalMs)),
      jsHeapMB: median(runs.map((r) => r.jsHeapMB)),
      tabSwitchMedianMs: median(runs.map((r) => r.tabSwitchMedianMs)),
      requests: median(runs.map((r) => r.requests)),
      totalBytes: median(runs.map((r) => r.totalBytes)),
      docBytes: median(runs.map((r) => r.docBytes)),
      scriptBytes: median(runs.map((r) => r.scriptBytes)),
      styleBytes: median(runs.map((r) => r.styleBytes)),
    },
  };
}

async function runErgonomicsAndTimerAudit(browser, origin, docs) {
  const activeClient = docs['clients/ux-client-active'];
  const ctx = await createUxContext(browser, {
    origin,
    mode: 'harness',
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
    seedDocs: docs,
    authUser: { uid: 'ux-client-active', email: activeClient.email, displayName: activeClient.displayName },
  });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(origin + '/cliente', { waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.goTab === 'function' && document.body.innerText.trim().length > 200);
  await page.waitForTimeout(350);
  await dismissClientOverlays(page);

  await page.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
  await page.waitForTimeout(350);
  await dismissClientOverlays(page);

  // Check Week-2 active set form fields & interactions needed to complete set 0
  const preCheck = await page.evaluate(() => {
    const key = 'log_2_0_0_s0';
    const carga = document.getElementById('carga_' + key);
    const reps = document.getElementById('reps_' + key);
    const saveBtn = document.querySelector('.set-save-primary') || [...document.querySelectorAll('button')].find((b) => /GUARDAR|COMPLETAR/i.test(b.textContent || ''));
    const rirBtns = document.querySelectorAll('[onclick*="setRirReal"]');
    return {
      hasCarga: !!carga,
      hasReps: !!reps,
      cargaEnterHint: carga ? carga.getAttribute('enterkeyhint') : null,
      repsEnterHint: reps ? reps.getAttribute('enterkeyhint') : null,
      cargaInputMode: carga ? carga.getAttribute('inputmode') : null,
      repsInputMode: reps ? reps.getAttribute('inputmode') : null,
      hasSaveBtn: !!saveBtn,
      saveBtnText: saveBtn ? saveBtn.textContent.trim() : null,
      rirBtnCount: rirBtns.length,
    };
  });

  // Measure keyboard-open overlap simulation (360x420 viewport height)
  await page.setViewportSize({ width: 360, height: 420 });
  await page.evaluate(() => {
    const reps = document.getElementById('reps_log_2_0_0_s0');
    if (reps) reps.focus();
  });
  await page.waitForTimeout(150);
  const kbCheck = await page.evaluate(() => {
    const key = 'log_2_0_0_s0';
    const reps = document.getElementById('reps_' + key);
    const saveBtn = document.querySelector('.set-save-primary') || [...document.querySelectorAll('button')].find((b) => /GUARDAR|COMPLETAR/i.test(b.textContent || ''));
    const rr = reps ? reps.getBoundingClientRect() : null;
    const sr = saveBtn ? saveBtn.getBoundingClientRect() : null;
    return {
      repsInViewport: rr ? (rr.top >= 0 && rr.bottom <= window.innerHeight) : false,
      saveInViewport: sr ? (sr.top >= 0 && sr.bottom <= window.innerHeight) : false,
      saveTop: sr ? Math.round(sr.top) : null,
      vh: window.innerHeight,
    };
  });
  await page.setViewportSize({ width: 360, height: 800 });

  // Measure decimal comma support check (e.g. typing 82,5 in type=number vs normalized input)
  const commaTest = await page.evaluate(() => {
    const el = document.getElementById('carga_log_2_0_0_s0');
    if (!el) return { supported: false };
    try {
      el.value = '82,5';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { type: el.type, rawValueAfterAssign: el.value, acceptedCommaDirectly: el.value.includes('82') };
    } catch (e) {
      return { type: el.type, acceptedCommaDirectly: false, err: e.message };
    }
  });

  // Measure interaction count to log a set (click carga, type weight, click reps, type reps, select RIR, click save)
  let interactions = 0;
  await dismissClientOverlays(page);
  await page.locator('#carga_log_2_0_0_s0').click(); interactions++;
  await page.locator('#carga_log_2_0_0_s0').fill('82.5'); interactions++;
  await page.locator('#carga_log_2_0_0_s0').press('Enter'); interactions++;
  const enterMovedToReps = await page.evaluate(() => document.activeElement && document.activeElement.id === 'reps_log_2_0_0_s0');
  if (!enterMovedToReps) {
    await page.locator('#reps_log_2_0_0_s0').click(); interactions++;
  }
  await page.locator('#reps_log_2_0_0_s0').fill('9'); interactions++;
  const rirBtn = page.locator('[onclick*="setRirReal"][onclick*="log_2_0_0_s0"]').first();
  if (await rirBtn.count()) {
    await rirBtn.click();
    interactions++;
  }
  const saveLoc = page.locator('.set-save-primary').first();
  await saveLoc.click();
  interactions++;
  await page.waitForTimeout(450);

  const timerStateAfterSave = await page.evaluate(() => {
    const ov = document.getElementById('restTimerOverlay');
    const vis = ov && getComputedStyle(ov).display !== 'none';
    const hasPauseBtn = !!(ov && ov.querySelector('[data-ux-timer-pause], [onclick*="pauseRest"]'));
    const hasCancelBtn = !!(ov && ov.querySelector('[data-ux-timer-cancel], [onclick*="stopRestTimer"]'));
    const endLs = localStorage.getItem('vdsen_restEnd');
    const ctxLs = localStorage.getItem('vdsen_rest_ctx_v1');
    const doneSaved = !!document.querySelector('[onclick*="editSet"]');
    return { timerVisible: !!vis, doneSaved, hasPauseBtn, hasCancelBtn, endLs: !!endLs, ctxLs: !!ctxLs };
  });

  if (timerStateAfterSave.timerVisible) {
    await page.screenshot({ path: path.join(SHOT_DIR, `cliente-rest-timer-360x800.png`) });
  }

  // Test reload recovery of rest timer
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => typeof window.goTab === 'function' && document.body.innerText.trim().length > 200);
  await page.waitForTimeout(500);
  const timerAfterReload = await page.evaluate(() => {
    const ov = document.getElementById('restTimerOverlay');
    const pill = document.getElementById('timerPill');
    return {
      timerVisibleAfterReload: !!(ov && getComputedStyle(ov).display !== 'none'),
      pillVisibleAfterReload: !!(pill && getComputedStyle(pill).display !== 'none'),
      timerLabel: ov ? ov.innerText.replace(/\s+/g, ' ').slice(0, 120) : '',
    };
  });

  // Nutrition accessibility check
  await page.evaluate(() => { window.goTab(2); });
  await page.waitForTimeout(350);
  const nutritionCheck = await page.evaluate(() => {
    const mealCount = document.querySelectorAll('.meal').length;
    const divSust = document.querySelectorAll('[onclick*="aplicarSustInlineIdx"]').length;
    const btnSust = document.querySelectorAll('button[onclick*="aplicarSustInlineIdx"], .nu-sust-opt').length;
    const collapsedDetails = document.querySelectorAll('details.nu-sust').length;
    return { mealCount, totalSustControls: divSust, accessibleButtonSustControls: btnSust, collapsedDetails };
  });
  await page.evaluate(() => {
    const m = document.querySelector('.meal');
    if (m) m.scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOT_DIR, `cliente-nutricion-360x800.png`) });

  await ctx.close();
  return {
    preCheck,
    kbCheck,
    commaTest,
    enterMovedToReps,
    setLoggingInteractions: interactions,
    timerStateAfterSave,
    timerAfterReload,
    nutritionCheck,
    pageErrors,
  };
}

const srv = await startUxServer({ mode: 'harness' });
const browser = await launchUxBrowser();
const { coach, docs } = buildAllFixtures();
const activeClient = docs['clients/ux-client-active'];
const clientAuth = { uid: 'ux-client-active', email: activeClient.email, displayName: activeClient.displayName };
const coachAuth = { uid: coach.uid, email: coach.email, displayName: coach.displayName };

const report = {
  phase: PHASE,
  timestamp: new Date().toISOString(),
  note: 'All mobile/Android metrics measured in Playwright Chromium emulation (NOT physical device hardware).',
  viewports: {},
  axe: [],
  ergonomicsAndTimer: null,
  performance: {},
};

try {
  // 1. Viewport matrix & visual captures
  const keyShotViewports = new Set(['320x568', '360x800', '390x844', '768x1024', '1366x768', '800x360-landscape']);
  for (const vp of VIEWPORTS) {
    // CLIENTE
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        deviceScaleFactor: vp.deviceScaleFactor,
        userAgent: vp.userAgent,
        seedDocs: docs,
        authUser: clientAuth,
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(srv.origin + '/cliente', { waitUntil: 'load' });
      await page.waitForFunction(() => typeof window.goTab === 'function' && document.body.innerText.trim().length > 200);
      await page.waitForTimeout(300);
      await dismissClientOverlays(page);
      await page.evaluate(() => { if (typeof window.goTab === 'function') window.goTab(0); });
      await page.waitForTimeout(250);
      await dismissClientOverlays(page);
      const homeMetrics = await measureLayoutMetrics(page);
      if (keyShotViewports.has(vp.id)) {
        await page.screenshot({ path: path.join(SHOT_DIR, `cliente-home-${vp.id}.png`) });
      }

      await page.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
      await page.waitForTimeout(250);
      await dismissClientOverlays(page);
      const trainMetrics = await measureLayoutMetrics(page);
      if (keyShotViewports.has(vp.id)) {
        await page.screenshot({ path: path.join(SHOT_DIR, `cliente-entreno-${vp.id}.png`) });
      }

      if (vp.id === '390x844') {
        await page.evaluate(() => { window.goTab(3); });
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, `cliente-checkin-390x844.png`) });
        await page.evaluate(() => { window.goTab(4); });
        await page.waitForTimeout(200);
        await page.screenshot({ path: path.join(SHOT_DIR, `cliente-perfil-390x844.png`) });

        if (await page.evaluate(() => typeof toggleLightMode === 'function')) {
          await page.evaluate(() => { window.goTab(0); toggleLightMode(); });
          await page.waitForTimeout(250);
          report.axe.push(await runAxeAudit(page, 'cliente-home-light-390x844'));
          await page.screenshot({ path: path.join(SHOT_DIR, `cliente-home-light-390x844.png`) });
        }
      }

      report.viewports[vp.id] = {
        label: vp.label,
        clienteHome: homeMetrics,
        clienteEntreno: trainMetrics,
        clienteErrors: errs,
      };
      await ctx.close();
    }

    // COACH + RENOVACION on representative viewports + all 9 base viewports
    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        deviceScaleFactor: vp.deviceScaleFactor,
        userAgent: vp.userAgent,
        seedDocs: docs,
        authUser: coachAuth,
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(srv.origin + '/coach', { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.innerText.includes('INICIO') || document.body.innerText.includes('CLIENTES'));
      await page.waitForTimeout(300);
      const coachInicioMetrics = await measureLayoutMetrics(page);
      if (keyShotViewports.has(vp.id)) {
        await page.screenshot({ path: path.join(SHOT_DIR, `coach-inicio-${vp.id}.png`) });
      }
      // Open synthetic client detail (expediente)
      await page.evaluate(() => { if (typeof window.showClientDetail === 'function') window.showClientDetail('ux-client-active'); });
      await page.waitForTimeout(250);
      const coachDetailMetrics = await measureLayoutMetrics(page);
      if (keyShotViewports.has(vp.id)) {
        await page.screenshot({ path: path.join(SHOT_DIR, `coach-detail-${vp.id}.png`) });
      }

      report.viewports[vp.id].coachInicio = coachInicioMetrics;
      report.viewports[vp.id].coachDetail = coachDetailMetrics;
      report.viewports[vp.id].coachErrors = errs;
      await ctx.close();
    }

    {
      const ctx = await createUxContext(browser, {
        origin: srv.origin,
        mode: 'harness',
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        deviceScaleFactor: vp.deviceScaleFactor,
        userAgent: vp.userAgent,
        seedDocs: docs,
        authUser: null,
      });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load' });
      await page.waitForFunction(() => {
        const fv = document.getElementById('formView');
        const cl = document.getElementById('closed');
        return (fv && getComputedStyle(fv).display !== 'none') || (cl && getComputedStyle(cl).display !== 'none');
      });
      await page.waitForTimeout(200);
      const renMetrics = await measureLayoutMetrics(page);
      if (keyShotViewports.has(vp.id)) {
        await page.screenshot({ path: path.join(SHOT_DIR, `renovacion-${vp.id}.png`) });
      }
      report.viewports[vp.id].renovacion = renMetrics;
      report.viewports[vp.id].renovacionErrors = errs;
      await ctx.close();
    }
  }

  // 2. Axe A11y audits on key states at 390x844
  for (const spec of [
    { name: 'cliente-home-dark-390x844', url: '/cliente', auth: clientAuth, action: 'window.goTab(0);' },
    { name: 'cliente-entreno-390x844', url: '/cliente', auth: clientAuth, action: 'window.goTab(1); window.setEjActivo(0);' },
    { name: 'cliente-nutricion-390x844', url: '/cliente', auth: clientAuth, action: 'window.goTab(2);' },
    { name: 'coach-detail-390x844', url: '/coach', auth: coachAuth, action: 'if (window.showClientDetail) window.showClientDetail("ux-client-active");' },
    { name: 'renovacion-valid-390x844', url: '/renovacion#' + RENEWAL_TOKENS.valid, auth: null, action: null },
  ]) {
    const ctx = await createUxContext(browser, { origin: srv.origin, mode: 'harness', seedDocs: docs, authUser: spec.auth });
    const page = await ctx.newPage();
    await page.goto(srv.origin + spec.url, { waitUntil: 'load' });
    await page.waitForTimeout(450);
    await dismissClientOverlays(page);
    if (spec.action) {
      await page.evaluate(spec.action);
      await page.waitForTimeout(250);
    }
    report.axe.push(await runAxeAudit(page, spec.name));
    await ctx.close();
  }

  // 3. Ergonomics & Rest Timer Audit
  report.ergonomicsAndTimer = await runErgonomicsAndTimerAudit(browser, srv.origin, docs);

  // 4. Performance 5-run median Lab Benchmarks
  report.performance.cliente = await measurePerformanceSurface(browser, srv.origin, {
    name: 'cliente',
    url: '/cliente',
    authUser: clientAuth,
    docs,
    readyCheck: () => document.body.innerText.trim().length > 200,
  });
  report.performance.coach = await measurePerformanceSurface(browser, srv.origin, {
    name: 'coach',
    url: '/coach',
    authUser: coachAuth,
    docs,
    readyCheck: () => document.body.innerText.includes('CLIENTES TOTALES') || document.body.innerText.includes('INICIO'),
  });
  report.performance.renovacion = await measurePerformanceSurface(browser, srv.origin, {
    name: 'renovacion',
    url: '/renovacion#' + RENEWAL_TOKENS.valid,
    authUser: null,
    docs,
    readyCheck: () => !!document.getElementById('formView') && getComputedStyle(document.getElementById('formView')).display !== 'none',
  });

  // 4b. Capture local Design System demo when running after phase
  if (PHASE === 'after') {
    const dCtx = await createUxContext(browser, { origin: srv.origin, mode: 'harness', viewport: { width: 1024, height: 900 }, isMobile: false, hasTouch: false });
    const dPage = await dCtx.newPage();
    await dPage.goto(srv.origin + '/demo', { waitUntil: 'load' });
    await dPage.waitForTimeout(200);
    report.axe.push(await runAxeAudit(dPage, 'design-system-demo-dark'));
    await dPage.screenshot({ path: path.join(SHOT_DIR, 'design-system-demo-dark.png'), fullPage: true });
    await dPage.evaluate(() => document.documentElement.classList.add('light-mode'));
    await dPage.waitForTimeout(150);
    report.axe.push(await runAxeAudit(dPage, 'design-system-demo-light'));
    await dPage.screenshot({ path: path.join(SHOT_DIR, 'design-system-demo-light.png'), fullPage: true });
    await dCtx.close();
  }

  const outPath = path.join(REPORT_DIR, `${PHASE}-audit.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('AUDIT_COMPLETE', PHASE, 'saved:', outPath);
} finally {
  await browser.close();
  await srv.close();
}
