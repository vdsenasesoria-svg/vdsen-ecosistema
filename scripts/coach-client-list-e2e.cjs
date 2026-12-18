#!/usr/bin/env node
'use strict';
// T941: client list visibility, against the REAL Coach page, the Auth and Firestore emulators and the repository rules.
// Synthetic data only; nothing outside 127.0.0.1. A fleet of 64 client shapes (see CASES) must be listed, searchable and open,
// and a change stored on the device but never sent must not be able to hide one (T951).
//   NODE_PATH=<dir with playwright>/node_modules node scripts/coach-client-list-e2e.cjs [--out results.json]
// COACH_HTML=<path> serves another version of the page; VDSEN_CHROMIUM=<exe> picks the browser binary.
// COACH_PREVIOUS=<path> opens that earlier page first, so the current one starts on the cache it left on the device.
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const repo = path.resolve(__dirname, '..');
const PROJECT = 'demo-vdsen-list';
const JAR_NAME = 'cloud-firestore-emulator-v1.19.8.jar';
const JAR_SHA256 = '9d43599ed6151199e8d604dc87fac51218e49e5f3a48519b1ae560bbe5e3382d';
const JAR_URL = 'https://storage.googleapis.com/firebase-preview-drop/emulator/' + JAR_NAME;
const TEST_PACKAGES = ['firebase-admin@13.10.0', 'firebase-tools@13.35.1', 'firebase@10.12.0', 'esbuild@0.25.10', 'tailwindcss@3.4.17'];
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const outFile = arg('out', null);
// Test aid for RED/GREEN demonstrations: COACH_HTML=<path> serves another version of the Coach page (default: the working tree).
const COACH_FILE = process.env.COACH_HTML || path.join(repo, 'vdsen-coach.html');
const results = [];
const check = (id, pass, note) => { results.push({ id, pass: !!pass, note: note || '' }); console.log((pass ? 'PASS ' : 'FAIL ') + id + (note ? ' — ' + note : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const portOpen = p => new Promise(res => { const s = net.connect({ host: '127.0.0.1', port: p }); const d = v => { s.destroy(); res(v); }; s.setTimeout(500, () => d(false)); s.once('connect', () => d(true)); s.once('error', () => d(false)); });

let runtime = null; const procs = [];
function browserRuntime() {
  try { return require('playwright'); } catch (e) { return null; }
}
async function ensureJar() {
  const cached = path.join(os.homedir(), '.cache', 'firebase', 'emulators', JAR_NAME);
  if (fs.existsSync(cached) && sha256(cached) === JAR_SHA256) return cached;
  const target = path.join(runtime, JAR_NAME);
  // Downloaded by a child WITHOUT NODE_USE_ENV_PROXY (the public bucket rejects the sandbox proxy's injected credentials); sha256-verified below.
  const env = Object.assign({}, process.env); delete env.NODE_USE_ENV_PROXY;
  const r = spawnSync(process.execPath, ['-e', "fetch(process.argv[1]).then(async r=>{if(!r.ok){console.error('HTTP '+r.status);process.exit(1)}require('fs').writeFileSync(process.argv[2],Buffer.from(await r.arrayBuffer()))})", JAR_URL, target], { env, encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(target)) throw new Error('Emulator download failed: ' + (r.stderr || '').trim().slice(0, 120));
  if (sha256(target) !== JAR_SHA256) throw new Error('Firestore Emulator JAR checksum mismatch');
  return target;
}
async function waitPort(p, what) { for (let i = 0; i < 200; i++) { if (await portOpen(p)) return; await sleep(250); } throw new Error(what + ' did not start on ' + p); }

async function startEmulators() {
  const ports = { fs: await freePort(), auth: await freePort(), hub: await freePort() };
  const jar = await ensureJar();
  procs.push(spawn('java', ['-Duser.language=en', '-Duser.country=US', '-jar', jar, '--host', '127.0.0.1', '--port', String(ports.fs), '--project_id', PROJECT, '--rules', path.join(repo, 'firestore.rules'), '--single_project_mode'],
    { cwd: repo, stdio: ['ignore', fs.openSync(path.join(runtime, 'fs.out'), 'w'), fs.openSync(path.join(runtime, 'fs.err'), 'w')] }));
  await waitPort(ports.fs, 'Firestore Emulator');
  fs.writeFileSync(path.join(runtime, 'firebase.json'), JSON.stringify({ emulators: { auth: { host: '127.0.0.1', port: ports.auth }, hub: { host: '127.0.0.1', port: ports.hub }, ui: { enabled: false }, singleProjectMode: true } }));
  procs.push(spawn(process.execPath, [path.join(runtime, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js'), 'emulators:start', '--only', 'auth', '--project', PROJECT, '--config', path.join(runtime, 'firebase.json')],
    { cwd: runtime, env: Object.assign({}, process.env, { CI: 'true', FIREBASE_CLI_DISABLE_UPDATE_CHECK: 'true' }), stdio: ['ignore', fs.openSync(path.join(runtime, 'auth.out'), 'w'), fs.openSync(path.join(runtime, 'auth.err'), 'w')] }));
  await waitPort(ports.auth, 'Auth Emulator');
  return ports;
}
async function stopAll() {
  for (const p of procs.splice(0)) { try { p.kill('SIGTERM'); await Promise.race([new Promise(r => p.once('exit', r)), sleep(6000)]); if (p.exitCode === null) p.kill('SIGKILL'); } catch (e) { /* ignore */ } }
}
async function signUp(authPort, email, password) {
  const r = await fetch('http://127.0.0.1:' + authPort + '/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const j = await r.json(); if (!j.localId) throw new Error('signUp failed ' + JSON.stringify(j)); return j.localId;
}

// Local replacements for the CDN assets (see header). Returns { local(url), css }.
function buildStaticAssets() {
  const cli = (rel, args, opts) => spawnSync(process.execPath, [path.join(runtime, 'node_modules', ...rel.split('/'))].concat(args), opts), out = path.join(runtime, 'sdk');
  fs.mkdirSync(out, { recursive: true });
  spawnSync(process.execPath, [path.join(runtime, 'node_modules', 'esbuild', 'install.js')], { stdio: 'ignore' });
  for (const [f, mod] of [['e-app.js', 'firebase/app'], ['e-auth.js', 'firebase/auth'], ['e-fs.js', 'firebase/firestore'], ['e-storage.js', 'firebase/storage']]) fs.writeFileSync(path.join(runtime, f), "export * from '" + mod + "';\n");
  let r = cli('esbuild/bin/esbuild', [path.join(runtime, 'e-app.js'), path.join(runtime, 'e-auth.js'), path.join(runtime, 'e-fs.js'), path.join(runtime, 'e-storage.js'), '--bundle', '--format=esm', '--splitting', '--platform=browser', '--minify', '--outdir=' + out], { cwd: runtime, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('esbuild failed: ' + (r.stderr || '').slice(0, 300));
  fs.writeFileSync(path.join(runtime, 'tw-in.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
  r = cli('tailwindcss/lib/cli.js', ['-i', path.join(runtime, 'tw-in.css'), '-o', path.join(runtime, 'tw.css'), '--content', path.join(repo, 'vdsen-coach.html')], { cwd: runtime, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('tailwind build failed: ' + (r.stderr || '').slice(0, 300));
  // T1087: drift gate for the committed static stylesheet, built with the same pinned Tailwind (3.4.17) this run installed.
  const drift = spawnSync(process.execPath, [path.join(repo, 'scripts', 'build', 'build-coach-tailwind.cjs'), '--check'], { cwd: repo, encoding: 'utf8', env: Object.assign({}, process.env, { VDSEN_TAILWIND_CLI: path.join(runtime, 'node_modules', 'tailwindcss', 'lib', 'cli.js') }) });
  check('tailwind-estatico:sin-deriva', drift.status === 0, drift.status === 0 ? (drift.stdout || '').trim().split('\n').pop() : ((drift.stderr || '') + (drift.stdout || '')).slice(-300));
  const names = { 'firebase-app.js': 'e-app.js', 'firebase-auth.js': 'e-auth.js', 'firebase-firestore.js': 'e-fs.js', 'firebase-storage.js': 'e-storage.js' };
  const base = 'https://www.gstatic.com/firebasejs/10.12.0/';
  const local = url => {
    if (url.startsWith(base)) { const n = url.slice(base.length).split('?')[0], f = names[n] || (/^chunk-[A-Za-z0-9]+\.js$/.test(n) ? n : null); if (f && fs.existsSync(path.join(out, f))) return { body: fs.readFileSync(path.join(out, f)), contentType: 'text/javascript' }; }
    if (/^https:\/\/(cdn\.tailwindcss\.com|cdnjs\.cloudflare\.com)/.test(url)) return { body: '', contentType: 'text/javascript' };
    if (/^https:\/\/fonts\.googleapis\.com/.test(url)) return { body: '', contentType: 'text/css' };
    if (/^https:\/\/fonts\.gstatic\.com/.test(url)) return { body: '', contentType: 'font/woff2' };
    return null;
  };
  return { local, css: fs.readFileSync(path.join(runtime, 'tw.css'), 'utf8') };
}

// In-memory patch of the Coach page: a demo project wired to the local emulators; the repository file is not touched.
function patchHtml(html, ports, css) {
  let h = html; const rep = (a, b) => { if (!h.includes(a)) throw new Error('patch anchor missing: ' + a); h = h.replace(a, () => b); };
  if (h.includes('<script src="https://cdn.tailwindcss.com"></script>')) rep('<script src="https://cdn.tailwindcss.com"></script>', '<style>' + css + '</style>');
  else if (h.includes('<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">')) { /* T1087: the page is served with the COMMITTED static stylesheet, so this run exercises the real file */ }
  else throw new Error('tailwind patch anchor missing');
  rep('import { getAuth, signOut,', 'import { getAuth, connectAuthEmulator, signOut,');
  rep('persistentLocalCache, getFirestore, doc,', 'persistentLocalCache, getFirestore, connectFirestoreEmulator, doc,');
  rep('projectId: "vdsen-ecosistema"', 'projectId: "' + PROJECT + '"');
  rep('authDomain: "vdsen-ecosistema.firebaseapp.com"', 'authDomain: "' + PROJECT + '.firebaseapp.com"');
  const anchor = '// Persistencia robusta:';
  rep(anchor, 'if (!/^demo-/.test(firebaseConfig.projectId)) throw new Error("E2E guard");\n  connectAuthEmulator(auth, "http://127.0.0.1:' + ports.auth
    + '", { disableWarnings: true });\n  connectFirestoreEmulator(db, "127.0.0.1", ' + ports.fs + ');\n  ' + anchor);
  return h;
}

const iso = daysAgo => new Date(Date.now() - daysAgo * 864e5).toISOString();
const planOf = (coach, client) => ({ coachId: coach, clientId: client, weeks: 6, daysPerWeek: 1, status: 'active', createdAt: iso(20), updatedAt: iso(20),
  days: [{ dayIndex: 0, label: 'Día', exercises: [{ exerciseName: 'Ejercicio sintético', prescriptionExerciseId: client + '-p0', sets: [{ setIndex: 0, repsTarget: 8, rirTarget: 2 }] }] }] });
const logOf = (planId, daysAgo) => ({ planId, currentWeek: 1, updatedAt: iso(daysAgo), entries: { log_1_0_0_s0: { carga: 50, reps: 8, unit: 'KG', done: true, ts: Date.now() - daysAgo * 864e5 }, done_1_0: true } });

// id, display name, what makes it special, extra client fields, extra documents (path → data).
function CASES(coach) {
  const base = (id, name, extra) => Object.assign({ coachId: coach, role: 'client', displayName: name, email: id + '@e2e.invalid', activePlanId: 'P-' + id }, extra || {});
  return [
    { id: 'c01', label: 'plan activo', client: base('c01', 'Mateo Prueba') },
    { id: 'c02', label: 'sin clasificación comercial', client: base('c02', 'Nora Sinclase') },
    { id: 'c03', label: 'clasificación pendiente', client: base('c03', 'Óscar Pendiente') , docs: { 'advisory/c03': { coachId: coach } } },
    { id: 'c04', label: 'activo sin vigencia', client: base('c04', 'Pía Sinvigencia'), docs: { 'advisory/c04': { coachId: coach, status: 'active' } } },
    { id: 'c05', label: 'vigencia vencida', client: base('c05', 'Quique Vencido'), docs: { 'advisory/c05': { coachId: coach, status: 'active', validUntil: '2020-01-01' } } },
    { id: 'c06', label: 'renovación pendiente', client: base('c06', 'Rosa Renovar'), docs: { 'renewals/r06': { coachId: coach, clientId: 'c06', sentAt: Date.now() - 864e5 } } },
    { id: 'c07', label: 'con historial', client: base('c07', 'Saúl Historial'), logDaysAgo: 2 },
    { id: 'c08', label: 'integrado en el motor', client: base('c08', 'Tere Integrada', { engineIntegration: { status: 'AUTHORIZED_VERIFIED' } }), logDaysAgo: 1 },
    { id: 'c09', label: 'nombres y apellidos compuestos', client: base('c09', 'María de los Ángeles  Núñez Ibáñez') },
    { id: 'c10', label: 'coincidencia parcial', client: base('c10', 'Mateo Prueba Segundo') },
    { id: 'c11', label: 'archivado y reactivado', client: base('c11', 'Ulises Reactivado', { archived: false, archivedAt: iso(30) }) },
    { id: 'c12', label: 'documentos opcionales ausentes', client: { coachId: coach, role: 'client' }, noPlan: true },
    { id: 'c13', label: 'datos con forma antigua', client: base('c13', 'Vera Antigua', { phone: 5215500000013 }), brokenLog: true,
      docs: { 'plans/P-c13': { coachId: coach, clientId: 'c13', weeks: 'seis', days: {}, daysPerWeek: null } } },
    { id: 'c14', label: 'plan que ya no existe', client: base('c14', 'Wendy Sinplan', { activePlanId: 'P-GONE' }), noPlan: true },
    { id: 'c15', label: 'archivado', client: base('c15', 'Ximena Archivada', { archived: true }) },
    // A representative fleet: repeated names, partial names, aliases, old documents, no optional data.
    { id: 'c16', label: 'nombre repetido', client: base('c16', 'Gemelo Ruiz') },
    { id: 'c17', label: 'nombre repetido', client: base('c17', 'Gemelo Ruiz') },
    ...Array.from({ length: 47 }, (_, i) => {
      const id = 'f' + String(i + 1).padStart(2, '0'), first = ['Iker', 'Luz', 'Paz', 'Noe', 'Abril', 'Kai'][i % 6];
      const extra = i % 9 === 4 ? { activePlanId: null } : i % 11 === 5 ? { email: undefined, nickname: first + 'o' } : {};
      const client = base(id, first + ' Flota ' + (i + 1), extra);
      for (const k of Object.keys(client)) if (client[k] === undefined) delete client[k];
      return { id, label: 'flota', client, noPlan: i % 9 === 4, logDaysAgo: i % 7 === 0 ? i % 5 + 1 : 0 };
    }),
  ];
}

async function main() {
  const pw = browserRuntime();
  if (!pw) { console.log('BROWSER_E2E_BLOCKED_NO_RUNTIME (Playwright not resolvable; set NODE_PATH)'); return 2; }
  const reused = process.env.VDSEN_TEST_RUNTIME || '';
  runtime = reused || fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vdsen-list-'));
  const inst = reused ? { status: 0 } : spawnSync('npm', ['install', '--prefix', runtime, '--no-save', '--no-package-lock', '--no-audit', '--no-fund', '--ignore-scripts', ...TEST_PACKAGES], { stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
  if (inst.status !== 0) throw new Error('installing test packages failed');
  const ports = await startEmulators();
  const assets = buildStaticAssets();
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + ports.fs; process.env.GCLOUD_PROJECT = PROJECT; process.env.METADATA_SERVER_DETECTION = 'none';
  for (const k of ['GOOGLE_APPLICATION_CREDENTIALS', 'FIREBASE_CONFIG', 'GOOGLE_CLOUD_PROJECT', 'FIREBASE_AUTH_EMULATOR_HOST']) delete process.env[k];
  const req = require('node:module').createRequire(path.join(runtime, 'noop.js'));
  const { initializeApp: initAdmin } = req('firebase-admin/app'), { getFirestore: adminFs } = req('firebase-admin/firestore');
  const PASS = 'E2e-pass-123', email = 'coach-list@e2e.invalid';
  const uid = await signUp(ports.auth, email, PASS);
  const adb = adminFs(initAdmin({ projectId: PROJECT }, 'list-seed'));
  await adb.doc('coaches/' + uid).set({ displayName: 'Coach', email, role: 'coach' });
  const cases = CASES(uid);
  for (const c of cases) {
    await adb.doc('clients/' + c.id).set(c.client);
    if (!c.noPlan) await adb.doc('plans/P-' + c.id).set(planOf(uid, c.id));
    if (c.logDaysAgo) { await adb.doc('logs/' + c.id).set(logOf('P-' + c.id, c.logDaysAgo)); await adb.doc('logs/' + c.id + '/mesos/P-' + c.id).set(logOf('P-' + c.id, c.logDaysAgo)); }
    if (c.brokenLog) await adb.doc('logs/' + c.id).set({ planId: 'P-' + c.id, currentWeek: 'uno', entries: { log_1_0_0_s0: null, ci_sem_1: 'texto' } });
    for (const [p, data] of Object.entries(c.docs || {})) await adb.doc(p).set(data);
  }

  const chromium = pw.chromium;
  const browser = await chromium.launch(process.env.VDSEN_CHROMIUM ? { executablePath: process.env.VDSEN_CHROMIUM } : {});
  const http = require('node:http'), MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
  let servedCoach = COACH_FILE;
  const appServer = http.createServer((rq, rs) => {
    const u = decodeURIComponent(new URL(rq.url, 'http://x').pathname);
    if (u === '/previous.html' && process.env.COACH_PREVIOUS) { rs.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); return rs.end(patchHtml(fs.readFileSync(process.env.COACH_PREVIOUS, 'utf8'), ports, assets.css)); }
    const isCoach = u === '/' || u === '/vdsen-coach.html' || u === '/coach';
    const f = isCoach ? servedCoach : u === '/cliente' ? path.join(repo, 'vdsen-cliente.html') : path.join(repo, u);
    if ((!isCoach && !f.startsWith(repo)) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { rs.writeHead(404); return rs.end(); }
    let body = fs.readFileSync(f); if (isCoach) body = Buffer.from(patchHtml(body.toString('utf8'), ports, assets.css));
    // In production the worker leaves Firestore and Auth alone by host name; here they are other ports of 127.0.0.1.
    if (u === '/sw.js') body = Buffer.from(body.toString('utf8').replace("if (req.method !== 'GET') return;", "if (req.method !== 'GET') return;\n  if (['" + ports.fs + "', '" + ports.auth + "'].includes(url.port)) return;"));
    rs.writeHead(200, { 'content-type': MIME[isCoach ? '.html' : path.extname(f) || '.html'] || 'application/octet-stream', 'cache-control': 'no-store' }); rs.end(body);
  });
  await new Promise(r => appServer.listen(0, '127.0.0.1', r)); const APP = 'http://127.0.0.1:' + appServer.address().port;

  // Every request outside 127.0.0.1 is answered locally; the direct server read goes to the emulator with the same token.
  const answerLocally = async route => {
    const url = route.request().url(); if (/^data:|^blob:/.test(url)) return route.continue();
    if (url.startsWith('https://firestore.googleapis.com/v1/')) {
      const rq = route.request(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
      if (rq.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = await fetch('http://127.0.0.1:' + ports.fs + url.slice('https://firestore.googleapis.com'.length), { method: rq.method(), headers: { authorization: rq.headers().authorization || '', 'content-type': 'application/json' }, body: rq.postData() || undefined });
      return route.fulfill({ status: r.status, headers: Object.assign({ 'content-type': 'application/json' }, cors), body: await r.text() });
    }
    const l = assets.local(url); if (l) return route.fulfill({ status: 200, contentType: l.contentType, headers: { 'access-control-allow-origin': '*' }, body: l.body });
    return route.abort();
  };

  for (const [screen, viewport] of [['escritorio', { width: 1280, height: 800 }], ['movil', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport, serviceWorkers: 'block' });
    await ctx.route(u => u.protocol !== 'http:' || u.hostname !== '127.0.0.1', answerLocally);
    let writesStuck = false;
    await ctx.route(u => u.hostname === '127.0.0.1' && u.port === String(ports.fs) && /\/Write\/channel/.test(u.pathname), route => writesStuck ? route.abort() : route.continue());
    const p = await ctx.newPage(); p.setDefaultTimeout(30000); const errors = []; p.on('pageerror', e => errors.push(e.message));
    const previous = process.env.COACH_PREVIOUS ? '/previous.html' : '';
    await p.goto(APP + (previous || '/vdsen-coach.html')); await p.fill('#loginEmail', email); await p.fill('#loginPass', PASS); await p.click('#loginBtn');
    if (previous) {
      // The earlier page may show an error for the odd record; it only has to leave its cache behind.
      await p.waitForFunction(() => document.querySelector('#clientList ._client-row') || /Error al cargar/.test((document.getElementById('clientList') || {}).textContent || ''), null, { timeout: 30000 });
      console.log('PREVIA', await p.evaluate(() => (/Error al cargar.{0,80}/.exec(document.getElementById('clientList').textContent) || [document.querySelectorAll('#clientList ._client-row').length + ' filas'])[0]));
      await p.goto(APP + '/vdsen-coach.html'); errors.length = 0;
    }
    await p.waitForFunction(() => document.querySelector('#clientList ._client-row') || /Error al cargar/.test((document.getElementById('clientList') || {}).textContent || ''), null, { timeout: 30000 }).catch(() => {});
    const listed = () => p.$$eval('#clientList ._client-row', rows => rows.map(r => ({ id: (r.innerHTML.match(/showClientDetail\('([^']+)'\)/) || [])[1], shown: r.style.display !== 'none' })));
    const shown = async () => (await listed()).filter(r => r.shown).map(r => r.id).sort();
    const listError = await p.evaluate(() => (/Error al cargar[^<]*/.exec(document.getElementById('clientList').textContent) || [''])[0]);
    check(screen + ':lista-carga', !listError && (await listed()).length === cases.length, listError || (await listed()).length + ' filas de ' + cases.length);
    await p.evaluate(() => window.showSection && window.showSection('clientes'));
    const expectAll = cases.filter(c => c.client.archived !== true).map(c => c.id).sort();
    const all = await shown();
    check(screen + ':todos-sin-archivados', JSON.stringify(all) === JSON.stringify(expectAll), 'faltan ' + expectAll.filter(x => !all.includes(x)) + ' · sobran ' + all.filter(x => !expectAll.includes(x)));
    const search = async q => { await p.fill('#clientSearchInput', q); await p.evaluate(() => window._applyClientListFilters()); return shown(); };
    for (const [q, want] of [['mat', ['c01', 'c10']], ['MATEO', ['c01', 'c10']], ['  mateo   prueba ', ['c01', 'c10']], ['nunez', ['c09']], ['angeles ibanez', ['c09']], ['oscar', ['c03']], ['segundo mateo', ['c10']]]) {
      const got = await search(q);
      check(screen + ':buscar "' + q + '"', JSON.stringify(got) === JSON.stringify(want), 'obtuvo ' + (got.join(',') || 'nada'));
    }
    await search('');
    const has = await p.evaluate(() => !!document.querySelector('[data-client-filter="archived"]'));
    if (has) { await p.evaluate(() => window._setClientListFilter('archived')); const got = await shown(); check(screen + ':filtro-archivados', JSON.stringify(got) === '["c15"]', got.join(',')); await p.evaluate(() => window._setClientListFilter('all')); }
    else check(screen + ':filtro-archivados', false, 'no existe el filtro');
    await search('zzzz');
    check(screen + ':sin-resultados-con-salida', await p.evaluate(() => !!document.querySelector('#clientListEmptyFilter button') && document.getElementById('clientListEmptyFilter').style.display !== 'none'), '');
    await search('');
    check(screen + ':muestra-cuantos', await p.evaluate(n => new RegExp('\\b' + n + '\\b.*de.*\\b' + n + '\\b').test((document.getElementById('clientListCount') || {}).textContent || ''), expectAll.length), '');
    const failed = [];
    for (const c of cases) {
      const r = await p.evaluate(async id => {
        const body = () => document.getElementById('modalClientBody');
        const done = window.showClientDetail(id).then(() => 'ok', e => 'error: ' + e.message);
        const outcome = await Promise.race([done, new Promise(res => setTimeout(() => res('sin terminar'), 15000))]);
        const text = body().textContent; document.getElementById('clientModal').style.display = 'none';
        return { outcome, bad: /no encontr|No se pudo abrir|Cargando datos/.test(text), title: document.getElementById('modalClientName').textContent };
      }, c.id);
      if (r.outcome !== 'ok' || r.bad) failed.push(c.id + ' ' + r.outcome + (r.bad ? ' (pantalla de fallo)' : ''));
    }
    check(screen + ':expedientes', !failed.length, failed.join(' | '));
    // Quick access on the home screen must not cut matches without saying so.
    await p.evaluate(() => window.showSection && window.showSection('inicio'));
    await p.fill('#inicioQuickSearch', 'e2e'); await p.evaluate(() => window._renderInicioQuickSearch && window._renderInicioQuickSearch('e2e'));
    const quick = await p.evaluate(() => ({ n: document.querySelectorAll('#inicioQuickResults button[onclick*="showClientDetail"]').length, text: document.getElementById('inicioQuickResults').textContent }));
    check(screen + ':acceso-rapido-avisa-recorte', quick.n >= expectAll.length || /\bde\s+\d+/.test(quick.text), quick.n + ' de ' + expectAll.length);
    // Offline and back: the list says it is not confirmed by the server, and recovers without a reload.
    await ctx.setOffline(true); await p.evaluate(() => window.showSection('clientes'));
    const offline = await p.waitForFunction(() => /sin confirmar|sin conexi|No se pudo/i.test(document.getElementById('clientes').textContent), null, { timeout: 25000 }).then(() => true, () => false);
    check(screen + ':sin-conexion-avisa', offline, '');
    await ctx.setOffline(false);
    const back = await p.waitForFunction(n => document.querySelectorAll('#clientList ._client-row').length === n && !/sin confirmar|sin conexi/i.test(document.getElementById('clientes').textContent), cases.length, { timeout: 40000 }).then(() => true, () => false);
    check(screen + ':vuelve-la-conexion', back, '');
    // A second tab on the same browser profile lists the same clients.
    const p2 = await ctx.newPage(); p2.setDefaultTimeout(30000); await p2.goto(APP + '/vdsen-coach.html');
    const second = await p2.waitForFunction(n => document.querySelectorAll('#clientList ._client-row').length === n, cases.length, { timeout: 40000 }).then(() => true, () => false);
    check(screen + ':otra-pestana', second, '');
    await p2.close();
    // The diagnosis says at which step a record stops showing.
    await p.evaluate(() => window.showSection('clientes'));
    const diagnosis = async q => { await p.fill('#clientSearchInput', q); await p.evaluate(() => { window._applyClientListFilters(); document.getElementById('clientListDiag').textContent = ''; return window._diagnoseClientList && window._diagnoseClientList(); }); return p.evaluate(() => (document.getElementById('clientListDiag') || {}).textContent || ''); };
    const d1 = await diagnosis('ximena'); check(screen + ':diagnostico-archivado', new RegExp('En el servidor: ' + cases.length).test(d1) && /Archivados/.test(d1), d1.slice(0, 160));
    const report = await p.evaluate(async () => { let t = ''; navigator.clipboard.writeText = x => { t = x; return Promise.resolve(); }; await window._copyClientDiagnosis(); return t; });
    check(screen + ':diagnostico-copiable-sin-datos', /servidor \(lectura directa\): \d+/.test(report) && !/@|Mateo|Ximena|Flota|c0\d/.test(report), report.split('\n').slice(0, 6).join(' / '));
    await adb.doc('clients/zz-' + screen).set({ coachId: uid, role: 'client', displayName: 'Zoe Nueva ' + screen });
    const d2 = await diagnosis('zoe'); check(screen + ':diagnostico-falta-en-lista', /no en la lista/.test(d2), d2.slice(0, 160));
    await adb.doc('clients/zz-' + screen).delete(); await p.fill('#clientSearchInput', '');
    // T951: a change stored on the device and never sent hides a client; the page notices and reads from the server.
    await p.goto(APP + '/vdsen-coach.html');
    await p.waitForFunction(() => /coincide con el servidor/.test((document.getElementById('clientListFreshness') || {}).textContent || ''), null, { timeout: 40000 });
    check(screen + ':verificada-contra-servidor', true, await p.evaluate(() => document.getElementById('clientListFreshness').textContent));
    writesStuck = true;
    await p.evaluate(async () => { const base = 'https://www.gstatic.com/firebasejs/10.12.0/'; const fsm = await import(base + 'firebase-firestore.js'), appm = await import(base + 'firebase-app.js'); fsm.deleteDoc(fsm.doc(fsm.getFirestore(appm.getApp()), 'clients', 'c01')); });
    await sleep(1000); await p.reload();
    const healed = await p.waitForFunction(n => document.querySelectorAll('#clientList ._client-row').length === n && /lectura directa/.test(document.getElementById('clientListFreshness').textContent), cases.length, { timeout: 60000 }).then(() => true, () => false);
    check(screen + ':cambio-sin-enviar-no-oculta', healed && (await shown()).includes('c01'), await p.evaluate(() => document.querySelectorAll('#clientList ._client-row').length + ' filas · ' + document.getElementById('clientListFreshness').textContent));
    check(screen + ':el-servidor-conserva-la-ficha', (await adb.doc('clients/c01').get()).exists, '');
    const kept = await p.evaluate(() => window.VDSENCoachClientList.countPendingWrites(indexedDB, window.__E2E_PROJECT || 'demo-vdsen-list'));
    check(screen + ':no-borra-lo-pendiente', kept >= 1, 'pendientes ' + kept);
    const opened = await p.evaluate(async () => { await window.showClientDetail('c01'); const t = document.getElementById('modalClientBody').textContent; document.getElementById('clientModal').style.display = 'none'; return !/no encontr|No se pudo abrir/.test(t); });
    check(screen + ':expediente-tras-reparar', opened, '');
    // Back to the stored copy on purpose: the difference is still announced, with the name and a way to open it.
    await p.evaluate(() => window._setServerReads(false));
    const announced = await p.waitForFunction(() => /no coincide con el servidor/.test((document.getElementById('clientListWarning') || {}).textContent || '') && /Mateo Prueba/.test(document.getElementById('clientListWarning').textContent), null, { timeout: 60000 }).then(() => true, () => false);
    check(screen + ':avisa-la-diferencia', announced, '');
    writesStuck = false;
    check(screen + ':sin-errores-de-pagina', !errors.length, errors.slice(0, 3).join(' | '));
    await ctx.close();
  }
  // The client app's service worker (scope "/") is installed on the same phone: an update must still reach the Coach.
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.route(u => u.protocol !== 'http:' || u.hostname !== '127.0.0.1', answerLocally);
    const p = await ctx.newPage(); p.setDefaultTimeout(40000);
    servedCoach = process.env.COACH_PREVIOUS || COACH_FILE;
    await p.goto(APP + '/vdsen-coach.html'); await p.fill('#loginEmail', email); await p.fill('#loginPass', PASS); await p.click('#loginBtn');
    await p.waitForFunction(() => document.querySelector('#clientList ._client-row'));
    const installed = await p.evaluate(async () => { await navigator.serviceWorker.register('/sw.js?build=e2e'); await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller; }).catch(e => String(e.message));
    await p.reload(); await p.waitForFunction(() => document.querySelector('#clientList ._client-row'));
    servedCoach = COACH_FILE; await p.reload();
    const updated = await p.waitForFunction(n => document.querySelectorAll('#clientList ._client-row').length === n && /v\d+dic/.test(document.getElementById('clientListFreshness').textContent), 64, { timeout: 40000 }).then(() => true, () => false);
    const controlled = await p.evaluate(() => !!navigator.serviceWorker.controller);
    const state = updated ? '' : await p.evaluate(() => document.querySelectorAll('#clientList ._client-row').length + ' filas · ' + (document.getElementById('clientListFreshness') || {}).textContent + ' · ' + (document.getElementById('clientList') || {}).textContent.slice(0, 90));
    check('service-worker:la-actualizacion-llega', updated && controlled, 'controlada ' + controlled + ' · control inmediato ' + installed + ' ' + state);
    await ctx.close();
  }
  await browser.close(); appServer.close();
  const failed = results.filter(r => !r.pass);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' PASS');
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  return failed.length ? 1 : 0;
}

main().then(async code => { await stopAll(); try { if (!process.env.VDSEN_TEST_RUNTIME) fs.rmSync(runtime, { recursive: true, force: true }); } catch (e) { /* temp dir */ } process.exit(code); },
  async err => { console.error(err.stack || err.message); await stopAll(); process.exit(1); });
