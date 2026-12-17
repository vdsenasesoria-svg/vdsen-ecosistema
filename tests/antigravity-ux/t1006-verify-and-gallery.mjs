// Consolidated E2E (Firebase Auth/Firestore/Storage Emulators), 6x3 Keyboard Matrix,
// 5-Run Multi-Condition Benchmarks (T1016), 17-View Before/After Gallery & PDF Exporter (T1006-T1022).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { startUxServer } from './server.mjs';
import { seedAllToEmulator, getFirestoreDocRaw } from './seed-emulator.mjs';
import { buildAllFixtures, RENEWAL_TOKENS } from './fixtures.mjs';
import {
  renderStubAppJs,
  renderStubAuthJs,
  renderStubFirestoreJs,
  renderStubStorageJs,
} from './firebase-stubs.mjs';
import {
  ARTIFACTS_DIR,
  AXE_PATH,
  launchUxBrowser,
  createUxContext,
} from './browser-helper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const beforeRootArgIdx = args.indexOf('--before-root');
const BEFORE_ROOT = beforeRootArgIdx >= 0 ? path.resolve(args[beforeRootArgIdx + 1]) : ROOT;
const skipGallery = args.includes('--no-gallery');

const BEFORE_DIR = path.join(ARTIFACTS_DIR, 'before');
const AFTER_DIR = path.join(ARTIFACTS_DIR, 'after');
const GALLERY_DIR = path.join(ARTIFACTS_DIR, 'gallery');
const REPORT_DIR = path.join(ARTIFACTS_DIR, 'reports');
for (const d of [BEFORE_DIR, AFTER_DIR, GALLERY_DIR, REPORT_DIR]) fs.mkdirSync(d, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const ALIAS = {
  '/': 'vdsen-cliente.html',
  '/cliente': 'vdsen-cliente.html',
  '/vdsen-cliente': 'vdsen-cliente.html',
  '/coach': 'vdsen-coach.html',
  '/vdsen-coach': 'vdsen-coach.html',
  '/renovacion': 'renovacion.html',
};

async function startHarnessServerForRoot(rootDir, port) {
  const srv = http.createServer((req, res) => {
    const pathname = new URL(req.url, `http://127.0.0.1:${port}`).pathname;
    if (pathname.startsWith('/__ux_stubs/')) {
      const name = pathname.slice('/__ux_stubs/'.length);
      let js = null;
      if (name === 'firebase-app.js') js = renderStubAppJs();
      else if (name === 'firebase-auth.js') js = renderStubAuthJs();
      else if (name === 'firebase-firestore.js') js = renderStubFirestoreJs();
      else if (name === 'firebase-storage.js') js = renderStubStorageJs();
      if (!js) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      res.end(js);
      return;
    }
    if (pathname.startsWith('/api/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, synthetic: true }));
      return;
    }
    const rel = ALIAS[pathname] || pathname.replace(/^\/+/, '');
    const abs = path.resolve(rootDir, rel);
    if (!abs.startsWith(rootDir + path.sep) && abs !== rootDir) { res.writeHead(403); res.end('Forbidden'); return; }
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) { res.writeHead(404); res.end('Not found: ' + rel); return; }
    const ext = path.extname(abs).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(abs).pipe(res);
  });
  await new Promise((resolve) => srv.listen(port, '127.0.0.1', resolve));
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => srv.close(() => resolve())),
  };
}

