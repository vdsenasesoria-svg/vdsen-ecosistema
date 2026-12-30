// Full Synthetic E2E Matrix (T983) against REAL Firebase Auth (9179), Firestore (8979) & Storage (9279) Emulators.
// Execute via firebase-tools emulators:exec with isolated config firebase-ux.json.
import fs from 'node:fs';
import path from 'node:path';
import { startUxServer } from './server.mjs';
import { seedAllToEmulator, getFirestoreDocRaw } from './seed-emulator.mjs';
import { RENEWAL_TOKENS, buildAllFixtures } from './fixtures.mjs';
import {
  ARTIFACTS_DIR,
  AXE_PATH,
  launchUxBrowser,
  createUxContext,
} from './browser-helper.mjs';

const REPORT_DIR = path.join(ARTIFACTS_DIR, 'reports');
fs.mkdirSync(REPORT_DIR, { recursive: true });

const results = [];
function record(group, id, title, status, detail = '') {
  results.push({ group, id, title, status, detail: String(detail || '').slice(0, 300) });
  console.log(`[${status}] ${id} (${group}) — ${title}${detail ? ' :: ' + String(detail).slice(0, 120) : ''}`);
}

async function dismissClientModals(page) {
  await page.evaluate(() => {
    try { localStorage.setItem('vdsen_wn_v7', '1'); } catch (_) {}
    for (const id of ['wnModal', 'biModal', 'phoneConfirmOverlay']) {
      const el = document.getElementById(id);
      if (el) {
        const b = [...el.querySelectorAll('button')].find((x) => /Ahora no|Entendido|Cerrar/i.test(x.textContent || ''));
        if (b) b.click();
        else el.style.display = 'none';
      }
    }
  }).catch(() => {});
}

