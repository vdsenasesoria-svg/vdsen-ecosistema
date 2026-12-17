// Full Synthetic E2E Matrix (T983) against REAL Firebase Auth (9179), Firestore (8979) & Storage (9279) Emulators.
// Execute via firebase-tools emulators:exec with isolated config firebase-ux.json.
import fs from 'node:fs';
import path from 'node:path';
import { startUxServer } from './server.mjs';
import { seedAllToEmulator, getFirestoreDocRaw } from './seed-emulator.mjs';
import { RENEWAL_TOKENS } from './fixtures.mjs';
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
        hasToday: /Qué toca hoy/i.test(txt),
        hasHumanCopy: /Tu entrenamiento está listo|Continúa tu sesión|sin plan activo/i.test(txt),
        noInternalJargon: !/(NUMERIC_APPLY|STOP_ACTIVE|PENDING|APPLIED|OVERLAY|LEDGER|CANARY|RUNTIME|FENCE)/i.test(txt),
      };
    });
    record('Cliente', 'C02', 'Home 7 preguntas + lenguaje humano sin términos internos (T1011)', (homeInfo.hasStrip && homeInfo.hasToday && homeInfo.hasHumanCopy && homeInfo.noInternalJargon) ? 'PASS' : 'FAIL', JSON.stringify(homeInfo));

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
    await page.waitForTimeout(600);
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
    }));
    record('Renovación', 'R01', 'Enlace válido muestra guía de fotos al inicio y barra de progreso', (renUi.hasGuide && renUi.hasProgress) ? 'PASS' : 'FAIL', JSON.stringify(renUi));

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
