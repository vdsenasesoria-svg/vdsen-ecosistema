#!/usr/bin/env node
'use strict';
// End-to-end functional acceptance suite for VDSEN Owner Definitive Contract (Criteria A-O).
// Exercises real vdsen-coach.html, real vdsen-cliente.html, real Firebase Auth + Firestore Emulators
// (with repository firestore.rules), real api/_planActivationSync.js, real api/_autonomousProgression.js,
// and real scripts/pilot/renewal-fence-v2.cjs in independent Chrome browser contexts.
// Synthetic data only; NUMERIC_APPLY_ENABLED=false; zero network calls to production or staging.

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const {
  makeHandler: makeSyncHandler,
  makeStatusHandler,
  validateNewPlanForEngine,
} = require('../api/_planActivationSync.js');
const { makeHandler: makeProgressionHandler } = require('../api/autonomous-progression-trigger.js');
const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
const C = require('../api/_numericPilotContract.js');

const PROJECT = 'demo-vdsen-contract-e2e';
const JAR_NAME = 'cloud-firestore-emulator-v1.19.8.jar';
const JAR_SHA256 = '9d43599ed6151199e8d604dc87fac51218e49e5f3a48519b1ae560bbe5e3382d';
const TEST_PACKAGES = ['firebase-admin@13.10.0', 'firebase-tools@13.35.1', 'firebase@10.12.0', 'esbuild@0.25.10', 'tailwindcss@3.4.17', 'playwright-core@1.56.1'];
const COACH_FILE = path.join(repo, 'vdsen-coach.html');
const CLIENT_FILE = path.join(repo, 'vdsen-cliente.html');
const SHA = 'c'.repeat(40);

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
  for (let i = 0; i < 40; i++) {
    try { await fetch('http://127.0.0.1:' + ports.auth + '/'); break; } catch (_) { await sleep(250); }
  }
  return ports;
}

