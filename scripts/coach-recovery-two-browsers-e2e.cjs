#!/usr/bin/env node
'use strict';
// Real two-browser-context Playwright E2E for PR #271 cross-device recovery against:
//   - real working-tree vdsen-coach.html
//   - real Firebase Auth Emulator + Firestore Emulator (with repository firestore.rules)
//   - real makeStatusHandler from api/_planActivationSync.js
// Synthetic data only; zero network calls to production or staging.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const { makeStatusHandler, validateNewPlanForEngine } = require('../api/_planActivationSync.js');

const PROJECT = 'demo-vdsen-recovery-e2e';
const JAR_NAME = 'cloud-firestore-emulator-v1.19.8.jar';
const JAR_SHA256 = '9d43599ed6151199e8d604dc87fac51218e49e5f3a48519b1ae560bbe5e3382d';
const TEST_PACKAGES = ['firebase-admin@13.10.0', 'firebase-tools@13.35.1', 'firebase@10.12.0', 'esbuild@0.25.10', 'tailwindcss@3.4.17', 'playwright-core@1.56.1'];
const COACH_FILE = path.join(repo, 'vdsen-coach.html');

const results = [];
const check = (id, pass, note) => {
  results.push({ id, pass: !!pass, note: note || '' });
  console.log((pass ? 'PASS ' : 'FAIL ') + id + (note ? ' — ' + note : ''));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const portOpen = p => new Promise(res => { const s = net.connect({ host: '127.0.0.1', port: p }); const d = v => { s.destroy(); res(v); }; s.setTimeout(500, () => d(false)); s.once('connect', () => d(true)); s.once('error', () => d(false)); });

let runtime = null;
const procs = [];

function resolveChromiumExecutable() {
  const candidates = [
    process.env.VDSEN_CHROMIUM,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  try {
    const d = fs.readdirSync(base).filter(x => /^chromium-\d+$/.test(x)).sort().pop();
    if (d) return path.join(base, d, 'chrome-linux', 'chrome');
  } catch (_) {}
  return undefined;
}

async function waitPort(p, what) {
  for (let i = 0; i < 200; i++) {
    if (await portOpen(p)) return;
    await sleep(250);
  }
  throw new Error(what + ' did not start on ' + p);
}

async function startEmulators() {
  const ports = { fs: await freePort(), auth: await freePort(), hub: await freePort() };
  const jar = path.join(os.homedir(), '.cache', 'firebase', 'emulators', JAR_NAME);
  if (!fs.existsSync(jar) || sha256(jar) !== JAR_SHA256) {
    throw new Error('Cached Firestore emulator jar missing or checksum mismatch: ' + jar);
  }
  procs.push(spawn('java', ['-Duser.language=en', '-Duser.country=US', '-jar', jar, '--host', '127.0.0.1', '--port', String(ports.fs), '--project_id', PROJECT, '--rules', path.join(repo, 'firestore.rules'), '--single_project_mode'],
    { cwd: repo, stdio: ['ignore', fs.openSync(path.join(runtime, 'fs.out'), 'w'), fs.openSync(path.join(runtime, 'fs.out'), 'a')] }));
  fs.writeFileSync(path.join(runtime, 'firebase.json'), JSON.stringify({ emulators: { auth: { host: '127.0.0.1', port: ports.auth }, hub: { host: '127.0.0.1', port: ports.hub } } }));
  const ft = path.join(runtime, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js');
  procs.push(spawn(process.execPath, [ft, 'emulators:start', '--only', 'auth', '--project', PROJECT, '--config', path.join(runtime, 'firebase.json')],
    { cwd: runtime, stdio: ['ignore', fs.openSync(path.join(runtime, 'auth.out'), 'w'), fs.openSync(path.join(runtime, 'auth.out'), 'a')] }));
  await Promise.all([waitPort(ports.fs, 'Firestore emulator'), waitPort(ports.auth, 'Auth emulator')]);
  return ports;
}

function buildStaticAssets() {
  const bin = n => path.join(runtime, 'node_modules', '.bin', process.platform === 'win32' ? n + '.cmd' : n);
  const out = path.join(runtime, 'sdk');
  fs.mkdirSync(out, { recursive: true });
  spawnSync(process.execPath, [path.join(runtime, 'node_modules', 'esbuild', 'install.js')], { stdio: 'ignore' });
  for (const [f, mod] of [['e-app.js', 'firebase/app'], ['e-auth.js', 'firebase/auth'], ['e-fs.js', 'firebase/firestore'], ['e-storage.js', 'firebase/storage']]) {
    fs.writeFileSync(path.join(runtime, f), "export * from '" + mod + "';\n");
  }
  let r = spawnSync(bin('esbuild'), [path.join(runtime, 'e-app.js'), path.join(runtime, 'e-auth.js'), path.join(runtime, 'e-fs.js'), path.join(runtime, 'e-storage.js'), '--bundle', '--format=esm', '--splitting', '--platform=browser', '--minify', '--outdir=' + out], { cwd: runtime, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error('esbuild failed: ' + (r.stderr || '').slice(0, 300));
  fs.writeFileSync(path.join(runtime, 'tw-in.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
  r = spawnSync(bin('tailwindcss'), ['-i', path.join(runtime, 'tw-in.css'), '-o', path.join(runtime, 'tw.css'), '--content', COACH_FILE], { cwd: runtime, encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error('tailwind failed: ' + (r.stderr || '').slice(0, 300));
  const names = { 'firebase-app.js': 'e-app.js', 'firebase-auth.js': 'e-auth.js', 'firebase-firestore.js': 'e-fs.js', 'firebase-storage.js': 'e-storage.js' };
  const base = 'https://www.gstatic.com/firebasejs/10.12.0/';
  const local = url => {
    if (url.startsWith(base)) {
      const n = url.slice(base.length).split('?')[0];
      const f = names[n] || (/^chunk-[A-Za-z0-9]+\.js$/.test(n) ? n : null);
      if (f && fs.existsSync(path.join(out, f))) return { body: fs.readFileSync(path.join(out, f)), contentType: 'text/javascript' };
    }
    if (/^https:\/\/(cdn\.tailwindcss\.com|cdnjs\.cloudflare\.com)/.test(url)) return { body: '', contentType: 'text/javascript' };
    if (/^https:\/\/fonts\.googleapis\.com/.test(url)) return { body: '', contentType: 'text/css' };
    if (/^https:\/\/fonts\.gstatic\.com/.test(url)) return { body: '', contentType: 'font/woff2' };
    return null;
  };
  return { local, css: fs.readFileSync(path.join(runtime, 'tw.css'), 'utf8') };
}

function patchHtml(html, ports, css) {
  let h = html;
  const rep = (a, b) => { if (!h.includes(a)) throw new Error('patch anchor missing: ' + a); h = h.replace(a, () => b); };
  if (h.includes('<script src="https://cdn.tailwindcss.com"></script>')) rep('<script src="https://cdn.tailwindcss.com"></script>', '<style>' + css + '</style>');
  else if (h.includes('<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">')) rep('<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">', '<style>' + css + '</style>');
  else throw new Error('tailwind patch anchor missing');
  rep('import { getAuth, signOut,', 'import { getAuth, connectAuthEmulator, signOut,');
  rep('import { initializeFirestore, persistentLocalCache, getFirestore, doc,', 'import { initializeFirestore, persistentLocalCache, getFirestore, connectFirestoreEmulator, doc,');
  rep('projectId: "vdsen-ecosistema"', 'projectId: "' + PROJECT + '"');
  rep('authDomain: "vdsen-ecosistema.firebaseapp.com"', 'authDomain: "' + PROJECT + '.firebaseapp.com"');
  rep('  let db;\n  try {\n    db = initializeFirestore(app, { localCache: persistentLocalCache() });\n  } catch (_fsCacheErr) {\n    db = getFirestore(app);\n  }',
    '  let db;\n  try {\n    db = initializeFirestore(app, { localCache: persistentLocalCache() });\n  } catch (_fsCacheErr) {\n    db = getFirestore(app);\n  }\n  if (!/^demo-/.test(firebaseConfig.projectId)) throw new Error("E2E guard");\n  connectAuthEmulator(auth, "http://127.0.0.1:' + ports.auth + '", { disableWarnings: true });\n  connectFirestoreEmulator(db, "127.0.0.1", ' + ports.fs + ');');
  return h;
}

async function signUp(authPort, email, password) {
  const res = await fetch('http://127.0.0.1:' + authPort + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-e2e', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const j = await res.json();
  if (!res.ok || !j.localId) throw new Error('Auth emulator signUp failed: ' + JSON.stringify(j));
  return j.localId;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

async function main() {
  const execPath = resolveChromiumExecutable();
  if (!execPath) { console.log('BROWSER_E2E_BLOCKED_NO_CHROMIUM'); return 2; }
  runtime = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vdsen-rec-e2e-'));
  const pkgCache = path.join(os.tmpdir(), 'vdsen-rec-e2e-pkgs');
  if (!fs.existsSync(path.join(pkgCache, 'node_modules', 'playwright-core'))) {
    fs.mkdirSync(pkgCache, { recursive: true });
    const inst = spawnSync('npm', ['install', '--prefix', pkgCache, '--no-save', '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts', ...TEST_PACKAGES], { stdio: ['ignore', 'inherit', 'inherit'], shell: process.platform === 'win32' });
    if (inst.status !== 0) throw new Error('installing test packages failed');
  }
  fs.symlinkSync(path.join(pkgCache, 'node_modules'), path.join(runtime, 'node_modules'), 'junction');

  const ports = await startEmulators();
  const assets = buildStaticAssets();
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + ports.fs;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:' + ports.auth;
  process.env.GCLOUD_PROJECT = PROJECT;
  process.env.METADATA_SERVER_DETECTION = 'none';
  for (const k of ['GOOGLE_APPLICATION_CREDENTIALS', 'FIREBASE_CONFIG', 'GOOGLE_CLOUD_PROJECT']) delete process.env[k];

  const req = require('node:module').createRequire(path.join(runtime, 'noop.js'));
  const { initializeApp: initAdmin } = req('firebase-admin/app');
  const { getFirestore: adminFs } = req('firebase-admin/firestore');
  const { getAuth: adminAuth } = req('firebase-admin/auth');
  const { chromium } = req('playwright-core');

  const adminApp = initAdmin({ projectId: PROJECT }, 'recovery-e2e-admin');
  const adb = adminFs(adminApp);
  const aauth = adminAuth(adminApp);

  const PASS = 'E2e-pass-123';
  const coachEmail = 'coach-recovery@e2e.invalid';
  const coachUid = await signUp(ports.auth, coachEmail, PASS);

  const makePlan = (clientId, pid, label) => ({
    coachId: coachUid, clientId, weeks: 4, daysPerWeek: 1, status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    days: [{ dayIndex: 0, label, exercises: [{ exerciseName: 'Press-' + label, prescriptionExerciseId: pid, sets: [{ setIndex: 0, repsTarget: 8, rirTarget: 2 }] }] }],
  });

  const oldPlanId = 'plan-old-1';
  const newPlanId = 't883-recov-plan-new';
  const oldLog = {
    planId: oldPlanId, currentWeek: 4,
    entries: { log_4_0_0_s0: { reps: 8, carga: 75 } },
    exerciseHistory: { 'pid-old-1': [{ load: 75, reps: 8 }] },
    exerciseUnits: { 'pid-old-1': 'kg' },
  };

  await adb.doc('coaches/' + coachUid).set({ displayName: 'Coach E2E', email: coachEmail, role: 'coach' });
  await adb.doc('clients/client-e2e').set({ coachId: coachUid, displayName: 'Cliente Recuperacion', email: 'cliente@e2e.invalid', role: 'client', activePlanId: oldPlanId });
  await adb.doc('plans/' + oldPlanId).set(makePlan('client-e2e', 'pid-old-1', 'Viejo'));
  await adb.doc('logs/client-e2e').set(oldLog);
  await adb.doc('logs/client-e2e/mesos/' + oldPlanId).set(oldLog);

  // Seed a second client with a V2 operation to verify #271 never grants V2 authority.
  await adb.doc('clients/client-v2').set({ coachId: coachUid, displayName: 'Cliente V2', email: 'clientev2@e2e.invalid', role: 'client', activePlanId: 'plan-v2' });
  await adb.doc('plans/plan-v2').set(makePlan('client-v2', 'pid-v2-1', 'V2'));
  await adb.doc('logs/client-v2').set({ planId: 'plan-v2', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
  await adb.doc('logs/client-v2/mesos/plan-v2').set({ planId: 'plan-v2', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} });
  await adb.doc('releaseControl/numericPilot/operations/v2-op-unverified').set({
    operationId: 'v2-op-unverified', bindingVersion: 2, coachUid, cohortId: 'cohort-01',
    status: 'RESERVED', renewalStatus: 'REARMED_UNVERIFIED',
    scope: { clientIds: ['client-v2'] }, windows: { 'client-v2': { planId: 'plan-v2', pidCount: 1 } },
  });

  const statusHandler = makeStatusHandler({
    db: adb,
    verifyIdToken: (tok) => aauth.verifyIdToken(tok),
  });

  let syncDispatchCount = 0;
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
  const server = http.createServer(async (rq, rs) => {
    const parsed = new URL(rq.url, 'http://127.0.0.1');
    if (parsed.pathname === '/api/autonomous-progression-trigger') {
      const sendJson = (code, body) => {
        rs.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        rs.end(JSON.stringify(body));
      };
      if (rq.method === 'GET' && parsed.searchParams.get('check') === 'plan-activation-status') {
        const resShim = {
          code: 200,
          setHeader() {},
          status(c) { this.code = c; return this; },
          json(b) { sendJson(this.code, b); },
        };
        return statusHandler({ method: 'GET', headers: rq.headers, query: Object.fromEntries(parsed.searchParams.entries()) }, resShim);
      }
      if (rq.method === 'POST' && parsed.searchParams.get('action') === 'plan-activation-sync') {
        const tokMatch = /^Bearer\s+(\S+)$/.exec(String(rq.headers.authorization || '').trim());
        if (!tokMatch) return sendJson(401, { error: 'AUTH_MISSING' });
        const identity = await aauth.verifyIdToken(tokMatch[1]);
        const body = await readJsonBody(rq);
        const clientSnap = await adb.doc('clients/' + body.clientId).get();
        const planSnap = await adb.doc('plans/' + body.planId).get();
        if (!clientSnap.exists || clientSnap.data().coachId !== identity.uid || clientSnap.data().activePlanId !== body.planId || !planSnap.exists) {
          return sendJson(409, { error: 'ACTIVE_PLAN_MISMATCH' });
        }
        const planData = planSnap.data();
        const checkInfo = validateNewPlanForEngine(planData);
        syncDispatchCount++;
        const opId = 't878-e2e-' + body.planId;
        await adb.doc('releaseControl/numericPilot/operations/' + opId).set({
          operationId: opId,
          clientId: body.clientId,
          coachUid: identity.uid,
          planId: body.planId,
          status: 'QUEUED',
          planUpdatedAt: planData.updatedAt,
          pids: checkInfo.pids,
          pidsHash: checkInfo.pidsHash,
          pidCount: checkInfo.pidCount,
        });
        return sendJson(202, {
          schema: 'vdsen-plan-activation-sync-v1',
          status: 'QUEUED',
          engineState: 'AUTHORIZATION_PREPARING',
          numericApplyAuthorized: false,
          operationId: opId,
          cohortId: 'cohort-01',
          pidCount: checkInfo.pidCount,
        });
      }
      return sendJson(400, { error: 'UNSUPPORTED' });
    }

    const u = decodeURIComponent(parsed.pathname);
    const f = (u === '/' || u === '/vdsen-coach.html') ? COACH_FILE : path.join(repo, u);
    if ((f !== COACH_FILE && !f.startsWith(repo)) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { rs.writeHead(404); return rs.end(); }
    let body = fs.readFileSync(f);
    if (f === COACH_FILE) body = Buffer.from(patchHtml(body.toString('utf8'), ports, assets.css));
    rs.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    rs.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const APP = 'http://127.0.0.1:' + server.address().port;
  procs.push({ kill: () => server.close(), once: (e, f) => f(), get exitCode() { return 0; } });

  const browser = await chromium.launch({ executablePath: execPath });
  async function openIndependentCoachPage() {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    await ctx.route(u => u.protocol !== 'http:' || u.hostname !== '127.0.0.1', async route => {
      const url = route.request().url();
      if (/^data:|^blob:/.test(url)) return route.continue();
      const l = assets.local(url);
      if (l) return route.fulfill({ status: 200, contentType: l.contentType, headers: { 'access-control-allow-origin': '*' }, body: l.body });
      return route.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(30000);
    page.on('pageerror', e => console.error('[pageerror]', e.message));
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.error('[console.' + m.type() + ']', m.text()); });
    page.on('requestfailed', r => console.error('[requestfailed]', r.url(), r.failure()?.errorText));
    page.on('response', r => { if (r.status() >= 400) console.error('[http.' + r.status() + ']', r.url()); });
    await page.goto(APP + '/vdsen-coach.html');
    await page.waitForSelector('#loginEmail');
    await page.fill('#loginEmail', coachEmail);
    await page.fill('#loginPass', PASS);
    await page.click('#loginBtn');
    try {
      await page.waitForSelector('#clientList button[onclick*="showClientDetail"]', { state: 'attached', timeout: 25000 });
    } catch (err) {
      const diag = await page.evaluate(() => ({
        loginErr: (document.getElementById('loginErr') || {}).textContent || '',
        clientList: (document.getElementById('clientList') || {}).innerHTML.slice(0, 300),
        cacheKeys: Object.keys(window._clientCache || {}),
        body: document.body.innerText.slice(0, 400),
      })).catch(() => ({}));
      const fsOut = fs.existsSync(path.join(runtime, 'fs.out'))
        ? fs.readFileSync(path.join(runtime, 'fs.out'), 'utf8').split('\n').filter(l => l.trim() && !l.trim().startsWith('at ')).slice(-8).join(' || ')
        : '';
      throw new Error('Coach UI did not render clientList: ' + JSON.stringify(diag) + ' | fsOut=' + fsOut + ' | ' + err.message);
    }
    return { ctx, page };
  }

  try {
    // 1. Browser A activates a new plan, then connection drops (simulated lost ACK before log init and motor sync).
    const browserA = await openIndependentCoachPage();
    await browserA.page.evaluate(async ({ newPlanId, oldPlanId, coachUid }) => {
      const opKey = 'import:client-e2e:e2e-source';
      const j = JSON.parse(localStorage.getItem('vdsen_assign_journal_v1') || '{}');
      j[opKey] = { planId: newPlanId, at: Date.now(), coach: coachUid, logInitializationPending: true };
      localStorage.setItem('vdsen_assign_journal_v1', JSON.stringify(j));
    }, { newPlanId, oldPlanId, coachUid });

    // Commit the plan & client pointer in Firestore (exact state of a lost ACK after transaction commit).
    await adb.doc('plans/' + newPlanId).set(makePlan('client-e2e', 'pid-new-1', 'Nuevo'));
    await adb.doc('clients/client-e2e').update({ activePlanId: newPlanId });
    await adb.doc('plans/' + oldPlanId).update({ status: 'superseded' });

    // 2. Completely independent Browser B (empty localStorage) opens the client and clicks the real recovery button.
    const browserB = await openIndependentCoachPage();
    const bLsEmpty = await browserB.page.evaluate(() => !localStorage.getItem('vdsen_assign_journal_v1'));
    check('TWO_BROWSER_B_EMPTY_STORAGE', bLsEmpty, 'Browser B has empty assign journal');

    await browserB.page.evaluate(() => window.showClientDetail('client-e2e'));
    await browserB.page.waitForFunction(() => (document.getElementById('clientIntegrationState') || {}).textContent === 'Integración sin estado verificable.');
    const btnVisible = await browserB.page.isVisible('#clientIntegrationRecoverBtn');
    check('RECOVERY_BUTTON_VISIBLE_ON_404', btnVisible);

    await browserB.page.click('#clientIntegrationRecoverBtn');
    await browserB.page.waitForFunction(() => (document.getElementById('clientIntegrationState') || {}).textContent === 'Plan activo · integración pendiente.');
    const btnHiddenAfter = await browserB.page.evaluate(() => document.getElementById('clientIntegrationRecoverBtn').hidden === true);
    check('RECOVERY_BUTTON_HIDES_WHEN_PENDING', btnHiddenAfter);

    const clientAfter1 = (await adb.doc('clients/client-e2e').get()).data();
    const plansAfter1 = await adb.collection('plans').where('clientId', '==', 'client-e2e').get();
    const rootAfter1 = (await adb.doc('logs/client-e2e').get()).data();
    const mesoNewAfter1 = (await adb.doc('logs/client-e2e/mesos/' + newPlanId).get()).data();
    const mesoOldAfter1 = (await adb.doc('logs/client-e2e/mesos/' + oldPlanId).get()).data();

    check('SAME_PLAN_RECOVERED_NO_DUPLICATE', clientAfter1.activePlanId === newPlanId && plansAfter1.size === 2);
    check('LOGS_INITIALIZED_WITH_HISTORY_AND_ARCHIVE_PRESERVED',
      rootAfter1.planId === newPlanId && mesoNewAfter1.planId === newPlanId &&
      JSON.stringify(rootAfter1.exerciseHistory) === JSON.stringify(oldLog.exerciseHistory) &&
      JSON.stringify(mesoOldAfter1) === JSON.stringify(oldLog));
    check('SINGLE_MOTOR_SYNC_DISPATCHED', syncDispatchCount === 1, 'count=' + syncDispatchCount);

    // 3. Populate Week 2 logs, reload Browser B, and verify it locates the authoritative QUEUED op without reinit or duplicate sync.
    const week2Log = {
      planId: newPlanId, currentWeek: 2,
      entries: { log_2_0_0_s0: { reps: 10, carga: 60 } },
      exerciseHistory: oldLog.exerciseHistory,
      exerciseUnits: { 'pid-new-1': 'kg' },
    };
    await adb.doc('logs/client-e2e').set(week2Log);
    await adb.doc('logs/client-e2e/mesos/' + newPlanId).set(week2Log);

    await browserB.page.reload();
    await browserB.page.waitForSelector('#clientList button[onclick*="showClientDetail"]', { state: 'attached' });
    await browserB.page.evaluate(() => window.showClientDetail('client-e2e'));
    await browserB.page.waitForFunction(() => (document.getElementById('clientIntegrationState') || {}).textContent === 'Plan activo · integración pendiente.');
    const btnStillHidden = await browserB.page.evaluate(() => document.getElementById('clientIntegrationRecoverBtn').hidden === true);
    const rootAfter2 = (await adb.doc('logs/client-e2e').get()).data();
    check('RELOAD_DISCOVERS_AUTHORITATIVE_OP_WITHOUT_REINIT',
      btnStillHidden && syncDispatchCount === 1 && JSON.stringify(rootAfter2) === JSON.stringify(week2Log));

    // 4. V2 operation in #271 standalone stays blocked (never grants authorization).
    await browserB.page.evaluate(() => window.showClientDetail('client-v2'));
    await browserB.page.waitForFunction(() => (document.getElementById('clientIntegrationState') || {}).textContent === 'Integración bloqueada o no disponible.');
    const v2BtnHidden = await browserB.page.evaluate(() => document.getElementById('clientIntegrationRecoverBtn').hidden === true);
    check('V2_UNVERIFIED_BLOCKED_IN_PR271', v2BtnHidden);

    await browserA.ctx.close();
    await browserB.ctx.close();
  } finally {
    await browser.close().catch(() => {});
  }

  const failed = results.filter(r => !r.pass).length;
  console.log('SUMMARY pass=' + (results.length - failed) + ' fail=' + failed);
  return failed === 0 ? 0 : 1;
}

main()
  .catch(e => { console.error(e); return 1; })
  .then(code => {
    for (const p of procs) { try { p.kill(); } catch (_) {} }
    if (runtime) { try { fs.rmSync(runtime, { recursive: true, force: true }); } catch (_) {} }
    process.exit(code);
  });
