#!/usr/bin/env node
'use strict';
// T1260-T1262: authenticated functional gallery of the HOSTED staging app. Each view is captured through auth-shot.cjs, which REFUSES a capture whose page
// shows a login screen, a different signed-in identity, the wrong route/tab, missing characteristic elements, console errors, or a picture identical to
// another accredited view. The run FAILS if fewer than MIN views pass or any view fails. Synthetic data only; users/docs removed at the end (unless --keep).
// Usage: node scripts/staging/hosted-gallery.cjs --base <staging alias> --out <dir> [--keep]
// Env:   VDSEN_STAGING_SHARE, NODE_PATH (playwright-core + firebase client SDK 10.12.0), PLAYWRIGHT_CHROME
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { chromium } = require('playwright-core');
const { preflight } = require('./preflight.cjs');
const { createAdmin } = require('./admin-rest.cjs');
const { ShotRecorder } = require('./auth-shot.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, KEEP = process.argv.includes('--keep'), MIN = 20, WITHOUT_UX = process.argv.includes('--without-ux');
const SHARE = process.env.VDSEN_STAGING_SHARE || '';
const CHROME = process.env.PLAYWRIGHT_CHROME || (process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe');
if (!BASE || !OUT) { console.error('usage: --base <url> --out <dir>'); process.exit(2); }
if (!/vdsen-ecosistema-staging/.test(BASE)) { console.error('REFUSING: base is not the staging deployment'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36), q = SHARE ? '?_vercel_share=' + SHARE : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evidence = { tag, startedAt: new Date().toISOString(), base: BASE, views: [], failures: [] };

async function mkUser(label) {
  const app = initializeApp(catalog.staging.firebase, label + tag);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1260.invalid', pw = 'Zz9!' + tag + 'abcDEF';
  const cred = await createUserWithEmailAndPassword(auth, email, pw);
  return { app, user: cred.user, uid: cred.user.uid, email, pw, db: fsdk.getFirestore(app) };
}
const NUTRITION = { calorias: 2400, proteina: 180, carbos: 260, grasas: 70, texto: [
  'COMIDA 1 — DESAYUNO (7:00am) — GAP 2', 'Avena 80 g [SUST: Arroz inflado 80 g | Pan integral 100 g]', 'Claras de huevo 250 ml', 'Macros: 38gP · 62gC · 9gG', '',
  'COMIDA 2 — ALMUERZO (14:00)', 'Pechuga de pollo 200 g', 'Arroz cocido 220 g [SUST: Papa cocida 350 g | Camote 300 g]', 'Macros: 55gP · 70gC · 12gG', '',
  'COMIDA 3 — CENA (20:30)', 'Salmón 180 g', 'Verduras al vapor 200 g', 'Macros: 40gP · 15gC · 22gG'].join('\n') };

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  if (!pf.ok) { console.error('PREFLIGHT BLOCKED ' + JSON.stringify(pf.blockers || pf)); process.exit(2); }
  const admin = createAdmin(); let coach, A, B, planId = null, browser = null;
  const cleanup = [];
  try {
    coach = await mkUser('coach'); A = await mkUser('athA'); B = await mkUser('athB');
    const coachName = 'Coach Galeria ' + tag, aName = 'Atleta Alfa ' + tag, bName = 'Atleta Beta ' + tag;
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: coachName, email: coach.email, createdAt: new Date().toISOString() });
    for (const [u, n] of [[A, aName], [B, bName]]) {
      await fsdk.setDoc(fsdk.doc(coach.db, 'clients', u.uid), { coachId: coach.uid, displayName: n, nombre: n, email: u.email, role: 'client', status: 'active', createdAt: new Date().toISOString() });
      await admin.set('clients/' + u.uid, { coachId: coach.uid, displayName: n, nombre: n, email: u.email, role: 'client', status: 'active', phone: '+525500000000', phoneConfirmedAt: Date.now(), createdAt: new Date().toISOString(), ...(u === A ? { nutritionPlan: NUTRITION, supplementPlan: { texto: 'Creatina monohidrato 5 g diarios\nCafeína 200 mg pre-entreno' } } : {}) });
    }
    const plan = FX.scenarios.A.plan;
    const planJson = JSON.stringify({ schema: 'vdsen-plan-v2', entrenamiento: { weeks: plan.weeks || 4, daysPerWeek: plan.days.length, days: plan.days } });
    browser = await chromium.launch({ executablePath: CHROME });
    const mkCtx = async (vp, mobile) => { const c = await browser.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: !!mobile, hasTouch: !!mobile }); await c.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });
      // --without-ux: the same screens WITHOUT the three consumed modules (their consumers are guarded, so this is exactly the previous behaviour) = the "before" of the before/after pair
      if (WITHOUT_UX) await c.route(/assets\/ux\/(vdsen-coach-priorities|vdsen-nutrition-checkin|vdsen-coach-expediente-ux)\.js/, (r) => r.abort()); return c; };
    const take = async (rec, page, spec) => { try { const v = await rec.shot(page, spec); evidence.views.push({ name: v.name, app: v.app, viewport: v.viewport, tab: v.tab, view: v.view, sha256: v.sha256 }); console.log('PASS view ' + spec.name); } catch (e) { try { fs.mkdirSync(path.join(OUT, 'failed'), { recursive: true }); await page.screenshot({ path: path.join(OUT, 'failed', spec.name + '.png') }); } catch (e2) { /* ignore */ } evidence.failures.push(String(e.message).slice(0, 220)); console.log('FAIL view ' + spec.name + ' ' + String(e.message).slice(0, 160)); } };
    const recs = [];

    // ---------------- COACH desktop
    const cctx = await mkCtx({ width: 1366, height: 860 }); const cp = await cctx.newPage();
    const cr = new ShotRecorder({ dir: path.join(OUT, 'coach-desktop'), app: 'coach-desktop', expectedUser: { displayName: coachName, email: coach.email } }); cr.attach(cp); recs.push(cr);
    await cp.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' });
    await cp.fill('#loginEmail', coach.email); await cp.fill('#loginPass', coach.pw); await cp.click('#loginBtn');
    await cp.waitForSelector('text=Importar JSON', { timeout: 30000 }); await cp.waitForTimeout(1500); cr.consoleErrors.length = 0;
    const cvp = { w: 1366, h: 860 };
    await take(cr, cp, { name: 'coach-d-01-inicio-sin-plan', view: 'inicio', viewport: cvp, route: '/vdsen-coach.html', userOnScreen: true, userText: aName, allText: ['Prioridades del día', 'Sin plan activo'], selectors: ['#dashPriorityQueue'], visible: ['#dashPriorityQueue'] });
    await cp.evaluate((id) => window.showClientDetail(id, { tab: 'plan', openImport: 'json' }), A.uid); await cp.waitForSelector('#_importPlanTa', { timeout: 20000 });
    await cp.fill('#_importPlanTa', planJson);
    await cp.click('text=GUARDAR Y ACTIVAR PLAN'); await cp.waitForTimeout(9000);
    const cl = await admin.get('clients/' + A.uid); planId = cl.data.activePlanId; if (!planId) throw new Error('IMPORT_THROUGH_UI_FAILED');
    await take(cr, cp, { name: 'coach-d-02-expediente-plan-activo', view: 'expediente/plan activo', tab: 'PLAN ACTIVO', viewport: cvp, route: '/vdsen-coach.html', userText: aName, allText: ['Plan vigente', 'Plan activo'], selectors: ['#clientExpedienteBadges'], visible: ['#clientExpedienteBadges'] });
    for (const [tabId, tabLabel, nm] of [['ctab_seguimiento', 'Seguimiento', '03-expediente-seguimiento'], ['ctab_monitor', 'Entrenamientos', '04-expediente-entrenamientos'], ['ctab_ficha', 'Expediente', '05-expediente-datos']]) {
      await cp.click('#' + tabId); await cp.waitForTimeout(1800);
      await take(cr, cp, { name: 'coach-d-' + nm, view: 'expediente/' + tabLabel.toLowerCase(), tab: tabLabel.toUpperCase(), viewport: cvp, route: '/vdsen-coach.html', userText: aName, allText: [tabLabel], selectors: ['#clientExpedienteBadges'], visible: ['#' + tabId] });
    }
    await cp.keyboard.press('Escape'); await cp.click('button[aria-label*="errar"], text=✕ >> nth=0').catch(() => null); await cp.waitForTimeout(600);
    for (const [nav, nm, txt] of [['Inicio', '06-inicio-con-plan', 'Prioridades del día'], ['Clientes', '07-clientes', 'Expediente'], ['Pendientes', '08-pendientes', 'Pendientes'], ['Más', '09-mas', '']]) {
      await cp.locator('nav button, aside button, #sidebar button, button').filter({ hasText: new RegExp('^\\s*' + nav + '\\s*\\d*\\s*$', 'i') }).first().click({ timeout: 8000 }).catch(() => null); await cp.waitForTimeout(1500);
      await take(cr, cp, { name: 'coach-d-' + nm, view: nav.toLowerCase(), tab: nav.toUpperCase(), viewport: cvp, route: '/vdsen-coach.html', userOnScreen: false, allText: ['COACH 3.0'].concat(txt ? [txt] : []) });
    }
    await cctx.close();

    // ---------------- COACH mobile
    const cmx = await mkCtx({ width: 390, height: 844 }, true); const cm = await cmx.newPage();
    const cmr = new ShotRecorder({ dir: path.join(OUT, 'coach-mobile'), app: 'coach-mobile', expectedUser: { displayName: coachName, email: coach.email } }); cmr.attach(cm); recs.push(cmr);
    await cm.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' });
    await cm.fill('#loginEmail', coach.email); await cm.fill('#loginPass', coach.pw); await cm.click('#loginBtn');
    await cm.waitForSelector('text=COACH 3.0, text=Inicio', { timeout: 30000 }).catch(() => null); await cm.waitForTimeout(3500); cmr.consoleErrors.length = 0;
    const mvp = { w: 390, h: 844 };
    await take(cmr, cm, { name: 'coach-m-01-inicio', view: 'inicio móvil', viewport: mvp, route: '/vdsen-coach.html', userOnScreen: false, allText: ['Prioridades del día'], selectors: ['#dashPriorityQueue'] });
    await cm.evaluate(() => window.showSection('clientes')); await cm.waitForTimeout(2000);
    await take(cmr, cm, { name: 'coach-m-02-clientes', view: 'clientes móvil', viewport: mvp, route: '/vdsen-coach.html', userText: aName, allText: ['Expediente'] });
    await cm.evaluate((id) => window.showClientDetail(id, { tab: 'ficha' }), A.uid); await cm.waitForTimeout(3000);
    await take(cmr, cm, { name: 'coach-m-03-expediente', view: 'expediente móvil', viewport: mvp, route: '/vdsen-coach.html', userText: aName, allText: ['Plan vigente'], selectors: ['#clientExpedienteBadges'] });
    await cmx.close();

    // ---------------- CLIENT A mobile (real UI session: 6 sets + closure) and desktop
    const aCtx = await mkCtx({ width: 390, height: 844 }, true); const ap = await aCtx.newPage();
    const ar = new ShotRecorder({ dir: path.join(OUT, 'client-mobile'), app: 'client-mobile', expectedUser: { displayName: aName, email: A.email } }); ar.attach(ap); recs.push(ar);
    await ap.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
    await ap.fill('#liEmail', A.email); await ap.fill('#liPass', A.pw); await ap.click('.login-btn');
    await ap.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await ap.waitForTimeout(3500);
    if (await ap.$('#wnModal')) { await ap.click('#wnModal button'); await ap.waitForTimeout(400); } ar.consoleErrors.length = 0;
    const tabs = [[0, 'INICIO', 'tabResumen', 'a-01-inicio', ['SEM 1/4']], [1, 'ENTRENO', 'tabEntr', 'a-02-entreno', ['GUARDAR SERIE 1']], [2, 'NUTRICIÓN', 'tabNutr', 'a-03-nutricion', ['DESAYUNO']], [3, 'CHECK-IN', 'tabCheckin', 'a-04-checkin', ['CHECK-IN SEM 1']], [4, 'PERFIL', 'tabPerfil', 'a-05-perfil', []]];
    for (const [i, label, cid, nm, txt] of tabs) { await ap.click('#nb' + i); await ap.waitForTimeout(1300); await take(ar, ap, { name: 'client-m-' + nm, view: label.toLowerCase(), tab: label, viewport: mvp, route: '/vdsen-cliente.html', allText: txt, visible: ['#' + cid], absentText: [bName, ' — GAP'] }); }
    await ap.click('#nb1'); await ap.waitForTimeout(800);
    for (let i = 0; i < 6; i++) {
      await ap.fill('input[id^="carga_"] >> nth=0', i < 3 ? '80' : '40'); await ap.fill('input[id^="reps_"] >> nth=0', '10');
      await ap.click('button[id^="rir_btn_"][id$="_2"] >> nth=0'); await ap.locator('input[id^="ics_"] >> nth=0').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, '9');
      if (i === 1) await take(ar, ap, { name: 'client-m-a-06-serie-capturada', view: 'entreno/serie capturada', tab: 'ENTRENO', viewport: mvp, route: '/vdsen-cliente.html', allText: ['GUARDAR SERIE 2'], visible: ['.set-save-primary'] });
      await ap.click('.set-save-primary >> nth=0'); await ap.waitForTimeout(1200);
      if (await ap.$('#restTimerOverlay')) { await ap.evaluate(() => window.stopRestTimer && window.stopRestTimer()); await ap.waitForTimeout(400); }
    }
    await take(ar, ap, { name: 'client-m-a-07-sesion-completa', view: 'entreno/sesión completa', tab: 'ENTRENO', viewport: mvp, route: '/vdsen-cliente.html', allText: ['SESIÓN COMPLETA'] });
    await ap.click('text=FINALIZAR SESIÓN'); await ap.waitForSelector('#eimd1', { timeout: 15000 });
    await take(ar, ap, { name: 'client-m-a-08-post-sesion', view: 'post-sesión', tab: 'ENTRENO', viewport: mvp, route: '/vdsen-cliente.html', allText: ['GUARDAR Y CALCULAR PROGRESIÓN'], visible: ['#psRpe'] });
    await ap.click('#eimd1'); await ap.click('#artNoBtn'); await ap.click('text=GUARDAR Y CALCULAR PROGRESIÓN'); await ap.waitForTimeout(4500);
    await ap.waitForSelector('#sessRecap', { timeout: 15000 }); await ap.waitForTimeout(800);
    await take(ar, ap, { name: 'client-m-a-09-resumen-captura', view: 'resumen de sesión (modo captura)', tab: 'ENTRENO', viewport: mvp, route: '/vdsen-cliente.html', userOnScreen: false, allText: ['SEM 1', '6 series'], visible: ['#sessRecap'] });
    await ap.click('#sessRecap'); await ap.waitForTimeout(700);
    await take(ar, ap, { name: 'client-m-a-10-resumen-acciones', view: 'resumen de sesión (acciones)', tab: 'ENTRENO', viewport: mvp, route: '/vdsen-cliente.html', userOnScreen: false, allText: ['INICIO', 'CAPTURA'], visible: ['#sessRecap .rc-home'] });
    await ap.click('#sessRecap .rc-home'); await ap.waitForTimeout(1200);
    const overlays = await ap.evaluate(() => [...document.querySelectorAll('[id*="verlay"],[id*="odal"],[role=dialog]')].filter((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed').map((e) => e.id + ':' + (e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60)));
    evidence.overlaysAfterPostSession = overlays; await ap.screenshot({ path: path.join(OUT, 'debug-after-post-session.png') });
    await ap.click('#nb3'); await ap.waitForTimeout(1500);
    await take(ar, ap, { name: 'client-m-a-11-checkin-semana2-comparativa', view: 'check-in con comparativa', tab: 'CHECK-IN', viewport: mvp, route: '/vdsen-cliente.html', allText: ['CHECK-IN SEM 2'], visible: ['#tabCheckin'] });
    // device cache audit: nothing private may sit in the service worker caches after an authenticated session
    const cacheAudit = await ap.evaluate(async () => { const out = []; for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) out.push(r.url); } return out; });
    evidence.cacheAudit = { entries: cacheAudit.length, privateLooking: cacheAudit.filter((u) => /\/api\/|firebasestorage|identitytoolkit|securetoken|firestore\.googleapis|token=/.test(u)).length };
    await aCtx.close();

    const dCtx = await mkCtx({ width: 1366, height: 860 }); const dp = await dCtx.newPage();
    const dr = new ShotRecorder({ dir: path.join(OUT, 'client-desktop'), app: 'client-desktop', expectedUser: { displayName: aName, email: A.email } }); dr.attach(dp); recs.push(dr);
    await dp.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
    await dp.fill('#liEmail', A.email); await dp.fill('#liPass', A.pw); await dp.click('.login-btn');
    await dp.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await dp.waitForTimeout(3500);
    if (await dp.$('#wnModal')) { await dp.click('#wnModal button'); await dp.waitForTimeout(400); } dr.consoleErrors.length = 0;
    const dvp = { w: 1366, h: 860 };
    for (const [i, label, cid, nm, txt] of [[0, 'INICIO', 'tabResumen', 'd-01-inicio', ['SEM 2/4']], [1, 'ENTRENO', 'tabEntr', 'd-02-entreno', []], [2, 'NUTRICIÓN', 'tabNutr', 'd-03-nutricion', ['DESAYUNO']], [4, 'PERFIL', 'tabPerfil', 'd-04-perfil', []]]) {
      await dp.click('#nb' + i); await dp.waitForTimeout(1300);
      await take(dr, dp, { name: 'client-d-' + nm, view: label.toLowerCase() + ' escritorio', tab: label, viewport: dvp, route: '/vdsen-cliente.html', allText: txt, visible: ['#' + cid], absentText: [bName] });
    }
    // user isolation on the SAME browser profile: sign out A, sign in B (no plan). A's data must not be visible to B.
    await dp.evaluate(() => doLogout()); await dp.waitForSelector('#liEmail', { state: 'visible', timeout: 20000 });
    await dp.fill('#liEmail', B.email); await dp.fill('#liPass', B.pw); await dp.click('.login-btn'); await dp.waitForTimeout(6000);
    if (await dp.$('#wnModal')) { await dp.click('#wnModal button'); await dp.waitForTimeout(400); }
    const br = new ShotRecorder({ dir: path.join(OUT, 'client-isolation'), app: 'client-isolation-B', expectedUser: { displayName: bName, email: B.email } }); br.attach(dp); recs.push(br);
    await take(br, dp, { name: 'client-d-iso-01-usuario-B-sin-plan', view: 'aislamiento: usuario B tras cerrar sesión de A', viewport: dvp, route: '/vdsen-cliente.html', userOnScreen: false, absentText: [aName, 'Press de pecho', 'DESAYUNO', 'Avena'] });
    await dCtx.close();
    await browser.close(); browser = null;

    evidence.recorders = recs.map((r) => r.summary());
    const pass = evidence.views.length;
    evidence.minRequired = MIN; evidence.passCount = pass;
    evidence.verdict = (pass >= MIN && evidence.failures.length === 0 && evidence.cacheAudit.privateLooking === 0) ? 'GALLERY ACCREDITED (authenticated, hosted staging)' : 'GALLERY NOT ACCREDITED';
    console.log(evidence.verdict + ' views=' + pass + ' failures=' + evidence.failures.length + ' cache=' + JSON.stringify(evidence.cacheAudit));
    if (evidence.verdict !== 'GALLERY ACCREDITED (authenticated, hosted staging)') process.exitCode = 1;
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* ignore */ }
    if (!KEEP) {
      const removed = [];
      try {
        for (const u of [A, B]) if (u) {
          for (const st of await admin.list('logs/' + u.uid + '/starts')) if (await admin.delete(st.name)) removed.push('start');
          for (const pth of ['logs/' + u.uid + '/mesos/' + planId, 'logs/' + u.uid, 'clients/' + u.uid]) if (await admin.delete(pth)) removed.push(pth.split('/')[0]);
        }
        if (planId && await admin.delete('plans/' + planId)) removed.push('plans');
        if (coach) { await admin.delete('coaches/' + coach.uid); removed.push('coaches'); }
        for (const u of [A, B, coach]) if (u) await deleteUser(u.user).catch(() => null);
      } catch (e) { evidence.cleanupError = String(e.message).slice(0, 120); }
      evidence.cleanup = { removedDocs: removed.length };
    }
    evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'hosted-gallery-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    process.exit(process.exitCode || 0);
  }
})();
