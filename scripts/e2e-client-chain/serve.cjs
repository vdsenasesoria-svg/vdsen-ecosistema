// LOCAL-ONLY E2E server: serves the REAL Client (vdsen-cliente.html from the worktree in argv[2]) wired to the LOCAL Firebase Auth + Firestore EMULATORS, and exposes the REAL
// production handler of /api/autonomous-progression-trigger (api/autonomous-progression-trigger.js makeHandler) backed by the Admin SDK against the same emulators.
// Nothing remote is contacted (demo project; apiKey is a placeholder). The file on disk is never modified; every patch is in memory.
//   node scripts/e2e-client-chain/serve.cjs [worktree] [port]   (needs the Firebase Auth + Firestore emulators on 9099 / 8085, project demo-vdsen-client-e2e)
const AUTH_PORT = 9099, FS_PORT = 8085, PROJECT = 'demo-vdsen-client-e2e';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + FS_PORT; process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:' + AUTH_PORT; process.env.GCLOUD_PROJECT = PROJECT;
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..', '..')), PORT = Number(process.argv[3] || 5199), GS = 'https://www.gstatic.com/firebasejs/10.12.0/';
const admin = require(path.join(root, 'node_modules', 'firebase-admin'));
const app = admin.initializeApp({ projectId: PROJECT }, 'client-e2e-server');
const db = admin.firestore(app), auth = admin.auth(app);
const realExecutor = require(path.join(root, 'api', '_autonomousProgression.js'));
const helper = require(path.join(root, 'tests', 'helpers', 't699-synthetic-executor.js'));
let selectedExecutor = realExecutor;
if (process.env.E2E_SYNTHETIC_PILOT === '1') {
  // The test driver owns this demo-only fence; neither request body nor athlete can create it.
  if (PROJECT !== 'demo-vdsen-client-e2e' || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8085') throw new Error('DEMO_EMULATOR_REQUIRED');
  selectedExecutor = { ...realExecutor, async processProgression(input) {
    const raw = fs.readFileSync(path.join(require('os').tmpdir(), 'vdsen-client-e2e-creds.json'), 'utf8');
    const fixtures = Object.values(JSON.parse(raw).who || {});
    const fence = (await db.doc('releaseControl/numericPilot').get()).data();
    const fixture = fixtures.find(f => f.uid === input.clientId && f.planId === input.planId);
    if (!fixture || !fence || fence.enabled !== true || fence.uid !== fixture.uid || fence.planId !== fixture.planId ||
        fence.pid !== fixture.pids[0] || !fence.pid || fence.pid === '*') return realExecutor.processProgression(input);
    const window = Object.fromEntries(['schema', 'mode', 'uid', 'planId', 'pid', 'runtimeSha', 'operationId', 'startsAt', 'expiresAt'].map(k => [k, fence[k]]));
    return helper.createSyntheticExecutor(window, { validateTime: true }).processProgression(input);
  } };
}
if (process.env.E2E_HISTORICAL_FIXTURE === '1') {
  // Only the local sandbox may compose the multi-exercise historical engine.
  if (PROJECT !== 'demo-vdsen-client-e2e' || process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8085') throw new Error('DEMO_EMULATOR_REQUIRED');
  selectedExecutor = { ...realExecutor, async processProgression(input) {
    const raw = fs.readFileSync(path.join(require('os').tmpdir(), 'vdsen-client-e2e-creds.json'), 'utf8');
    const fixture = Object.values(JSON.parse(raw).who || {}).find(f => f.uid === input.clientId && f.planId === input.planId);
    if (!fixture || !Array.isArray(fixture.pids) || !fixture.pids.length) return realExecutor.processProgression(input);
    const scoped = await helper.createHistoricalFixture(db, fixture.uid, fixture.planId, fixture.pids);
    return scoped.executor.processProgression({ ...input, db: scoped.db });
  } };
}
let trigger = (process.env.E2E_SYNTHETIC_PILOT === '1' || process.env.E2E_HISTORICAL_FIXTURE === '1')
  ? helper.createSyntheticTrigger(selectedExecutor, require(path.join(root, 'api', '_autonomousProgressionSweep.js')))
  : require(path.join(root, 'api', 'autonomous-progression-trigger.js'));
if (process.env.E2E_TRACE_AUTHORITY === '1') {
  // Optional demo-only diagnostics: wraps the real executor and cannot grant authority.
  const contract = require(path.join(root, 'api', '_numericPilotContract.js'));
  const consumer = require(path.join(root, 'assets', 'progression-application-consumer.js'));
  const traced = { ...selectedExecutor, async processProgression(input) {
    const inspect = async () => {
      const [cl, meso, release] = await Promise.all([db.doc('clients/' + input.clientId).get(),
        db.doc('logs/' + input.clientId + '/mesos/' + input.planId).get(), db.doc('releaseControl/autonomousProgression').get()]);
      const client = cl.data() || {}, data = meso.data() || {}, fence = release.data() || {};
      const coach = client.coachId ? (await db.doc('coaches/' + client.coachId).get()).data() : null;
      const pending = Object.values(data.progressionApplications || {}).filter(r => r && r.state === 'PENDING');
      return { planMatches: client.activePlanId === input.planId, pending: pending.length,
        pendingInCoachScope: pending.filter(r => consumer.inCanaryScope(coach && coach.autoApplyCanary, input.clientId, r.prescriptionExerciseId)).length,
        releaseEnabled: fence.enabled === true, releaseContainsUser: Array.isArray(fence.clientIds) && fence.clientIds.includes(input.clientId),
        coachEnabled: coach?.autoApplyCanary?.enabled === true, runtimeAuthorized: !!contract.runtimeAuthorization(process.env, Date.now()),
        overlays: Object.values(data.nextExposureOverlays || {}).filter(o => o && o.status === 'APPLIED').length };
    };
    const before = await inspect();
    const out = await selectedExecutor.processProgression(input);
    const after = await inspect();
    console.info(JSON.stringify({ event: 'E2E_AUTHORITY_TRACE', handlerEnabled: input.enabled === true,
      handlerNumericEnabled: input.numericApplyEnabled === true, before, outcome: out.status,
      applied: (out.applied || []).map(r => ({ written: r.written === true, reason: r.reason || null })), after }));
    return out;
  } };
  trigger = helper.createSyntheticTrigger(traced, require(path.join(root, 'api', '_autonomousProgressionSweep.js')));
}
const calls = [];
const sdkCache = new Map(); // Immutable, version-pinned SDK code only; never cache credentials, application data or API responses.
// E2E_ENABLED=0 -> the executor is DISARMED (202, zero writes); E2E_NUMERIC=0 -> materialize only (PENDING), never apply. Default: both ON (this is a local emulator, never production).
const handler = trigger.makeHandler({ db, verifyIdToken: (t) => auth.verifyIdToken(t), enabled: process.env.E2E_ENABLED !== '0', numericApplyEnabled: process.env.E2E_NUMERIC !== '0' });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };
const MOD = new RegExp('<script type="module">([\\s\\S]*?)<' + '/script>');
const CFG = /const firebaseConfig = (?:\{[\s\S]*?\}|window\.VDSEN_ENV\.firebase);/;   // T1239: the page takes its config from the build-decided VDSEN_ENV; the E2E swaps it for the demo project in memory
// Counting shim of the Firestore SDK (window.__fsc): reads, listeners, writes. Opt-in with E2E_COUNT_FS=1 (performance measurements only).
const FS_SHIM = [
  "import * as real from 'http://localhost:" + PORT + "/gs/firebase-firestore.js';",
  "export * from 'http://localhost:" + PORT + "/gs/firebase-firestore.js';",
  "const c = (window.__fsc = window.__fsc || { getDoc: 0, getDocs: 0, docsFromGetDocs: 0, onSnapshot: 0, activeListeners: 0, writes: 0, tx: 0 });",
  "c.timings = c.timings || [];",
  "export const getDoc = (...a) => { c.getDoc++; const t0 = performance.now(), p = real.getDoc(...a); const path = a[0] && a[0].path; return p.then((r) => { c.timings.push(['getDoc', path, Math.round(t0), Math.round(performance.now() - t0)]); return r; }, (e) => { c.timings.push(['getDoc!', path, Math.round(t0), Math.round(performance.now() - t0)]); throw e; }); };",
  "export const getDocs = (...a) => real.getDocs(...a).then((r) => { c.getDocs++; c.docsFromGetDocs += (r && r.size) || 0; return r; });",
  "export const onSnapshot = (...a) => { c.onSnapshot++; c.activeListeners++; const u = real.onSnapshot(...a); let done = false; return () => { if (!done) { done = true; c.activeListeners--; } return u(); }; };",
  // T595-B: per-write timeline (c.writeLog) and OPT-IN fault injection (window.__fsInject = { mesos|root: { delay: ms, fail: true } }). `delay` is added AFTER the real emulator ack
  // (a stand-in for server round-trip time); `fail` rejects WITHOUT sending anything, so a failed write never reaches the emulator. Inert unless window.__fsInject is set.
  "export const setDoc = (...a) => { c.writes++; const p = String((a[0] && a[0].path) || ''), kind = p.indexOf('/mesos/') >= 0 ? 'mesos' : (p.split('/').length === 2 ? 'root' : 'other');",
  "  const cfg = ((window.__fsInject || {})[kind]) || {}, rec = { kind, t0: performance.now(), tResolve: null, ok: null }; (c.writeLog = c.writeLog || []).push(rec);",
  "  const done = (ok) => { rec.tResolve = performance.now(); rec.ok = ok; };",
  "  if (cfg.fail) return new Promise((_, rj) => setTimeout(() => { done(false); rj(Object.assign(new Error('injected write failure'), { code: 'unavailable' })); }, cfg.delay || 0));",
  "  return real.setDoc(...a).then((v) => cfg.delay ? new Promise((res) => setTimeout(() => { done(true); res(v); }, cfg.delay)) : (done(true), v), (e) => { done(false); throw e; }); };",
  "export const updateDoc = (...a) => { c.writes++; return real.updateDoc(...a); };",
  "export const addDoc = (...a) => { c.writes++; return real.addDoc(...a); };",
  "export const runTransaction = (...a) => { c.tx++; return real.runTransaction(...a); };"
].join('\n');
const readBody = (q) => new Promise((resolve) => { let d = ''; q.on('data', (c) => d += c); q.on('end', () => resolve(d)); });

http.createServer(async (q, r) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/api/autonomous-progression-trigger') {
    const raw = await readBody(q); let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { /* handler rejects */ }
    const res = { code: 200, status(c) { this.code = c; return this; }, json(o) { calls.push({ at: new Date().toISOString(), method: q.method, status: this.code, body: o }); r.writeHead(this.code, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); } };
    try { return await handler({ method: q.method, headers: q.headers, body, query: {} }, res); } catch (e) { r.writeHead(500); return r.end('{"error":"E2E_SERVER_ERROR"}'); }
  }
  if (p === '/__fs.js') { r.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return r.end(FS_SHIM); }
  if (p === '/__driver.js') { r.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return r.end(fs.readFileSync(path.join(__dirname, 'driver.js'))); }
  if (p === '/__trigger-log') { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify(calls)); }
  if (p === '/__creds') { const who = new URL(q.url, 'http://x').searchParams.get('who'); const all = JSON.parse(fs.readFileSync(path.join(require('os').tmpdir(), 'vdsen-client-e2e-creds.json'), 'utf8')); r.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return r.end(JSON.stringify(who ? all.who[who] : { coachUid: all.coachUid, names: Object.keys(all.who) })); }   // synthetic emulator credentials only
  if (p.startsWith('/gs/')) {
    try {
      if (!sdkCache.has(p)) sdkCache.set(p, (async () => { const u = await fetch(GS + p.slice(4)); return { status: u.status, body: (await u.text()).split(GS).join('/gs/') }; })());
      const u = await sdkCache.get(p); if (u.status !== 200) sdkCache.delete(p);
      r.writeHead(u.status, { 'content-type': 'text/javascript' }); return r.end(u.body);
    }
    catch (e) { r.writeHead(502); return r.end('proxy err'); }
  }
  if (p === '/' || p === '/vdsen-cliente.html' || p === '/cliente') {   // /cliente = the production rewrite (the service worker precaches it)
    let html = fs.readFileSync(path.join(root, 'vdsen-cliente.html'), 'utf8');
    if (!CFG.test(html)) throw new Error('config block not found');
    html = html.replace(CFG, () => 'const firebaseConfig = { apiKey: "demo-key", authDomain: "' + PROJECT + '.firebaseapp.com", projectId: "' + PROJECT + '", storageBucket: "' + PROJECT + '.appspot.com", messagingSenderId: "0", appId: "1:0:web:0" };');
    html = html.split(GS).join('/gs/');
    html = html.replace(MOD, (m, code) => {
      let c = code.split("'/gs/").join("'http://localhost:" + PORT + "/gs/").split('"/gs/').join('"http://localhost:' + PORT + '/gs/');
      if (process.env.E2E_COUNT_FS === '1') c = c.split("'http://localhost:" + PORT + "/gs/firebase-firestore.js'").join("'http://localhost:" + PORT + "/__fs.js'");
      c = c.replace('import { getAuth,', 'import { connectAuthEmulator, getAuth,').replace('import { initializeFirestore,', 'import { connectFirestoreEmulator, disableNetwork, enableNetwork, initializeFirestore,');
      c = c.replace('const auth = getAuth(app);', 'const auth = getAuth(app); connectAuthEmulator(auth, "http://127.0.0.1:' + AUTH_PORT + '", { disableWarnings: true });');
      c = c.replace('const db = initializeFirestore(app, { localCache: persistentLocalCache() });', 'const db = initializeFirestore(app, { localCache: persistentLocalCache() }); connectFirestoreEmulator(db, "127.0.0.1", ' + FS_PORT + '); window.__net = { off: () => disableNetwork(db), on: () => enableNetwork(db) };');
      if (!/connectAuthEmulator\(auth/.test(c) || !/connectFirestoreEmulator\(db/.test(c)) throw new Error('emulator patch not applied');
      return '<script type="text/plain" id="clientModuleSrc">' + c.replace(/<\/script>/gi, '<\\/script>') + '</' + 'script>';
    });
    r.writeHead(200, { 'content-type': types['.html'], 'cache-control': 'no-store' }); return r.end(html);
  }
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end('nf'); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(PORT, 'localhost', () => console.log('ready ' + PORT));
