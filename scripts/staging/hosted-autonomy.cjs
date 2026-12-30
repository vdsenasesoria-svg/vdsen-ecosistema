#!/usr/bin/env node
'use strict';
// T1391–T1398 — HOSTED AUTONOMY on the isolated staging: after the initial event (the athlete's session is closed with confirmed evidence) the harness NEVER starts a sweep.
// Phases: ARRANGE (synthetic data, activation, permit — this part may start sweeps with the temporary staging secret) → EVENT (the athlete closes the session; the secret is removed
// from the process and the sweep function is poisoned) → OBSERVE (read-only polling of Firestore through the Admin REST API until the processing that someone else started shows up).
// Who else can start processing: the platform scheduler configured in vercel.json (Vercel cron, GET with `Authorization: Bearer $CRON_SECRET`), or the athlete's own client POST.
// This script does neither after the event, and it never prints the secret.
// --primary: the athlete A closes the session through the REAL client UI in a real Chromium (login, six sets through the series form, FINALIZAR SESIÓN, post-session); the client's own POST is the ONLY initiator (the staging cron is not in the window).
// Usage: node scripts/staging/hosted-autonomy.cjs --base <staging alias> --out <dir> [--cohort cohort-10] [--wait-min 95] [--primary]
// Env:   VDSEN_STAGING_CRON_SECRET (arrange phase only), VDSEN_STAGING_SHARE, VDSEN_STAGING_RUNTIME_SHA, VDSEN_STAGING_DEPLOYMENT_ID, NODE_PATH (firebase 10.12)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { getFirestore, doc, serverTimestamp } = fsdk;
const setDoc = (ref, data, opts) => fsdk.setDoc(ref, data, opts).catch((e) => { throw new Error('WRITE_DENIED ' + ref.path + ': ' + String(e && e.code || e && e.message || e).slice(0, 80)); });
const C = require('../../api/_numericPilotContract.js');
const permitLib = require('../../api/_individualPermit.js');
const { preflight } = require('./preflight.cjs');
const { createAdmin, timestampOf } = require('./admin-rest.cjs');
const seed = require('./authority-seed.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');
const PRIMARY = process.argv.includes('--primary'), SUPERVISION = process.argv.includes('--supervision');
const CHROME = process.env.PLAYWRIGHT_CHROME || (process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
// T1431: --dumbbell ok|noinc|top = the exercise is the dumbbell (PER HAND). ok: loads 2..40 step 2 configured, athlete logs 30 -> the permit must apply 32. noinc: NO increments configured -> nothing may be applied.
// top: the athlete logs 40 (the heaviest dumbbell) -> no heavier dumbbell exists, nothing may be applied.
const DUMB = ['ok', 'noinc', 'top'].includes(args.dumbbell) ? args.dumbbell : null, DLOAD = DUMB === 'top' ? 40 : 30, NOAPPLY = SUPERVISION || DUMB === 'noinc' || DUMB === 'top';
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, COHORT = args.cohort || 'cohort-10', WAIT_MIN = Number(args['wait-min'] || 95);
let SECRET = process.env.VDSEN_STAGING_CRON_SECRET; const SHARE = process.env.VDSEN_STAGING_SHARE || '';
const RUNTIME = { sha: process.env.VDSEN_STAGING_RUNTIME_SHA, deploymentId: process.env.VDSEN_STAGING_DEPLOYMENT_ID };
if (!/vdsen-ecosistema-staging/.test(BASE) || !OUT || !SECRET || !RUNTIME.sha) { console.error('REFUSING / usage'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
const ledger = [], evidence = { tag, startedAt: new Date().toISOString(), runtime: RUNTIME, kind: 'AUTONOMY_HOSTED' };
let n = 0, cookie = '', sweepsAfterEvent = 0, eventAt = null;
const step = (actor, name, ok, detail) => { n++; ledger.push({ n, actor, name, ok: !!ok, detail: String(detail || '').slice(0, 300), at: new Date().toISOString() }); console.log((ok ? 'PASS ' : 'FAIL ') + n + ' [' + actor + '] ' + name + (detail ? ' - ' + String(detail).slice(0, 200) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, route, { token, body, secret } = {}) {
  const url = BASE + route + (cookie || !SHARE ? '' : (route.includes('?') ? '&' : '?') + '_vercel_share=' + SHARE);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token; else if (secret) headers.authorization = 'Bearer ' + secret;
  if (cookie) headers.cookie = cookie;
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : []; const jwt = set.map((c) => c.split(';')[0]).filter((c) => c.startsWith('_vercel_jwt='));
  if (jwt.length) cookie = jwt[0];
  if ((r.status === 307 || r.status === 302) && cookie) return http(method, route, { token, body, secret });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* keep null */ }
  return { status: r.status, body: json };
}
let sweep = async () => { const r = await http('GET', '/api/autonomous-progression-trigger', { secret: SECRET }); return r; };
const apps = [];
async function actor(label) {
  const app = initializeApp({ ...catalog.staging.firebase }, label + '-' + tag); apps.push(app);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1398.invalid', password = crypto.randomBytes(12).toString('base64url') + 'aA1!';
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return { label, uid: cred.user.uid, email, password, user: cred.user, db: getFirestore(app), token: () => cred.user.getIdToken(true) };
}
const inChunks = async (items, size, fn) => { for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn)); };
const NAMES = ['A', 'B', 'C', 'D', 'E'], REST = NAMES.slice(1);
const watchdog = setInterval(() => {}, 1000); setTimeout(() => { console.error('WATCHDOG'); process.exit(3); }, (WAIT_MIN + 25) * 60 * 1000);

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  step('SCRIPT', 'preflight: staging only', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  const admin = createAdmin(), sc = FX.scenarios.A;
  let coach, ath = {}, plans = {}, touched = [], s, hashes = {};
  const states = (m) => Object.values((m && m.progressionApplications) || {}).map((r) => r.state + (r.dimension ? ':' + r.dimension : ''));
  const mesoOf = async (k) => (await admin.get('logs/' + ath[k].uid + '/mesos/' + plans[k])).data || {};
  try {
    // ───────────── ARRANGE (may start sweeps: activation only) ─────────────
    coach = await actor('coach'); await inChunks(NAMES, 10, async (k) => { ath[k] = await actor('ath' + k); });
    const EXID = DUMB ? 'sf-sd-dumbbells' : 'sf-sd-impulse-chest-press-plate-loaded', EQID = DUMB ? 'functional-dumbbells' : 'sf-sd-eq-impulse-chest-press-plate-loaded';
    const ecx = require('../../assets/equipment-context.js'), eqr = require('../../assets/progression-equipment-resolver.js');
    const DB_LOADS = Array.from({ length: 20 }, (_, i) => 2 * (i + 1)).join(' ');
    const meta = DUMB === 'noinc' ? null : ecx.stampProvenance(eqr.normalizeLoadIncrementInput(DUMB ? { kind: 'AVAILABLE_LOADS', unit: 'KG', loads: DB_LOADS } : { kind: 'STEP', step: 2.5, min: 0, unit: 'KG' }), { scope: 'SHARED', now: new Date().toISOString() });
    const coachDoc = { role: 'coach', displayName: 'Coach T1398', email: coach.email, createdAt: new Date().toISOString(), equipmentIncrements: { shared: meta ? { [EQID]: meta } : {}, gyms: {} } };
    await admin.set('coaches/' + coach.uid, coachDoc);
    const mk = async (a, label) => {
      const id = 'syn-plan-' + label + '-' + tag, plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: a.uid, coachId: coach.uid, status: 'active', schema: 'vdsen-plan-v2', generatedBy: 't1398' });
      plan.days[0].exercises[0].exerciseId = EXID;
      await setDoc(doc(coach.db, 'clients', a.uid), { coachId: coach.uid, displayName: 'Atleta ' + label, nombre: 'Atleta ' + label, email: a.email, role: 'client', status: 'active', activePlanId: id, createdAt: new Date().toISOString() });
      await setDoc(doc(coach.db, 'plans', id), plan);
      if (PRIMARY) await admin.set('clients/' + a.uid, { coachId: coach.uid, displayName: 'Atleta ' + label, nombre: 'Atleta ' + label, email: a.email, role: 'client', status: 'active', activePlanId: id, phone: '+525500000000', phoneConfirmedAt: Date.now(), createdAt: new Date().toISOString() });
      const blank = { planId: id, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
      await setDoc(doc(a.db, 'logs', a.uid), blank); await setDoc(doc(a.db, 'logs', a.uid, 'mesos', id), blank);
      return id;
    };
    await inChunks(NAMES, 10, async (k) => { plans[k] = await mk(ath[k], k); });
    const pidsAll = [...new Set(sc.plan.days.flatMap((d) => d.exercises).filter((e) => e.exerciseType !== 'cardio').map((e) => e.prescriptionExerciseId))].sort();
    const onePid = sc.entriesThroughW2.log_1_0_0_s0.prescriptionExerciseId;
    await inChunks(NAMES, 10, async (k) => { hashes[k] = C.computeTrainingPrescriptionHash((await admin.get('plans/' + plans[k])).data); });
    s = await seed.seedClosedCohort({ admin, coachId: coach.uid, clientId: ath.A.uid, planId: plans.A, cohortId: COHORT, runtime: RUNTIME, pids: pidsAll, tag, windowMinutes: WAIT_MIN + 90,
      windowMembers: REST.map((k) => ({ clientId: ath[k].uid, planId: plans[k] })) });
    touched = s.touched;
    { const cur = (await admin.get('coaches/' + coach.uid)).data || {}; await admin.set('coaches/' + coach.uid, Object.assign({}, cur, { equipmentIncrements: coachDoc.equipmentIncrements, displayName: coachDoc.displayName, email: coach.email })); }
    const actFor = async (k) => { const l = await admin.get('plans/' + plans[k]); return { clientId: ath[k].uid, planId: plans[k], planRevision: C.snapshotVersion({ exists: true, updateTime: timestampOf(l.updateTime) }), planContentHash: hashes[k], pidsHash: C.computePidsHash(pidsAll) }; };
    const rec = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: await actFor('A') } });
    step('SYSTEM', 'activation intent recorded for A only', rec.status === 200 && rec.body.status === 'RECORDED', rec.status + ' ' + JSON.stringify(rec.body).slice(0, 100));
    await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
    const act = await sweep(); evidence.activation = act.body;
    step('SYSTEM', 'activation sweep (ARRANGE phase, staging secret)', act.status === 200 && act.body && act.body.intents && act.body.intents.activated === 1, JSON.stringify(act.body).slice(0, 160));
    const now = Date.now();
    const request = { clientId: ath.A.uid, pids: [onePid], adjustmentTypes: ['LOAD'], limits: DUMB ? { maxLoadPct: 10, maxLoadAbs: 4 } : { maxLoadPct: 5 }, ...(DUMB ? { requiredLoadContract: 'PER_HAND' } : {}), requireRepresentable: true, maxApplications: 1, targetExposure: { week: 2, dayIndex: 0 },
      startsAt: new Date(now - 60000).toISOString().replace(/\.\d+Z$/, '.000Z'), expiresAt: new Date(now + 3 * 3600000).toISOString().replace(/\.\d+Z$/, '.000Z') };
    const pr = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await coach.token(), body: { op: 'issue', cohortId: COHORT, request } });
    step('SYSTEM', 'owner issues the individual permit for A (one exercise, one exposure, one application)', pr.status === 200 && pr.body.status === 'ISSUED', pr.status + ' ' + JSON.stringify(pr.body).slice(0, 100));
    if (ledger.some((x) => !x.ok)) throw new Error('ARRANGE_FAILED');   // never start the observation with a failed preparation
    // ───────────── EVENT: the secret leaves the process; the sweep is poisoned ─────────────
    SECRET = null; delete process.env.VDSEN_STAGING_CRON_SECRET;
    sweep = async () => { sweepsAfterEvent++; throw new Error('AUTONOMY_HARNESS_SWEEP_FORBIDDEN'); };
    step('SCRIPT', 'secret removed from the process; any later sweep call would throw', SECRET === null && !process.env.VDSEN_STAGING_CRON_SECRET, '');
    const diag = {};
    if (SUPERVISION) {
      // T1431: authenticated Coach captures (desktop + mobile) of the supervision box with the permit ACTIVE, the Coach revokes it through the UI (confirmation dialog), the server audit is read back,
      // then the athlete closes the session through the real client: a revoked permit must apply NOTHING.
      const { chromium } = require('playwright-core'); const { ShotRecorder } = require('./auth-shot.cjs'); let b2 = null;
      const q = SHARE ? '?_vercel_share=' + SHARE : '', permitPath = 'releaseControl/numericPilot/individualPermits/' + permitLib.permitId(ath.A.uid); evidence.supervision = { shots: [] };
      try {
        b2 = await chromium.launch({ executablePath: CHROME });
        const open = async (label, vp, mobile) => {
          const c = await b2.newContext({ viewport: vp, deviceScaleFactor: mobile ? 2 : 1, isMobile: !!mobile, hasTouch: !!mobile }); await c.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });
          const pg = await c.newPage(); const rec = new ShotRecorder({ dir: path.join(OUT, 'supervision-' + tag + '-' + label), app: 'coach-' + label, expectedUser: { displayName: 'Coach T1398', email: coach.email } }); rec.attach(pg); const amb409 = { n: 0, other: 0 }; pg.on('response', async (r) => { if (r.status() === 409) { let b = null; try { b = await r.json(); } catch (e) { /* none */ } const amb = !!b && b.error === 'DISCOVERY_AMBIGUOUS' && /check=plan-activation-status/.test(r.url()); if (amb) amb409.n++; else amb409.other++; console.log('HTTP409 ' + r.request().method() + ' ' + r.url().replace(/^https?:\/\/[^/]+/, '').replace(/clientId=[^&]+/, 'clientId=…').replace(/operationId=[^&]+/, 'operationId=…') + ' ' + JSON.stringify(b).slice(0, 260)); } });
          await pg.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' }); await pg.fill('#loginEmail', coach.email); await pg.fill('#loginPass', coach.password); await pg.click('#loginBtn');
          await pg.waitForSelector('text=COACH 3.0', { timeout: 30000 }); await pg.waitForTimeout(3500); rec.consoleErrors.length = 0; return { c, pg, rec, vp, amb409 };
        };
        const toBox = async (o) => { await o.pg.evaluate((id) => window.showClientDetail(id, { tab: 'monitor' }), ath.A.uid); await o.pg.waitForSelector('#coachSupervisionBox section', { timeout: 30000 }); await o.pg.locator('#coachSupervisionBox').scrollIntoViewIfNeeded(); await o.pg.waitForTimeout(800); };
        const snap = async (o, name, view, texts, sel) => { if (o.amb409.other === 0 && o.amb409.n > 0) { const before = o.rec.consoleErrors.length; for (let i = o.rec.consoleErrors.length - 1; i >= 0; i--) if (/status of 409/.test(o.rec.consoleErrors[i])) o.rec.consoleErrors.splice(i, 1); evidence.supervision.knownNoise = { route: 'check=plan-activation-status', answer: 'DISCOVERY_AMBIGUOUS (409)', cause: 'the synthetic seed creates the activation operation AND the intent for the same client; a real client has one', removedConsoleErrors: before - o.rec.consoleErrors.length }; } const v = await o.rec.shot(o.pg, { name, view, tab: 'ENTRENAMIENTOS', viewport: { w: o.vp.width, h: o.vp.height }, route: '/vdsen-coach.html', userOnScreen: false, allText: texts, selectors: sel, visible: ['#coachSupervisionBox'] }).catch((err) => { console.log('SHOT_FAILED_REQUESTS ' + JSON.stringify(o.rec.failedRequests.slice(-6))); throw err; }); evidence.supervision.shots.push({ name: v.name, viewport: v.viewport, verdict: v.verdict, sha256: v.sha256 }); return v; };
        const D = await open('desktop', { width: 1366, height: 860 }, false), M = await open('mobile', { width: 390, height: 844 }, true);
        await toBox(D); const v1 = await snap(D, 'supervision-active-desktop', 'expediente/entrenamientos/supervisión (permiso ACTIVO)', ['Permiso individual: ACTIVO', 'Motor: '], ['[data-permit-revoke]']);
        step('UI', 'Coach desktop (real login): supervision box shows the engine state (staging window released) and the individual permit ACTIVE with the revoke control (' + v1.verdict + ')', v1.verdict === 'PASS', v1.sha256.slice(0, 12));
        await toBox(M); const v2 = await snap(M, 'supervision-active-mobile', 'expediente/entrenamientos/supervisión móvil (permiso ACTIVO)', ['Permiso individual: ACTIVO', 'Motor: '], ['[data-permit-revoke]']);
        step('UI', 'Coach mobile (real login): the same box is readable on a 390 px screen (' + v2.verdict + ')', v2.verdict === 'PASS', v2.sha256.slice(0, 12));
        let dialogText = null; D.pg.once('dialog', async (d) => { dialogText = d.message(); await d.accept(); });
        await D.pg.click('[data-permit-revoke]'); await D.pg.waitForFunction(() => /Permiso individual: REVOCADO/.test(document.body.innerText), null, { timeout: 30000 }); await D.pg.waitForTimeout(800);
        step('UI', 'Coach revokes through the UI: a confirmation dialog is shown first', !!dialogText && /Revocar/i.test(dialogText), String(dialogText || '').slice(0, 60));
        const v3 = await snap(D, 'supervision-revoked-desktop', 'supervisión (permiso REVOCADO)', ['Permiso individual: REVOCADO'], []);
        await toBox(M); const v4 = await snap(M, 'supervision-revoked-mobile', 'supervisión móvil (permiso REVOCADO)', ['Permiso individual: REVOCADO'], []);
        step('UI', 'revoked state visible on desktop and mobile (' + v3.verdict + '/' + v4.verdict + ')', v3.verdict === 'PASS' && v4.verdict === 'PASS', v3.sha256.slice(0, 8) + '/' + v4.sha256.slice(0, 8));
        const pd0 = (await admin.get(permitPath)).data || {};
        evidence.supervision.audit = { status: pd0.status || null, state: pd0.state || null, revokedAt: !!pd0.revokedAt, revokedByPresent: !!pd0.revokedBy, appliedCount: pd0.appliedCount || 0, keys: Object.keys(pd0).sort() };
        step('SYSTEM', 'server audit: the permit carries a revocation time and the verified actor; nothing was applied', !!pd0.revokedAt && !!pd0.revokedBy && !(pd0.appliedCount > 0), JSON.stringify({ revokedAt: !!pd0.revokedAt, actor: !!pd0.revokedBy, applied: pd0.appliedCount || 0 }));
      } finally { if (b2) await b2.close().catch(() => null); }
    }
    if (PRIMARY) {
      const { chromium } = require('playwright-core'); let browser = null, mp = null; const uiLog = [];
      try {
        browser = await chromium.launch({ executablePath: CHROME });
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); await ctx.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });
        mp = await ctx.newPage(); mp.on('console', (m) => { if (/error|warning/.test(m.type())) uiLog.push(m.type() + ': ' + m.text().slice(0, 200)); }); mp.on('response', (r) => { if (r.status() >= 400) uiLog.push('HTTP ' + r.status() + ' ' + r.request().method() + ' ' + r.url().replace(/[?].*/, '').slice(-90)); }); mp.on('requestfailed', (r) => uiLog.push('REQFAILED ' + r.url().replace(/[?].*/, '').slice(-80) + ' ' + (r.failure() && r.failure().errorText))); const q = SHARE ? '?_vercel_share=' + SHARE : '';
        const posts = []; mp.on('response', (r) => { if (/autonomous-progression-trigger/.test(r.url()) && r.request().method() === 'POST') posts.push({ at: new Date().toISOString(), status: r.status() }); });
        await mp.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
        await mp.fill('#liEmail', ath.A.email); await mp.fill('#liPass', ath.A.password); await mp.click('.login-btn');
        await mp.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await mp.waitForTimeout(3500);
        if (await mp.$('#wnModal')) { await mp.click('#wnModal button'); await mp.waitForTimeout(400); }
        await mp.click('#nb0', { timeout: 8000 }).catch(async (err) => { const top = await mp.evaluate(() => { const b = document.getElementById('nb0').getBoundingClientRect(); const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return el ? (el.id || el.className || el.tagName) + ' :: ' + String(el.textContent || '').trim().slice(0, 120) : null; }); await mp.screenshot({ path: path.join(OUT, 'primary-debug-' + tag + '.png') }).catch(() => null); throw new Error('NB0_COVERED_BY ' + top); }); await mp.waitForTimeout(1500); await mp.click('.today-action'); await mp.waitForTimeout(1500);
        const fxe = sc.entriesThroughW2, keys = Object.keys(fxe).filter((x) => /^log_1_0_\d+_s\d+$/.test(x)).sort();
        let saved = 0; const saveMs = [];
        for (const key of keys) {
          const v = fxe[key]; const c0 = await mp.$('input[id^="carga_"]'); if (!c0 || !(await c0.isVisible())) break;
          await mp.fill('input[id^="carga_"] >> visible=true >> nth=0', String(DUMB ? DLOAD : v.carga)); await mp.fill('input[id^="reps_"] >> visible=true >> nth=0', String(v.reps));
          await mp.click('button[id^="rir_btn_"][id$="_' + v.rir_real + '"] >> visible=true >> nth=0', { timeout: 8000 }).catch(async (err) => { const top = await mp.evaluate(() => { const b = document.querySelector('button[id^="rir_btn_"]'); if (!b) return 'no-button'; const r = b.getBoundingClientRect(); const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return (el ? (el.id || el.className || el.tagName) + ' :: ' + String(el.textContent || '').trim().slice(0, 100) : 'none') + ' | vis=' + (r.width > 0) + ' y=' + Math.round(r.y); }); await mp.screenshot({ path: path.join(OUT, 'primary-debug-' + tag + '.png') }).catch(() => null); throw new Error('RIR_BTN ' + key + ' ' + top); }); await mp.locator('input[id^="ics_"] >> visible=true >> nth=0').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(v.ics));
          const tSave = Date.now(); await mp.locator('.set-save-primary:not([disabled]) >> visible=true').first().evaluate((el) => el.click()); await mp.waitForFunction((k) => new RegExp('(^|\\n)' + k + '/' + 6 + '\\s*\\n?\\s*SERIES').test(document.body.innerText) || /SESIÓN COMPLETA/.test(document.body.innerText), saved + 1, { timeout: 25000 }); saveMs.push(Date.now() - tSave); await mp.waitForTimeout(800);
          if (await mp.$('#restTimerOverlay')) { await mp.evaluate(() => window.stopRestTimer && window.stopRestTimer()); await mp.waitForTimeout(400); }
          { const cont = mp.locator('button:has-text("CONTINUAR")').first(); if (await cont.isVisible().catch(() => false)) { await cont.click({ timeout: 5000 }).catch(() => null); await mp.waitForTimeout(600); } }
          saved++;
        }
        evidence.setSaveMs = saveMs; step('UI', 'athlete A registers the six sets through the real series form', saved === keys.length, 'saved=' + saved + '/' + keys.length);
        await mp.click('text=FINALIZAR SESIÓN'); await mp.waitForSelector('#eimd1', { timeout: 15000 });
        await mp.click('#eimd1'); await mp.click('#artNoBtn'); await mp.click('text=GUARDAR Y CALCULAR PROGRESIÓN');
        eventAt = Date.now(); evidence.eventAt = new Date(eventAt).toISOString();
        await mp.waitForTimeout(20000);
        diag.clientDiagnostics = await mp.evaluate(() => (typeof _trustedProgressionDiagnostics !== 'undefined' ? _trustedProgressionDiagnostics.map((x) => ({ sent: x.sent, http: x.httpStatus, category: x.category, engine: x.engineStatus })) : null)).catch(() => null);
        diag.posts = posts; evidence.clientDiagnostics = diag;
        step('UI', 'the client sent its own trigger POST after closing (observed on the wire, response codes only)', posts.length >= 1, JSON.stringify(posts.map((p) => p.status)));
      } catch (err) { await mp.screenshot({ path: path.join(OUT, 'primary-debug-' + tag + '.png') }).catch(() => null); console.log('UI_TEXT ' + JSON.stringify(await mp.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => null))); console.log('UI_LOG ' + JSON.stringify(uiLog.slice(-12))); throw err; } finally { if (browser) await browser.close().catch(() => null); }
    }
    await inChunks(PRIMARY ? REST : NAMES, 10, async (k) => {
      const e = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(sc.entriesThroughW2))).filter(([key]) => /^(log|done|ci_sem)_1(_|$)/.test(key)));
      e.done_1_0 = { ts: 0 }; e.postsession_1_0 = Object.assign({}, sc.entriesThroughW2.postsession_2_0, { ts: 0 });
      const base = Date.now() - 20000; let off = 0;
      Object.keys(e).filter((key) => /^log_/.test(key)).sort().forEach((key) => { e[key].ts = base + (off += 50); }); e.postsession_1_0.ts = base + (off += 50); e.done_1_0.ts = base + (off += 50);
      await setDoc(doc(ath[k].db, 'logs', ath[k].uid), { planId: plans[k], currentWeek: 1, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      await setDoc(doc(ath[k].db, 'logs', ath[k].uid, 'mesos', plans[k]), { planId: plans[k], currentWeek: 1, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      await setDoc(doc(ath[k].db, 'logs', ath[k].uid, 'starts', plans[k] + '_1_0_0'), { planId: plans[k], week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: serverTimestamp() });
    });
    if (!PRIMARY) { eventAt = Date.now(); evidence.eventAt = new Date(eventAt).toISOString(); }
    step('EVENT', 'the five athletes close their session (done_1_0 + post-session, confirmed in Firestore). From now on this harness only READS.', true, evidence.eventAt);
    const m0 = await mesoOf('A'); step('SYSTEM', 'immediately after the event nothing has been decided yet (no overlay, no record)' + (PRIMARY ? ' [not asserted in --primary: the athlete client may already have been answered]' : ''), PRIMARY || Object.keys(m0.nextExposureOverlays || {}).length === 0 && states(m0).length === 0, JSON.stringify(states(m0)));
    // ───────────── OBSERVE (read-only) ─────────────
    let hit = null;
    for (let i = 0; i < WAIT_MIN * 2 && !hit; i++) {
      await sleep(30000);
      const m = await mesoOf('A'); hit = Object.values(m.nextExposureOverlays || {}).find((o) => o.target && o.target.week === 2 && /^(APPLIED|CONSUMED)$/.test(o.status)) || null;
      if (i % 10 === 0) console.log('… waiting ' + Math.round((Date.now() - eventAt) / 60000) + ' min; states=' + JSON.stringify(states(m)));
    }
    evidence.processedAt = hit ? new Date().toISOString() : null; evidence.latencyMinutes = hit ? Math.round((Date.now() - eventAt) / 6000) / 10 : null;
    evidence.overlayA = hit && { from: hit.previousValue, to: hit.appliedValue, status: hit.status, roundingReason: hit.roundingReason, appliedAt: hit.appliedAt || null, causeRef: hit.causeRef || null };
    step('SYSTEM', DUMB === 'noinc' || DUMB === 'top' ? 'A (dumbbell ' + DUMB + '): nothing is applied: no invented increment, no dumbbell beyond the configured loads (observed ' + WAIT_MIN + ' min)' : SUPERVISION ? 'A: with the permit REVOKED nothing is applied (observed ' + WAIT_MIN + ' min after the closure)' : 'A: the decision was processed and applied WITHOUT any call from this harness (scheduler/other initiator)', NOAPPLY ? (!hit && sweepsAfterEvent === 0) : (!!hit && sweepsAfterEvent === 0), JSON.stringify(evidence.overlayA) + ' latencyMin=' + evidence.latencyMinutes);
    const m = {}; for (const k of NAMES) m[k] = await mesoOf(k);
    evidence.states = Object.fromEntries(NAMES.map((k) => [k, states(m[k])])); evidence.overlays = Object.fromEntries(NAMES.map((k) => [k, Object.keys(m[k].nextExposureOverlays || {}).length]));
    const applied = (k) => states(m[k]).filter((x) => /^(APPLIED|CONSUMED)/.test(x)).length;
    step('SYSTEM', 'B–E: zero applications and zero overlays (observation without authority)', REST.every((k) => applied(k) === 0 && evidence.overlays[k] === 0), JSON.stringify(evidence.states));
    const pd = (await admin.get('releaseControl/numericPilot/individualPermits/' + permitLib.permitId(ath.A.uid))).data || {};
    step('SYSTEM', NOAPPLY ? 'the permit was never consumed' : 'the permit was consumed exactly once', NOAPPLY ? pd.appliedCount === 0 : pd.appliedCount === 1, JSON.stringify({ appliedCount: pd.appliedCount, keys: (pd.appliedKeys || []).length }));
    const planOk = {}; await inChunks(NAMES, 10, async (k) => { planOk[k] = C.computeTrainingPrescriptionHash((await admin.get('plans/' + plans[k])).data) === hashes[k]; });
    step('SCRIPT', 'no plan content hash changed', NAMES.every((k) => planOk[k]), '');
    evidence.sweepsStartedByHarnessAfterEvent = sweepsAfterEvent;
    if (DUMB) {
      const ma = await mesoOf('A'), recs = Object.values(ma.progressionApplications || {}).map((r) => ({ state: r.state, dimension: r.dimension || null, reason: r.reason || r.blockedReason || null }));
      evidence.dumbbell = { mode: DUMB, loggedPerHand: DLOAD, configuredLoads: DUMB === 'noinc' ? null : '2..40 step 2 (20 loads)', overlay: evidence.overlayA, permitConsumed: pd.appliedCount || 0, permitLoadContract: pd.lastLoadContract || null, records: recs };
      const exp = DUMB === 'ok' ? !!hit && hit.previousValue === 30 && hit.appliedValue === 32 && !!pd.lastLoadContract && pd.lastLoadContract.contract === 'PER_HAND' : !hit && !(pd.appliedCount > 0);
      step('SYSTEM', DUMB === 'ok' ? 'dumbbell PER HAND: the athlete logged 30 (one dumbbell) and the engine applied exactly 32 (one dumbbell), and the permit recorded the PER_HAND contract' : 'dumbbell ' + DUMB + ': no overlay and no consumption (' + JSON.stringify(recs.map((r) => r.state + (r.reason ? ':' + r.reason : ''))).slice(0, 160) + ')', exp, JSON.stringify({ overlay: evidence.overlayA, contract: pd.lastLoadContract || null }));
    }
    evidence.levels = [SUPERVISION ? (!hit && sweepsAfterEvent === 0 && ledger.every((x) => x.ok) ? 'PASS SUPERVISION Y REVOCACION HOSPEDADAS (capturas autenticadas desktop+movil, revocacion con confirmacion y auditoria, sin aplicacion)' : 'NO PASS') : hit && sweepsAfterEvent === 0 ? (PRIMARY ? 'PASS RUTA PRIMARIA HOSPEDADA (the athlete client POST, real browser, no harness sweep, no cron)' : 'PASS AUTONOMIA HOSPEDADA (cohort of five, ONE initiator outside the harness)') : 'NO PASS'];
    if (DUMB) evidence.levels = [ledger.every((x) => x.ok) && sweepsAfterEvent === 0 ? 'PASS MANCUERNAS POR MANO (' + DUMB + ')' : 'NO PASS'];
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    const removed = [];
    try {
      const ctl = await admin.get('releaseControl/autoCohortRenewalControl'); await seed.engageStop(admin, { stopEpoch: ((ctl.data || {}).stopEpoch || 2) });
      await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { enabled: false }); await admin.set('releaseControl/autonomousProgression_cohort_' + COHORT, { enabled: false });
      await inChunks(NAMES.filter((k) => ath[k]), 8, async (k) => {
        const planId = plans[k];
        if (planId) for (const st of await admin.list('logs/' + ath[k].uid + '/starts')) if (await admin.delete(st.name)) removed.push('start');
        for (const p of [planId && 'logs/' + ath[k].uid + '/mesos/' + planId, 'logs/' + ath[k].uid, 'clients/' + ath[k].uid, planId && 'plans/' + planId, 'releaseControl/numericPilot/individualPermits/' + permitLib.permitId(ath[k].uid)].filter(Boolean)) if (await admin.delete(p)) removed.push(p.split('/')[0]);
        for (const i of await admin.list('releaseControl/numericPilot/activationIntents')) if (i.data.clientId === ath[k].uid) { await admin.delete(i.name); removed.push('intent'); }
      });
      if (coach) { await admin.delete('coaches/' + coach.uid); await admin.delete('releaseControl/numericPilot/operationalPolicies/' + coach.uid); }
      await admin.delete('releaseControl/numericPilot/cohortWindows/' + COHORT);
      for (const p of touched.filter((x) => /operations|windowEnvelopes/.test(x))) await admin.delete(p);
      await inChunks([...Object.values(ath), coach].filter(Boolean), 10, (a) => deleteUser(a.user).catch(() => null));
      evidence.cleanup = { removed: removed.length };
    } catch (e) { evidence.cleanupError = String(e.message).slice(0, 160); }
    evidence.ledger = ledger; evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'hosted-autonomy-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    console.log('DONE ' + JSON.stringify(evidence.levels || evidence.failure)); clearInterval(watchdog);
    apps.forEach((a) => deleteApp(a).catch(() => null)); process.exit(process.exitCode || 0);
  }
})();