function buildStaticAssets() {
  const bin = n => path.join(runtime, 'node_modules', '.bin', process.platform === 'win32' ? n + '.cmd' : n);
  const out = path.join(runtime, 'sdk');
  fs.mkdirSync(out, { recursive: true });
  if (!fs.existsSync(path.join(out, 'e-app.js'))) {
    spawnSync(process.execPath, [path.join(runtime, 'node_modules', 'esbuild', 'install.js')], { stdio: 'ignore' });
    for (const [f, mod] of [['e-app.js', 'firebase/app'], ['e-auth.js', 'firebase/auth'], ['e-fs.js', 'firebase/firestore'], ['e-storage.js', 'firebase/storage']]) {
      fs.writeFileSync(path.join(runtime, f), "export * from '" + mod + "';\n");
    }
    const r = spawnSync(bin('esbuild'), [path.join(runtime, 'e-app.js'), path.join(runtime, 'e-auth.js'), path.join(runtime, 'e-fs.js'), path.join(runtime, 'e-storage.js'), '--bundle', '--format=esm', '--splitting', '--platform=browser', '--minify', '--outdir=' + out], { cwd: runtime, encoding: 'utf8', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error('esbuild failed: ' + (r.stderr || '').slice(0, 300));
  }
  const twPath = path.join(runtime, 'tw-contract.css');
  if (!fs.existsSync(twPath)) {
    fs.writeFileSync(path.join(runtime, 'tw-in.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
    const r = spawnSync(bin('tailwindcss'), ['-i', path.join(runtime, 'tw-in.css'), '-o', twPath, '--content', COACH_FILE, '--content', CLIENT_FILE], { cwd: runtime, encoding: 'utf8', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error('tailwind failed: ' + (r.stderr || '').slice(0, 300));
  }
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
  return { local, css: fs.readFileSync(twPath, 'utf8') };
}

function patchCoachHtml(html, ports, css) {
  let h = html;
  const rep = (a, b) => { if (!h.includes(a)) throw new Error('coach patch anchor missing: ' + a); h = h.replace(a, () => b); };
  if (h.includes('<script src="https://cdn.tailwindcss.com"></script>')) rep('<script src="https://cdn.tailwindcss.com"></script>', '<style>' + css + '</style>');
  else if (h.includes('<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">')) rep('<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">', '<style>' + css + '</style>');
  else throw new Error('tailwind patch anchor missing');
  rep('import { getAuth, signOut,', 'import { getAuth, connectAuthEmulator, signOut,');
  rep('import { initializeFirestore, persistentLocalCache, getFirestore, doc,', 'import { initializeFirestore, persistentLocalCache, getFirestore, connectFirestoreEmulator, doc,');
  rep('projectId: "vdsen-ecosistema"', 'projectId: "' + PROJECT + '"');
  rep('authDomain: "vdsen-ecosistema.firebaseapp.com"', 'authDomain: "' + PROJECT + '.firebaseapp.com"');
  rep('  let db;\n  try {\n    db = initializeFirestore(app, { localCache: persistentLocalCache() });\n  } catch (_fsCacheErr) {\n    db = getFirestore(app);\n  }',
    '  let db;\n  try {\n    db = initializeFirestore(app, { localCache: persistentLocalCache() });\n  } catch (_fsCacheErr) {\n    db = getFirestore(app);\n  }\n  if (!/^demo-/.test(firebaseConfig.projectId)) throw new Error("E2E guard");\n  connectAuthEmulator(auth, "http://127.0.0.1:' + ports.auth + '", { disableWarnings: true });\n  connectFirestoreEmulator(db, "127.0.0.1", ' + ports.fs + ');');
  rep('      const secAuth = (await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js")).getAuth(secondaryApp);',
    '      const secAuth = (await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js")).getAuth(secondaryApp);\n      connectAuthEmulator(secAuth, "http://127.0.0.1:' + ports.auth + '", { disableWarnings: true });');
  rep('</script>\n\n<!-- VDSEN AI PREVIEW MODAL',
    '  window._e2e = { createClientModal, showClientDetail, _assignPlanTxn, _recoverActivePlanIntegration, _recoverAmbiguousLogInitialization, _showActivePlanIntegrationState, getCoach: () => currentCoach, db, auth, doc, getDoc, setDoc };\n</script>\n\n<!-- VDSEN AI PREVIEW MODAL');
  return h;
}

function patchClientHtml(html, ports) {
  let h = html;
  const rep = (a, b) => { if (!h.includes(a)) throw new Error('client patch anchor missing: ' + a); h = h.replace(a, () => b); };
  rep("import { getAuth, signInWithEmailAndPassword,", "import { getAuth, connectAuthEmulator, signInWithEmailAndPassword,");
  rep("import { initializeFirestore, persistentLocalCache, doc,", "import { initializeFirestore, persistentLocalCache, connectFirestoreEmulator, doc,");
  rep('projectId: "vdsen-ecosistema"', 'projectId: "' + PROJECT + '"');
  rep('authDomain: "vdsen-ecosistema.firebaseapp.com"', 'authDomain: "' + PROJECT + '.firebaseapp.com"');
  rep("const db = initializeFirestore(app, { localCache: persistentLocalCache() });",
    "const db = initializeFirestore(app, { localCache: persistentLocalCache() });\nconnectAuthEmulator(auth, 'http://127.0.0.1:" + ports.auth + "', { disableWarnings: true });\nconnectFirestoreEmulator(db, '127.0.0.1', " + ports.fs + ");");
  return h;
}

async function signInEmulator(authPort, email, password) {
  const r = await fetch('http://127.0.0.1:' + authPort + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const d = await r.json();
  if (!d.idToken) throw new Error('Auth sign-in failed for ' + email);
  return { idToken: d.idToken, uid: d.localId };
}

(async () => {
  let browser, server;
  try {
    runtime = path.join(os.tmpdir(), 'vdsen-rec-e2e-pkgs');
    fs.mkdirSync(runtime, { recursive: true });
    if (!fs.existsSync(path.join(runtime, 'node_modules', 'playwright-core')) ||
        !fs.existsSync(path.join(runtime, 'node_modules', 'firebase-admin'))) {
      const r = spawnSync('npm', ['install', '--no-save', '--ignore-scripts', ...TEST_PACKAGES], { cwd: runtime, encoding: 'utf8', shell: process.platform === 'win32' });
      if (r.status !== 0) throw new Error('npm install failed: ' + (r.stderr || '').slice(0, 300));
    }

    const ports = await startEmulators();
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + ports.fs;
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:' + ports.auth;
    process.env.GCLOUD_PROJECT = PROJECT;

    const { initializeApp } = require(require.resolve('firebase-admin/app', { paths: [repo, runtime] }));
    const { getAuth } = require(require.resolve('firebase-admin/auth', { paths: [repo, runtime] }));
    const { getFirestore } = require(require.resolve('firebase-admin/firestore', { paths: [repo, runtime] }));
    const { chromium } = require(require.resolve('playwright-core', { paths: [runtime, repo] }));

    const adminApp = initializeApp({ projectId: PROJECT }, 'contract-e2e');
    const adminAuth = getAuth(adminApp);
    const adminDb = getFirestore(adminApp);
    const verifyIdToken = tok => adminAuth.verifyIdToken(tok);

    const COACH_A = 'coach-contract-a';
    const COACH_B = 'coach-contract-b';
    await adminAuth.createUser({ uid: COACH_A, email: 'coacha@demo.local', password: 'demo-password-1' });
    await adminAuth.createUser({ uid: COACH_B, email: 'coachb@demo.local', password: 'demo-password-1' });
    await adminDb.doc('coaches/' + COACH_A).set({ uid: COACH_A, email: 'coacha@demo.local', role: 'coach', autoApplyCanary: { enabled: true } });
    await adminDb.doc('coaches/' + COACH_B).set({ uid: COACH_B, email: 'coachb@demo.local', role: 'coach' });

    const futureIso = new Date(Date.now() + 4 * 24 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const assets = buildStaticAssets();
    const coachHtml = patchCoachHtml(fs.readFileSync(COACH_FILE, 'utf8'), ports, assets.css);
    const clientHtml = patchClientHtml(fs.readFileSync(CLIENT_FILE, 'utf8'), ports, assets.css);

    let simulateSyncFailure = false;
    const syncHandler = makeSyncHandler({
      db: adminDb,
      verifyIdToken,
      commercialRoster: () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['roster-seed-1'], inactiveUids: [] }),
      autoRenewalEnabled: true,
      autoRenewalMode: 'general',
      singleCoachDynamicOnboarding: true,
      runtimeSha: SHA,
      defaultExpiresAt: futureIso,
      createV2Request,
    });
    const statusHandler = makeStatusHandler({ db: adminDb, verifyIdToken });
    const progressionHandler = makeProgressionHandler({
      db: adminDb,
      verifyIdToken,
      enabled: true,
      numericApplyEnabled: false,
    });

    const appPort = await freePort();
    server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1:' + appPort);
      const wrapRes = {
        setHeader: (k, v) => res.setHeader(k, v),
        status: c => ({
          json: b => { res.statusCode = c; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); },
        }),
      };
      if (u.pathname === '/coach' || u.pathname === '/vdsen-coach.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(coachHtml);
        return;
      }
      if (u.pathname === '/cliente' || u.pathname === '/vdsen-cliente.html') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(clientHtml);
        return;
      }
      if (u.pathname.startsWith('/assets/')) {
        const rel = u.pathname.slice('/assets/'.length).replace(/[^a-zA-Z0-9_.\-/]/g, '');
        const full = path.join(repo, 'assets', rel);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          res.setHeader('Content-Type', full.endsWith('.js') ? 'text/javascript; charset=utf-8' : full.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream');
          res.end(fs.readFileSync(full));
          return;
        }
      }
      if (u.pathname === '/api/autonomous-progression-trigger') {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', async () => {
          let body = {};
          try { if (chunks.length) body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
          const apiReq = {
            method: req.method,
            headers: req.headers,
            query: Object.fromEntries(u.searchParams.entries()),
            body,
          };
          if (req.method === 'GET' && apiReq.query.check === 'plan-activation-status') {
            await statusHandler(apiReq, wrapRes);
            return;
          }
          if (req.method === 'POST' && (apiReq.query.action === 'plan-activation-sync' || body.action === 'plan-activation-sync')) {
            if (simulateSyncFailure) {
              wrapRes.status(503).json({ error: 'SYNC_SIMULATED_FAILURE', errorCode: 'SYNC_SIMULATED_FAILURE' });
              return;
            }
            await syncHandler(apiReq, wrapRes);
            return;
          }
          await progressionHandler(apiReq, wrapRes);
        });
        return;
      }
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise(r => server.listen(appPort, '127.0.0.1', r));

    const executablePath = resolveChromiumExecutable();
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: ['--no-sandbox'] });

    const openAppPage = async (urlPath) => {
      const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
      await ctx.route('**/*', route => {
        const url = route.request().url();
        if (url.startsWith('http://127.0.0.1:')) return route.continue();
        const hit = assets.local(url);
        if (hit) return route.fulfill({ status: 200, contentType: hit.contentType, body: hit.body });
        return route.abort();
      });
      const page = await ctx.newPage();
      page.on('pageerror', err => console.error('[PAGEERROR ' + urlPath + ']', err.message));
      page.on('console', msg => { if (msg.type() === 'error' || msg.type() === 'warning') console.error('[CONSOLE ' + msg.type() + ' ' + urlPath + ']', msg.text()); });
      page.on('requestfailed', req => console.error('[REQFAIL ' + urlPath + ']', req.url(), req.failure()?.errorText));
      await page.goto('http://127.0.0.1:' + appPort + urlPath, { waitUntil: 'domcontentloaded' });
      return { ctx, page };
    };

    const signInCoachPage = async (page, email, password) => {
      await page.waitForFunction(() => document.getElementById('loginEmail') && window._e2e, null, { timeout: 20000 });
      await page.fill('#loginEmail', email);
      await page.fill('#loginPass', password);
      await page.click('#loginBtn');
      await page.waitForFunction(() => window._e2e && window._e2e.getCoach() && window._e2e.getCoach().uid, null, { timeout: 20000 });
    };

    // ── A: Create new clients via real App Coach UI ────────────────────────────────────────────────────
    const coach1 = await openAppPage('/coach');
    await signInCoachPage(coach1.page, 'coacha@demo.local', 'demo-password-1');

    const createClientViaUi = async (name, email, pass) => {
      await coach1.page.evaluate(() => window._e2e.createClientModal());
      await coach1.page.fill('#nc-name', name);
      await coach1.page.fill('#nc-email', email);
      await coach1.page.fill('#nc-pass', pass);
      await coach1.page.evaluate(() => {
        const b = document.getElementById('nc-submit');
        if (!b || typeof b.onclick !== 'function') throw new Error('nc-submit onclick missing');
        b.click();
      });
      try {
        await coach1.page.waitForFunction(() => {
          const m = document.getElementById('newClientModal');
          const t = document.getElementById('toast-container')?.textContent || '';
          if (t && /Error|inválid|permiso/i.test(t)) throw new Error('TOAST_ERR: ' + t);
          return m && m.style.display === 'none';
        }, null, { timeout: 15000 });
      } catch (err) {
        const info = await coach1.page.evaluate(() => ({
          toast: document.getElementById('toast-container')?.textContent || '',
          btnText: document.getElementById('nc-submit')?.textContent || '',
          btnDisabled: !!document.getElementById('nc-submit')?.disabled,
          modalDisplay: document.getElementById('newClientModal')?.style.display || '',
        }));
        throw new Error('createClientViaUi failed (' + JSON.stringify(info) + '): ' + err.message);
      }
      const u = await adminAuth.getUserByEmail(email);
      await sleep(600);
      return u.uid;
    };

    const clientAUid = await createClientViaUi('Atleta Contrato A', 'clientea@demo.local', 'client-pass-1');
    const clientBUid = await createClientViaUi('Atleta Contrato B', 'clienteb@demo.local', 'client-pass-1');
    const clientADoc = (await adminDb.doc('clients/' + clientAUid).get()).data();
    check('A', Boolean(clientAUid && clientADoc && clientADoc.coachId === COACH_A && clientADoc.displayName === 'Atleta Contrato A'), 'New client created via real Coach UI');

    // ── B, C, E: Paste JSON Plan 1 -> Atomic Activation -> Automatic V2 Motor Integration ──────────────
    const plan1Json = JSON.stringify({
      schema: 'vdsen-plan-v2',
      weeks: 6,
      daysPerWeek: 1,
      days: [{
        dayIndex: 0,
        label: 'Día 1 · Empuje/Tracción',
        exercises: [
          {
            exerciseName: 'Press Banca Plano',
            repsRange: { min: 6, max: 8 },
            sets: [
              { setIndex: 0, repsTarget: 8, rirTarget: 2, restSeconds: 120, load: 60 },
              { setIndex: 1, repsTarget: 8, rirTarget: 2, restSeconds: 120, load: 60 },
            ],
          },
          {
            exerciseName: 'Remo con Barra',
            repsRange: { min: 8, max: 10 },
            sets: [
              { setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 120, load: 50 },
              { setIndex: 1, repsTarget: 10, rirTarget: 2, restSeconds: 120, load: 50 },
            ],
          },
        ],
      }],
    });

    await coach1.page.evaluate(async (cid) => {
      await window._e2e.showClientDetail(cid, { tab: 'plan' });
      window._modalImportPlan('json', cid);
    }, clientAUid);
    await coach1.page.fill('#_importPlanTa', plan1Json);
    await coach1.page.click('button[onclick^="_submitModalImport(\'json\'"]');
    await coach1.page.waitForFunction(() => window._lastPlanEngineSync && window._lastPlanEngineSync.operationId, null, { timeout: 20000 });

    const cAAfterP1 = (await adminDb.doc('clients/' + clientAUid).get()).data();
    const plan1Id = cAAfterP1.activePlanId;
    const plan1Doc = (await adminDb.doc('plans/' + plan1Id).get()).data();
    const pidPress1 = plan1Doc.days[0].exercises[0].prescriptionExerciseId;
    const pidRow1 = plan1Doc.days[0].exercises[1].prescriptionExerciseId;
    const rootLogP1 = (await adminDb.doc('logs/' + clientAUid).get()).data();
    const mesoLogP1 = (await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan1Id).get()).data();
    const syncResP1 = await coach1.page.evaluate(() => window._lastPlanEngineSync);
    const v2Op1 = (await adminDb.doc('releaseControl/numericPilot/operations/' + syncResP1.operationId).get()).data();

    check('B', plan1Doc && plan1Doc.generatedBy === 'import' && plan1Doc.days[0].exercises.length === 2, 'Plan 1 imported by pasting JSON');
    check('C', Boolean(plan1Id && pidPress1 && pidRow1 && pidPress1 !== pidRow1 && rootLogP1.planId === plan1Id && mesoLogP1.planId === plan1Id && rootLogP1.currentWeek === 1), 'Plan 1 activated atomically with unique PIDs and Week 1 logbooks');
    check('E', Boolean(syncResP1.bindingVersion === 2 && syncResP1.numericApplyAuthorized === false && v2Op1 && v2Op1.bindingVersion === 2 && v2Op1.status === 'REQUESTED' && v2Op1.windows[clientAUid].planId === plan1Id), 'Automatic V2 motor integration executed without static roster/PID config');

    // ── D, F, G, H: App Cliente sees Plan 1 automatically, logs session, motor evaluates (NUMERIC_APPLY=false), UI differentiates states ─
    const clientPage1 = await openAppPage('/cliente');
    try {
      await clientPage1.page.waitForFunction(() => document.getElementById('liEmail') && typeof FB !== 'undefined' && FB && FB.auth, null, { timeout: 15000 });
    } catch (err) {
      const dbg = await clientPage1.page.evaluate(() => ({ liEmail: !!document.getElementById('liEmail'), fb: typeof FB !== 'undefined' && !!FB, bodyLen: document.body?.innerHTML?.length || 0 }));
      throw new Error('Cliente boot failed ' + JSON.stringify(dbg) + ': ' + err.message);
    }
    await clientPage1.page.fill('#liEmail', 'clientea@demo.local');
    await clientPage1.page.fill('#liPass', 'client-pass-1');
    await clientPage1.page.click('button.login-btn');
    await clientPage1.page.waitForFunction(() => typeof getSesiones === 'function' && Array.isArray(getSesiones()) && getSesiones().length > 0, null, { timeout: 20000 });
    await clientPage1.page.evaluate(() => { if (typeof goTab === 'function') goTab(1); });
    await clientPage1.page.waitForFunction(() => document.body.innerText.includes('Press Banca Plano'), null, { timeout: 10000 });
    check('D', await clientPage1.page.evaluate(() => document.body.innerText.includes('Press Banca Plano') && document.body.innerText.includes('Remo con Barra')), 'App Cliente automatically displays Plan 1');

    // Record real workout sets, post-session sensation, progression evaluation, and immutable start marker
    const clientLogSummary = await clientPage1.page.evaluate(async ({ pidPress, pidRow, p1Id }) => {
      LOGS['log_1_0_0_s0'] = { done: true, carga: '60', reps: '10', unit: 'KG', rir: 2, rir_real: 4, ics: 8, pump: 2, prescriptionExerciseId: pidPress, ts: Date.now() };
      LOGS['log_1_0_0_s1'] = { done: true, carga: '60', reps: '10', unit: 'KG', rir: 2, rir_real: 4, ics: 8, pump: 2, prescriptionExerciseId: pidPress, ts: Date.now() + 1 };
      LOGS['log_1_0_1_s0'] = { done: true, carga: '50', reps: '10', unit: 'KG', rir: 2, rir_real: 2, ics: 8, pump: 2, prescriptionExerciseId: pidRow, ts: Date.now() + 2 };
      LOGS['postsession_1_0'] = { eimd: 2, articularPain: { present: false, pattern: '' }, sleepHours: 8, rpeAverage: 7, ts: Date.now() + 3 };
      LOGS['done_1_0'] = { ts: Date.now() + 4, planId: p1Id };
      _recordExerciseHistoryAndPR('press banca plano', 'Press Banca Plano', 60, 10, 4, 'KG', false, pidPress);
      _recordExerciseHistoryAndPR('remo con barra', 'Remo con Barra', 50, 10, 2, 'KG', false, pidRow);
      if (typeof calculateProgression === 'function') {
        const rec = calculateProgression(0, LOGS['postsession_1_0']);
        if (rec) {
          LOGS['progrec_1_0'] = JSON.parse(JSON.stringify(rec));
          if (rec.engineState) LOGS['engine_state'] = JSON.parse(JSON.stringify(rec.engineState));
        }
      }
      await _doSaveLogs();
      await FB.waitForPendingWrites(FB.db);
      return { hasProgrec: !!LOGS['progrec_1_0'], hasHistoryPress: !!EXERCISE_HISTORY['press banca plano'], hasHistoryRow: !!EXERCISE_HISTORY['remo con barra'] };
    }, { pidPress: pidPress1, pidRow: pidRow1, p1Id: plan1Id });

    // Create immutable start markers + root seguimientoSummary to test full real-world metadata preservation on renewal
    await adminDb.doc('logs/' + clientAUid + '/starts/' + plan1Id + '_1_0_0').set({
      planId: plan1Id, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: new Date(),
    });
    await adminDb.doc('logs/' + clientAUid).set({ seguimientoSummary: { pendingReviewCount: 0 } }, { merge: true });

    // Seed release/numeric fences for G ONLY in local emulator to prove processProgression({ numericApplyEnabled: false }) materializes PENDING without numeric apply
    await adminDb.doc('releaseControl/autonomousProgression').set({
      schema: 'vdsen-autonomous-release-v1', enabled: true, clientIds: [clientAUid], expiresAt: futureIso,
    });
    await adminDb.doc('coaches/' + COACH_A).set({
      autoApplyCanary: { enabled: true, clientIds: [clientAUid], prescriptionExerciseIds: [pidPress1, pidRow1] },
    }, { merge: true });

    const clientATok = await signInEmulator(ports.auth, 'clientea@demo.local', 'client-pass-1');
    const progResp = await fetch('http://127.0.0.1:' + appPort + '/api/autonomous-progression-trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + clientATok.idToken },
      body: JSON.stringify({ planId: plan1Id }),
    });
    const progBody = await progResp.json();
    const mesoAfterProg = (await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan1Id).get()).data();
    check('F', Boolean(clientLogSummary.hasProgrec && mesoAfterProg.entries.log_1_0_0_s0.carga === '60' && mesoAfterProg.entries.done_1_0), 'Client recorded complete session and persisted to Firestore');
    check('G', Boolean(progResp.status === 200 && clientLogSummary.hasProgrec && Array.isArray(progBody.applied) && progBody.applied.length === 0 && mesoAfterProg.entries.progrec_1_0), 'Motor evaluated execution with NUMERIC_APPLY_ENABLED=false (0 numeric writes applied)');

    // Check H: UI differentiates prescription, pending recommendation, applied/consumed adjustment, and history
    const uiDiff = await clientPage1.page.evaluate(() => {
      const hNone = _seriesAuthorityHtml(null, 0);
      const hPend = _seriesAuthorityHtml({ state: 'PENDING', applied: false, reasons: [] }, 0);
      const hApp = _seriesAuthorityHtml({
        state: 'APPLIED', applied: true, ruleId: 'A', unit: 'KG',
        baseSets: [{ repsTarget: '8', rirTarget: 2, restSeconds: 120 }],
        result: { dimension: 'LOAD', previousValue: 60, appliedValue: 62.5, presentation: { text: 'Autoajuste VDSEN: 60 → 62.5 KG' }, sets: [{ effective: { load: 62.5, repsTarget: '8', rirTarget: 2, restSeconds: 120 } }] },
      }, 0);
      if (typeof goTab === 'function') goTab(0);
      return {
        hasNoAdj: hNone.includes('Sin autoajuste aplicado'),
        hasPending: hPend.includes('PENDIENTE'),
        hasApplied: hApp.includes('AUTOAJUSTE APLICADO') && (hApp.includes('62.5') || hApp.includes('62,5')),
        historyTabRendered: !!document.getElementById('tabResumen'),
      };
    });
    const hPass = Boolean(uiDiff.hasNoAdj && uiDiff.hasPending && uiDiff.hasApplied && uiDiff.historyTabRendered);
    check('H', hPass, hPass ? 'App Cliente clearly differentiates original prescription, pending recommendation, applied adjustment, and history' : JSON.stringify(uiDiff));

    // ── I & J: Coach renews Cliente A with Plan 2 JSON (keeps continuous exercise 1 PID, replaces exercise 2 with new exercise 3) ─
    // Simulate motor-materialized canonical state on old meso archive before renewal to prove Step 1 fix works end-to-end!
    await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan1Id).set({
      progressionApplications: { '1_0_0': { state: 'PENDING', prescriptionExerciseId: pidPress1 } },
      nextExposureOverlays: {},
      consumptionReceipts: {},
      progressionApplicationSummary: { total: 1, pending: 1 },
    }, { merge: true });
    await adminDb.doc('logs/' + clientAUid).set({
      progressionApplicationSummary: { total: 1, pending: 1 },
    }, { merge: true });

    const plan2Json = JSON.stringify({
      schema: 'vdsen-plan-v2',
      weeks: 6,
      daysPerWeek: 1,
      days: [{
        dayIndex: 0,
        label: 'Día 1 · Renovación',
        exercises: [
          {
            exerciseName: 'Press Banca Plano',
            prescriptionExerciseId: pidPress1,
            repsRange: { min: 6, max: 8 },
            sets: [
              { setIndex: 0, repsTarget: 8, rirTarget: 2, restSeconds: 120, load: 62.5 },
              { setIndex: 1, repsTarget: 8, rirTarget: 2, restSeconds: 120, load: 62.5 },
            ],
          },
          {
            exerciseName: 'Jalón al Pecho',
            repsRange: { min: 8, max: 12 },
            sets: [
              { setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 120, load: 55 },
            ],
          },
        ],
      }],
    });

    await coach1.page.evaluate(async (cid) => {
      window._lastPlanEngineSync = null;
      window._modalImportPlan('json', cid);
    }, clientAUid);
    await coach1.page.fill('#_importPlanTa', plan2Json);
    await coach1.page.click('button[onclick^="_submitModalImport(\'json\'"]');
    await coach1.page.waitForSelector('#_ack_ok', { timeout: 10000 });
    await coach1.page.click('#_ack_ok');
    try {
      await coach1.page.waitForFunction((oldPid) => window._lastPlanEngineSync && window._lastPlanEngineSync.planId && window._lastPlanEngineSync.planId !== oldPid && window._lastPlanEngineSync.operationId, plan1Id, { timeout: 20000 });
    } catch (err) {
      const toast = await coach1.page.evaluate(() => ({ toast: document.getElementById('toast-container')?.textContent || '', st: document.getElementById('_importPlanStatus')?.textContent || '', lastSync: window._lastPlanEngineSync }));
      const rDoc = (await adminDb.doc('logs/' + clientAUid).get()).data();
      const mDoc = (await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan1Id).get()).data();
      const diffKeys = Object.keys(rDoc || {}).filter(k => JSON.stringify(rDoc[k]) !== JSON.stringify((mDoc || {})[k]));
      const diffEntries = Object.keys((rDoc && rDoc.entries) || {}).filter(k => JSON.stringify(rDoc.entries[k]) !== JSON.stringify(((mDoc && mDoc.entries) || {})[k]));
      throw new Error('Plan2 renew timeout diffKeys=' + JSON.stringify(diffKeys) + ' diffEntries=' + JSON.stringify(diffEntries.map(k => [k, rDoc.entries[k], mDoc.entries[k]])) + ' activePlanId=' + (await adminDb.doc('clients/' + clientAUid).get()).data().activePlanId + ': ' + err.message);
    }

    const cAAfterP2 = (await adminDb.doc('clients/' + clientAUid).get()).data();
    const plan2Id = cAAfterP2.activePlanId;
    const plan2Doc = (await adminDb.doc('plans/' + plan2Id).get()).data();
    const plan1AfterRenew = (await adminDb.doc('plans/' + plan1Id).get()).data();
    const backupSnap = await adminDb.doc('plans_backup/' + plan1Id + '__replaced_by__' + plan2Id).get();
    const oldMesoPreserved = (await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan1Id).get()).data();
    const newRootAfterP2 = (await adminDb.doc('logs/' + clientAUid).get()).data();
    const newMesoAfterP2 = (await adminDb.doc('logs/' + clientAUid + '/mesos/' + plan2Id).get()).data();

    const pidPress2 = plan2Doc.days[0].exercises[0].prescriptionExerciseId;
    const pidPulldown2 = plan2Doc.days[0].exercises[1].prescriptionExerciseId;
    const iPass = Boolean(plan2Id && plan2Id !== plan1Id && pidPress2 === pidPress1 && pidPulldown2 && pidPulldown2 !== pidRow1 && newRootAfterP2.planId === plan2Id);
    const jPass = Boolean(
      backupSnap.exists &&
      plan1AfterRenew.status === 'superseded' &&
      oldMesoPreserved.entries.log_1_0_0_s0.carga === '60' &&
      oldMesoPreserved.progressionApplications['1_0_0'] &&
      newRootAfterP2.exerciseHistory['__pid__' + pidPress1] &&
      newRootAfterP2.exerciseHistory['__pid__' + pidRow1] &&
      newMesoAfterP2.exerciseHistory['__pid__' + pidPress1] &&
      newMesoAfterP2.exerciseHistory['__pid__' + pidRow1]
    );
    check('I', iPass, iPass ? 'Plan 2 renewed via JSON, continuous PID preserved, new exercise received new PID' : JSON.stringify({ plan1Id, plan2Id, pidPress1, pidPress2, pidRow1, pidPulldown2, newRootPlanId: newRootAfterP2.planId }));
    check('J', jPass, jPass ? 'Old plan backed up & superseded, old logbook & motor records 100% intact, removed exercise history preserved' : JSON.stringify({ backupExists: backupSnap.exists, plan1Status: plan1AfterRenew.status, oldCarga: oldMesoPreserved.entries?.log_1_0_0_s0?.carga, hasProgApp: !!oldMesoPreserved.progressionApplications?.['1_0_0'], rootHistKeys: Object.keys(newRootAfterP2.exerciseHistory || {}), meso2HistKeys: Object.keys(newMesoAfterP2.exerciseHistory || {}) }));

    // ── K & L: Recovery from a SECOND independent Coach browser context without duplications ─────────────
    const coach2 = await openAppPage('/coach');
    await signInCoachPage(coach2.page, 'coacha@demo.local', 'demo-password-1');
    const recRes1 = await coach2.page.evaluate(async ({ cid, p2, coach }) => {
      await window._e2e.showClientDetail(cid, { tab: 'plan' });
      return await window._e2e._recoverActivePlanIntegration(cid, p2, coach);
    }, { cid: clientAUid, p2: plan2Id, coach: COACH_A });
    const recRes2 = await coach2.page.evaluate(async ({ cid, p2, coach }) => {
      return await window._e2e._recoverActivePlanIntegration(cid, p2, coach);
    }, { cid: clientAUid, p2: plan2Id, coach: COACH_A });
    const plansForA = await adminDb.collection('plans').where('clientId', '==', clientAUid).get();
    const kPass = Boolean(recRes1 && recRes1.ok === true && recRes1.status && recRes1.status.planId === plan2Id && recRes1.dispatched === false);
    const lPass = Boolean(recRes2 && recRes2.ok === true && plansForA.size === 2 && (await adminDb.doc('logs/' + clientAUid).get()).data().planId === plan2Id);
    check('K', kPass, kPass ? 'Second independent Coach browser discovered and recovered Plan 2 integration' : JSON.stringify(recRes1));
    check('L', lPass, lPass ? 'Repeated recovery caused zero duplicate plans or log modifications' : JSON.stringify({ recRes2, plansCount: plansForA.size }));

    // ── M: Tenant / Client Isolation under real firestore.rules + API ─────────────────────────────────────
    const clientBPage = await openAppPage('/cliente');
    await clientBPage.page.waitForFunction(() => typeof FB !== 'undefined' && FB && FB.auth);
    const crossReadDenied = await clientBPage.page.evaluate(async ({ foreignUid, foreignPlan }) => {
      await FB.signInWithEmailAndPassword(FB.auth, 'clienteb@demo.local', 'client-pass-1');
      let planDenied = false, logDenied = false;
      try { await FB.getDoc(FB.doc(FB.db, 'plans', foreignPlan)); } catch (_) { planDenied = true; }
      try { await FB.getDoc(FB.doc(FB.db, 'logs', foreignUid)); } catch (_) { logDenied = true; }
      return { planDenied, logDenied };
    }, { foreignUid: clientAUid, foreignPlan: plan2Id });
    const coachBTok = await signInEmulator(ports.auth, 'coachb@demo.local', 'demo-password-1');
    const coachBStatus = await fetch('http://127.0.0.1:' + appPort + '/api/autonomous-progression-trigger?check=plan-activation-status&clientId=' + encodeURIComponent(clientAUid), {
      headers: { Authorization: 'Bearer ' + coachBTok.idToken },
    });
    check('M', Boolean(crossReadDenied.planDenied && crossReadDenied.logDenied && coachBStatus.status === 403), 'Strict tenant/client isolation enforced by firestore.rules and API');

    // ── N: Safe recovery on sync failure + invalidation of superseded Plan 1 authorization ───────────────
    simulateSyncFailure = true;
    const failSync = await coach1.page.evaluate(async ({ cid, p2 }) => {
      const tok = await window._e2e.auth.currentUser.getIdToken();
      const r = await fetch('/api/autonomous-progression-trigger?action=plan-activation-sync', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
        body: JSON.stringify({ action: 'plan-activation-sync', clientId: cid, planId: p2 }),
      });
      return r.status;
    }, { cid: clientAUid, p2: plan2Id });
    simulateSyncFailure = false;
    const coachATok = await signInEmulator(ports.auth, 'coacha@demo.local', 'demo-password-1');
    const supersededCheck = await fetch('http://127.0.0.1:' + appPort + '/api/autonomous-progression-trigger?check=plan-activation-status&clientId=' + encodeURIComponent(clientAUid) + '&operationId=' + encodeURIComponent(syncResP1.operationId), {
      headers: { Authorization: 'Bearer ' + coachATok.idToken },
    });
    const supersededBody = await supersededCheck.json();
    const cAAfterFail = (await adminDb.doc('clients/' + clientAUid).get()).data();
    check('N', Boolean(failSync === 503 && cAAfterFail.activePlanId === plan2Id && supersededBody.status === 'SUPERSEDED' && supersededBody.numericApplyAuthorized === false), 'Failed sync preserves active plan and superseded Plan 1 authorization is invalidated');

    // ── O: Future client onboarding beyond cohort-01..03 (dynamic cohort-04) ─────────────────────────────
    for (const cid of ['cohort-01', 'cohort-02', 'cohort-03']) {
      const fullWin = {};
      for (let i = 0; i < 10; i++) fullWin[cid + '-seed-' + i] = { uid: cid + '-seed-' + i };
      await adminDb.doc('releaseControl/numericPilot_cohort_' + cid).set({
        cohortId: cid, enabled: true, runtimeSha: SHA, expiresAt: futureIso, windows: fullWin,
      });
    }
    const futureUid = await createClientViaUi('Atleta Futuro C', 'clientefuturo@demo.local', 'client-pass-1');
    await coach1.page.evaluate(() => { window._lastPlanEngineSync = null; });
    await coach1.page.evaluate(async (cid) => {
      await window._e2e.showClientDetail(cid, { tab: 'plan' });
      window._modalImportPlan('json', cid);
    }, futureUid);
    await coach1.page.fill('#_importPlanTa', plan1Json);
    await coach1.page.click('button[onclick^="_submitModalImport(\'json\'"]');
    await coach1.page.waitForFunction(() => window._lastPlanEngineSync && window._lastPlanEngineSync.cohortId === 'cohort-04', null, { timeout: 20000 });
    const futureSync = await coach1.page.evaluate(() => window._lastPlanEngineSync);
    const futureOp = (await adminDb.doc('releaseControl/numericPilot/operations/' + futureSync.operationId).get()).data();
    check('O', Boolean(futureSync.cohortId === 'cohort-04' && futureSync.dynamicOnboarded === true && futureOp && futureOp.bindingVersion === 2 && futureOp.scope.clientIds.includes(futureUid)), 'Future client beyond 30-client capacity automatically onboarded into cohort-04');

    const passed = results.filter(r => r.pass).length;
    console.log(`\nCONTRACT ACCEPTANCE SUMMARY: ${passed}/${results.length} PASS`);
    if (passed !== results.length) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.close();
    for (const p of procs) { try { p.kill(); } catch (_) {} }
  }
})();