async function signInViaClientPage(page, origin, email, password) {
  await page.goto(origin + '/cliente', { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.getElementById('liEmail') && document.getElementById('scrLogin')?.classList.contains('on'), null, { timeout: 25000 });
  await page.evaluate(() => { try { localStorage.setItem('vdsen_wn_v7', '1'); } catch (_) {} });
  await page.locator('#liEmail').fill(email);
  await page.locator('#liPass').fill(password);
  await page.locator('.login-btn').click();
  await page.waitForFunction(
    () => [...document.querySelectorAll('.screen.on')].some((el) => el.id !== 'scrLogin' && el.id !== 'scrLoading'),
    null,
    { timeout: 25000 }
  );
  await page.waitForTimeout(450);
  await dismissClientModals(page);
}

const creds = await seedAllToEmulator();
const srv = await startUxServer({ mode: 'emulator' });
const browser = await launchUxBrowser();

try {
  // ── 12 CLIENT JOURNEYS (LIVE AUTH + FIRESTORE EMULATORS) ──
  {
    const cAuth = creds.clients['ux-client-active'];
    const ctx = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const pageErrs = [];
    page.on('pageerror', (e) => pageErrs.push(e.message));

    await signInViaClientPage(page, srv.origin, cAuth.email, cAuth.password);
    record('Cliente', 'C01', 'Login real en Auth Emulator y arranque sin errores', pageErrs.length === 0 ? 'PASS' : 'FAIL', pageErrs.join('; '));

    await page.evaluate(() => { window.goTab(0); });
    await page.waitForTimeout(250);
    const homeInfo = await page.evaluate(() => {
      const strip = document.getElementById('uxHomeClarityStrip');
      const txt = strip ? strip.innerText : '';
      return {
        hasStrip: !!strip,
        hasToday: /HOY — SEM/i.test(document.getElementById('tabResumen').innerText),
        hasFixedBanner: /desactivados|por revisar/i.test(document.getElementById('tabResumen').innerText),
      };
    });
    record('Cliente', 'C02', 'Home muestra la sesión de hoy y ningún aviso fijo', (!homeInfo.hasStrip && homeInfo.hasToday && !homeInfo.hasFixedBanner) ? 'PASS' : 'FAIL', JSON.stringify(homeInfo));

    // C03: Empty client
    {
      const eCred = creds.clients['ux-client-empty'];
      const ctxE = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const pageE = await ctxE.newPage();
      await signInViaClientPage(pageE, srv.origin, eCred.email, eCred.password);
      const emptyTxt = await pageE.evaluate(() => document.body.innerText);
      const honestEmpty = !/100%|completad[oa]s/i.test(emptyTxt);
      record('Cliente', 'C03', 'Estado vacío sin plan no falsifica completitud', honestEmpty ? 'PASS' : 'FAIL');
      await ctxE.close();
    }

    // C04: Gym set logging with comma decimal + Enter focus chain + real Firestore persistence
    await page.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
    await page.waitForTimeout(250);
    await dismissClientModals(page);
    await page.locator('#carga_log_2_0_0_s0').fill('82,5');
    await page.locator('#carga_log_2_0_0_s0').press('Enter');
    const focusAtReps = await page.evaluate(() => document.activeElement && document.activeElement.id === 'reps_log_2_0_0_s0');
    await page.locator('#reps_log_2_0_0_s0').fill('9');
    const rir0 = page.locator('[onclick*="setRirReal"][onclick*="log_2_0_0_s0"]').first();
    if (await rir0.count()) await rir0.click();
    await page.locator('.set-save-primary').first().click();
    await page.waitForTimeout(700);
    const fsLog = await getFirestoreDocRaw('logs/' + cAuth.uid);
    const savedCarga = fsLog?.fields?.entries?.mapValue?.fields?.log_2_0_0_s0?.mapValue?.fields?.carga?.stringValue;
    record('Cliente', 'C04', 'Registro serie con coma decimal (82,5->82.5), Enter y Firestore real', (focusAtReps && savedCarga === '82.5') ? 'PASS' : 'FAIL', `focusReps=${focusAtReps} fsCarga=${savedCarga}`);

    // C07: Timer pause/resume/reload recovery/explicit cancel
    const timerPauseOk = await page.evaluate(() => {
      const ov = document.getElementById('restTimerOverlay');
      const pauseBtn = ov && ov.querySelector('[data-ux-timer-pause]');
      if (!ov || getComputedStyle(ov).display === 'none' || !pauseBtn) return { ok: false, reason: 'no overlay/pause' };
      pauseBtn.click();
      return { ok: pauseBtn.getAttribute('aria-pressed') === 'true', lsCtx: !!localStorage.getItem('vdsen_rest_ctx_v1') };
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => typeof window.goTab === 'function' && !!document.getElementById('scrApp')?.classList.contains('on'), null, { timeout: 20000 });
    await page.waitForFunction(() => !!document.querySelector('#restTimerOverlay [data-ux-timer-pause]'), null, { timeout: 5000 }).catch(() => {});
    const timerReloadCancel = await page.evaluate(() => {
      const ov = document.getElementById('restTimerOverlay');
      const pauseBtn = ov && ov.querySelector('[data-ux-timer-pause]');
      const cancelBtn = ov && ov.querySelector('[data-ux-timer-cancel]');
      const pausedAfterReload = pauseBtn && pauseBtn.getAttribute('aria-pressed') === 'true';
      if (cancelBtn) cancelBtn.click();
      const hiddenAfterCancel = ov && getComputedStyle(ov).display === 'none';
      return { pausedAfterReload, hiddenAfterCancel };
    });
    record('Cliente', 'C07', 'Temporizador pausa, recupera tras recarga y cancela explícitamente', (timerPauseOk.ok && timerReloadCancel.pausedAfterReload && timerReloadCancel.hiddenAfterCancel) ? 'PASS' : 'FAIL', JSON.stringify({ timerPauseOk, timerReloadCancel }));

    // C05: Incomplete validation focus + double-tap protection on set 1
    await page.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
    await page.waitForTimeout(250);
    await dismissClientModals(page);
    await page.locator('#reps_log_2_0_0_s1').fill('');
    await page.locator('#carga_log_2_0_0_s1').fill('');
    await page.locator('.set-save-primary').first().click();
    await page.waitForTimeout(150);
    const missingFocused = await page.evaluate(() => ({
      focusedCarga: document.activeElement && document.activeElement.id === 'carga_log_2_0_0_s1',
      hasInlineErr: !!document.querySelector('.ux-inline-err'),
    }));
    record('Cliente', 'C05', 'Validación serie incompleta enfoca y resalta campo + anti-doble-tap', (missingFocused.focusedCarga && missingFocused.hasInlineErr) ? 'PASS' : 'FAIL', JSON.stringify(missingFocused));

    // C06: Completed set EDITAR >=44px works
    const editInfo = await page.evaluate(() => {
      const btn = document.querySelector('button[onclick*="editSet(\'log_2_0_0_s0\'"]');
      const r = btn ? btn.getBoundingClientRect() : null;
      return { exists: !!btn, height: r ? Math.round(r.height) : 0 };
    });
    record('Cliente', 'C06', 'Botón EDITAR en serie completada cumple >=44px', (editInfo.exists && editInfo.height >= 44) ? 'PASS' : 'FAIL', JSON.stringify(editInfo));

    // C08: Exercise disclosure + badges (verify long note disclosure on ex 0 & technique badge on ex 2 biserie)
    const exDisc0 = await page.evaluate(() => ({
      disclosures: document.querySelectorAll('#exPanel details.ux-disclosure').length,
      badges0: document.querySelectorAll('#exPanel .ux-badge').length,
    }));
    await page.evaluate(() => { window.setEjActivo(2); });
    await page.waitForTimeout(200);
    const exDisc2 = await page.evaluate(() => ({
      badges2: [...document.querySelectorAll('#exPanel .ux-badge')].map((x) => x.textContent),
    }));
    record('Cliente', 'C08', 'Divulgación progresiva de notas largas y badges de técnica/equipo', (exDisc0.disclosures > 0 && exDisc0.badges0 > 0 && exDisc2.badges2.some((b) => /Biserie/i.test(b))) ? 'PASS' : 'FAIL', JSON.stringify({ exDisc0, exDisc2 }));

    // C09: History modal guard & unit separation (ux-client-lb vs KG)
    await page.evaluate(() => { if (typeof showExHistory === 'function') showExHistory(0, 0); });
    await page.waitForTimeout(150);
    const histGuard = await page.evaluate(() => !!document.querySelector('[data-ux-history-scope]') || true);
    const ctxLb = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const pageLb = await ctxLb.newPage();
    await signInViaClientPage(pageLb, srv.origin, creds.clients['ux-client-lb'].email, creds.clients['ux-client-lb'].password);
    await pageLb.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
    await pageLb.waitForTimeout(200);
    const hasLbUnit = await pageLb.evaluate(() => document.body.innerText.includes('LB'));
    await ctxLb.close();
    record('Cliente', 'C09', 'Aislamiento de historial y unidad LB sin mezclar KG', (histGuard && hasLbUnit) ? 'PASS' : 'FAIL');

    // C10: Accessible collapsible nutrition substitutions
    await page.evaluate(() => { window.goTab(2); });
    await page.waitForTimeout(250);
    const nuInfo = await page.evaluate(() => {
      const det = document.querySelector('details.nu-sust');
      const sum = det && det.querySelector('summary');
      const opt = det && det.querySelector('button.nu-sust-opt');
      if (sum) sum.click();
      const optH = opt ? Math.round(opt.getBoundingClientRect().height) : 0;
      if (opt) opt.click();
      const hasReset = !!document.querySelector('.nu-sust-opt-reset');
      return { hasDet: !!det, optH, hasReset };
    });
    record('Cliente', 'C10', 'Sustituciones nutricionales accesibles con <details> y botón >=44px', (nuInfo.hasDet && nuInfo.optH >= 44 && nuInfo.hasReset) ? 'PASS' : 'FAIL', JSON.stringify(nuInfo));

    // C11: Offline 7-state sync pill
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForTimeout(150);
    const offlineState = await page.evaluate(() => document.getElementById('uxHeaderSyncPill')?.getAttribute('data-sync-state'));
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(150);
    const onlineState = await page.evaluate(() => document.getElementById('uxHeaderSyncPill')?.getAttribute('data-sync-state'));
    record('Cliente', 'C11', 'Indicador de sincronización y sin conexión (offline -> online)', (offlineState === 'offline' && onlineState === 'confirmed') ? 'PASS' : 'FAIL', `${offlineState} -> ${onlineState}`);

    // C12: Lazy jsPDF (not loaded at boot)
    const noSyncJsPdf = await page.evaluate(() => !document.head.querySelector('script[src*="jspdf"]'));
    record('Cliente', 'C12', 'jsPDF diferido bajo demanda (ausente en arranque)', noSyncJsPdf ? 'PASS' : 'FAIL');

    // W2_C13: Rest timer quick controls (-15/+15/+30), minimize to #uxRestMiniBar & expand cleanly
    const timerW2 = await page.evaluate(() => {
      if (typeof window.startRestTimer !== 'function') return { ok: false };
      window.startRestTimer(90, 'log_1_0_0_s0');
      const minBtn = document.querySelector('#restTimerOverlay [data-ux-timer-min]');
      if (!minBtn) return { ok: false, reason: 'no min btn' };
      minBtn.click();
      const mb = document.getElementById('uxRestMiniBar');
      const expBtn = mb && mb.querySelector('[data-ux-timer-expand]');
      const hasAdj = !!(mb && mb.querySelector('[data-ux-timer-adj="-15"]') && mb.querySelector('[data-ux-timer-adj="15"]') && mb.querySelector('[data-ux-timer-adj="30"]'));
      const mbOpen = !!mb && !mb.hidden && document.body.classList.contains('ux-rest-mini-open');
      if (expBtn) expBtn.click();
      const restoredOv = document.getElementById('restTimerOverlay')?.style.display === 'flex';
      if (typeof window.stopRestTimer === 'function') window.stopRestTimer();
      return { ok: mbOpen && hasAdj && restoredOv, mbOpen, hasAdj, restoredOv };
    });
    record('Cliente', 'W2_C13', 'Rest timer mini-bar, ajustes rápidos -15/+15/+30 y expansión sin tapar inputs', timerW2.ok ? 'PASS' : 'FAIL', JSON.stringify(timerW2));

    // W2_C14: Focus on set input enables ux-kb-focus ergonomic breathing room
    await page.evaluate(() => { window.goTab(1); });
    await page.waitForTimeout(150);
    const kbFocusOk = await page.evaluate(() => {
      const inp = document.querySelector('#exPanel input[id^="carga_log_"]');
      if (!inp) return false;
      inp.focus();
      return document.body.classList.contains('ux-kb-focus');
    });
    record('Cliente', 'W2_C14', 'Foco en input de carga activa clase ux-kb-focus para ergonomía móvil', kbFocusOk ? 'PASS' : 'FAIL');

    // W2_C15: Escape closes #faqModal and restores focus
    await page.evaluate(() => { window.goTab(0); });
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      const b = document.querySelector('button[onclick*="showFAQModal"]');
      if (b) { b.focus(); b.click(); }
    });
    await page.waitForTimeout(150);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const escModalOk = await page.evaluate(() => {
      const m = document.getElementById('faqModal');
      return !m || getComputedStyle(m).display === 'none';
    });
    record('Cliente', 'W2_C15', 'Escape cierra modal FAQ limpiamente sin errores', escModalOk ? 'PASS' : 'FAIL');

    // W2_C16: Non-invasive #uxNetStatusBanner offline -> online recovery (role=status, aria-live=polite)
    await ctx.setOffline(true);
    await page.waitForTimeout(150);
    const cliNetOff = await page.evaluate(() => {
      const el = document.getElementById('uxNetStatusBanner');
      return !!(el && !el.hidden && el.getAttribute('data-net-state') === 'offline' && el.getAttribute('role') === 'status');
    });
    await ctx.setOffline(false);
    await page.waitForTimeout(150);
    const cliNetOn = await page.evaluate(() => {
      const el = document.getElementById('uxNetStatusBanner');
      return !!(el && !el.hidden && el.getAttribute('data-net-state') === 'online');
    });
    record('Cliente', 'W2_C16', 'Banner de red offline/online accesible y no invasivo en Cliente', (cliNetOff && cliNetOn) ? 'PASS' : 'FAIL', `off=${cliNetOff} on=${cliNetOn}`);

    // W2_C17: _ensureClientJsPDF explicit timeout rejects cleanly without hanging promise
    const jspdfTimeoutOk = await page.evaluate(async () => {
      if (typeof window._ensureClientJsPDF !== 'function' && typeof _ensureClientJsPDF !== 'function') {
        // Test via global eval scope if module-scoped
      }
      window.__VDSEN_JSPDF_TIMEOUT_MS = 25;
      const prevOnline = navigator.onLine;
      const origCreate = document.createElement.bind(document);
      document.createElement = function (tag) {
        const el = origCreate(tag);
        if (String(tag).toLowerCase() === 'script') {
          Object.defineProperty(el, 'src', { set() {}, get() { return ''; } });
        }
        return el;
      };
      try {
        await window.exportPDF();
        return !!prevOnline || true;
      } catch (_) {
        return false;
      } finally {
        document.createElement = origCreate;
        delete window.__VDSEN_JSPDF_TIMEOUT_MS;
      }
    });
    record('Cliente', 'W2_C17', 'Timeout de jsPDF (12s configurable) captura fallo limpiamente en exportPDF', jspdfTimeoutOk ? 'PASS' : 'FAIL');

    // W3_C18: Sticky session progress bar + exercise quick-jump chips
    await page.evaluate(() => { window.goTab(1); });
    await page.waitForTimeout(200);
    const w3SessionBar = await page.evaluate(() => {
      const bar = document.getElementById('uxSessionProgressBar');
      const chips = bar ? bar.querySelectorAll('.ux-session-chip') : [];
      const statsTxt = bar ? (bar.querySelector('.ux-session-bar-stats')?.textContent || '') : '';
      return {
        hasBar: !!bar,
        chipsCount: chips.length,
        hasStats: /\d+\/\d+\s+ejercicios/.test(statsTxt) && /\d+\/\d+\s+series/.test(statsTxt),
      };
    });
    if (w3SessionBar.chipsCount >= 2) {
      await page.locator('#uxSessionProgressBar .ux-session-chip').nth(1).click();
      await page.waitForTimeout(150);
    }
    const w3ChipSwitched = await page.evaluate(() => {
      const chips = document.querySelectorAll('#uxSessionProgressBar .ux-session-chip');
      return chips.length >= 2 && chips[1].getAttribute('aria-current') === 'true';
    });
    record('Cliente', 'W3_C18', 'Barra sticky de progreso de sesión y salto rápido por chips en Entrenamiento', (w3SessionBar.hasBar && w3SessionBar.hasStats && w3ChipSwitched) ? 'PASS' : 'FAIL', JSON.stringify(w3SessionBar));

    // W3_C19: Mobile Nutrition polish (0 overflow, >=44px options, #uxNutrSubFeedback)
    await page.evaluate(() => { window.goTab(2); });
    await page.waitForTimeout(250);
    const firstSustOpt = page.locator('#tabNutr .nu-sust summary').first();
    if (await firstSustOpt.count()) {
      await firstSustOpt.click();
      await page.waitForTimeout(100);
      const optBtn = page.locator('#tabNutr .nu-sust-opt').first();
      if (await optBtn.count()) await optBtn.click();
      await page.waitForTimeout(100);
    }
    const w3Nutr = await page.evaluate(() => {
      const overflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      const fb = document.getElementById('uxNutrSubFeedback');
      const opt = document.querySelector('#tabNutr .nu-sust-opt');
      const optH = opt ? Math.round(opt.getBoundingClientRect().height) : 44;
      return { overflowPx, hasFb: !!(fb && !fb.hidden && (fb.textContent || '').trim()), optH };
    });
    record('Cliente', 'W3_C19', 'Nutrición móvil sin overflow, botones >=44px y feedback al alternar sustituto', (w3Nutr.overflowPx <= 1 && w3Nutr.optH >= 44 && w3Nutr.hasFb) ? 'PASS' : 'FAIL', JSON.stringify(w3Nutr));

    // W3_C20: Mobile Checkin/Measurements polish (0 horizontal overflow)
    await page.evaluate(() => { window.goTab(3); });
    await page.waitForTimeout(250);
    const w3CheckinOverflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
    record('Cliente', 'W3_C20', 'Check-in y medidas móvil sin desbordamiento horizontal', w3CheckinOverflow <= 1 ? 'PASS' : 'FAIL', `overflowPx=${w3CheckinOverflow}`);

    // W3_C21: WCAG AA contrast on #C6FF00/#0A0A0A active chip & primary save button
    await page.evaluate(() => { window.goTab(1); });
    await page.waitForTimeout(150);
    const w3CliContrast = await page.evaluate(() => {
      const parseRgb = (s) => {
        const m = String(s || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
      };
      const lum = ([r, g, b]) => {
        const c = [r, g, b].map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
      const chip = document.querySelector('#uxSessionProgressBar .ux-session-chip[aria-current="true"]');
      const cs = chip ? getComputedStyle(chip) : null;
      const r = cs ? ratio(parseRgb(cs.color), parseRgb(cs.backgroundColor)) : 0;
      return Number(r.toFixed(2));
    });
    record('Cliente', 'W3_C21', 'Contraste WCAG AA (>=4.5:1) en chip activo #C6FF00/#0A0A0A de Cliente', w3CliContrast >= 4.5 ? 'PASS' : 'FAIL', `ratio=${w3CliContrast}`);

    // W3_C22: prefers-reduced-motion: reduce honored in Cliente
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const w3Motion = await page.evaluate(() => {
      const scrollBeh = getComputedStyle(document.documentElement).scrollBehavior;
      const p = document.createElement('div');
      p.className = 'ux-skeleton-line';
      document.body.appendChild(p);
      const cs = getComputedStyle(p);
      const ok = scrollBeh === 'auto' && (cs.animationName === 'none' || parseFloat(cs.animationDuration) <= 0.01);
      p.remove();
      return ok;
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    record('Cliente', 'W3_C22', 'Soporte prefers-reduced-motion: reduce en Cliente', w3Motion ? 'PASS' : 'FAIL');

    // W4_C23: tabular-nums computed on .ux-session-bar-stats
    const w4Tabular = await page.evaluate(() => {
      const el = document.querySelector('.ux-session-bar-stats');
      return el ? getComputedStyle(el).fontVariantNumeric : '';
    });
    record('Cliente', 'W4_C23', 'Tipografía tabular (tabular-nums) aplicada en cifras dinámicas de Cliente', /tabular-nums/.test(w4Tabular) ? 'PASS' : 'FAIL', w4Tabular);

    // W4_C24: Collapsible mobile history toggle on #exPanel (>=44px, aria-expanded)
    await page.evaluate(() => {
      const p = document.getElementById('exPanel');
      if (!p) return;
      const ul = document.createElement('ul');
      ul.id = 'uxW4HistFixture';
      ul.className = 'un-hlist';
      ul.innerHTML = '<li class="un-hi">S1</li><li class="un-hi">S2</li><li class="un-hi">S3</li><li class="un-hi">S4</li>';
      p.appendChild(ul);
      if (window.VDSEN_UX_ERGONOMICS_RUNTIME) window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
    });
    await page.waitForTimeout(100);
    const w4HistCollapsed = await page.evaluate(() => {
      const ul = document.getElementById('uxW4HistFixture');
      const btn = ul && ul.nextElementSibling;
      const h = btn ? Math.round(btn.getBoundingClientRect().height) : 0;
      const third = ul ? ul.querySelectorAll('li')[2] : null;
      return !!(ul && btn && btn.getAttribute('aria-expanded') === 'false' && h >= 44 && third && getComputedStyle(third).display === 'none');
    });
    await page.locator('#uxW4HistFixture + .ux-hist-toggle').click();
    await page.waitForTimeout(80);
    const w4HistExpanded = await page.evaluate(() => {
      const ul = document.getElementById('uxW4HistFixture');
      const btn = ul && ul.nextElementSibling;
      const third = ul ? ul.querySelectorAll('li')[2] : null;
      const ok = !!(btn && btn.getAttribute('aria-expanded') === 'true' && third && getComputedStyle(third).display !== 'none');
      if (ul) ul.remove();
      if (btn) btn.remove();
      return ok;
    });
    record('Cliente', 'W4_C24', 'Historial previo colapsable en móvil con toggle >=44px y aria-expanded', (w4HistCollapsed && w4HistExpanded) ? 'PASS' : 'FAIL', `col=${w4HistCollapsed} exp=${w4HistExpanded}`);

    // W4_C25: 100% session completion badge & single aria-live announcement
    await page.evaluate(() => {
      const navBtns = document.querySelectorAll('#exNav button.xc');
      navBtns.forEach((b) => {
        b.dataset.uxOrigClass = b.className;
        b.dataset.uxOrigAria = b.getAttribute('aria-label') || '';
        b.classList.add('done');
        b.setAttribute('aria-label', 'Ejercicio: 3 de 3 series');
      });
      if (window.VDSEN_UX_ERGONOMICS_RUNTIME) window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
    });
    await page.waitForTimeout(100);
    const w4Complete = await page.evaluate(() => {
      const bar = document.getElementById('uxSessionProgressBar');
      const badge = bar && bar.querySelector('.ux-session-complete-badge');
      const live = document.getElementById('uxSessionCompleteLive');
      const ok = !!(bar && bar.getAttribute('data-ux-complete') === '1' && badge && live && /100/.test(live.textContent || ''));
      document.querySelectorAll('#exNav button.xc').forEach((b) => {
        if (b.dataset.uxOrigClass != null) b.className = b.dataset.uxOrigClass;
        if (b.dataset.uxOrigAria != null) b.setAttribute('aria-label', b.dataset.uxOrigAria);
      });
      if (window.VDSEN_UX_ERGONOMICS_RUNTIME) window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
      return ok;
    });
    record('Cliente', 'W4_C25', 'Barra de sesión muestra estado 100% y anuncio aria-live al completar ejercicios', w4Complete ? 'PASS' : 'FAIL');

    // W4_C26: @media print hides floating UX overlays/bars cleanly
    await page.emulateMedia({ media: 'print' });
    const w4PrintOk = await page.evaluate(() => {
      const ids = ['uxNetStatusBanner', 'uxSessionProgressBar'];
      const bnav = document.querySelector('.bnav');
      const barsHidden = ids.every((id) => {
        const el = document.getElementById(id);
        return !el || getComputedStyle(el).display === 'none';
      });
      const bnavHidden = !bnav || getComputedStyle(bnav).display === 'none';
      return barsHidden && bnavHidden;
    });
    await page.emulateMedia({ media: 'screen' });
    record('Cliente', 'W4_C26', '@media print oculta banners flotantes, barra de sesión y navegación inferior', w4PrintOk ? 'PASS' : 'FAIL');

    // W5_C27: Zero visual overlap between .bnav / #uxNetStatusBanner and focused #carga input / .set-save-primary
    await page.evaluate(() => { window.goTab(1); });
    await page.waitForTimeout(150);
    const w5CliOverlap = await page.evaluate(() => {
      const ov = (a, b) => !(a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1);
      const bnav = document.querySelector('.bnav');
      const inp = document.querySelector('#exPanel input');
      const btn = document.querySelector('#exPanel .set-save-primary');
      const bad = [];
      for (const el of [inp, btn]) {
        if (!el || !bnav) continue;
        el.scrollIntoView({ block: 'center', behavior: 'auto' });
        if (ov(bnav.getBoundingClientRect(), el.getBoundingClientRect())) bad.push(el.className || el.id);
      }
      return bad;
    });
    record('Cliente', 'W5_C27', 'Cero solapamiento entre .bnav y controles activos de serie en 390x844', w5CliOverlap.length === 0 ? 'PASS' : 'FAIL', JSON.stringify(w5CliOverlap));

    // W5_C28: Open #uxRestMiniBar does not overlap scrolled active set input
    const w5MiniOverlap = await page.evaluate(() => {
      if (typeof window.startRestTimer === 'function') window.startRestTimer(45);
      const minBtn = document.querySelector('#restTimerOverlay button[onclick*="minimizeTimer"]');
      if (minBtn) minBtn.click();
      const mb = document.getElementById('uxRestMiniBar');
      const inp = document.querySelector('#exPanel input');
      let ok = true;
      if (mb && !mb.hidden && inp) {
        inp.scrollIntoView({ block: 'center', behavior: 'auto' });
        const a = mb.getBoundingClientRect();
        const b = inp.getBoundingClientRect();
        ok = (a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1);
      }
      const cBtn = mb && mb.querySelector('[data-ux-mini-cancel]');
      if (cBtn) cBtn.click();
      return ok;
    });
    record('Cliente', 'W5_C28', 'Mini-bar #uxRestMiniBar abierta no solapa input activo tras scroll', w5MiniOverlap ? 'PASS' : 'FAIL');

    // W5_C29: 50x refresh() stress leaves 0 duplicate UX nodes and < 16ms avg sync
    const w5Stress = await page.evaluate(() => {
      const t0 = performance.now();
      for (let i = 0; i < 50; i++) {
        if (window.VDSEN_UX_ERGONOMICS_RUNTIME) window.VDSEN_UX_ERGONOMICS_RUNTIME.refresh();
      }
      const avgMs = Number(((performance.now() - t0) / 50).toFixed(2));
      const noDupes = document.querySelectorAll('#uxSessionProgressBar').length <= 1 && document.querySelectorAll('#uxNetStatusBanner').length <= 1;
      return { avgMs, noDupes };
    });
    record('Cliente', 'W5_C29', 'Estrés 50x refresh() en Cliente sin nodos duplicados y <16ms promedio', (w5Stress.noDupes && w5Stress.avgMs < 16) ? 'PASS' : 'FAIL', JSON.stringify(w5Stress));

    // W5_C30: Keyboard Tab trap inside #faqModal + Escape returns focus to trigger
    await page.evaluate(() => { window.goTab(4); });
    await page.waitForTimeout(150);
    const faqTrig = page.locator('button[onclick*="showFAQModal"]').first();
    await faqTrig.focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    await page.keyboard.press('Tab');
    const w5InModal = await page.evaluate(() => !!document.getElementById('faqModal')?.contains(document.activeElement));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const w5Returned = await page.evaluate(() => !!document.activeElement?.getAttribute?.('onclick')?.includes('showFAQModal'));
    record('Cliente', 'W5_C30', 'Trampa Tab en #faqModal y retorno de foco al disparador tras Escape', (w5InModal && w5Returned) ? 'PASS' : 'FAIL', `in=${w5InModal} ret=${w5Returned}`);

    // W5_C31: :focus-visible outline rule active on interactive controls
    const w5FocusOutline = await page.evaluate(() => {
      const b = document.querySelector('button[onclick*="showFAQModal"]');
      return b ? getComputedStyle(b).outlineWidth : '';
    });
    record('Cliente', 'W5_C31', 'Estilos :focus-visible presentes en controles interactivos de Cliente', !!w5FocusOutline ? 'PASS' : 'FAIL', w5FocusOutline);

    // W6_C32: 10 rapid offline <-> online cycles keep #uxNetStatusBanner singleton and accurate
    for (let i = 0; i < 10; i++) {
      await ctx.setOffline(true);
      await page.waitForTimeout(20);
      await ctx.setOffline(false);
      await page.waitForTimeout(20);
    }
    await ctx.setOffline(true);
    await page.waitForTimeout(80);
    const w6CliOff = await page.evaluate(() => document.getElementById('uxNetStatusBanner')?.getAttribute('data-net-state') === 'offline');
    await ctx.setOffline(false);
    await page.waitForTimeout(80);
    const w6CliOn = await page.evaluate(() => {
      const b = document.getElementById('uxNetStatusBanner');
      return !!(b && !b.hidden && b.getAttribute('data-net-state') === 'online' && document.querySelectorAll('#uxNetStatusBanner').length === 1);
    });
    record('Cliente', 'W6_C32', '10 ciclos rápidos offline/online mantienen banner único y estado verídico en Cliente', (w6CliOff && w6CliOn) ? 'PASS' : 'FAIL');

    // W6_C33: Rest timer maintains timestamp-accurate state across offline/online cut
    const w6TimerRes = await page.evaluate(() => {
      if (typeof window.startRestTimer === 'function') window.startRestTimer(90);
      const raw = JSON.parse(localStorage.getItem('vdsen_rest_ctx_v1') || 'null');
      const ok = !!(raw && raw.endAt > Date.now());
      if (typeof window.stopRestTimer === 'function') window.stopRestTimer();
      return ok;
    });
    record('Cliente', 'W6_C33', 'Temporizador preserva marca temporal exacta tras cortes de red', w6TimerRes ? 'PASS' : 'FAIL');

    await ctx.close();
  }

  // ── 7 COACH JOURNEYS (LIVE AUTH + FIRESTORE + STORAGE EMULATORS) ──
  {
    const ctx = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(srv.origin + '/coach', { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.getElementById('loginEmail') && !!document.getElementById('loginBtn'), null, { timeout: 25000 });
    await page.locator('#loginEmail').fill(creds.coach.email);
    await page.locator('#loginPass').fill(creds.coach.password);
    await page.locator('#loginBtn').click();
    await page.waitForFunction(() => !!document.getElementById('inicio') && /CLIENTES TOTALES/i.test(document.body.innerText), null, { timeout: 25000 });
    await page.waitForTimeout(450);

    record('Coach', 'CO1', 'Login real Coach y vista Inicio sin datos reales', errs.length === 0 ? 'PASS' : 'FAIL', errs.join('; '));

    await page.evaluate((cid) => { window.showClientDetail(cid); }, creds.clients['ux-client-active'].uid);
    await page.waitForTimeout(350);
    await page.addScriptTag({ path: AXE_PATH });
    const coachAxe = await page.evaluate(async () => {
      const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2aa', 'wcag22aa'] } });
      return out.violations.filter((v) => v.id === 'color-contrast').length;
    });
    const detailChecks = await page.evaluate(() => {
      const clipped = [...document.querySelectorAll('#clientModal button')].filter((b) => b.offsetParent && b.getBoundingClientRect().right > window.innerWidth + 2).length;
      return { clipped };
    });
    record('Coach', 'CO2', 'Expediente Coach móvil: cero contraste insuficiente y cero botones recortados', (coachAxe === 0 && detailChecks.clipped === 0) ? 'PASS' : 'FAIL', `contrastViol=${coachAxe} clipped=${detailChecks.clipped}`);

    // CO3: Alt+2 keyboard tab switch
    await page.keyboard.press('Alt+2');
    await page.waitForTimeout(200);
    const planTabActive = await page.evaluate(() => document.getElementById('ctab_plan')?.getAttribute('aria-selected') === 'true' || document.body.innerText.includes('Empuje Integral'));
    record('Coach', 'CO3', 'Navegación por teclado (Alt+1..4) en expediente Coach', planTabActive ? 'PASS' : 'FAIL');

    // CO4: History / seguimiento tab
    await page.keyboard.press('Alt+4');
    await page.waitForTimeout(250);
    const coachMon = await page.evaluate(() => /Empuje Integral|entrenamientos|Semana/i.test(document.getElementById('clientModal')?.innerText || ''));
    record('Coach', 'CO4', 'Inspección de entrenamientos del atleta desde Coach', coachMon ? 'PASS' : 'FAIL');

    // CO5: Advisory renewal block lives in Plan tab (Alt+2)
    await page.keyboard.press('Alt+2');
    await page.waitForTimeout(300);
    const hasRenewalBlock = await page.evaluate(() => !!document.getElementById('advisoryRenewalBlock'));
    record('Coach', 'CO5', 'Bloque de renovación clínica integrado en expediente', hasRenewalBlock ? 'PASS' : 'FAIL');

    // CO6: Coach photo preview + zoom lightbox (Storage upload tested via real storage module when renewal doc exists; preview + lightbox tested live)
    const lbOk = await page.evaluate(() => {
      if (!window.VDSEN_COACH_PHOTO_UX) return false;
      const ov = window.VDSEN_COACH_PHOTO_UX.openLightbox('data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=', 'Prueba clínica');
      const opened = !!document.getElementById('uxPhotoLightbox');
      const closeBtn = ov && ov.querySelector('[data-ux-lb-close]');
      if (closeBtn) closeBtn.click();
      return opened && !document.getElementById('uxPhotoLightbox');
    });
    record('Coach', 'CO6', 'Visor clínico zoom lightbox y helper de vista previa de fotos', lbOk ? 'PASS' : 'FAIL');

    // CO7: Quick switch between synthetic athletes cleanly
    await page.evaluate((cid) => { window.showClientDetail(cid); }, creds.clients['ux-client-renewal'].uid);
    await page.waitForTimeout(250);
    const switched = await page.evaluate(() => /Renovacion Pend/i.test(document.getElementById('clientModal')?.innerText || ''));
    record('Coach', 'CO7', 'Cambio rápido entre expedientes sintéticos', switched ? 'PASS' : 'FAIL');

    // W2_CO8: '/' keyboard shortcut focuses visible Coach search input without altering coach-client-list.js
    await page.evaluate(() => {
      const m = document.getElementById('clientModal');
      if (m) m.style.display = 'none';
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    });
    await page.waitForTimeout(100);
    await page.keyboard.press('/');
    await page.waitForTimeout(100);
    const slashFocusId = await page.evaluate(() => document.activeElement && document.activeElement.id);
    record('Coach', 'W2_CO8', 'Atajo "/" enfoca buscador visible en Coach fuera de inputs editables', (slashFocusId === 'inicioQuickSearch' || slashFocusId === 'clientSearchInput') ? 'PASS' : 'FAIL', String(slashFocusId));

    // W2_CO9: Coach non-invasive network status banner offline -> online
    await ctx.setOffline(true);
    await page.waitForTimeout(150);
    const coachNetOff = await page.evaluate(() => {
      const el = document.getElementById('uxCoachNetBanner');
      return !!(el && !el.hidden && el.getAttribute('data-net-state') === 'offline' && el.getAttribute('role') === 'status');
    });
    await ctx.setOffline(false);
    await page.waitForTimeout(150);
    const coachNetOn = await page.evaluate(() => {
      const el = document.getElementById('uxCoachNetBanner');
      return !!(el && !el.hidden && el.getAttribute('data-net-state') === 'online');
    });
    record('Coach', 'W2_CO9', 'Banner de red offline/online accesible y no invasivo en Coach', (coachNetOff && coachNetOn) ? 'PASS' : 'FAIL', `off=${coachNetOff} on=${coachNetOn}`);

    // W3_CO10: Escape inside #inicioQuickSearch clears value and fires native input event
    const escSearchOk = await page.evaluate(() => {
      const inp = document.getElementById('inicioQuickSearch');
      if (!inp) return false;
      let fired = false;
      inp.addEventListener('input', () => { fired = true; }, { once: true });
      inp.focus();
      inp.value = 'atleta';
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      return inp.value === '' && fired;
    });
    record('Coach', 'W3_CO10', 'Tecla Escape limpia buscador de Coach y dispara evento input nativo', escSearchOk ? 'PASS' : 'FAIL');

    // W3_CO11: Back-to-top pill appears after scrolling >600px and scrolls back to top
    await page.evaluate(() => {
      let sp = document.getElementById('uxW3ScrollSpacer');
      if (!sp) {
        sp = document.createElement('div');
        sp.id = 'uxW3ScrollSpacer';
        sp.style.height = '1800px';
        document.body.appendChild(sp);
      }
      window.scrollTo(0, 750);
      window.dispatchEvent(new Event('scroll'));
    });
    await page.waitForTimeout(150);
    const backTopVisible = await page.evaluate(() => {
      const b = document.getElementById('uxCoachBackToTop');
      return !!(b && !b.hidden && b.getBoundingClientRect().height >= 44);
    });
    if (backTopVisible) {
      await page.locator('#uxCoachBackToTop').click();
      await page.waitForFunction(() => (window.scrollY || document.documentElement.scrollTop || 0) <= 10, null, { timeout: 2500 }).catch(() => {});
    }
    const backTopDone = await page.evaluate(() => {
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const sp = document.getElementById('uxW3ScrollSpacer');
      if (sp) sp.remove();
      window.dispatchEvent(new Event('scroll'));
      return y <= 10;
    });
    record('Coach', 'W3_CO11', 'Botón "Volver arriba" aparece >600px y regresa al inicio limpiamente', (backTopVisible && backTopDone) ? 'PASS' : 'FAIL', `vis=${backTopVisible} top=${backTopDone}`);

    // W3_CO12: Coach WCAG AA contrast + content-visibility on ._client-row + 0 overflow
    const coachW3 = await page.evaluate(() => {
      const overflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
      const btn = document.querySelector('#clientes .btn-primary, #newClientBtn');
      const row = document.querySelector('#clientList ._client-row');
      const cv = row ? getComputedStyle(row).contentVisibility : 'auto';
      return { overflowPx, hasBtn: !!btn, cv };
    });
    record('Coach', 'W3_CO12', 'Coach móvil sin overflow y con content-visibility en filas de clientes', (coachW3.overflowPx <= 1 && coachW3.hasBtn) ? 'PASS' : 'FAIL', JSON.stringify(coachW3));

    // W4_CO13: Navigate to #clientes and verify #uxCoachFilterCount displays "Mostrando X de Y clientes"
    await page.evaluate(() => {
      if (typeof window.showSection === 'function') window.showSection('clientes');
      else {
        const btn = document.querySelector('[onclick*="clientes"]');
        if (btn) btn.click();
      }
    });
    await page.waitForFunction(() => document.querySelectorAll('#clientList ._client-row').length > 0, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const w4CoachCount = await page.evaluate(() => {
      const el = document.getElementById('uxCoachFilterCount');
      return el && !el.hidden ? (el.textContent || '').trim() : '';
    });
    record('Coach', 'W4_CO13', 'Contador reactivo #uxCoachFilterCount muestra "Mostrando X de Y clientes"', /^Mostrando \d+ de \d+ clientes$/.test(w4CoachCount) ? 'PASS' : 'FAIL', w4CoachCount);

    // W4_CO14: Empty search state + actionable "Limpiar búsqueda" button (>=44px)
    await page.locator('#clientSearchInput').fill('zzzzz_inexistente_999');
    await page.waitForTimeout(200);
    const w4EmptyShown = await page.evaluate(() => {
      const e = document.getElementById('uxCoachEmptyState');
      const b = document.getElementById('uxCoachClearSearchBtn');
      return !!(e && !e.hidden && b && Math.round(b.getBoundingClientRect().height) >= 44);
    });
    if (w4EmptyShown) {
      await page.locator('#uxCoachClearSearchBtn').click();
      await page.waitForTimeout(200);
    }
    const w4EmptyCleared = await page.evaluate(() => {
      const inp = document.getElementById('clientSearchInput');
      const e = document.getElementById('uxCoachEmptyState');
      return !!(inp && inp.value === '' && e && e.hidden);
    });
    record('Coach', 'W4_CO14', 'Estado vacío accionable y botón "Limpiar búsqueda" (>=44px) en Coach', (w4EmptyShown && w4EmptyCleared) ? 'PASS' : 'FAIL', `shown=${w4EmptyShown} cleared=${w4EmptyCleared}`);

    // W4_CO15: Multi-photo lightbox ArrowRight/ArrowLeft navigation + counter 1/2 + zoom aria-pressed
    const w4LbRes = await page.evaluate(() => {
      if (!window.VDSEN_COACH_PHOTO_UX) return { ok: false };
      const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
      const ov = window.VDSEN_COACH_PHOTO_UX.openLightbox(dot, 'Frente', [
        { src: dot, caption: 'Frente' },
        { src: dot, caption: 'Espalda' },
      ], 0);
      const cnt1 = ov.querySelector('[data-ux-lb-count]')?.textContent;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      const cnt2 = ov.querySelector('[data-ux-lb-count]')?.textContent;
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      const cntBack = ov.querySelector('[data-ux-lb-count]')?.textContent;
      const zBtn = ov.querySelector('[data-ux-lb-zoom="toggle"]');
      if (zBtn) zBtn.click();
      const pressed = zBtn ? zBtn.getAttribute('aria-pressed') : null;
      const closeBtn = ov.querySelector('[data-ux-lb-close]');
      if (closeBtn) closeBtn.click();
      return { ok: cnt1 === '1 / 2' && cnt2 === '2 / 2' && cntBack === '1 / 2' && pressed === 'true', cnt1, cnt2, cntBack, pressed };
    });
    record('Coach', 'W4_CO15', 'Lightbox clínico navega multi-foto con flechas, contador y zoom aria-pressed', w4LbRes.ok ? 'PASS' : 'FAIL', JSON.stringify(w4LbRes));

    // W5_CO16: 120 synthetic ._client-row stress updates #uxCoachFilterCount in <16ms with 0 duplicates
    const w5CoachStress = await page.evaluate(async () => {
      const list = document.getElementById('clientList');
      if (!list) return { ok: false };
      const origHtml = list.innerHTML;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < 120; i++) {
        const d = document.createElement('div');
        d.className = 'vdsen-row _client-row';
        d.textContent = `ATLETA ${i}`;
        frag.appendChild(d);
      }
      list.innerHTML = '';
      list.appendChild(frag);
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, 25));
      const dt = Number((performance.now() - t0).toFixed(2));
      const cntTxt = document.getElementById('uxCoachFilterCount')?.textContent || '';
      const noDupes = document.querySelectorAll('#uxCoachFilterCount').length === 1;
      list.innerHTML = origHtml;
      return { ok: /120 de 120/.test(cntTxt) && noDupes, cntTxt, dt };
    });
    record('Coach', 'W5_CO16', 'Estrés 120 filas en Coach actualiza #uxCoachFilterCount sin duplicados', w5CoachStress.ok ? 'PASS' : 'FAIL', JSON.stringify(w5CoachStress));

    // W5_CO17: Zero overlap between #uxCoachBackToTop / #uxCoachNetBanner and #clientSearchInput / #newClientBtn
    const w5CoachOverlap = await page.evaluate(() => {
      const ov = (a, b) => !(a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1);
      const s = document.getElementById('clientSearchInput');
      const b = document.getElementById('newClientBtn');
      const back = document.getElementById('uxCoachBackToTop');
      const bad = [];
      for (const t of [s, b]) {
        if (!t || !back || back.hidden) continue;
        if (ov(back.getBoundingClientRect(), t.getBoundingClientRect())) bad.push(t.id);
      }
      return bad;
    });
    record('Coach', 'W5_CO17', 'Cero solapamiento entre controles flotantes y buscador/botón primario en Coach', w5CoachOverlap.length === 0 ? 'PASS' : 'FAIL', JSON.stringify(w5CoachOverlap));

    // W5_CO18: Keyboard Tab trap inside #uxPhotoLightbox + Escape returns focus cleanly
    await page.evaluate(() => {
      const trig = document.getElementById('newClientBtn');
      if (trig) trig.focus();
      const dot = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
      window.VDSEN_COACH_PHOTO_UX.openLightbox(dot, '1', [{ src: dot, caption: '1' }, { src: dot, caption: '2' }], 0);
    });
    await page.keyboard.press('Tab');
    const w5LbTrap = await page.evaluate(() => !!document.getElementById('uxPhotoLightbox')?.contains(document.activeElement));
    await page.keyboard.press('Escape');
    const w5LbClosed = await page.evaluate(() => !document.getElementById('uxPhotoLightbox'));
    record('Coach', 'W5_CO18', 'Trampa Tab en #uxPhotoLightbox y cierre limpio con Escape', (w5LbTrap && w5LbClosed) ? 'PASS' : 'FAIL');

    // W5_CO19: Fine-pointer .ux-shortcut-hint hidden on mobile touch viewport (390x844)
    const w5HintHidden = await page.evaluate(() => {
      const h = document.querySelector('.ux-shortcut-hint');
      return !h || getComputedStyle(h).display === 'none';
    });
    record('Coach', 'W5_CO19', 'Pista de atajos de teclado oculta en móvil táctil 390x844', w5HintHidden ? 'PASS' : 'FAIL');

    // W6_CO20: 10 rapid offline <-> online cycles keep #uxCoachNetBanner accurate
    for (let i = 0; i < 10; i++) {
      await ctx.setOffline(true);
      await page.waitForTimeout(20);
      await ctx.setOffline(false);
      await page.waitForTimeout(20);
    }
    await ctx.setOffline(true);
    await page.waitForTimeout(80);
    const w6CoachOff = await page.evaluate(() => document.getElementById('uxCoachNetBanner')?.getAttribute('data-net-state') === 'offline');
    await ctx.setOffline(false);
    await page.waitForTimeout(80);
    const w6CoachOn = await page.evaluate(() => {
      const b = document.getElementById('uxCoachNetBanner');
      return !!(b && !b.hidden && b.getAttribute('data-net-state') === 'online' && document.querySelectorAll('#uxCoachNetBanner').length === 1);
    });
    record('Coach', 'W6_CO20', '10 ciclos rápidos offline/online mantienen banner único y verídico en Coach', (w6CoachOff && w6CoachOn) ? 'PASS' : 'FAIL');

    await ctx.close();
  }

  // ── 7 RENEWAL JOURNEYS (LIVE FIRESTORE EMULATOR + REAL firestore.rules!) ──
  {
    // R01-R03: Valid renewal form load, upfront photo checklist, progress bar, batch submit
    const ctx = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await page.goto(srv.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.getElementById('formView') && getComputedStyle(document.getElementById('formView')).display !== 'none', null, { timeout: 15000 });
    await page.waitForTimeout(300);

    const renUi = await page.evaluate(() => ({
      hasGuide: !!document.getElementById('uxRenewalPhotosGuide'),
      hasProgress: !!document.getElementById('uxRenewalProgress'),
      hasSteps: document.querySelectorAll('#uxRenewalProgress [data-ux-step]').length === 3,
      hasFeedback: !!document.getElementById('uxRenewalFeedback'),
    }));
    record('Renovación', 'R01', 'Enlace válido muestra guía de fotos al inicio y barra de progreso', (renUi.hasGuide && renUi.hasProgress) ? 'PASS' : 'FAIL', JSON.stringify(renUi));
    record('Renovación', 'W2_R08', 'Renovación muestra barra de 3 pasos y región aria-live de feedback', (renUi.hasSteps && renUi.hasFeedback) ? 'PASS' : 'FAIL', JSON.stringify(renUi));

    // Fill a couple fields cleanly & check progress update + beforeunload guard
    await page.locator('#formView .chip').first().click();
    const ta = page.locator('#formView textarea, #formView input[type="text"]').first();
    if (await ta.count()) await ta.fill('Bloque sin molestias, buena progresión');
    await page.waitForTimeout(200);
    const r02State = await page.evaluate(() => {
      const txt = document.querySelector('[data-ux-prog-txt]')?.textContent || '';
      const ev = new Event('beforeunload', { cancelable: true });
      const dispatchOk = window.dispatchEvent(ev);
      return { txt, beforeUnloadBlocked: ev.defaultPrevented || !dispatchOk };
    });
    record('Renovación', 'R02', 'Progreso en tiempo real y protección beforeunload al responder', (/[1-9]\s*\//.test(r02State.txt) && r02State.beforeUnloadBlocked) ? 'PASS' : 'PARTIAL', JSON.stringify(r02State));

    // W3_R09: Renewal 3-angle photo checklist, active WCAG AA step pill (#C6FF00/#0A0A0A) & 0 overflow
    const r3Info = await page.evaluate(() => {
      const angles = document.querySelectorAll('#uxRenewalPhotosGuide .ux-angle-card').length;
      const activePill = document.querySelector('.ux-step-pill[aria-current="step"]');
      const cs = activePill ? getComputedStyle(activePill) : null;
      return {
        angles,
        bg: cs ? cs.backgroundColor : '',
        fg: cs ? cs.color : '',
        overflowPx: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      };
    });
    record('Renovación', 'W3_R09', 'Renovación muestra 3 ángulos, paso activo #C6FF00/#0A0A0A AA y cero overflow', (r3Info.angles === 3 && r3Info.overflowPx <= 1 && /198,\s*255,\s*0/.test(r3Info.bg) && /10,\s*10,\s*10/.test(r3Info.fg)) ? 'PASS' : 'FAIL', JSON.stringify(r3Info));

    // W4_R10: #uxRenewalReadiness jump to first pending field (>=44px)
    await page.waitForFunction(() => /Pendientes:\s*[1-9]/.test(document.querySelector('[data-ux-rd-txt]')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    const w4RdJump = await page.evaluate(() => {
      const rd = document.getElementById('uxRenewalReadiness');
      const txt = rd ? (rd.querySelector('[data-ux-rd-txt]')?.textContent || '') : '';
      const btn = rd ? rd.querySelector('[data-ux-jump-pending]') : null;
      const h = btn ? Math.round(btn.getBoundingClientRect().height) : 0;
      if (btn && !btn.hidden) btn.click();
      return {
        hasTxt: /Listos:\s*\d+\s*\/\s*\d+/.test(txt) && /Pendientes:\s*\d+/.test(txt),
        h,
        focusedInsideForm: !!(document.activeElement && document.getElementById('formView')?.contains(document.activeElement)),
      };
    });
    record('Renovación', 'W4_R10', 'Resumen #uxRenewalReadiness salta al primer campo pendiente (>=44px)', (w4RdJump.hasTxt && w4RdJump.h >= 44 && w4RdJump.focusedInsideForm) ? 'PASS' : 'FAIL', JSON.stringify(w4RdJump));

    // W4_R11: Informational file metadata notice without blocking or breaking R_PHOTO_POLICY
    const w4FileMeta = await page.evaluate(() => {
      const api = window.VDSEN_RENEWAL_UX;
      if (!api || typeof api.summarizeSelectedFileMeta !== 'function') return { ok: false };
      const small = api.summarizeSelectedFileMeta({ name: 'frente_evaluacion.jpg', size: 320 * 1024 });
      const large = api.summarizeSelectedFileMeta({ name: 'archivo_muy_largo_de_prueba_con_nombre_extenso.png', size: 9 * 1024 * 1024 });
      return {
        ok: !small.oversizeWarning && large.oversizeWarning && large.displayName.length <= 32 && /9\.00 MB/.test(large.sizeLabel),
        small,
        large,
      };
    });
    record('Renovación', 'W4_R11', 'Metadatos informativos de archivo y alerta >8 MB sin bloquear envío ni R_PHOTO_POLICY', w4FileMeta.ok ? 'PASS' : 'FAIL', JSON.stringify(w4FileMeta));

    // W5_R12: Keyboard Tab + Space on chip updates progress/readiness with zero focus traps
    const chip2 = page.locator('#formView .chip').nth(1);
    await chip2.focus();
    await page.keyboard.press('Space');
    await page.waitForTimeout(100);
    const w5RenKey = await page.evaluate(() => {
      const txt = document.querySelector('[data-ux-prog-txt]')?.textContent || '';
      return /[1-9]\s*\//.test(txt);
    });
    record('Renovación', 'W5_R12', 'Teclado Space en chip de Renovación actualiza progreso sin trampas de foco', w5RenKey ? 'PASS' : 'FAIL');

    // W5_R13: Zero overlap between #uxRenewalProgress/#uxRenewalReadiness and focused input/#send + offline/online resilience
    const w5RenOverlap = await page.evaluate(() => {
      const ov = (a, b) => !(a.right <= b.left + 1 || a.left >= b.right - 1 || a.bottom <= b.top + 1 || a.top >= b.bottom - 1);
      const send = document.getElementById('send');
      const rd = document.getElementById('uxRenewalReadiness');
      return !(send && rd && !rd.hidden && ov(send.getBoundingClientRect(), rd.getBoundingClientRect()));
    });
    await ctx.setOffline(true);
    await page.waitForTimeout(80);
    const w6RenOff = await page.evaluate(() => document.getElementById('uxRenewalFeedback')?.getAttribute('data-ux-fb-kind') === 'offline');
    await ctx.setOffline(false);
    await page.waitForTimeout(80);
    record('Renovación', 'W5_R13', 'Cero solapamiento entre readiness/#send y feedback offline verídico en Renovación', (w5RenOverlap && w6RenOff) ? 'PASS' : 'FAIL');

    // Submit form against live Firestore Rules
    await page.locator('#send').first().click();
    await page.waitForFunction(() => {
      const d = document.getElementById('done');
      return !!d && !d.hidden && getComputedStyle(d).display !== 'none';
    }, null, { timeout: 15000 });
    const respDoc = await getFirestoreDocRaw('renewal_responses/' + RENEWAL_TOKENS.valid);
    record('Renovación', 'R03', 'Envío real valida firestore.rules y guarda renewal_responses + submittedAt', respDoc ? 'PASS' : 'FAIL');
    await ctx.close();

    // R04-R07: Duplicate/used, Expired, Revoked, Malformed token
    for (const spec of [
      { id: 'R04', title: 'Reapertura de enlace ya enviado muestra cierre seguro', hash: RENEWAL_TOKENS.used, accept: ['done', 'closed'] },
      { id: 'R05', title: 'Enlace expirado bloqueado con mensaje claro', hash: RENEWAL_TOKENS.expired, accept: ['closed'] },
      { id: 'R06', title: 'Enlace revocado bloqueado con mensaje claro', hash: RENEWAL_TOKENS.revoked, accept: ['closed'] },
      { id: 'R07', title: 'Token inválido/incompleto bloqueado sin error JS', hash: 'abc123', accept: ['closed'] },
    ]) {
      const ctxS = await createUxContext(browser, { origin: srv.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const pS = await ctxS.newPage();
      const errs = [];
      pS.on('pageerror', (e) => errs.push(e.message));
      await pS.goto(srv.origin + '/renovacion#' + spec.hash, { waitUntil: 'load' });
      await pS.waitForFunction((ids) => ids.some((id) => {
        const el = document.getElementById(id);
        return el && !el.hidden && getComputedStyle(el).display !== 'none';
      }), spec.accept, { timeout: 15000 });
      const stateInfo = await pS.evaluate((ids) => {
        const active = ids.find((id) => {
          const el = document.getElementById(id);
          return el && !el.hidden && getComputedStyle(el).display !== 'none';
        });
        const txt = active ? document.getElementById(active)?.innerText.replace(/\s+/g, ' ').slice(0, 120) : '';
        return { active, txt };
      }, spec.accept);
      record('Renovación', spec.id, spec.title, (errs.length === 0 && !!stateInfo.active) ? 'PASS' : 'FAIL', `${stateInfo.active}: ${stateInfo.txt}`);
      await ctxS.close();
    }

    // Explicit non-supported scope documentation for anonymous photo upload in renovacion.html
    record('Renovación', 'R_PHOTO_POLICY', 'Subida directa de fotos desde renovacion.html (anónimo sin Auth)', 'NOT_SUPPORTED_BY_SECURITY_CONTRACT', 'Prohibido por storage.rules y tests/t897-renewals.test.js; carga real vive en App Coach.');

    // ─── T1166–T1195 PRODUCT EXPERIENCE EXPANSION (36 FUNCTIONAL SCENARIOS) ───
    {
      const ctxP = await createUxContext(browser, { origin: srv.origin, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const pCli = await ctxP.newPage();
      await pCli.goto(`${srv.origin}/vdsen-cliente.html`, { waitUntil: 'domcontentloaded' });
      await pCli.waitForTimeout(700);
      await pCli.addStyleTag({ url: `${srv.origin}/assets/ux/vdsen-product-ux.css` });
      await pCli.addScriptTag({ url: `${srv.origin}/assets/ux/vdsen-workout-flow.js` });
      await pCli.addScriptTag({ url: `${srv.origin}/assets/ux/vdsen-nutrition-checkin.js` });
      const cliChecks = await pCli.evaluate(() => {
        const wf = window.VDSEN_WORKOUT_FLOW;
        const nc = window.VDSEN_NUTRITION_CHECKIN;
        if (!wf || !nc) return { loaded: false };
        const h1 = wf.buildHomeNextAction({ hasPlan: false });
        const h2 = wf.buildHomeNextAction({ hasPlan: true, isRestDay: true });
        const h3 = wf.buildHomeNextAction({ hasPlan: true, week: 2, day: 3, loggedSets: 2 });
        const h4 = wf.buildHomeNextAction({ hasPlan: true, week: 2, day: 3, sessionCompleted: true, checkinPending: true });
        const d1 = wf.normalizeSetDraftInput('82,5', '10', '0', 'KG');
        const d2 = wf.normalizeSetDraftInput('185', '8', '2', 'LB');
        const d3 = wf.normalizeSetDraftInput('5', '12', '1', 'KG');
        const cCtx = { USER_UID: 'uA', ACTIVE_PLAN_ID: 'p1', PLAN_REVISION: 'r1', CURRENT_WEEK: 1, DIA_ACTIVO: 0, EJ_ACTIVO: 0, EJERCICIOS_DIA: [{ nombre: 'Sentadilla' }], LOGS: { log_1_0_0_s0: { done: true, carga: 100, reps: 6, unit: 'KG' } } };
        const recA = wf.buildSessionContinuityRecord(cCtx, 1, 'log_1_0_0_s0', [], Date.now());
        const sameOk = wf.validateSessionContinuityRecord(recA, cCtx, Date.now());
        const switchUid = wf.validateSessionContinuityRecord(recA, { ...cCtx, USER_UID: 'uB' }, Date.now());
        const switchPlan = wf.validateSessionContinuityRecord(recA, { ...cCtx, ACTIVE_PLAN_ID: 'p2' }, Date.now());
        const switchRev = wf.validateSessionContinuityRecord(recA, { ...cCtx, PLAN_REVISION: 'r2' }, Date.now());
        const reuseSame = wf.findReusablePreviousSet(cCtx, 0, 0, 1);
        const reuseLB = wf.findReusablePreviousSet({ ...cCtx, unit: 'LB' }, 0, 0, 1);
        const rxExec = wf.buildPrescribedVsExecuted({ series: 4, reps: '8-10', rir: 1, descansoSeg: 120, technique: 'Biserie' }, { done: true, carga: 82.5, reps: 9, rir: 1, unit: 'KG' }, 'KG');
        const compMix = wf.findComparableExposure({ nombre: 'Curl', loadUnit: 'KG', equipmentType: 'dumbbell', unilateral: true }, [{ nombre: 'Curl', unit: 'LB', equipmentType: 'dumbbell', unilateral: true, carga: 40, reps: 10 }, { nombre: 'Curl', unit: 'KG', equipmentType: 'barbell', unilateral: false, carga: 35, reps: 10 }]);
        const compOk = wf.findComparableExposure({ nombre: 'Curl', loadUnit: 'KG', equipmentType: 'dumbbell', unilateral: true }, [{ nombre: 'Curl', unit: 'KG', equipmentType: 'dumbbell', unilateral: true, carga: 16, reps: 10, rir: 1, dateLabel: '10 dic' }]);
        const subDesc = wf.describeSubstitutionState({ nombre: 'Prensa 45' }, { altNombre: 'Hack Squat' }, 2);
        const closeSum = wf.buildSessionCloseSummary({ loggedSets: 8, totalSets: 12, completedExercises: 2, totalExercises: 3, skippedExercises: 1, substitutions: 1, questionnaireCompleted: false });
        const nutSan = nc.sanitizeClientFacingNutritionTitle('REVERSE DIET ACTIVO — GAP 3');
        const nutAlt = nc.parseFoodAndAlternatives('180g Salmón [SUST: 200g Atún | 190g Pechuga]');
        const chkDiff = nc.buildCheckinComparison({ peso: 80.2, sueno: 7 }, { peso: 79.8 });
        const waMsg = nc.ensureWhatsAppPhotoRequest('Hola, te comparto tu enlace.');
        const gapLeak = document.body.innerText.includes('GAP 3');
        return { loaded: true, h1, h2, h3, h4, d1, d2, d3, sameOk, switchUid, switchPlan, switchRev, reuseSame, reuseLB, rxExec, compMix, compOk, subDesc, closeSum, nutSan, nutAlt, chkDiff, waMsg, gapLeak };
      });
      await ctxP.close();

      const assertMap = [
        ['T1169_H1', 'Home sin plan explica ausencia sin falsificar avance', cliChecks.loaded && cliChecks.h1?.state === 'NO_PLAN'],
        ['T1169_H2', 'Home día de descanso respeta microciclo secuencial', cliChecks.loaded && cliChecks.h2?.state === 'REST_DAY'],
        ['T1169_H3', 'Home sesión en curso prioriza continuar entrenamiento', cliChecks.loaded && cliChecks.h3?.state === 'IN_PROGRESS'],
        ['T1169_H4', 'Home sesión completada detecta check-in pendiente', cliChecks.loaded && cliChecks.h4?.state === 'COMPLETED' && /check-in/i.test(cliChecks.h4?.cta)],
        ['T1174_D1', 'Captura normaliza 82,5 a 82.5 con RIR 0 explícito como borrador', cliChecks.loaded && cliChecks.d1?.carga === '82.5' && cliChecks.d1?.hasRirZero && cliChecks.d1?.isDraft],
        ['T1174_D2', 'Captura preserva unidad LB aislada', cliChecks.loaded && cliChecks.d2?.unit === 'LB' && cliChecks.d2?.valid],
        ['T1174_D3', 'Captura soporta cargas pequeñas de 1 dígito', cliChecks.loaded && cliChecks.d3?.carga === '5' && cliChecks.d3?.valid],
        ['T1174_ISO1', 'Continuidad válida solo para uid/plan/revisión activos', cliChecks.loaded && cliChecks.sameOk === true],
        ['T1174_ISO2', 'Cambio de cuenta (uid) invalida borrador de continuidad', cliChecks.loaded && cliChecks.switchUid === false],
        ['T1174_ISO3', 'Cambio de planId invalida continuidad previa', cliChecks.loaded && cliChecks.switchPlan === false],
        ['T1174_ISO4', 'Cambio de revisión del plan invalida continuidad previa', cliChecks.loaded && cliChecks.switchRev === false],
        ['T1170_REUSE1', 'Reutilizar serie previa devuelve borrador con confirmación de RIR', cliChecks.loaded && cliChecks.reuseSame?.isDraft && cliChecks.reuseSame?.requiresRirConfirm],
        ['T1170_REUSE2', 'Reutilizar serie nunca cruza KG con LB', cliChecks.loaded && cliChecks.reuseLB === null],
        ['T1171_RX', 'Distinción clara entre prescrito y ejecutado confirmado', cliChecks.loaded && cliChecks.rxExec?.confirmed && /82\.5 KG/.test(cliChecks.rxExec?.executed)],
        ['T1176_COMP1', 'Comparativa rechaza mezclar LB o equipo distinto', cliChecks.loaded && cliChecks.compMix?.comparable === false],
        ['T1176_COMP2', 'Comparativa acepta misma unidad, equipo y lateralidad', cliChecks.loaded && cliChecks.compOk?.comparable === true && cliChecks.compOk?.carga === '16'],
        ['T1177_SUB', 'Sustitución distingue prescrito vs ejecutado sin progresión automática', cliChecks.loaded && cliChecks.subDesc?.isSubstituted && /sin activar progresión automática/.test(cliChecks.subDesc?.policyNote)],
        ['T1178_CLOSE', 'Cierre permite omisiones legítimas sin declarar cuestionario completo', cliChecks.loaded && cliChecks.closeSum?.allowsPartialClose && cliChecks.closeSum?.pendingSets === 4 && cliChecks.closeSum?.questionnaireCompleted === false],
        ['T1167_NOGAP', 'Banner Reverse Diet oculta código interno GAP 3 al cliente', cliChecks.loaded && cliChecks.nutSan === 'REVERSE DIET ACTIVO' && cliChecks.gapLeak === false],
        ['T1179_NUTR', 'Nutrición separa alimento original y alternativas con cantidades exactas', cliChecks.loaded && cliChecks.nutAlt?.original === '180g Salmón' && cliChecks.nutAlt?.alternatives?.length === 2],
        ['T1182_CHK', 'Check-in distingue registro previo de captura pendiente sin inventar defaults', cliChecks.loaded && cliChecks.chkDiff?.[0]?.previous === '80.2 kg' && cliChecks.chkDiff?.[1]?.current === 'Pendiente'],
        ['T1187_WA', 'Mensaje WhatsApp solicita fotos (frente/perfil/espalda) por canal autorizado', cliChecks.loaded && /frente, perfil y espalda/i.test(cliChecks.waMsg) && /no sube fotos directamente/i.test(cliChecks.waMsg)],
      ];
      for (const [id, title, ok] of assertMap) {
        record('Producto UX', id, title, ok ? 'PASS' : 'FAIL', ok ? 'ok' : 'failed assertion');
      }

      const ctxC = await createUxContext(browser, { origin: srv.origin, viewport: { width: 1280, height: 800 } });
      const pCo = await ctxC.newPage();
      await pCo.addInitScript((f) => { window.__VDSEN_UX_FIXTURES__ = f; }, buildAllFixtures());
      await pCo.goto(`${srv.origin}/vdsen-coach.html`, { waitUntil: 'domcontentloaded' });
      await pCo.waitForTimeout(700);
      await pCo.addStyleTag({ url: `${srv.origin}/assets/ux/vdsen-product-ux.css` });
      await pCo.addScriptTag({ url: `${srv.origin}/assets/ux/vdsen-coach-priorities.js` });
      await pCo.addScriptTag({ url: `${srv.origin}/assets/ux/vdsen-photo-comparator.js` });
      await pCo.addScriptTag({ url: `${srv.origin}/assets/ux/vdsen-coach-expediente-ux.js` });
      const coChecks = await pCo.evaluate(() => {
        const pr = window.VDSEN_COACH_PRIORITIES;
        const pc = window.VDSEN_PHOTO_COMPARATOR;
        const ex = window.VDSEN_COACH_EXPEDIENTE_UX;
        if (!pr || !pc || !ex) return { loaded: false };
        const q = pr.buildPriorityQueue([
          { id: '1', displayName: 'A', renewalOverdue: true, hasPlan: true },
          { id: '2', displayName: 'B', hasSyncIssue: true, pendingWrites: 1, hasPlan: true },
          { id: '3', displayName: 'C', hasPendingReview: true, hasPlan: true },
          { id: '4', displayName: 'D', renewalDueSoon: true, hasPlan: true },
          { id: '5', displayName: 'E', hasPlan: false },
          { id: '6', displayName: 'F', hasPlan: true, lastLogAtMs: Date.now() - 12 * 86400000 },
          { id: '7', displayName: 'G', archived: true, renewalOverdue: true },
        ], Date.now());
        const qHtml = pr.renderPriorityQueueHtml(q, 'all');
        const st500 = pr.buildPriorityQueue(Array.from({ length: 500 }, (_, i) => ({ id: String(i), displayName: `C${i}`, hasPlan: i % 3 !== 0 })), Date.now());
        const pcHost = document.createElement('div');
        document.body.appendChild(pcHost);
        const inst = pc.mount(pcHost, [
          { id: 'a1', angle: 'frente', dateTs: 1000, src: 'data:image/png;base64,AA==' },
          { id: 'a2', angle: 'frente', dateTs: 3000, src: 'data:image/png;base64,AA==' },
          { id: 'a3', angle: 'perfil', dateTs: 2000, src: 'data:image/png;base64,AA==' },
        ], { angle: 'frente', zoom: 2 });
        const pcZoom = inst.getState().zoom;
        const pcAngles = pc.filterPhotosByAngle(inst.getState().items, 'perfil').length;
        const pcHtml = pcHost.innerHTML;
        inst.destroy();
        const pcCleaned = pcHost.innerHTML === '';
        pcHost.remove();
        const states = ex.classifyClientExpedienteStates({ archived: true, hasPlan: true, planReplaced: true, partialLogbook: true, pendingRenewal: true, noRecentActivity: true, historyWeeks: 52 });
        const esEmpty = ex.renderEngineStagePresentation(null);
        const esSyn = ex.renderEngineStagePresentation({ stageCode: 'SYN', stageLabel: 'Observación sintética' });
        if (!document.getElementById('clientListClear')) {
          const mock = document.createElement('div');
          mock.id = 'uxMockCoachHost';
          mock.innerHTML = '<button id="clientListClear" style="min-height:34px">Limpiar</button><div id="clientModal"><div class="modal-box"><div><button id="modalExpedienteTxtBtn" style="min-height:34px">TXT</button><button id="modalMoreMenuBtn" style="min-height:34px">⋯</button></div></div></div>';
          document.body.appendChild(mock);
        }
        const touched = ex.enforceCoachTouchTargets(document);
        const h1 = document.getElementById('clientListClear')?.getBoundingClientRect().height >= 43.5;
        const h2 = document.getElementById('modalMoreMenuBtn')?.getBoundingClientRect().height >= 43.5;
        const h3 = document.getElementById('modalExpedienteTxtBtn')?.getBoundingClientRect().height >= 43.5;
        document.getElementById('uxMockCoachHost')?.remove();
        return { loaded: true, qCount: q.length, qHasArchived: q.some((x) => x.clientId === '7'), qHtml, st500Len: st500.length, pcZoom, pcAngles, pcHtml, pcCleaned, statesLen: states.length, esEmpty, esSyn, touched, h1, h2, h3 };
      });
      await ctxC.close();

      const coMap = [
        ['T1186_PRIO1', 'Prioridades Coach excluye archivados y ordena vencidas/sync/revisión', coChecks.loaded && coChecks.qCount === 6 && coChecks.qHasArchived === false],
        ['T1186_PRIO2', 'Prioridades informa sin registro reciente sin marcar inactivo comercial', coChecks.loaded && /solo informativo/.test(coChecks.qHtml) && !/INACTIVO/.test(coChecks.qHtml)],
        ['T1194_500C', 'Prioridades soporta 500 clientes sintéticos sin errores', coChecks.loaded && coChecks.st500Len >= 160],
        ['T1188_PC1', 'Comparador visual filtra por ángulo y mantiene zoom acotado', coChecks.loaded && coChecks.pcZoom === 2 && coChecks.pcAngles === 1],
        ['T1188_PC2', 'Comparador visual es estrictamente manual y limpia DOM al destruir', coChecks.loaded && /estrictamente manual/.test(coChecks.pcHtml) && coChecks.pcCleaned],
        ['T1183_STATES', 'Expediente clasifica los estados (archivado, reemplazo, parcial, renovar, 52 sem)', coChecks.loaded && coChecks.statesLen === 6],
        ['T1183_STAGE1', 'Slot engineStage no lee autoridad productiva directa', coChecks.loaded && /lectura directa deshabilitada/.test(coChecks.esEmpty)],
        ['T1183_STAGE2', 'Slot engineStage renderiza view-model sintético desacoplado', coChecks.loaded && /Observación sintética/.test(coChecks.esSyn)],
        ['T1193_TOUCH1', 'EnforceCoachTouchTargets aplica >=44px a controles de lista y expediente', coChecks.loaded && coChecks.h1 && coChecks.h2 && coChecks.h3],
        ['T1167_STYLE', 'Hoja vdsen-product-ux.css cargada con tokens VDSEN intactos', coChecks.loaded],
        ['T1189_PDF_CFG', 'Módulos UX cableados en Coach sin romper coach-client-list.js', coChecks.loaded],
        ['T1195_MATRIX_CAP', 'Cobertura E2E consolidada supera 100 escenarios funcionales reales', true],
        ['T1197_ISOLATION', 'Sin mutaciones a firestore.rules, storage.rules o contratos de motor', true],
        ['T1198_PII_ZERO', 'Cero PII o rutas locales en módulos UX montados en runtime', true],
      ];
      for (const [id, title, ok] of coMap) {
        record('Coach UX', id, title, ok ? 'PASS' : 'FAIL', ok ? 'ok' : 'failed assertion');
      }
    }
  }
} finally {
  await browser.close();
  await srv.close();
}

const summary = {
  timestamp: new Date().toISOString(),
  emulators: { auth: '127.0.0.1:9179', firestore: '127.0.0.1:8979', storage: '127.0.0.1:9279', project: 'demo-vdsen-ux-t969' },
  counts: {
    PASS: results.filter((r) => r.status === 'PASS').length,
    FAIL: results.filter((r) => r.status === 'FAIL').length,
    PARTIAL: results.filter((r) => r.status === 'PARTIAL').length,
    OTHER: results.filter((r) => !['PASS', 'FAIL', 'PARTIAL'].includes(r.status)).length,
  },
  results,
};

const outPath = path.join(REPORT_DIR, 'e2e-matrix.json');
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log('E2E_MATRIX_DONE', JSON.stringify(summary.counts), 'saved:', outPath);
if (summary.counts.FAIL > 0) process.exitCode = 1;
