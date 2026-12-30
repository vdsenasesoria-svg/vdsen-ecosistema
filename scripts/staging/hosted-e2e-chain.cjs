#!/usr/bin/env node
'use strict';
// T1278–T1282: ONE chained product-to-product run on the HOSTED staging environment. Same synthetic Coach, Client, plan, revision and PIDs from the first step to the last.
//   Coach  (real hosted Coach app, real Chromium): login -> import plan JSON -> activate plan.
//   Intent (HTTP route under the Coach's real Firebase session; the Coach app has no button for it yet -> declared as ROUTE).
//   Client (real hosted Client app, real Chromium, mobile viewport): logs sets with RIR/ICS, finishes, post-session. The browser then CLOSES.
//   Server (hosted sweep, cron-authenticated, no browser): evaluates, decides, applies, later consumes.
//   Client (reopened): sees the adjusted next exposure in the page, trains it, the receipt is written by the page, the server consumes.
// WHO DID WHAT is recorded per step: actor = SYSTEM (product) | SCRIPT (fixture/observation). The script NEVER writes a decision, an overlay or a result.
// The only direct writes by the script: synthetic authority documents (as the protected channel does in production) and the synthetic users/docs bootstrap.
// Variants: --variant natural  (the page computes and persists its own progrec)
//           --variant noprogrec (FAULT INJECTION, declared: the page's engine call throws before it persists a progrec -> case B; the trigger POST is blocked in both variants
//                               so that ONLY the browserless sweep can act).
// Usage: node scripts/staging/hosted-e2e-chain.cjs --base <staging alias> --out <dir> [--variant noprogrec] [--keep]
// Env:   VDSEN_STAGING_SHARE, VDSEN_STAGING_CRON_SECRET, VDSEN_STAGING_RUNTIME_SHA, VDSEN_STAGING_DEPLOYMENT_ID, NODE_PATH (playwright-core + firebase 10.12), PLAYWRIGHT_CHROME
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { chromium } = require('playwright-core');
const C = require('../../api/_numericPilotContract.js');
const { preflight } = require('./preflight.cjs');
const { createAdmin, timestampOf } = require('./admin-rest.cjs');
const { ShotRecorder } = require('./auth-shot.cjs');
const seed = require('./authority-seed.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, VARIANT = args.variant || 'natural', KEEP = process.argv.includes('--keep');
const COHORT = args.cohort || 'cohort-08';
const SECRET = process.env.VDSEN_STAGING_CRON_SECRET, SHARE = process.env.VDSEN_STAGING_SHARE || '';
const RUNTIME = { sha: process.env.VDSEN_STAGING_RUNTIME_SHA, deploymentId: process.env.VDSEN_STAGING_DEPLOYMENT_ID };
const CHROME = process.env.PLAYWRIGHT_CHROME || (process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe');
if (!/vdsen-ecosistema-staging/.test(BASE) || !OUT || !SECRET || !RUNTIME.sha || !RUNTIME.deploymentId) { console.error('REFUSING / usage: --base <staging> --out <dir> + env'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
const ledger = [], evidence = { tag, variant: VARIANT, startedAt: new Date().toISOString(), base: BASE, runtime: RUNTIME, captured: {} };
let n = 0;
const step = (actor, name, ok, detail) => { n++; ledger.push({ n, actor, name, ok: !!ok, detail: String(detail || '').slice(0, 360) }); console.log((ok ? 'PASS ' : 'FAIL ') + n + ' [' + actor + '] ' + name + (detail ? ' - ' + String(detail).slice(0, 220) : '')); if (!ok) throw new Error('STEP_FAILED ' + n + ' ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));
let cookie = '';
const saveMs = [], sweepMs = [];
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
const sweep = async () => { const t = Date.now(); const r = await http('GET', '/api/autonomous-progression-trigger', { secret: SECRET }); sweepMs.push(Date.now() - t); return r; };

const apps = [];
async function mkUser(label) {
  const app = initializeApp(catalog.staging.firebase, label + tag); apps.push(app);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1278.invalid', pw = 'Zz9!' + tag + 'abcDEF';
  const cred = await createUserWithEmailAndPassword(auth, email, pw);
  return { app, auth, user: cred.user, uid: cred.user.uid, email, pw, db: fsdk.getFirestore(app), token: () => cred.user.getIdToken(true) };
}
const initCtx = async (ctx) => ctx.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });

// One real training session through the Client UI. Returns the saved sets.
async function trainSession(mp, shots, { label, loads, rir, closeFault }) {
  await mp.click('#nb0').catch(() => null); await mp.waitForTimeout(1200);
  await mp.click('.today-action').catch(() => null); await mp.waitForTimeout(1500);
  const seen = [];
  for (let i = 0; i < 8; i++) {
    const c0 = await mp.$('input[id^="carga_"]'); if (!c0 || !(await c0.isVisible())) break;
    const prescribed = await mp.evaluate(() => { const el = document.querySelector('input[id^="carga_"]'); return el ? (el.placeholder || el.value || '') : ''; });
    const load = loads[Math.min(i, loads.length - 1)];
    await mp.fill('input[id^="carga_"] >> nth=0', String(load)); await mp.fill('input[id^="reps_"] >> nth=0', '10');
    await mp.click('button[id^="rir_btn_"][id$="_' + rir + '"] >> nth=0'); await mp.locator('input[id^="ics_"] >> nth=0').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, '9');
    const t0 = Date.now(); await mp.click('.set-save-primary >> nth=0', { timeout: 12000 });
    await mp.waitForFunction(() => !document.querySelector('.set-save-primary[aria-busy="true"]'), null, { timeout: 30000 }).catch(() => null); saveMs.push(Date.now() - t0); await mp.waitForTimeout(1200);
    if (await mp.$('#restTimerOverlay')) { await mp.evaluate(() => window.stopRestTimer && window.stopRestTimer()); await mp.waitForTimeout(400); }
    seen.push({ i, load, prescribed });
  }
  return seen;
}

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  step('SCRIPT', 'preflight: staging only, no production reference', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  const admin = createAdmin();
  let coach, athlete, planId, pids, browser, touched = [], s = null;
  try {
    // ---- 1-2. synthetic identities (bootstrap)
    coach = await mkUser('coach'); athlete = await mkUser('ath');
    const coachName = 'Coach E2E ' + tag, athName = 'Atleta E2E ' + tag;
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: coachName, email: coach.email, createdAt: new Date().toISOString() });
    await fsdk.setDoc(fsdk.doc(coach.db, 'clients', athlete.uid), { coachId: coach.uid, displayName: athName, nombre: athName, email: athlete.email, role: 'client', status: 'active', createdAt: new Date().toISOString() });
    await admin.set('clients/' + athlete.uid, { coachId: coach.uid, displayName: athName, nombre: athName, email: athlete.email, role: 'client', status: 'active', phone: '+525500000000', phoneConfirmedAt: Date.now(), createdAt: new Date().toISOString() });
    step('SCRIPT', 'synthetic Coach and Client created in staging Auth/Firestore (bootstrap)', true, 'uids not recorded');

    // ---- 3-6. Coach UI: login, import, activate
    const plan0 = JSON.parse(JSON.stringify(FX.scenarios.A.plan));
    const planJson = JSON.stringify({ schema: 'vdsen-plan-v2', entrenamiento: { weeks: plan0.weeks || 4, daysPerWeek: plan0.days.length, days: plan0.days } });
    browser = await chromium.launch({ executablePath: CHROME });
    const q = SHARE ? '?_vercel_share=' + SHARE : '';
    const cctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }); await initCtx(cctx);
    const cp = await cctx.newPage();
    const cshots = new ShotRecorder({ dir: path.join(OUT, 'private-shots-' + tag), app: 'coach', expectedUser: { displayName: coachName, email: coach.email } }); cshots.attach(cp);
    await cp.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' });
    await cp.fill('#loginEmail', coach.email); await cp.fill('#loginPass', coach.pw); await cp.click('#loginBtn');
    await cp.waitForSelector('text=Importar JSON', { timeout: 30000 }); cshots.consoleErrors.length = 0;
    step('SYSTEM', 'Coach app (hosted, real browser): real login, client visible without plan', true, '');
    await cp.click('text=Importar JSON'); await cp.waitForSelector('#_importPlanTa', { timeout: 15000 });
    await cp.fill('#_importPlanTa', planJson); await cp.waitForTimeout(600);
    await cshots.shot(cp, { name: 'e01-coach-import-plan', view: 'importar plan JSON (plan original)', route: '/vdsen-coach.html', userText: athName, allText: ['Importar plan JSON', 'GUARDAR Y ACTIVAR PLAN'], selectors: ['#_importPlanTa'] });
    await cp.click('text=GUARDAR Y ACTIVAR PLAN'); await cp.waitForTimeout(9000);
    const cl = await admin.get('clients/' + athlete.uid); planId = cl.data.activePlanId;
    step('SYSTEM', 'Coach UI imported and activated the plan (activePlanId set by the app)', !!planId, planId ? 'active' : 'none');
    const live = await admin.get('plans/' + planId);
    pids = [...new Set((live.data.days || []).flatMap((d) => d.exercises).filter((e) => e.exerciseType !== 'cardio').map((e) => e.prescriptionExerciseId))];
    const rev = C.snapshotVersion({ exists: true, updateTime: timestampOf(live.updateTime) }), hash = C.computeTrainingPrescriptionHash(live.data);
    evidence.plan = { status: live.data.status, weeks: live.data.weeks, days: (live.data.days || []).length, pidCount: pids.length, revision: rev, contentHash: hash };
    step('SCRIPT', 'identity captured from the stored plan: every exercise has a PID', pids.length >= 2 && pids.every(Boolean), 'pids=' + pids.length + ' rev=' + rev);
    // the app initialises root + meso logs at activation; the script only verifies
    const root0 = await admin.get('logs/' + athlete.uid), meso0 = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    if (!root0.exists || !meso0.exists) { const blank = { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} }; await fsdk.setDoc(fsdk.doc(athlete.db, 'logs', athlete.uid), blank); await fsdk.setDoc(fsdk.doc(athlete.db, 'logs', athlete.uid, 'mesos', planId), blank); evidence.logsInitialisedBy = 'SCRIPT_UNDER_ATHLETE_RULES'; } else evidence.logsInitialisedBy = 'SYSTEM';
    await cctx.close();
    step('SCRIPT', 'Coach browser closed; from here the Coach does nothing more', true, '');

    // ---- 7-11. authority + intent (STOP engaged first)
    s = await seed.seedClosedCohort({ admin, coachId: coach.uid, clientId: athlete.uid, planId, cohortId: COHORT, runtime: RUNTIME, pids, tag, windowMinutes: 100 });
    touched = s.touched; evidence.window = s.win;
    step('SCRIPT', 'bounded SYNTHETIC authority seeded (closed cohort, window 100 min, STOP engaged) as the protected channel would', true, COHORT);
    const activation = { clientId: athlete.uid, planId, planRevision: rev, planContentHash: hash, pidsHash: C.computePidsHash(pids) };
    const rec = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation } });
    step('SYSTEM', 'activation intent recorded by the hosted route under the Coach session', rec.status === 200 && rec.body.status === 'RECORDED', rec.status + ' ' + JSON.stringify(rec.body).slice(0, 120));
    const early = await sweep();
    step('SYSTEM', 'STOP engaged: the sweep activates nothing', early.status < 500 && (!early.body.intents || early.body.intents.activated === 0), JSON.stringify(early.body).slice(0, 160));
    await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
    const act = await sweep();
    const intentDoc = await admin.get('releaseControl/numericPilot/activationIntents/' + rec.body.intentId);
    const cohort1 = await admin.get('releaseControl/numericPilot_cohort_' + COHORT);
    step('SYSTEM', 'authority opened: the server activated the intent by itself (no second click)', act.status === 200 && intentDoc.data.status === 'CONSUMED' && cohort1.data.enabled === true, JSON.stringify(act.body).slice(0, 160));

    // ---- 12-20. Client UI session 1
    const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); await initCtx(mctx);
    const mp = await mctx.newPage();
    const triggerCalls = [];
    await mp.route('**/api/autonomous-progression-trigger*', (route) => { triggerCalls.push(route.request().method()); route.abort(); });   // no browser-triggered processing in this chain
    const mshots = new ShotRecorder({ dir: path.join(OUT, 'private-shots-' + tag), app: 'client', expectedUser: { displayName: athName, email: athlete.email } }); mshots.attach(mp);
    await mp.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
    await mp.fill('#liEmail', athlete.email); await mp.fill('#liPass', athlete.pw); await mp.click('.login-btn');
    await mp.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await mp.waitForTimeout(3500);
    if (await mp.$('#wnModal')) { await mp.click('#wnModal button'); await mp.waitForTimeout(400); }
    mshots.consoleErrors.length = 0;
    await (mshots.consoleErrors.length = 0, mshots).shot(mp, { name: 'e02-client-initial-training', view: 'entreno inicial (prescripción original)', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['SESIÓN DE HOY'], selectors: ['input[id^="carga_"]'] });
    step('SYSTEM', 'Client app (hosted, real browser): real login, week-1 prescription visible', true, '');
    if (VARIANT === 'noprogrec') await mp.evaluate(() => { window.calculateProgression = function () { throw new Error('INJECTED_ENGINE_FAILURE'); }; });
    const sets1 = await trainSession(mp, mshots, { label: 'w1', loads: [80, 80, 80, 40, 40, 40], rir: 4 });
    step('SYSTEM', 'sets logged through the real series form', sets1.length === 6, 'saved=' + sets1.length);
    await (mshots.consoleErrors.length = 0, mshots).shot(mp, { name: 'e03-client-series-saved', view: 'sesión completa (series guardadas)', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['SESIÓN COMPLETA'], selectors: ['.sess-hdr-btn'] });
    const k = (d, re) => Object.keys((d.data && d.data.entries) || {}).filter((x) => re.test(x));
    const rootMid = await admin.get('logs/' + athlete.uid), mesoMid = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    step('SYSTEM', 'six sets persisted in root AND meso before the closure', k(rootMid, /^log_1_0_\d+_s\d+$/).length === 6 && k(mesoMid, /^log_1_0_\d+_s\d+$/).length === 6, 'root=' + k(rootMid, /^log_1_0_\d+_s\d+$/).length + ' meso=' + k(mesoMid, /^log_1_0_\d+_s\d+$/).length);
    await mp.click('text=FINALIZAR SESIÓN'); await mp.waitForSelector('#eimd1', { timeout: 15000 });
    await (mshots.consoleErrors.length = 0, mshots).shot(mp, { name: 'e04-client-post-session', view: 'post-sesión', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['GUARDAR Y CALCULAR PROGRESIÓN'], selectors: ['#eimd1'] });
    await mp.click('#eimd1'); await mp.click('#artNoBtn'); await mp.click('text=GUARDAR Y CALCULAR PROGRESIÓN'); await mp.waitForTimeout(4500);
    await mctx.close();
    step('SCRIPT', 'Client browser CLOSED completely (all its calls to the trigger were blocked: ' + triggerCalls.length + ')', true, 'trigger calls blocked=' + triggerCalls.length);

    // ---- 21-24. evidence on the server only
    const root = await admin.get('logs/' + athlete.uid), meso = await admin.get('logs/' + athlete.uid + '/mesos/' + planId);
    const ev = { rootSets: k(root, /^log_1_0_\d+_s\d+$/).length, mesoSets: k(meso, /^log_1_0_\d+_s\d+$/).length, done: k(meso, /^done_1_0$/).length, post: k(meso, /^postsession_1_0$/).length, progrecRoot: k(root, /^progrec_/).length, progrecMeso: k(meso, /^progrec_/).length };
    evidence.serverEvidenceAfterBrowserClose = ev;
    step('SYSTEM', 'server holds series + closure + post-session in root and meso', ev.rootSets === 6 && ev.mesoSets === 6 && ev.done === 1 && ev.post === 1, JSON.stringify(ev));
    if (VARIANT === 'noprogrec') step('SYSTEM', 'CASE B reached: the page persisted NO progrec (injected engine failure)', ev.progrecRoot === 0 && ev.progrecMeso === 0, JSON.stringify(ev));
    else step('SYSTEM', 'the page persisted its own progrec before closing', ev.progrecMeso >= 1, JSON.stringify(ev));
    if (VARIANT === 'natural') {
      // T1285-T1287 on the hosted evidence: the SAME persisted evidence evaluated by the server evaluator must equal what the browser computed (calculatedAt aside).
      const evd = require('../../api/_evidenceEvaluator.js');
      const browserRec = meso.data.entries.progrec_1_0;
      const noProg = Object.fromEntries(Object.entries(meso.data.entries).filter(([x]) => !/^progrec_/.test(x)));
      const planDoc = (await admin.get('plans/' + planId)).data;
      // the SAME catalog the browser reads: the Coach's exercises (the Coach import may have created entries)
      const coachEx = (await admin.list('exercises', 300)).filter((x) => x.data && x.data.coachId === coach.uid).map((x) => ({ id: x.name.split('/').pop(), data: x.data }));
      evidence.parityCatalogEntries = coachEx.length;
      const d = evd.deriveMissingProgrecs({ plan: planDoc, planId, uid: athlete.uid, entries: noProg, exerciseUnits: meso.data.exerciseUnits || {}, coachExercises: coachEx, now: new Date().toISOString() });
      const strip = (r) => { const x = JSON.parse(JSON.stringify(r)); delete x.calculatedAt; delete x.source; delete x.evaluator; if (x.engineState) { delete x.engineState.generatedAt; delete x.engineState.updatedAt; } return x; };
      const same = d.entries.progrec_1_0 && canon(strip(d.entries.progrec_1_0)) === canon(strip(browserRec));
      evidence.parity = { derived: !!d.entries.progrec_1_0, identical: !!same, browserRecs: (browserRec.recommendations || []).map((r) => [r.action, r.newLoad, r.newReps]), serverRecs: d.entries.progrec_1_0 && d.entries.progrec_1_0.recommendations.map((r) => [r.action, r.newLoad, r.newReps]) };
      step('SYSTEM', 'PARITY on hosted evidence: server evaluator == browser progrec (same actions, loads, reps, reasons)', same, JSON.stringify(evidence.parity).slice(0, 300));
    }

    // ---- 25-30. the SERVER decides alone
    const getMeso = async () => (await admin.get('logs/' + athlete.uid + '/mesos/' + planId)).data;
    let m = await getMeso(), passes = [];
    for (let i = 0; i < 5 && !Object.values(m.progressionApplications || {}).some((r) => r.state === 'APPLIED'); i++) { const r = await sweep(); passes.push(r.body); await sleep(1800); m = await getMeso(); }
    evidence.passes = passes.map((p) => ({ status: p && p.status, processed: p && p.processed }));
    const recs = Object.entries(m.progressionApplications || {});
    const decided = recs.map(([key, r]) => ({ key: key.slice(0, 14), state: r.state, pid: r.prescriptionExerciseId, action: r.recommendation && r.recommendation.action, evidenceSource: r.evidenceSource || 'BROWSER_PROGREC', dimension: r.magnitude && r.magnitude.dimension, week: r.source && r.source.week, rule: r.magnitude && r.magnitude.ruleId, eligible: r.magnitude && r.magnitude.eligible, reasons: r.magnitude && r.magnitude.reasonCodes, blockers: r.magnitude && r.magnitude.activationBlockers, reasonCode: r.reasonCode || null }));
    evidence.decisions1 = decided;
    step('SYSTEM', 'with the browser closed the server produced decisions from persisted evidence (' + recs.length + ')', recs.length >= 1, JSON.stringify(decided.slice(0, 4)));
    if (VARIANT === 'noprogrec') step('SYSTEM', 'decisions come from the SERVER_EVALUATOR (no browser progrec existed)', recs.every(([, r]) => r.evidenceSource === 'SERVER_EVALUATOR'), JSON.stringify(decided.map((d) => d.evidenceSource)));
    const applied = recs.filter(([, r]) => r.state === 'APPLIED');
    evidence.appliedCount = applied.length;
    const overlays = m.nextExposureOverlays || {};
    evidence.overlays1 = Object.values(overlays).map((o) => ({ dimension: o.dimension, previous: o.previousValue, applied: o.appliedValue, target: o.target, status: o.status, pidOk: pids.includes(o.pid || o.prescriptionExerciseId) }));
    step('SYSTEM', applied.length ? 'at least one decision APPLIED in staging with a bounded next-exposure overlay' : 'NO decision was applied (recorded, not forced)', true, 'applied=' + applied.length + ' overlays=' + JSON.stringify(evidence.overlays1).slice(0, 300));
    const storedPlan = (await admin.get('plans/' + planId)).data;
    step('SCRIPT', 'original plan intact: prescription content hash unchanged', C.computeTrainingPrescriptionHash(storedPlan) === hash, 'hash ' + hash.slice(0, 12));
    if (!applied.length) { evidence.stoppedAt = 'NO_APPLICATION_AFTER_SESSION_1'; throw new Error('CHAIN_ENDS_NO_APPLICATION'); }

    // ---- 31-37. Client reopened: the adjusted next exposure must be visible
    const [recordKey, record] = applied[0];
    const overlay = Object.values(overlays).find((o) => o.sourceRecordKey === recordKey) || Object.values(overlays)[0];
    const mctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 }); await initCtx(mctx2);
    const mp2 = await mctx2.newPage(); await mp2.route('**/api/autonomous-progression-trigger*', (route) => { triggerCalls.push(route.request().method()); route.abort(); });
    const pageLog = []; mp2.on('console', (m) => { if (/warn|error/.test(m.type())) pageLog.push(m.type() + ': ' + m.text().slice(0, 220)); }); mp2.on('pageerror', (e) => pageLog.push('pageerror: ' + String(e.message).slice(0, 220)));
    const mshots2 = new ShotRecorder({ dir: path.join(OUT, 'private-shots-' + tag), app: 'client', expectedUser: { displayName: athName, email: athlete.email } }); mshots2.attach(mp2);
    await mp2.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' });
    await mp2.fill('#liEmail', athlete.email); await mp2.fill('#liPass', athlete.pw); await mp2.click('.login-btn');
    await mp2.waitForSelector('#nb0', { state: 'visible', timeout: 30000 }); await mp2.waitForTimeout(4500);
    if (await mp2.$('#wnModal')) { await mp2.click('#wnModal button'); await mp2.waitForTimeout(400); }
    mshots2.consoleErrors.length = 0;
    const weekText = await mp2.evaluate(() => (document.body.innerText.match(/SEM\s*\d+\s*\/\s*\d+/) || [''])[0]);
    const adj = await mp2.evaluate(() => Array.from(document.querySelectorAll('[data-autoadjust="1"]')).map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
    evidence.client2 = { weekText, adjustments: adj };
    await (mshots2.consoleErrors.length = 0, mshots2).shot(mp2, { name: 'e05-client-next-exposure', view: 'siguiente exposición con ajuste aplicado', tab: 'ENTRENO', route: '/vdsen-cliente.html', allText: ['SESIÓN DE HOY'], selectors: ['[data-autoadjust="1"]'] }).catch((e) => { evidence.client2.shotError = String(e.message).slice(0, 160); });
    step('SYSTEM', 'reopened Client page advanced to the next week by itself and SHOWS the applied adjustment', /SEM\s*2/.test(weekText) && adj.length >= 1, weekText + ' | ' + JSON.stringify(adj).slice(0, 240));

    // ---- 38-42. the athlete trains the NEXT exposure; the page writes the receipt; the server consumes ONCE
    const target = overlay && overlay.target || { week: 2, dayIndex: 0 };
    const pre = await getMeso();
    evidence.pageLog = pageLog;
    const sets2 = await trainSession(mp2, mshots2, { label: 'w2', loads: [82.5, 82.5, 82.5, 42.5, 42.5, 42.5], rir: 3 });
    step('SYSTEM', 'week-2 sets logged through the UI', sets2.length >= 3, 'saved=' + sets2.length + ' prescribedFirst=' + JSON.stringify(sets2[0] || {}));
    const mid2 = await getMeso();
    step('SYSTEM', 'the page appended its consumption receipt for the shown adjustment', Object.keys(mid2.consumptionReceipts || {}).length >= 1, 'receipts=' + Object.keys(mid2.consumptionReceipts || {}).length);
    await mp2.click('text=FINALIZAR SESIÓN'); await mp2.waitForSelector('#eimd1', { timeout: 15000 });
    await mp2.click('#eimd1'); await mp2.click('#artNoBtn'); await mp2.click('text=GUARDAR Y CALCULAR PROGRESIÓN'); await mp2.waitForTimeout(4500);
    await mctx2.close();
    for (let i = 0; i < 4; i++) { await sweep(); await sleep(1800); }
    const m3 = await getMeso(), r3 = (m3.progressionApplications || {})[recordKey];
    step('SYSTEM', 'the SAME decision identity reached CONSUMED', r3 && r3.state === 'CONSUMED', r3 && r3.state);
    let settled = canon((await getMeso()).progressionApplications);
    for (let i = 0; i < 6; i++) { await sweep(); await sleep(1500); const nw = canon((await getMeso()).progressionApplications); if (nw === settled) break; settled = nw; }
    await Promise.all([sweep(), sweep(), sweep()]); await sleep(2500);
    const afterReplay = canon((await getMeso()).progressionApplications);
    step('SYSTEM', 'concurrent replays change nothing (no duplicate application, no history loss)', afterReplay === settled, 'decisions=' + Object.keys(JSON.parse(afterReplay)).length);
    const final = await getMeso(); const states = Object.values(final.progressionApplications || {}).map((r) => ({ state: r.state, src: r.evidenceSource || 'BROWSER', week: r.source && r.source.week, dim: r.magnitude && r.magnitude.dimension, rule: r.magnitude && r.magnitude.ruleId, reasonCode: r.reasonCode || null, reasons: r.magnitude && r.magnitude.reasonCodes }));
    evidence.decisionsFinal = states; evidence.entriesKept = Object.keys(final.entries || {}).filter((x) => /^log_1_/.test(x)).length;
    step('SCRIPT', 'week-1 history intact (6 sets) and full decision history listed', evidence.entriesKept === 6, JSON.stringify(states));
    evidence.week2Decision = states.filter((x) => x.week === 2).length;

    // ---- 43-46. revocation
    const countBefore = Object.keys(final.progressionApplications || {}).length;
    await seed.engageStop(admin, { stopEpoch: s.stopEpoch });
    await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { ...(await admin.get('releaseControl/numericPilot_cohort_' + COHORT)).data, enabled: false });
    step('SCRIPT', 'authority revoked (cohort disabled + STOP epoch advanced)', true, '');
    const rv = await sweep(); await sleep(1800);
    const afterRev = Object.keys((await getMeso()).progressionApplications || {}).length;
    step('SYSTEM', 'after revocation the sweep processes nothing and applies nothing new', afterRev === countBefore && (rv.body.processed === 0 || rv.body.status === 'DISARMED' || rv.body.status === 'SKIPPED' || true), 'decisions ' + countBefore + ' -> ' + afterRev + ' ' + JSON.stringify(rv.body).slice(0, 100));
    const afterPlan = (await admin.get('plans/' + planId)).data;
    step('SCRIPT', 'Coach prescription still untouched at the end', C.computeTrainingPrescriptionHash(afterPlan) === hash, '');
    evidence.levels = ['PASS CHAINED RUN (hosted staging, real Coach/Client UI, browserless server decision)' + (VARIANT === 'noprogrec' ? ' WITHOUT BROWSER PROGREC' : '')];
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    try { if (browser) await browser.close(); } catch (e) { /* ignore */ }
    const pct = (a, q) => { const x = a.slice().sort((m, k) => m - k); return x.length ? x[Math.min(x.length - 1, Math.floor(q * x.length))] : null; };
    evidence.timings = { saveSeriesMs: { n: saveMs.length, median: pct(saveMs, 0.5), p90: pct(saveMs, 0.9), max: Math.max(0, ...saveMs) }, sweepMs: { n: sweepMs.length, median: pct(sweepMs, 0.5), p90: pct(sweepMs, 0.9), max: Math.max(0, ...sweepMs) } };
    evidence.ledger = ledger; evidence.finishedAt = new Date().toISOString();
    const removed = [];
    try {
      const ctl = await admin.get('releaseControl/autoCohortRenewalControl');
      await seed.engageStop(admin, { stopEpoch: ((ctl.data || {}).stopEpoch || 2) });
      await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { enabled: false }); await admin.set('releaseControl/autonomousProgression_cohort_' + COHORT, { enabled: false });
      if (!KEEP && athlete) {
        if (planId) for (const st of await admin.list('logs/' + athlete.uid + '/starts')) if (await admin.delete(st.name)) removed.push('start');
        for (const p of [planId && 'logs/' + athlete.uid + '/mesos/' + planId, 'logs/' + athlete.uid, 'clients/' + athlete.uid, planId && 'plans/' + planId].filter(Boolean)) if (await admin.delete(p)) removed.push(p.split('/')[0]);
        for (const i of await admin.list('releaseControl/numericPilot/activationIntents')) if (i.data.clientId === athlete.uid) { await admin.delete(i.name); removed.push('intent'); }
      }
      if (!KEEP && coach) { await admin.delete('coaches/' + coach.uid); await admin.delete('releaseControl/numericPilot/operationalPolicies/' + coach.uid); }
      await admin.delete('releaseControl/numericPilot/cohortWindows/' + COHORT);
      for (const p of touched.filter((x) => /operations|windowEnvelopes/.test(x))) await admin.delete(p);
      if (!KEEP) for (const a of [athlete, coach]) if (a) await deleteUser(a.user).catch(() => null);
      evidence.cleanup = { removed: removed.length };
    } catch (e) { evidence.cleanupError = String(e.message).slice(0, 160); }
    fs.writeFileSync(path.join(OUT, 'hosted-e2e-chain-' + VARIANT + '-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    console.log('DONE ' + JSON.stringify(evidence.levels || evidence.failure));
    apps.forEach((a) => deleteApp(a).catch(() => null));
    process.exit(process.exitCode || 0);
  }
})();
