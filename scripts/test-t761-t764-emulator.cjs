#!/usr/bin/env node
'use strict';
// Dedicated emulator runner for T761 (full autonomous cycle) & T764 (concurrent 10-client cohort).
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const PROJECT = 'demo-vdsen-shadow';
const JAR_NAME = 'cloud-firestore-emulator-v1.19.8.jar';
const JAR_SHA256 = '9d43599ed6151199e8d604dc87fac51218e49e5f3a48519b1ae560bbe5e3382d';
const JAR_URL = 'https://storage.googleapis.com/firebase-preview-drop/emulator/' + JAR_NAME;
const TEST_PACKAGES = ['firebase@10.12.0', 'firebase-admin@13.10.0'];
const isWin = process.platform === 'win32';
const JAVA_LOCALE_ARGS = [
  '-Duser.language=en',
  '-Duser.country=US',
  '-Duser.variant=',
  '-Dfile.encoding=UTF-8'
];

let runtime = null, port = null, emulator = null;
const sha256 = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port: p } = server.address();
      server.close(() => resolve(p));
    });
  });
}

function portOpen(p) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port: p });
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function httpOk(p) {
  return new Promise(resolve => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/', timeout: 1000 },
      res => { res.resume(); resolve(res.statusCode === 200); });
    req.once('error', () => resolve(false));
    req.once('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function ensureJar() {
  const cached = path.join(os.homedir(), '.cache', 'firebase', 'emulators', JAR_NAME);
  if (fs.existsSync(cached) && sha256(cached) === JAR_SHA256) return cached;
  // CI runners start without the cache: download the pinned jar and verify it, as the canonical runner does.
  const target = path.join(runtime, JAR_NAME);
  const response = await fetch(JAR_URL);
  if (!response.ok) throw new Error('Emulator download failed: HTTP ' + response.status);
  fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  if (sha256(target) !== JAR_SHA256) throw new Error('Firestore Emulator JAR checksum mismatch.');
  return target;
}

function installTestPackages() {
  const r = spawnSync(isWin ? 'npm.cmd' : 'npm',
    ['install', '--prefix', runtime, '--no-save', '--no-package-lock', '--no-audit',
      '--no-fund', '--ignore-scripts', ...TEST_PACKAGES],
    { stdio: ['ignore', 'inherit', 'inherit'], shell: isWin });
  if (r.status !== 0) throw new Error('Installing test packages failed');
}

async function startEmulator(jar, rulesFile) {
  port = await freePort();
  const out = fs.openSync(path.join(runtime, 'firestore-stdout.log'), 'w');
  const err = fs.openSync(path.join(runtime, 'firestore-stderr.log'), 'w');

  emulator = spawn('java', [...JAVA_LOCALE_ARGS, '-jar', jar, '--host', '127.0.0.1', '--port', String(port),
    '--project_id', PROJECT, '--rules', path.join(repo, rulesFile),
    '--single_project_mode'], { cwd: repo, stdio: ['ignore', out, err], windowsHide: true });
  let exited = false;
  emulator.once('exit', () => { exited = true; });
  for (let i = 0; i < 150; i++) {
    if (exited) break;
    if (await portOpen(port) && await httpOk(port)) return;
    await sleep(200);
  }
  throw new Error('Firestore Emulator did not become ready');
}

async function stopEmulator() {
  if (!emulator) return;
  const child = emulator;
  emulator = null;
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve));
    if (isWin) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    else child.kill('SIGTERM');
    await Promise.race([exited, sleep(8000)]);
  }
}

function cleanRuntime() {
  if (runtime && fs.existsSync(runtime)) {
    try { fs.rmSync(runtime, { recursive: true, force: true }); } catch (_) {}
  }
}

async function main() {
  runtime = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vdsen-t761-'));
  console.log('[T761/T764] Installing test packages in ' + runtime);
  installTestPackages();
  const jar = await ensureJar();
  console.log('[T761/T764] Starting Firestore emulator...');
  let rules = 'firestore.t689.rules';
  await startEmulator(jar, rules);
  console.log('[T761/T764] Emulator ready at 127.0.0.1:' + port);

  const env = Object.assign({}, process.env, {
    NODE_PATH: path.join(runtime, 'node_modules'),
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:' + port,
    GCLOUD_PROJECT: PROJECT,
    METADATA_SERVER_DETECTION: 'none'
  });

  const suites = [
    { name: 'T761: Full Autonomous Cycle E2E', file: 'tests/t761-autonomous-e2e-cycle-emulator.cjs' },
    { name: 'T906: Authority ledger on real transactions and isolated staging route', file: 'tests/t906-authority-emulator.cjs' },
    { name: 'T764: Concurrent Multi-Client Cohort', file: 'tests/t764-concurrent-multiclient-emulator.cjs' },
    // T896: tenant boundaries and public access of the repository rules. Known baseline failures there are a local
    // locale artifact; here they run strictly.
    { name: 'T538: Tenant isolation and public access (rules)', file: 'tests/t538-tenant-isolation.cjs', rules: 'firestore.rules' },
    { name: 'T915: a late commit is void on the store clock', file: 'tests/t915-commit-seal-emulator.cjs' },
    { name: 'T916: a lapsed window is persisted as STOP', file: 'tests/t916-close-window-emulator.cjs' },
    { name: 'T912: no password ever written to a client record (rules)', file: 'tests/t912-rules-emulator.cjs', rules: 'firestore.rules' }
  ];

  let totalPass = 0, totalFail = 0, overallStatus = 0;
  for (const s of suites) {
    if (s.rules && s.rules !== rules) {
      // The published rules file, not the variant the engine suites use.
      rules = s.rules;
      await stopEmulator();
      await startEmulator(jar, rules);
      env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + port;
    }
    console.log('\n--- Running ' + s.name + ' ---');
    const r = spawnSync(process.execPath, ['--test', s.file], { cwd: repo, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    process.stdout.write(r.stdout || '');
    process.stderr.write(r.stderr || '');
    const num = re => { const m = (r.stdout || '').match(re); return m ? Number(m[1]) : 0; };
    const p = num(/^(?:#|ℹ)\s*pass\s+(\d+)/m), f = num(/^(?:#|ℹ)\s*fail\s+(\d+)/m);
    totalPass += p; totalFail += f;
    if (r.status !== 0) overallStatus = r.status || 1;
  }

  console.log('\n========================================');
  console.log('[T761/T764] Total Pass: ' + totalPass + ' | Total Fail: ' + totalFail);
  console.log('========================================');
  return overallStatus;
}

main().then(async code => {
  await stopEmulator();
  cleanRuntime();
  process.exit(code);
}, async err => {
  console.error('[T761/T764 Error] ' + err.message);
  await stopEmulator();
  cleanRuntime();
  process.exit(1);
});