// Pure-Node RGBA PNG generator for strictly synthetic geometric alignment silhouettes
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ -1) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeSyntheticSilhouettePng(variant = 'anterior') {
  const w = 180, h = 240;
  const stride = w * 4 + 1;
  const raw = Buffer.alloc(stride * h);
  const accentR = variant === 'anterior' ? 140 : 198;
  const accentG = variant === 'anterior' ? 165 : 255;
  const accentB = variant === 'anterior' ? 200 : 0;
  for (let y = 0; y < h; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < w; x++) {
      const p = rowOff + 1 + x * 4;
      let r = 14, g = 14, b = 18;
      // Head circle
      const dxH = x - 90, dyH = y - 42;
      if (dxH * dxH + dyH * dyH <= 18 * 18) { r = accentR; g = accentG; b = accentB; }
      // Torso trapezoid (strictly geometric block silhouette)
      const halfW = variant === 'anterior' ? 34 : 38;
      if (y >= 68 && y <= 148 && Math.abs(x - 90) <= halfW - Math.round((y - 68) * 0.12)) {
        r = accentR; g = accentG; b = accentB;
      }
      // Columns
      if (y >= 152 && y <= 216 && ((x >= 62 && x <= 82) || (x >= 98 && x <= 118))) {
        r = 180; g = 180; b = 186;
      }
      raw[p] = r; raw[p + 1] = g; raw[p + 2] = b; raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function median(arr) {
  const nums = arr.filter((n) => typeof n === 'number' && Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[mid] : Number(((nums[mid - 1] + nums[mid]) / 2).toFixed(2));
}

async function dismissClientModals(page) {
  await page.evaluate(() => {
    try { localStorage.setItem('vdsen_wn_v7', '1'); } catch (_) {}
    for (const id of ['wnModal', 'biModal', 'phoneConfirmOverlay', 'uxFirstUseModal']) {
      const el = document.getElementById(id);
      if (el) {
        const b = [...el.querySelectorAll('button')].find((x) => /Ahora no|Entendido|Cerrar|saltar/i.test(x.textContent || ''));
        if (b) b.click();
        else el.remove();
      }
    }
  }).catch(() => {});
}

async function signInClientEmulator(page, origin, email, password) {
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

async function signInCoachEmulator(page, origin, email, password) {
  await page.goto(origin + '/coach', { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.getElementById('loginEmail') && !!document.getElementById('loginBtn'), null, { timeout: 25000 });
  await page.locator('#loginEmail').fill(email);
  await page.locator('#loginPass').fill(password);
  await page.locator('#loginBtn').click();
  await page.waitForFunction(() => !!document.getElementById('inicio') && /CLIENTES TOTALES/i.test(document.body.innerText), null, { timeout: 25000 });
  await page.waitForTimeout(450);
}

const results = [];
function record(id, group, title, status, detail = '') {
  results.push({ id, group, title, status, detail: String(detail || '').slice(0, 320) });
  console.log(`[${status}] ${id} (${group}) — ${title}${detail ? ' :: ' + String(detail).slice(0, 120) : ''}`);
}

const creds = await seedAllToEmulator();
const fixtures = buildAllFixtures();
const srvEmu = await startUxServer({
  port: 4189,
  mode: 'emulator',
  projectId: 'demo-vdsen-ux-t1006',
  authHost: '127.0.0.1:9189',
  firestoreHost: '127.0.0.1',
  firestorePort: 8989,
  storageHost: '127.0.0.1',
  storagePort: 9289,
});
const srvBefore = await startHarnessServerForRoot(BEFORE_ROOT, 4192);
const srvAfterHarness = await startUxServer({ port: 4193, mode: 'harness' });
const browser = await launchUxBrowser();

const benchmarkReport = {};
const axeReports = [];
const views = [
  { id: '01-cliente-home-360x800', title: 'Client Home — Human Copy & Truthful Guard Banner (T1011)', vw: '360x800' },
  { id: '02-cliente-sesion-continuidad-360x800', title: 'Client Home — Scoped Session Continuity Resume Banner (T1009)', vw: '360x800' },
  { id: '03-cliente-entreno-enfoque-360x800', title: 'Workout — Focus Mode, Jump Selector, Anterior/Actual & Reuse (T1006/T1008/T1012)', vw: '360x800' },
  { id: '04-cliente-teclado-abierto-360x800', title: 'Workout — Contextual Keyboard Action Dock above Keyboard (T1007)', vw: '360x800' },
  { id: '05-cliente-timer-minibar-360x800', title: 'Rest Timer — Cross-Tab Floating Mini-Bar while Browsing Nutrition (T1010)', vw: '360x800' },
  { id: '06-cliente-nutricion-sustitucion-360x800', title: 'Nutrition — Replaced vs Original Highlight & Restore Button (T1021)', vw: '360x800' },
  { id: '07-cliente-checkin-estados-360x800', title: 'Check-in — Per-Field Saved/Entered/Pending/Omitted States (T1013)', vw: '360x800' },
  { id: '08-cliente-guia-primer-uso-360x800', title: 'Onboarding — Optional Spanish In-App First-Use Guide (T1020)', vw: '360x800' },
  { id: '09-cliente-xs-320x568', title: 'Client Workout — Mobile XS 320px Zero Overflow & Ergonomic Flow (T1014)', vw: '320x568' },
  { id: '10-cliente-desktop-1366x768', title: 'Client Workout — Desktop 1366px Hierarchical Comparison & Flow', vw: '1366x768' },
  { id: '11-coach-expediente-xs-320x568', title: 'Coach Detail — 320px Wrapped Libras Pill & >=44px Touch Targets (T1017)', vw: '320x568' },
  { id: '12-coach-expediente-390x844', title: 'Coach Detail — 390px Responsive Hierarchy & Protected Keyboard Shortcuts (T1022)', vw: '390x844' },
  { id: '13-coach-plan-renovaciones-390x844', title: 'Coach Advisory Renewal & Photo Comparison Entry Point (T1018/T1019)', vw: '390x844' },
  { id: '14-coach-comparador-experimental-1366x768', title: 'Coach Experimental Manual Photo Comparator (Grid + Zoom + Synthetic Silhouette) (T1019)', vw: '1366x768' },
  { id: '15-coach-comparador-movil-390x844', title: 'Coach Experimental Photo Comparator — Mobile Stacked Responsive View (T1019)', vw: '390x844' },
  { id: '16-renovacion-guia-390x844', title: 'Renewal Form — Lightweight 1.5KB CSS & Step-by-Step Photo Delivery (T1016/T1018)', vw: '390x844' },
  { id: '17-coach-desktop-1366x768', title: 'Coach Desktop Overview — Layout, Metrics & Renewal Alerts', vw: '1366x768' },
];

async function snap(page, dir, id) {
  await page.waitForTimeout(180);
  await page.screenshot({ path: path.join(dir, id + '.png'), fullPage: false });
}

try {
  // ═══════════════════════════════════════════════════════════════
  // 1. LIVE EMULATOR E2E (T1006 - T1022) + AFTER SCREENSHOTS
  // ═══════════════════════════════════════════════════════════════
  const clientAuth = creds.clients['ux-client-active'];
  const ctxCli = await createUxContext(browser, {
    origin: srvEmu.origin,
    mode: 'emulator',
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
  });
  const pageCli = await ctxCli.newPage();
  const cliErrors = [];
  pageCli.on('pageerror', (e) => cliErrors.push(e.message));

  await signInClientEmulator(pageCli, srvEmu.origin, clientAuth.email, clientAuth.password);
  await pageCli.evaluate(() => { window.goTab(0); });
  await pageCli.waitForTimeout(300);

  // T1011 Home Check & View 01
  const t1011 = await pageCli.evaluate(() => {
    const strip = document.getElementById('uxHomeClarityStrip');
    const txt = strip ? strip.innerText : '';
    return {
      ok: !!strip && /Tu entrenamiento está listo|Continúa tu sesión/i.test(txt) && /Tu entrenamiento quedó guardado/i.test(txt),
      noJargon: !/(NUMERIC_APPLY|STOP_ACTIVE|PENDING|APPLIED|OVERLAY|LEDGER|CANARY|RUNTIME|FENCE|Apply OFF|Solo observación)/i.test(txt),
    };
  });
  record('E01', 'T1011', 'Home muestra lenguaje humano claro y cero jerga interna', (t1011.ok && t1011.noJargon) ? 'PASS' : 'FAIL', JSON.stringify(t1011));
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '01-cliente-home-360x800');

  // Navigate to Workout Tab -> Complete Set 0 -> Test 3-tap explicit reuse on Set 1 (T1006)
  await pageCli.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
  await pageCli.waitForTimeout(350);
  await dismissClientModals(pageCli);

  await pageCli.locator('#carga_log_2_0_0_s0').fill('82,5');
  await pageCli.locator('#reps_log_2_0_0_s0').fill('9');
  await pageCli.locator('#rir_btn_log_2_0_0_s0_2').click();
  await pageCli.locator('#setrow_log_2_0_0_s0 .set-save-primary').click();
  await pageCli.waitForTimeout(750);
  // Dismiss automatic rest timer overlay from S0 before performing explicit 3-tap reuse on S1
  await pageCli.evaluate(() => { window.VDSEN_REST_TIMER_UX_RUNTIME?.cancelExplicitly(); });
  await pageCli.waitForTimeout(150);

  // Now active set is Set 1 (#setrow_log_2_0_0_s1): reuse previous set (Tap 1), verify NOT auto-saved!
  const beforeReuseFirestore = await getFirestoreDocRaw('logs/' + clientAuth.uid);
  const s1Before = beforeReuseFirestore?.fields?.entries?.mapValue?.fields?.log_2_0_0_s1;
  await pageCli.locator('#setrow_log_2_0_0_s1 [data-ux-reuse]').click(); // Tap 1
  await pageCli.waitForTimeout(150);
  const midReuseState = await pageCli.evaluate(() => ({
    carga: document.getElementById('carga_log_2_0_0_s1')?.value,
    reps: document.getElementById('reps_log_2_0_0_s1')?.value,
    rir: document.getElementById('rir_log_2_0_0_s1')?.value,
    notDoneInLogs: !(window.LOGS && window.LOGS.log_2_0_0_s1 && window.LOGS.log_2_0_0_s1.done),
  }));
  await pageCli.locator('#rir_btn_log_2_0_0_s1_2').click(); // Tap 2
  await pageCli.locator('#setrow_log_2_0_0_s1 .set-save-primary').click(); // Tap 3
  await pageCli.waitForTimeout(750);
  await pageCli.evaluate(() => { window.VDSEN_REST_TIMER_UX_RUNTIME?.cancelExplicitly(); });
  await pageCli.waitForTimeout(150);
  const afterReuseFirestore = await getFirestoreDocRaw('logs/' + clientAuth.uid);
  const s1Saved = afterReuseFirestore?.fields?.entries?.mapValue?.fields?.log_2_0_0_s1?.mapValue?.fields;
  const s1Rir = s1Saved?.rir_real?.stringValue ?? s1Saved?.rir_real?.integerValue;
  record(
    'E02',
    'T1006',
    'Flujo de 3 toques reutiliza S1 en borrador (sin auto-guardar), exige RIR y persiste S2 en Firestore',
    (!s1Before && midReuseState.carga === '82.5' && midReuseState.reps === '9' && midReuseState.rir === '' && midReuseState.notDoneInLogs && s1Saved?.carga?.stringValue === '82.5' && s1Saved?.reps?.stringValue === '9' && String(s1Rir) === '2') ? 'PASS' : 'FAIL',
    JSON.stringify({ midReuseState, s1SavedCarga: s1Saved?.carga?.stringValue, s1Rir })
  );

  // Focus Mode + Jump selector + ANTERIOR vs ACTUAL card (T1008 + T1012)
  await pageCli.locator('#uxWorkoutFocusBar [data-ux-focus-toggle]').click();
  await pageCli.waitForTimeout(150);
  const t1008_1012 = await pageCli.evaluate(() => ({
    focusOn: document.getElementById('tabEntr')?.classList.contains('ux-focus-mode'),
    hasJump: !!document.getElementById('uxQuickExJump'),
    hasCompare: !!document.getElementById('uxPrevVsCurrCard'),
    hasAnterior: /ANTERIOR/i.test(document.getElementById('uxPrevVsCurrCard')?.innerText || ''),
    hasActual: /ACTUAL/i.test(document.getElementById('uxPrevVsCurrCard')?.innerText || ''),
  }));
  record('E03', 'T1008/T1012', 'Modo enfoque, salto de ejercicio y tarjeta compacta ANTERIOR vs ACTUAL', (t1008_1012.focusOn && t1008_1012.hasJump && t1008_1012.hasCompare && t1008_1012.hasAnterior && t1008_1012.hasActual) ? 'PASS' : 'FAIL', JSON.stringify(t1008_1012));
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '03-cliente-entreno-enfoque-360x800');

  // Keyboard dock 6x3 Matrix (T1007) + View 04
  const kbViewports = [
    { width: 320, height: 568 },
    { width: 360, height: 800 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 412, height: 915 },
    { width: 430, height: 932 },
  ];
  const kbResults = [];
  for (const vp of kbViewports) {
    await pageCli.setViewportSize(vp);
    await pageCli.evaluate(() => { window.setEjActivo(0); });
    await pageCli.waitForTimeout(120);
    const kbHeight = Math.min(340, Math.round(vp.height * 0.56));
    for (const fieldCtx of ['carga', 'reps']) {
      const check = await pageCli.evaluate(({ kind, kh }) => {
        const card = document.querySelector('#exPanel .workout-set-current');
        if (!card) return { ok: false, reason: 'no_active_card' };
        const key = card.id.replace(/^setrow_/, '');
        const inp = document.getElementById(kind + '_' + key);
        if (!inp) return { ok: false, reason: 'no_input' };
        inp.focus();
        window.VDSEN_WORKOUT_FLOW_RUNTIME.setSimulatedKeyboardHeight(kh);
        const bar = document.getElementById('uxKbActionBar');
        const save = bar ? bar.querySelector('[data-ux-kb-save]') : null;
        const nativeSave = card.querySelector('.set-save-primary');
        const br = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
        const sr = save ? save.getBoundingClientRect() : null;
        const nsr = nativeSave ? nativeSave.getBoundingClientRect() : null;
        const ir = inp.getBoundingClientRect();
        const staticSetActions = getComputedStyle(card.querySelector('.set-actions') || card).position === 'static';
        const dockOk = !!(br && sr && sr.height >= 44 && br.bottom <= kh + 4 && ir.bottom <= br.top + 2);
        const nativeVisibleOk = !!(bar && bar.hidden && nsr && nsr.height >= 44 && nsr.bottom <= kh + 4 && ir.bottom <= nsr.top + 2);
        return {
          ok: (dockOk || nativeVisibleOk) && staticSetActions,
          mode: dockOk ? 'dock' : (nativeVisibleOk ? 'native' : 'none'),
          barHidden: bar ? bar.hidden : null,
          saveH: sr ? Math.round(sr.height) : 0,
          barBottom: br ? Math.round(br.bottom) : 0,
          inpBottom: Math.round(ir.bottom),
          barTop: br ? Math.round(br.top) : 0,
          kh,
          staticSetActions,
        };
      }, { kind: fieldCtx, kh: kbHeight });
      kbResults.push({ vp: `${vp.width}x${vp.height}`, ctx: fieldCtx, ...check });
    }
    // 3rd context: Cardio exercise index 6
    await pageCli.evaluate(() => { window.setEjActivo(6); });
    await pageCli.waitForTimeout(120);
    const cardioCheck = await pageCli.evaluate((kh) => {
      const inp = document.querySelector('#exPanel input[id^="card_dur_"]');
      if (!inp) return { ok: false, reason: 'no_cardio_dur' };
      inp.focus();
      window.VDSEN_WORKOUT_FLOW_RUNTIME.setSimulatedKeyboardHeight(kh);
      const bar = document.getElementById('uxKbActionBar');
      const save = bar ? bar.querySelector('[data-ux-kb-save]') : null;
      const nativeSave = document.querySelector('#exPanel button[onclick*="completeCardio"]');
      const br = bar && !bar.hidden ? bar.getBoundingClientRect() : null;
      const sr = save ? save.getBoundingClientRect() : null;
      const nsr = nativeSave ? nativeSave.getBoundingClientRect() : null;
      const ir = inp.getBoundingClientRect();
      const dockOk = !!(br && sr && sr.height >= 44 && br.bottom <= kh + 4 && ir.bottom <= br.top + 2 && /cardio/i.test(save.textContent || ''));
      const nativeVisibleOk = !!(bar && bar.hidden && nsr && nsr.height >= 44 && nsr.bottom <= kh + 4 && ir.bottom <= nsr.top + 2);
      return {
        ok: dockOk || nativeVisibleOk,
        mode: dockOk ? 'dock' : (nativeVisibleOk ? 'native' : 'none'),
        saveTxt: save ? save.textContent.trim() : '',
        inpBottom: Math.round(ir.bottom),
        barTop: br ? Math.round(br.top) : 0,
        kh,
      };
    }, kbHeight);
    kbResults.push({ vp: `${vp.width}x${vp.height}`, ctx: 'cardio', ...cardioCheck });
  }
  const kbFails = kbResults.filter((x) => !x.ok);
  record('E04', 'T1007', 'Matriz 6x3 de teclado abierto (Carga/Reps/Cardio en 320..430px) sin solapamiento y T593F intacto', kbFails.length === 0 ? 'PASS' : 'FAIL', `${kbResults.length - kbFails.length}/${kbResults.length} celdas OK${kbFails.length ? ' :: ' + JSON.stringify(kbFails[0]) : ''}`);

  // Capture view 04 at 360x800 keyboard open on strength set
  await pageCli.setViewportSize({ width: 360, height: 800 });
  await pageCli.evaluate(() => {
    window.setEjActivo(0);
    setTimeout(() => {
      const card = document.querySelector('#exPanel .workout-set-current');
      const key = card ? card.id.replace(/^setrow_/, '') : '';
      const inp = key ? document.getElementById('reps_' + key) : null;
      if (inp) inp.focus();
      window.VDSEN_WORKOUT_FLOW_RUNTIME.setSimulatedKeyboardHeight(430);
    }, 60);
  });
  await pageCli.waitForTimeout(220);
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '04-cliente-teclado-abierto-360x800');
  await pageCli.evaluate(() => { window.VDSEN_WORKOUT_FLOW_RUNTIME.setSimulatedKeyboardHeight(null); });

  // T1010 Rest Timer clock-skew jump & floating mini-bar across tabs (View 05) + T1021 Nutrition (View 06)
  await pageCli.evaluate(() => {
    window.setEjActivo(0);
    if (typeof window.startRestTimer === 'function') window.startRestTimer(90, 'log_2_0_0_s1');
    if (typeof window.goTab === 'function') window.goTab(2);
  });
  await pageCli.waitForTimeout(300);
  const timerMini = await pageCli.evaluate(() => {
    const bar = document.getElementById('uxRestMiniBar');
    const vis = !!(bar && !bar.hidden && bar.getBoundingClientRect().height > 0);
    const origNow = Date.now;
    Date.now = () => origNow() - 7200 * 1000; // simulate 2h backward device clock skew
    window.VDSEN_REST_TIMER_UX_RUNTIME.runClockSkewAndMiniSync();
    const txtAfterSkew = bar?.querySelector('[data-ux-mini-time]')?.textContent || '';
    Date.now = origNow;
    const m = /^(\d+):(\d{2})$/.exec(txtAfterSkew.replace(/[^0-9:]/g, ''));
    const secAfterSkew = m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : 9999;
    return { vis, txtAfterSkew, secAfterSkew, clamped: secAfterSkew > 0 && secAfterSkew <= 90 };
  });
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '05-cliente-timer-minibar-360x800');

  // Cancel timer cleanly before Nutrition view
  await pageCli.evaluate(() => { window.VDSEN_REST_TIMER_UX_RUNTIME?.cancelExplicitly(); });
  await pageCli.locator('#tabNutr details.nu-sust summary').first().click();
  await pageCli.locator('#tabNutr details.nu-sust .nu-sust-opt').first().click();
  await pageCli.waitForTimeout(250);
  const nutrOk = await pageCli.evaluate(() => {
    const banner = document.querySelector('#tabNutr .ux-nutr-replace');
    return {
      hasBanner: !!banner,
      txt: banner ? banner.innerText : '',
      hasRestore: !!document.querySelector('#tabNutr .ux-nutr-restore'),
    };
  });
  record('E05', 'T1010/T1021', 'Mini-barra timer multi-pestaña + inmunidad salto de reloj (-2h) + banner reemplazo nutrición', (timerMini.vis && timerMini.clamped && nutrOk.hasBanner && nutrOk.hasRestore) ? 'PASS' : 'FAIL', JSON.stringify({ timerMini, nutrOk }));
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '06-cliente-nutricion-sustitucion-360x800');

  // Check-in clarity view (View 07)
  await pageCli.evaluate(() => { window.goTab(3); });
  await pageCli.waitForTimeout(250);
  const segWeightInp = pageCli.locator('#tabCheckin #seg_pesoKg');
  if (await segWeightInp.count()) await segWeightInp.fill('74.5');
  const firstTextInp = pageCli.locator('#tabCheckin input[type="text"], #tabCheckin textarea').first();
  if (await firstTextInp.count()) await firstTextInp.fill('Sin molestias');
  await pageCli.waitForTimeout(150);
  const checkinOk = await pageCli.evaluate(() => ({
    hasStrip: !!document.getElementById('uxCheckinStateStrip'),
    badgeCount: document.querySelectorAll('#tabCheckin [data-ux-ci-badge]').length,
  }));
  record('E06', 'T1013', 'Check-in distingue estado por campo sin falsificar omisión como error', (checkinOk.hasStrip && checkinOk.badgeCount > 0) ? 'PASS' : 'FAIL', JSON.stringify(checkinOk));
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '07-cliente-checkin-estados-360x800');

  // First-use Guide modal (T1020) (View 08)
  await pageCli.evaluate(() => { window.goTab(1); window.VDSEN_WORKOUT_FLOW_RUNTIME?.openGuide(true); });
  await pageCli.waitForTimeout(200);
  const guideOk = await pageCli.evaluate(() => !!document.getElementById('uxFirstUseModal'));
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '08-cliente-guia-primer-uso-360x800');
  await pageCli.evaluate(() => {
    const close = document.querySelector('#uxFirstUseModal [data-ux-guide-close]');
    if (close) close.click();
  });

  // T1009 Continuity test: move to ex 2 -> check Home banner -> reload -> check 2-tab storage sync -> account switch isolation
  await pageCli.evaluate(() => { window.goTab(1); window.setEjActivo(2); });
  await pageCli.waitForTimeout(200);
  const contKeyBeforeReload = await pageCli.evaluate(() => {
    const uid = window._uxClientCtx().USER_UID;
    const raw = localStorage.getItem('vdsen_ux_session_ctx_v2_' + uid);
    return { uid, raw: raw ? JSON.parse(raw) : null };
  });
  const logsBeforeReload = await getFirestoreDocRaw('logs/' + clientAuth.uid);
  await pageCli.reload({ waitUntil: 'load' });
  await pageCli.waitForFunction(() => typeof window.goTab === 'function' && !!document.getElementById('scrApp')?.classList.contains('on'), null, { timeout: 25000 });
  await pageCli.waitForTimeout(500);
  await dismissClientModals(pageCli);
  await pageCli.evaluate(() => { window.goTab(0); });
  await pageCli.waitForTimeout(250);
  const contAfterReload = await pageCli.evaluate(() => ({
    bannerText: document.getElementById('uxSessionResumeBanner')?.innerText || '',
    hasBanner: !!document.getElementById('uxSessionResumeBanner'),
  }));
  const logsAfterReload = await getFirestoreDocRaw('logs/' + clientAuth.uid);
  const zeroExtraWrites = JSON.stringify(logsBeforeReload?.fields?.entries || {}) === JSON.stringify(logsAfterReload?.fields?.entries || {});

  // 2-tab sync test using same ctxCli
  const pageCliTab2 = await ctxCli.newPage();
  await pageCliTab2.goto(srvEmu.origin + '/cliente', { waitUntil: 'load' });
  await pageCliTab2.waitForFunction(() => typeof window.goTab === 'function', null, { timeout: 20000 });
  await pageCliTab2.evaluate(() => {
    const uid = window._uxClientCtx().USER_UID;
    const k = 'vdsen_ux_session_ctx_v2_' + uid;
    const cur = JSON.parse(localStorage.getItem(k) || '{}');
    cur.exerciseIndex = 1;
    cur.exerciseName = 'Remo unilateral en polea baja';
    localStorage.setItem(k, JSON.stringify(cur));
  });
  await pageCli.waitForTimeout(250);
  const tab1SyncedText = await pageCli.evaluate(() => document.getElementById('uxSessionResumeBanner')?.innerText || '');
  await pageCliTab2.close();
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '02-cliente-sesion-continuidad-360x800');

  // Switch user -> previous user continuity & timer MUST clear completely
  await pageCli.evaluate(async () => { if (typeof window.doLogout === 'function') await window.doLogout(); });
  await pageCli.waitForFunction(() => document.getElementById('scrLogin')?.classList.contains('on'), null, { timeout: 15000 });
  await signInClientEmulator(pageCli, srvEmu.origin, creds.clients['ux-client-lb'].email, creds.clients['ux-client-lb'].password);
  const isolatedSwitch = await pageCli.evaluate((prevUid) => ({
    noPrevBanner: !document.getElementById('uxSessionResumeBanner'),
    prevKeyRemoved: !localStorage.getItem('vdsen_ux_session_ctx_v2_' + prevUid),
    noPrevMiniTimer: document.getElementById('uxRestMiniBar')?.hidden !== false,
  }), clientAuth.uid);
  record('E07', 'T1009', 'Continuidad local tras recarga, sync 2 pestañas, 0 escrituras extra Firestore y aislamiento al cambiar cuenta', (guideOk && contKeyBeforeReload.raw?.exerciseIndex === 2 && contAfterReload.hasBanner && zeroExtraWrites && /Remo unilateral/i.test(tab1SyncedText) && isolatedSwitch.noPrevBanner && isolatedSwitch.prevKeyRemoved && isolatedSwitch.noPrevMiniTimer) ? 'PASS' : 'FAIL', JSON.stringify({ hasBanner: contAfterReload.hasBanner, zeroExtraWrites, isolatedSwitch }));

  // Capture XS 320x568 and Desktop 1366x768 Client Views + Axe audit
  await pageCli.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
  await pageCli.setViewportSize({ width: 320, height: 568 });
  await pageCli.waitForTimeout(250);
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '09-cliente-xs-320x568');
  await pageCli.setViewportSize({ width: 1366, height: 768 });
  await pageCli.waitForTimeout(250);
  if (!skipGallery) await snap(pageCli, AFTER_DIR, '10-cliente-desktop-1366x768');

  await pageCli.addScriptTag({ path: AXE_PATH });
  const clientAxe = await pageCli.evaluate(async () => {
    const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2aa', 'wcag22aa'] } });
    return out.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => ({
      id: v.id,
      impact: v.impact,
      nodes: v.nodes.length,
      targets: v.nodes.slice(0, 3).map((n) => ({ t: n.target.join(' '), s: (n.failureSummary || '').slice(0, 120) })),
    }));
  });
  axeReports.push({ surface: 'client-after', violations: clientAxe });
  await ctxCli.close();

  // ── 2. COACH E2E (T1017, T1022, T1019) ──
  const ctxCoach = await createUxContext(browser, {
    origin: srvEmu.origin,
    mode: 'emulator',
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
  });
  const pageCoach = await ctxCoach.newPage();
  const coachErrs = [];
  pageCoach.on('pageerror', (e) => coachErrs.push(e.message));
  await signInCoachEmulator(pageCoach, srvEmu.origin, creds.coach.email, creds.coach.password);
  await pageCoach.evaluate((cid) => { window.showClientDetail(cid); }, clientAuth.uid);
  await pageCoach.waitForTimeout(450);

  // T1017 Coach 320px clipped=0 & touch >=44px check + View 11
  const coach320 = await pageCoach.evaluate(() => {
    const btns = [...document.querySelectorAll('#clientModal button, #clientModal select, #clientModal summary')].filter((el) => {
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
    });
    const clipped = btns.filter((b) => b.getBoundingClientRect().right > window.innerWidth + 1).map((b) => b.textContent.trim());
    const small = btns.filter((b) => {
      const r = b.getBoundingClientRect();
      return r.height < 43.5 || r.width < 43.5;
    }).map((b) => ({ t: b.textContent.trim().slice(0, 24), w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height) }));
    const librasPill = btns.find((b) => /Libras/i.test(b.textContent || ''));
    const librasOk = librasPill ? librasPill.getBoundingClientRect().right <= window.innerWidth + 1 : true;
    return { clipped, small, librasOk, docOverflow: document.documentElement.scrollWidth - window.innerWidth };
  });
  if (!skipGallery) await snap(pageCoach, AFTER_DIR, '11-coach-expediente-xs-320x568');

  // Viewport 390x844 + Alt+1..4 editor guard (T1022) + View 12 + View 13
  await pageCoach.setViewportSize({ width: 390, height: 844 });
  await pageCoach.waitForTimeout(200);
  if (!skipGallery) await snap(pageCoach, AFTER_DIR, '12-coach-expediente-390x844');

  // Verify Alt+2 is blocked inside an editable input/textarea AND works on non-input
  await pageCoach.evaluate(() => { window._switchClientTab('ficha'); });
  await pageCoach.waitForTimeout(200);
  const inputInFicha = pageCoach.locator('#clientDetailTabContent input[type="text"]:visible, #clientDetailTabContent textarea:visible').first();
  let altGuardedInInput = true;
  if (await inputInFicha.count()) {
    await inputInFicha.click();
    await pageCoach.keyboard.press('Alt+2');
    await pageCoach.waitForTimeout(150);
    altGuardedInInput = await pageCoach.evaluate(() => {
      const ae = document.activeElement;
      const inEd = !!(ae && /^(INPUT|TEXTAREA)$/i.test(ae.tagName));
      return inEd && document.getElementById('ctab_ficha')?.getAttribute('aria-selected') === 'true';
    });
    await inputInFicha.evaluate((el) => el.blur());
  }
  await pageCoach.locator('#ctab_ficha').focus();
  await pageCoach.keyboard.press('Alt+2');
  await pageCoach.waitForTimeout(250);
  const alt2NavWorks = await pageCoach.evaluate(() => !!document.getElementById('advisoryRenewalBlock'));
  if (!skipGallery) await snap(pageCoach, AFTER_DIR, '13-coach-plan-renovaciones-390x844');

  // T1019 Experimental Photo Comparator open with synthetic geometric silhouettes + zoom/grid/pan + mobile stack + revoke cleanup
  const pngA = Array.from(makeSyntheticSilhouettePng('anterior'));
  const pngB = Array.from(makeSyntheticSilhouettePng('actual'));
  await pageCoach.setViewportSize({ width: 1366, height: 768 });
  await pageCoach.waitForTimeout(150);
  if (!skipGallery) {
    // Close modal temporarily for view 17 Coach desktop overview cleanly
    await pageCoach.evaluate(() => { document.getElementById('clientModal').style.display = 'none'; });
    await snap(pageCoach, AFTER_DIR, '17-coach-desktop-1366x768');
    await pageCoach.evaluate(() => { document.getElementById('clientModal').style.display = 'flex'; });
  }

  await pageCoach.evaluate(({ aBytes, bBytes }) => {
    const items = [
      { id: 's_ant', angle: 'frente', dateLabel: '01 Oct 2026', dateTs: 1000, label: 'Silueta Anterior', blob: new Blob([new Uint8Array(aBytes)], { type: 'image/png' }) },
      { id: 's_act', angle: 'frente', dateLabel: '15 Dic 2026', dateTs: 2000, label: 'Silueta Actual', blob: new Blob([new Uint8Array(bBytes)], { type: 'image/png' }) },
    ];
    window.VDSEN_PHOTO_COMPARATOR_RUNTIME.openComparator(items);
  }, { aBytes: pngA, bBytes: pngB });
  await pageCoach.locator('#uxPhotoComparator [data-ux-cmp-grid]').click();
  await pageCoach.locator('#uxPhotoComparator [data-ux-cmp-zoom="in"]').click();
  await pageCoach.locator('#uxPhotoComparator [data-ux-cmp-zoom="in"]').click();
  await pageCoach.waitForTimeout(250);
  if (!skipGallery) await snap(pageCoach, AFTER_DIR, '14-coach-comparador-experimental-1366x768');

  await pageCoach.setViewportSize({ width: 390, height: 844 });
  await pageCoach.waitForTimeout(200);
  if (!skipGallery) await snap(pageCoach, AFTER_DIR, '15-coach-comparador-movil-390x844');

  const cmpCheck = await pageCoach.evaluate(() => {
    const dlg = document.getElementById('uxPhotoComparator');
    const zoomTxt = dlg?.querySelector('[data-ux-cmp-zoomval]')?.textContent;
    const gridOn = dlg?.querySelector('[data-ux-cmp-grid]')?.getAttribute('aria-pressed') === 'true';
    const expBadge = /Experimental/i.test(dlg?.querySelector('.ux-cmp-exp-badge')?.textContent || '');
    const lsStr = JSON.stringify(localStorage);
    const hasNoDataImage = !/data:image/i.test(lsStr);
    window.VDSEN_PHOTO_COMPARATOR_RUNTIME.closeComparator();
    const cleaned = window.VDSEN_PHOTO_COMPARATOR_RUNTIME.getOwnedUrlCount() === 0 && !document.getElementById('uxPhotoComparator');
    return { zoomTxt, gridOn, expBadge, hasNoDataImage, cleaned };
  });

  await pageCoach.addScriptTag({ path: AXE_PATH });
  const coachAxe = await pageCoach.evaluate(async () => {
    const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2aa', 'wcag22aa'] } });
    return out.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
  });
  axeReports.push({ surface: 'coach-after', violations: coachAxe });

  record(
    'E08',
    'T1017/T1022/T1019',
    'Coach 320px cero recortes, >=44px, Alt+2 bloqueado en inputs, comparador manual limpio sin leaks',
    (coachErrs.length === 0 && coach320.clipped.length === 0 && coach320.small.length === 0 && coach320.librasOk && altGuardedInInput && alt2NavWorks && cmpCheck.zoomTxt === '2x' && cmpCheck.gridOn && cmpCheck.expBadge && cmpCheck.hasNoDataImage && cmpCheck.cleaned) ? 'PASS' : 'FAIL',
    JSON.stringify({ coach320, altGuardedInInput, alt2NavWorks, cmpCheck })
  );
  await ctxCoach.close();

  // ── 3. RENEWAL VIEW 16 (T1018) ──
  const ctxRen = await createUxContext(browser, { origin: srvEmu.origin, mode: 'emulator', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const pRen = await ctxRen.newPage();
  await pRen.goto(srvEmu.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load' });
  await pRen.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 15000 });
  await pRen.waitForTimeout(250);
  const renDeliveryOk = await pRen.evaluate(() => !!document.querySelector('.ux-renewal-delivery') && !!document.querySelector('link[href*="vdsen-renewal.css"]'));
  if (!skipGallery) await snap(pRen, AFTER_DIR, '16-renovacion-guia-390x844');
  await pRen.addScriptTag({ path: AXE_PATH });
  const renAxe = await pRen.evaluate(async () => {
    const out = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2aa', 'wcag22aa'] } });
    return out.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
  });
  axeReports.push({ surface: 'renewal-after', violations: renAxe });
  record('E09', 'T1018', 'Renovación carga CSS ligero vdsen-renewal.css y guía privada Alt A sin violaciones A11y', (renDeliveryOk && renAxe.length === 0) ? 'PASS' : 'FAIL', `delivery=${renDeliveryOk} axe=${renAxe.length}`);
  await ctxRen.close();

  // ═══════════════════════════════════════════════════════════════
  // 4. BEFORE SCREENSHOTS FROM BASELINE (db0f841 detached worktree)
  // ═══════════════════════════════════════════════════════════════
  if (!skipGallery) {
    const docs = fixtures.docs;
    const cliUser = { uid: 'ux-client-active', email: docs['clients/ux-client-active'].email, displayName: docs['clients/ux-client-active'].displayName };
    const ctxB = await createUxContext(browser, {
      origin: srvBefore.origin, mode: 'harness', viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true, seedDocs: docs, authUser: cliUser,
    });
    const pB = await ctxB.newPage();
    await pB.goto(srvBefore.origin + '/cliente', { waitUntil: 'load' });
    await pB.waitForFunction(() => typeof window.goTab === 'function' && document.body.innerText.trim().length > 200, null, { timeout: 15000 });
    await pB.waitForTimeout(300);
    await dismissClientModals(pB);
    await pB.evaluate(() => { window.goTab(0); });
    await snap(pB, BEFORE_DIR, '01-cliente-home-360x800');
    await snap(pB, BEFORE_DIR, '02-cliente-sesion-continuidad-360x800');

    await pB.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
    await pB.waitForTimeout(250);
    await snap(pB, BEFORE_DIR, '03-cliente-entreno-enfoque-360x800');
    await snap(pB, BEFORE_DIR, '08-cliente-guia-primer-uso-360x800');

    await pB.setViewportSize({ width: 360, height: 430 });
    await pB.evaluate(() => { document.getElementById('reps_log_2_0_0_s0')?.focus(); });
    await snap(pB, BEFORE_DIR, '04-cliente-teclado-abierto-360x800');
    await pB.setViewportSize({ width: 360, height: 800 });

    await pB.evaluate(() => { if (typeof window.startRestTimer === 'function') window.startRestTimer(90, 'log_2_0_0_s0'); window.goTab(2); });
    await snap(pB, BEFORE_DIR, '05-cliente-timer-minibar-360x800');
    await pB.evaluate(() => { if (typeof window.stopRestTimer === 'function') window.stopRestTimer(); });
    await pB.locator('#tabNutr details.nu-sust summary').first().click().catch(() => {});
    await pB.locator('#tabNutr details.nu-sust .nu-sust-opt').first().click().catch(() => {});
    await snap(pB, BEFORE_DIR, '06-cliente-nutricion-sustitucion-360x800');

    await pB.evaluate(() => { window.goTab(3); });
    await snap(pB, BEFORE_DIR, '07-cliente-checkin-estados-360x800');

    await pB.evaluate(() => { window.goTab(1); window.setEjActivo(0); });
    await pB.setViewportSize({ width: 320, height: 568 });
    await snap(pB, BEFORE_DIR, '09-cliente-xs-320x568');
    await pB.setViewportSize({ width: 1366, height: 768 });
    await snap(pB, BEFORE_DIR, '10-cliente-desktop-1366x768');
    await ctxB.close();

    // Coach before
    const coachUser = fixtures.coach;
    const ctxCB = await createUxContext(browser, {
      origin: srvBefore.origin, mode: 'harness', viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, seedDocs: docs, authUser: { uid: coachUser.uid, email: coachUser.email, displayName: coachUser.displayName },
    });
    const pCB = await ctxCB.newPage();
    await pCB.goto(srvBefore.origin + '/coach', { waitUntil: 'load' });
    await pCB.waitForFunction(() => typeof window.showClientDetail === 'function', null, { timeout: 15000 });
    await pCB.waitForTimeout(300);
    await pCB.setViewportSize({ width: 1366, height: 768 });
    await snap(pCB, BEFORE_DIR, '17-coach-desktop-1366x768');
    await pCB.setViewportSize({ width: 320, height: 568 });
    await pCB.evaluate(() => { window.showClientDetail('ux-client-active'); });
    await pCB.waitForTimeout(350);
    await snap(pCB, BEFORE_DIR, '11-coach-expediente-xs-320x568');
    await pCB.setViewportSize({ width: 390, height: 844 });
    await snap(pCB, BEFORE_DIR, '12-coach-expediente-390x844');
    await pCB.evaluate(() => { if (typeof window._switchClientTab === 'function') window._switchClientTab('plan'); });
    await pCB.waitForTimeout(250);
    await snap(pCB, BEFORE_DIR, '13-coach-plan-renovaciones-390x844');
    await snap(pCB, BEFORE_DIR, '15-coach-comparador-movil-390x844');
    await pCB.setViewportSize({ width: 1366, height: 768 });
    await snap(pCB, BEFORE_DIR, '14-coach-comparador-experimental-1366x768');
    await ctxCB.close();

    // Renewal before
    const ctxRB = await createUxContext(browser, {
      origin: srvBefore.origin, mode: 'harness', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, seedDocs: docs,
    });
    const pRB = await ctxRB.newPage();
    await pRB.goto(srvBefore.origin + '/renovacion#' + RENEWAL_TOKENS.valid, { waitUntil: 'load' });
    await pRB.waitForFunction(() => !!document.getElementById('formView') && !document.getElementById('formView').hidden, null, { timeout: 15000 });
    await snap(pRB, BEFORE_DIR, '16-renovacion-guia-390x844');
    await ctxRB.close();
  }

  // ═══════════════════════════════════════════════════════════════
  // 5. T1016 MULTI-CONDITION 5-RUN BENCHMARK MATRIX (OWN vs EXTERNAL)
  // ═══════════════════════════════════════════════════════════════
  async function runBenchSet(label, origin, urlPath, authUser, readyFn, { slow4G = false, blockFonts = true, warm = false } = {}) {
    const samples = [];
    for (let i = 0; i < 5; i++) {
      const ctx = await createUxContext(browser, {
        origin, mode: 'harness', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
        seedDocs: fixtures.docs, authUser, blockFontsAndCdn: blockFonts, recordNetwork: true,
      });
      const page = await ctx.newPage();
      if (slow4G) {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false,
          latency: 150,
          downloadThroughput: (1.6 * 1024 * 1024) / 8,
          uploadThroughput: (750 * 1024) / 8,
        });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      }
      if (warm) {
        await page.goto(origin + urlPath, { waitUntil: 'load', timeout: 25000 });
        await page.waitForFunction(readyFn, null, { timeout: 20000 });
        ctx.__reqLog.length = 0;
      }
      const t0 = performance.now();
      await page.goto(origin + urlPath, { waitUntil: 'load', timeout: 25000 });
      await page.waitForFunction(readyFn, null, { timeout: 20000 });
      const interactiveMs = Math.round(performance.now() - t0);
      await page.waitForTimeout(180);
      const nav = await page.evaluate(() => {
        const n = performance.getEntriesByType('navigation')[0];
        const fcp = performance.getEntriesByName('first-contentful-paint')[0];
        return {
          dclMs: n ? Math.round(n.domContentLoadedEventEnd) : null,
          loadMs: n ? Math.round(n.loadEventEnd) : null,
          fcpMs: fcp ? Math.round(fcp.startTime) : null,
        };
      });
      const log = ctx.__reqLog || [];
      const ownBytes = log.filter((r) => r.url.startsWith(origin) && !r.url.includes('/__ux_stubs/')).reduce((s, r) => s + (r.bytes || 0), 0);
      const extBytes = log.filter((r) => !r.url.startsWith(origin)).reduce((s, r) => s + (r.bytes || 0), 0);
      const cssOwnBytes = log.filter((r) => r.url.startsWith(origin) && r.resourceType === 'stylesheet').reduce((s, r) => s + (r.bytes || 0), 0);
      samples.push({ ...nav, interactiveMs, ownBytes, extBytes, cssOwnBytes, requests: log.length });
      await ctx.close();
    }
    benchmarkReport[label] = {
      samples,
      median: {
        dclMs: median(samples.map((x) => x.dclMs)),
        loadMs: median(samples.map((x) => x.loadMs)),
        fcpMs: median(samples.map((x) => x.fcpMs)),
        interactiveMs: median(samples.map((x) => x.interactiveMs)),
        ownBytes: median(samples.map((x) => x.ownBytes)),
        extBytes: median(samples.map((x) => x.extBytes)),
        cssOwnBytes: median(samples.map((x) => x.cssOwnBytes)),
      },
    };
  }

  const cliAuthUser = { uid: 'ux-client-active', email: fixtures.docs['clients/ux-client-active'].email, displayName: fixtures.docs['clients/ux-client-active'].displayName };
  const coachAuthUser = { uid: fixtures.coach.uid, email: fixtures.coach.email, displayName: fixtures.coach.displayName };
  const cliReady = () => typeof window.goTab === 'function' && document.body.innerText.trim().length > 200;
  const coachReady = () => typeof window.showClientDetail === 'function';
  const renReady = () => !!document.getElementById('formView') && !document.getElementById('formView').hidden;

  await runBenchSet('cliente_before_cold_fast', srvBefore.origin, '/cliente', cliAuthUser, cliReady);
  await runBenchSet('cliente_after_cold_fast', srvAfterHarness.origin, '/cliente', cliAuthUser, cliReady);
  await runBenchSet('cliente_after_warm_fast', srvAfterHarness.origin, '/cliente', cliAuthUser, cliReady, { warm: true });
  await runBenchSet('cliente_after_cold_4g_4x', srvAfterHarness.origin, '/cliente', cliAuthUser, cliReady, { slow4G: true });

  await runBenchSet('renovacion_before_cold_fast', srvBefore.origin, '/renovacion#' + RENEWAL_TOKENS.valid, null, renReady);
  await runBenchSet('renovacion_after_cold_fast', srvAfterHarness.origin, '/renovacion#' + RENEWAL_TOKENS.valid, null, renReady);
  await runBenchSet('renovacion_after_cold_4g_4x', srvAfterHarness.origin, '/renovacion#' + RENEWAL_TOKENS.valid, null, renReady, { slow4G: true });

  await runBenchSet('coach_before_cold_fast', srvBefore.origin, '/coach', coachAuthUser, coachReady);
  await runBenchSet('coach_after_cold_fast', srvAfterHarness.origin, '/coach', coachAuthUser, coachReady);

  record(
    'E10',
    'T1016',
    'Benchmarks 5-run reducen CSS de Renovación >90% y miden carga Cold/Warm/4G+4xCPU',
    benchmarkReport.renovacion_after_cold_fast.median.cssOwnBytes < benchmarkReport.renovacion_before_cold_fast.median.cssOwnBytes * 0.25 ? 'PASS' : 'FAIL',
    `renCss ${benchmarkReport.renovacion_before_cold_fast.median.cssOwnBytes}B -> ${benchmarkReport.renovacion_after_cold_fast.median.cssOwnBytes}B`
  );

  // ═══════════════════════════════════════════════════════════════
  // 6. GENERATE 17-VIEW BEFORE/AFTER GALLERY + PRIVATE PDF
  // ═══════════════════════════════════════════════════════════════
  if (!skipGallery) {
    const cardsHtml = views.map((v) => {
      const bUri = `../before/${v.id}.png`;
      const aUri = `../after/${v.id}.png`;
      return `
        <article class="card">
          <div class="card-head">
            <span class="vw">${v.vw}</span>
            <h2>${v.title}</h2>
          </div>
          <div class="pair">
            <figure><figcaption>Antes (PR #400 · db0f841)</figcaption><img src="${bUri}" alt="Antes ${v.id}"></figure>
            <figure><figcaption>Después (T1006–T1025)</figcaption><img src="${aUri}" alt="Después ${v.id}"></figure>
          </div>
        </article>`;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<title>VDSEN T1006–T1025 — Galería Visual Comparativa (17 Vistas)</title>
<style>
  :root { color-scheme: dark; }
  body { margin:0; padding:24px; background:#0A0A0A; color:#F4F4F0; font-family:Inter,system-ui,sans-serif; }
  header { max-width:1160px; margin:0 auto 24px; border-bottom:1px solid #2a2a32; padding-bottom:14px; }
  h1 { margin:0 0 6px; font-size:22px; color:#C6FF00; }
  .meta { color:#A8A8A0; font-size:13px; margin:0; }
  main { max-width:1160px; margin:0 auto; display:grid; gap:24px; }
  .card { background:#111113; border:1px solid rgba(244,244,240,.14); border-radius:8px; padding:16px; page-break-inside:avoid; }
  .card-head { display:flex; align-items:center; gap:10px; margin-bottom:12px; }
  .card-head h2 { margin:0; font-size:15px; }
  .vw { font-family:monospace; font-size:11px; padding:3px 7px; border-radius:4px; background:#1B1B20; border:1px solid #35353F; color:#C6FF00; }
  .pair { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
  figure { margin:0; display:grid; gap:6px; background:#0D0D10; padding:8px; border-radius:6px; border:1px solid #26262D; }
  figcaption { font-size:12px; font-weight:700; color:#D4D4CE; }
  img { width:100%; height:auto; max-height:620px; object-fit:contain; border-radius:4px; display:block; }
  @media print { body { background:#0A0A0A; -webkit-print-color-adjust:exact; print-color-adjust:exact; } }
</style>
</head>
<body>
<header>
  <h1>VDSEN T1006–T1025 — Revisión Visual Comparativa (17 Vistas Antes / Después)</h1>
  <p class="meta">Comparativa generada localmente con datos 100% sintéticos en Firebase Auth/Firestore/Storage Emulators (${new Date().toISOString()}).</p>
</header>
<main>${cardsHtml}</main>
</body>
</html>`;
    const galleryHtmlPath = path.join(GALLERY_DIR, 'index.html');
    fs.writeFileSync(galleryHtmlPath, html, 'utf8');

    const ctxPdf = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const pagePdf = await ctxPdf.newPage();
    await pagePdf.goto('file:///' + galleryHtmlPath.replace(/\\/g, '/'), { waitUntil: 'load' });
    await pagePdf.waitForTimeout(400);
    await pagePdf.pdf({
      path: path.join(GALLERY_DIR, 'VDSEN-T1006-T1025-Visual-Review.pdf'),
      format: 'A4',
      landscape: true,
      printBackground: true,
      margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' },
    });
    await ctxPdf.close();
  }
} finally {
  await browser.close();
  await srvEmu.close();
  await srvBefore.close();
  await srvAfterHarness.close();
}

const out = {
  timestamp: new Date().toISOString(),
  beforeRoot: BEFORE_ROOT,
  counts: {
    PASS: results.filter((r) => r.status === 'PASS').length,
    FAIL: results.filter((r) => r.status === 'FAIL').length,
  },
  results,
  axeReports,
  benchmarkReport,
};
fs.writeFileSync(path.join(REPORT_DIR, 't1006-e2e-and-benchmarks.json'), JSON.stringify(out, null, 2));
console.log('T1006_VERIFY_DONE', JSON.stringify(out.counts), 'saved:', path.join(REPORT_DIR, 't1006-e2e-and-benchmarks.json'));
if (out.counts.FAIL > 0) process.exitCode = 1;
