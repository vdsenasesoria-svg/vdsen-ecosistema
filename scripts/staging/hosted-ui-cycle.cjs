#!/usr/bin/env node
'use strict';
// T1249-T1252 (browser phases) + T1260-T1262: the HOSTED staging app driven through its REAL UI in a real Chromium.
//   Coach (desktop): login -> client in the list -> "Importar plan JSON" through the page -> GUARDAR Y ACTIVAR PLAN.
//   Client (mobile): login -> training -> real series entry (carga/reps/RIR/ICS) -> finish session -> post-session form -> browser CLOSED.
//   Server: the evidence is read back with the owner's short-lived staging identity (what a browserless recovery would have to work with).
// Every screenshot goes through auth-shot.cjs: it throws if the page shows a login screen, another user, another route, console errors, etc.
// Usage: node scripts/staging/hosted-ui-cycle.cjs --base <staging alias> --out <dir> [--keep]
// Env:   VDSEN_STAGING_SHARE (Vercel share token), NODE_PATH with playwright-core + firebase client SDK 10.12.0, PLAYWRIGHT_CHROME (executable path)
// Refuses anything that is not the staging project. Synthetic users/docs are removed at the end unless --keep.
const fs = require('node:fs');
const path = require('node:path');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser, signInWithEmailAndPassword } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { chromium } = require('playwright-core');
const { preflight } = require('./preflight.cjs');
const { createAdmin } = require('./admin-rest.cjs');
const { ShotRecorder } = require('./auth-shot.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, KEEP = process.argv.includes('--keep');
const SHARE = process.env.VDSEN_STAGING_SHARE || '';
const CHROME = process.env.PLAYWRIGHT_CHROME || (process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe');
if (!BASE || !OUT) { console.error('usage: --base <url> --out <dir>'); process.exit(2); }
if (!/vdsen-ecosistema-staging/.test(BASE)) { console.error('REFUSING: base is not the staging deployment'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36);
const results = []; const evidence = { tag, startedAt: new Date().toISOString(), base: BASE, levels: [] };
const step = (n, name, ok, detail) => { results.push({ n, name, ok: !!ok, detail: String(detail || '').slice(0, 300) }); console.log((ok ? 'PASS ' : 'FAIL ') + n + ' ' + name + (detail ? ' - ' + String(detail).slice(0, 200) : '')); if (!ok) throw new Error('STEP_FAILED ' + n + ' ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function mkUser(label) {
  const app = initializeApp(catalog.staging.firebase, label + tag);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1249.invalid', pw = 'Zz9!' + tag + 'abcDEF';
  const cred = await createUserWithEmailAndPassword(auth, email, pw);
  return { app, auth, user: cred.user, uid: cred.user.uid, email, pw, db: fsdk.getFirestore(app) };
}
const stripSw = async (ctx) => ctx.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' }); // staging only, no production reference
  step(0, 'preflight (staging only)', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  const admin = createAdmin();
  let coach = null, athlete = null, planId = null, browser = null;
  try {
    coach = await mkUser('coach'); athlete = await mkUser('ath');
    const coachName = 'Coach UI ' + tag, athName = 'Atleta UI ' + tag;
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: coachName, email: coach.email, createdAt: new Date().toISOString() });
    await fsdk.setDoc(fsdk.doc(coach.db, 'clients', athlete.uid), { coachId: coach.uid, displayName: athName, nombre: athName, email: athlete.email, role: 'client', status: 'active', createdAt: new Date().toISOString() });
    await admin.set('clients/' + athlete.uid, { coachId: coach.uid, displayName: athName, nombre: athName, email: athlete.email, role: 'client', status: 'active', phone: '+525500000000', phoneConfirmedAt: Date.now(), createdAt: new Date().toISOString() });
    step(1, 'synthetic Coach and Client provisioned in staging', true, 'uids are not recorded');

    const plan = FX.scenarios.A.plan;
    const planJson = JSON.stringify({ schema: 'vdsen-plan-v2', entrenamiento: { weeks: plan.weeks || 4, daysPerWeek: plan.days.length, days: plan.days } });

    browser = await chromium.launch({ executablePath: CHROME });
    const q = SHARE ? '?_vercel_share=' + SHARE : '';
    // ---------- COACH (desktop)
    const cctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await stripSw(cctx);
    const cp = await cctx.newPage();
    const cshots = new ShotRecorder({ dir: path.join(OUT, 'shots-coach-' + tag), app: 'coach', expectedUser: { displayName: coachName, email: coach.email } }); cshots.attach(cp);
    await cp.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' });
    await cp.fill('#loginEmail', coach.email); await cp.fill('#loginPass', coach.pw); await cp.click('#loginBtn');
    await cp.waitForSelector('text=Importar JSON', { timeout: 30000 });
    cshots.consoleErrors.length = 0; // the sign-in transition itself is not a capture; errors are cleared once and any later one fails the capture
    const v1 = await cshots.shot(cp, { name: 'coach-01-home-no-plan', view: 'inicio', route: '/vdsen-coach.html', userText: athName, allText: ['COACH 3.0', 'Importar JSON'], selectors: ['#loginBtn'].slice(0, 0) });
    step(2, 'Coach logged in through the real login; home shows the synthetic client without plan (authenticated capture ' + v1.verdict + ')', v1.verdict === 'PASS', v1.sha256.slice(0, 12));
    await cp.click('text=Importar JSON'); await cp.waitForSelector('#_importPlanTa', { timeout: 15000 });
    await cp.fill('#_importPlanTa', planJson); await cp.waitForTimeout(600);
    const v2 = await cshots.shot(cp, { name: 'coach-02-import-modal', view: 'expediente/plan-activo/importar', route: '/vdsen-coach.html', userText: athName, allText: ['Importar plan JSON', 'GUARDAR Y ACTIVAR PLAN'], selectors: ['#_importPlanTa'] });
    step(3, 'plan pasted through the real import modal (' + v2.verdict + ')', v2.verdict === 'PASS', v2.sha256.slice(0, 12));
    await cp.click('text=GUARDAR Y ACTIVAR PLAN'); await cp.waitForTimeout(9000);
    const c = await admin.get('clients/' + athlete.uid); planId = c.data.activePlanId;
    step(4, 'import through the Coach UI created and activated the plan (activePlanId set)', !!planId, planId ? 'plan active' : 'no plan');
    const p = await admin.get('plans/' + planId);
    const root0 = await admin.get('logs/' + athlete.uid), meso0 = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    step(5, 'identity preserved: plan active, root and meso logs initialized for the same plan', p.data.status === 'active' && root0.data.planId === planId && meso0.exists, 'revision ' + String(p.data.updatedAt || p.data.createdAt).slice(0, 24));
    evidence.plan = { id: '(redacted)', status: p.data.status, weeks: p.data.weeks, days: (p.data.days || []).length };
    await cp.reload({ waitUntil: 'load' }); await cp.waitForSelector('text=COACH 3.0', { timeout: 30000 }); await cp.waitForTimeout(3000);
    await cp.click('nav >> text=Clientes').catch(() => cp.click('text=Clientes >> nth=0')); await cp.waitForSelector('text=' + athName, { timeout: 20000 }); await cp.waitForTimeout(800);
    cshots.consoleErrors.length = 0;
    const v3 = await cshots.shot(cp, { name: 'coach-03-clients-list-after-import', view: 'clientes (tras importar)', route: '/vdsen-coach.html', userText: athName, allText: ['COACH 3.0', 'Expediente'] });
    step(6, 'Coach reopened: still authenticated, plan active (' + v3.verdict + ')', v3.verdict === 'PASS', v3.sha256.slice(0, 12));
    evidence.coachShots = cshots.summary();
    await cctx.close();

    // ---------- CLIENT (mobile)
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); await stripSw(mctx);
    const mp = await mctx.newPage();
    const mshots = new ShotRecorder({ dir: path.join(OUT, 'shots-client-' + tag), app: 'client', expectedUser: { displayName: athName, email: athlete.email } }); mshots.attach(mp);
    await mp.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
    await mp.fill('#liEmail', athlete.email); await mp.fill('#liPass', athlete.pw); await mp.click('.login-btn');
    await mp.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await mp.waitForTimeout(3500);
    if (await mp.$('#wnModal')) { await mp.click('#wnModal button'); await mp.waitForTimeout(400); }
    mshots.consoleErrors.length = 0;
    const m1 = await mshots.shot(mp, { name: 'client-01-training-landing', view: 'entreno (pantalla de aterrizaje tras login)', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['SESIÓN DE HOY', 'GUARDAR SERIE 1'], selectors: ['input[id^="carga_"]', 'button[id^="rir_btn_"]', '#nb1'] });
    step(7, 'client logged in through the real login; landing is the week-1 training screen with the real series form (' + m1.verdict + ')', m1.verdict === 'PASS', m1.sha256.slice(0, 12));
    await mp.click('#nb0'); await mp.waitForTimeout(1500);
    const m2 = await mshots.shot(mp, { name: 'client-02-home', view: 'inicio', tab: 'INICIO', route: '/vdsen-cliente.html', allText: ['SEM 1/4'], selectors: ['.today-action'] });
    step(8, 'client home tab (' + m2.verdict + ')', m2.verdict === 'PASS', m2.sha256.slice(0, 12));
    await mp.click('.today-action'); await mp.waitForTimeout(1500);
    let saved = 0;
    for (let i = 0; i < 8; i++) {
      const c0 = await mp.$('input[id^="carga_"]'); if (!c0 || !(await c0.isVisible())) break;
      await mp.fill('input[id^="carga_"] >> nth=0', i < 3 ? '80' : '40'); await mp.fill('input[id^="reps_"] >> nth=0', '10');
      await mp.click('button[id^="rir_btn_"][id$="_2"] >> nth=0'); await mp.locator('input[id^="ics_"] >> nth=0').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, '9');
      if (i === 1) await mshots.shot(mp, { name: 'client-03-series-entered', view: 'entreno/serie 2 capturada', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['GUARDAR SERIE 2'], selectors: ['.set-save-primary'] });
      await mp.click('.set-save-primary >> nth=0'); await mp.waitForTimeout(1200);
      if (await mp.$('#restTimerOverlay')) { await mp.evaluate(() => window.stopRestTimer && window.stopRestTimer()); await mp.waitForTimeout(400); }
      saved++;
    }
    step(9, 'six sets registered through the real series form', saved === 6, 'saved=' + saved);
    const m4 = await mshots.shot(mp, { name: 'client-04-session-complete', view: 'entreno/sesión completa', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['SESIÓN COMPLETA'], selectors: ['.sess-hdr-btn'] });
    step(10, 'session shows 6/6 series (' + m4.verdict + ')', m4.verdict === 'PASS', m4.sha256.slice(0, 12));
    // the sets are on the server BEFORE the closure (series persisted at save time)
    const midRoot = await admin.get('logs/' + athlete.uid), midMeso = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    const setKeys = (d) => Object.keys(d.data.entries || {}).filter((k) => /^log_1_0_\d+_s\d+$/.test(k));
    step(11, 'six sets persisted in root AND meso before the closure', setKeys(midRoot).length === 6 && setKeys(midMeso).length === 6, 'root=' + setKeys(midRoot).length + ' meso=' + setKeys(midMeso).length);
    await mp.click('text=FINALIZAR SESIÓN'); await mp.waitForSelector('#eimd1', { timeout: 15000 });
    const m5 = await mshots.shot(mp, { name: 'client-05-post-session', view: 'post-sesión', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['GUARDAR Y CALCULAR PROGRESIÓN'], selectors: ['#eimd1', '#psRpe'] });
    step(12, 'post-session form (' + m5.verdict + ')', m5.verdict === 'PASS', m5.sha256.slice(0, 12));
    await mp.click('#eimd1'); await mp.click('#artNoBtn'); await mp.click('text=GUARDAR Y CALCULAR PROGRESIÓN'); await mp.waitForTimeout(4500);
    evidence.clientShots = mshots.summary();
    // the browser is closed completely: nothing from the page may be needed from here on
    await mctx.close(); await browser.close(); browser = null;
    step(13, 'browser closed completely', true, '');

    // ---------- evidence recovered from the SERVER only
    const root = await admin.get('logs/' + athlete.uid), meso = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    const ek = (d) => Object.keys(d.data.entries || {});
    const rec = { rootSets: setKeys(root).length, mesoSets: setKeys(meso).length, rootDone: ek(root).includes('done_1_0'), mesoDone: ek(meso).includes('done_1_0'), rootPost: ek(root).includes('postsession_1_0'), mesoPost: ek(meso).includes('postsession_1_0'), rootProgrec: ek(root).includes('progrec_1_0'), mesoProgrec: ek(meso).includes('progrec_1_0'), currentWeek: meso.data.currentWeek };
    evidence.serverEvidence = rec;
    step(14, 'server holds series, closure and post-session in root and meso', rec.rootSets === 6 && rec.mesoSets === 6 && rec.rootDone && rec.mesoDone && rec.rootPost && rec.mesoPost, JSON.stringify(rec));
    step(15, 'progrec (browser-computed recommendation) was persisted by the page before it closed', rec.rootProgrec && rec.mesoProgrec, 'progrec root=' + rec.rootProgrec + ' meso=' + rec.mesoProgrec);
    evidence.levels = ['PASS AUTHENTICATED BROWSER (hosted staging, real Coach and Client UI)'];
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* ignore */ }
    evidence.results = results; evidence.finishedAt = new Date().toISOString();
    if (!KEEP) {
      const removed = [];
      try {
        if (athlete) {
          for (const st of await admin.list('logs/' + athlete.uid + '/starts')) if (await admin.delete(st.name)) removed.push(st.name);
          for (const pth of ['logs/' + athlete.uid + '/mesos/' + planId, 'logs/' + athlete.uid, 'clients/' + athlete.uid, 'plans/' + planId]) if (planId || !/plans\/null/.test(pth)) if (await admin.delete(pth)) removed.push(pth);
        }
        if (coach) { await admin.delete('coaches/' + coach.uid); removed.push('coaches'); }
        for (const a of [athlete, coach]) if (a) await deleteUser(a.user).catch(() => null);
      } catch (e) { evidence.cleanupError = String(e.message).slice(0, 120); }
      evidence.cleanup = { removedDocs: removed.length };
    }
    fs.writeFileSync(path.join(OUT, 'hosted-ui-cycle-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    console.log('DONE ' + JSON.stringify(evidence.levels));
    process.exit(process.exitCode || 0);
  }
})();

