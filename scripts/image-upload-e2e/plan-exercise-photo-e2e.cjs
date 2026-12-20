#!/usr/bin/env node
'use strict';
// VDSEN Coach 3.0 — Real Chromium + Local Firebase Emulator (Auth, Firestore, Storage) E2E
// accrediting the full active-plan exercise photo workflow from Coach (`vdsen-coach.html`)
// through Client visualization (`vdsen-cliente.html`).
//
// Usage:
//   node scripts/image-upload-e2e/plan-exercise-photo-e2e.cjs [--screenshots-dir <dir>] [--keep-runtime]
//
// Never modifies package.json or any product source file on disk: all HTML/Firebase rewrites
// happen strictly in memory on the ephemeral localhost harness server against `demo-*` emulators.

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const PROJECT = process.env.GCLOUD_PROJECT || 'demo-vdsen-image-upload';
const AUTH_HOST = '127.0.0.1:9099';
const FS_HOST = '127.0.0.1';
const FS_PORT = 8080;
const ST_HOST = '127.0.0.1';
const ST_PORT = 9199;
const PASSWORD = 'local-plan-photo-e2e-1';

const FIREBASE_SDK = '10.12.0';
const FIREBASE_TOOLS = '15.32.1';
const PLAYWRIGHT = '1.63.0';

function getArg(name, fallback) {
  const idx = process.argv.indexOf('--' + name);
  return idx > 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}
const hasFlag = (name) => process.argv.includes('--' + name);

function npmBin() {
  if (process.platform === 'win32') {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fs.existsSync(cli)) return { cmd: process.execPath, prefix: [cli] };
  }
  return { cmd: 'npm', prefix: [] };
}

function runOuter() {
  let runtime = null;
  let tempShotDir = null;
  const keepRuntime = hasFlag('keep-runtime');
  const screenshotsDir = getArg('screenshots-dir', '') || (() => {
    tempShotDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vdsen-plan-photo-shots-'));
    return tempShotDir;
  })();
  fs.mkdirSync(screenshotsDir, { recursive: true });

  try {
    runtime = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vdsen-plan-photo-e2e-'));
    console.log('[plan-photo-e2e] installing pinned packages into disposable runtime:', runtime);
    const npm = npmBin();
    const inst = spawnSync(
      npm.cmd,
      [...npm.prefix, 'install', '--prefix', runtime, '--no-save', '--no-package-lock', '--no-audit', '--no-fund',
        '--ignore-scripts', 'playwright@' + PLAYWRIGHT, 'firebase-tools@' + FIREBASE_TOOLS, 'firebase@' + FIREBASE_SDK],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    );
    if (inst.status !== 0) throw new Error('npm install into disposable runtime failed');

    const pwCli = path.join(runtime, 'node_modules', 'playwright', 'cli.js');
    const plat = process.platform === 'linux' ? ['install', '--with-deps', 'chromium'] : ['install', 'chromium'];
    const dl = spawnSync(process.execPath, [pwCli, ...plat], { stdio: ['ignore', 'inherit', 'inherit'], env: Object.assign({}, process.env) });
    if (dl.status !== 0) throw new Error('playwright chromium install failed');

    const fbCli = path.join(runtime, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js');
    const workerCmd = [
      JSON.stringify(process.execPath),
      JSON.stringify(__filename),
      '--worker',
      '--runtime', JSON.stringify(runtime),
      '--screenshots-dir', JSON.stringify(screenshotsDir),
    ].join(' ');

    const res = spawnSync(
      process.execPath,
      [fbCli, 'emulators:exec', '--config', 'firebase.image-upload-emulator.json', '--project', PROJECT, '--only', 'auth,firestore,storage', workerCmd],
      {
        cwd: REPO,
        env: Object.assign({}, process.env, {
          GCLOUD_PROJECT: PROJECT,
          NODE_PATH: path.join(runtime, 'node_modules'),
          JAVA_TOOL_OPTIONS: '-Duser.language=en -Duser.country=US',
        }),
        stdio: 'inherit',
      }
    );
    if (res.status !== 0) process.exitCode = res.status || 1;
  } finally {
    if (!keepRuntime && runtime && path.basename(runtime).startsWith('vdsen-plan-photo-e2e-')) {
      try { fs.rmSync(runtime, { recursive: true, force: true }); } catch (_) {}
    }
    if (!keepRuntime && tempShotDir && path.basename(tempShotDir).startsWith('vdsen-plan-photo-shots-')) {
      try { fs.rmSync(tempShotDir, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

// ---------------------------------------------------------------------------
// Inner E2E Worker (runs inside active Firebase Auth + Firestore + Storage Emulators)
// ---------------------------------------------------------------------------

function requireDemoProject() {
  if (!PROJECT.startsWith('demo-') || /vdsen-ecosistema(?:-staging)?$/i.test(PROJECT)) {
    throw new Error('ABORT: project must be non-production demo-*');
  }
}

function toFsValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFsValue) } };
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) {
      if (val !== undefined) fields[k] = toFsValue(val);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

function fsRequest(method, reqPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const raw = bodyObj ? Buffer.from(JSON.stringify(bodyObj)) : null;
    const headers = { authorization: 'Bearer owner' };
    if (raw) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = raw.length;
    }
    const req = http.request({ hostname: FS_HOST, port: FS_PORT, path: reqPath, method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
    });
    req.on('error', reject);
    if (raw) req.end(raw);
    else req.end();
  });
}

async function seedFirestoreDocs(rows) {
  const writes = rows.map(([docPath, obj]) => ({
    update: {
      name: `projects/${PROJECT}/databases/(default)/documents/${docPath}`,
      fields: toFsValue(obj).mapValue.fields,
    },
  }));
  const res = await fsRequest('POST', `/v1/projects/${PROJECT}/databases/(default)/documents:commit`, { writes });
  if (res.status !== 200) throw new Error('Firestore seed failed: ' + res.status + ' ' + res.text);
}

async function readRawFirestoreDoc(docPath) {
  const res = await fsRequest('GET', `/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}`);
  if (res.status !== 200) throw new Error('Firestore raw read failed for ' + docPath + ': ' + res.status + ' ' + res.text);
  return res.text;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

function transformHtml(html, enableUpload) {
  let out = html;
  for (const mod of ['app', 'auth', 'firestore', 'storage']) {
    const re = new RegExp('https://www\\.gstatic\\.com/firebasejs/[^/\'"]+/firebase-' + mod + '\\.js', 'g');
    out = out.replace(re, `/__emu__/firebase-${mod}.js`);
  }
  const cfgRe = /const firebaseConfig = (?:\{[\s\S]*?\}|window\.VDSEN_ENV\.firebase);/;
  assert.ok(cfgRe.test(out), 'firebaseConfig anchor missing');
  out = out.replace(cfgRe, `const firebaseConfig = {
  apiKey: "demo-e2e-key", authDomain: "${PROJECT}.firebaseapp.com", projectId: "${PROJECT}",
  storageBucket: "${PROJECT}.appspot.com", messagingSenderId: "0", appId: "1:0:web:e2e" };`);
  if (enableUpload) {
    assert.ok(/var COACH_IMAGE_UPLOAD_ENABLED = false;/.test(out), 'COACH_IMAGE_UPLOAD_ENABLED = false anchor missing');
    out = out.replace(/var COACH_IMAGE_UPLOAD_ENABLED = false;/, 'var COACH_IMAGE_UPLOAD_ENABLED = true;');
  }
  return out;
}

const EMU_STUBS = {
  'firebase-app.js': `export * from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-app.js";`,
  'firebase-auth.js': `
export * from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-auth.js";
import { getAuth as _getAuth, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-auth.js";
const _wired = new WeakSet();
export function getAuth(app) {
  const a = _getAuth(app);
  if (!_wired.has(a)) { _wired.add(a); connectAuthEmulator(a, "http://${AUTH_HOST}", { disableWarnings: true }); }
  return a;
}`,
  'firebase-firestore.js': `
export * from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-firestore.js";
import { getFirestore as _getFirestore, initializeFirestore as _initializeFirestore, connectFirestoreEmulator } from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-firestore.js";
const _wired = new WeakSet();
function _w(db) { if (!_wired.has(db)) { _wired.add(db); connectFirestoreEmulator(db, "${FS_HOST}", ${FS_PORT}); } return db; }
export function getFirestore(app, id) { return _w(_getFirestore(app, id)); }
export function initializeFirestore(app, settings, id) { return _w(_initializeFirestore(app, settings, id)); }`,
  'firebase-storage.js': `
export * from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-storage.js";
import { getStorage as _getStorage, connectStorageEmulator, getDownloadURL as _getDownloadURL } from "https://www.gstatic.com/firebasejs/${FIREBASE_SDK}/firebase-storage.js";
const _wired = new WeakSet();
export function getStorage(app, url) {
  const s = _getStorage(app, url);
  if (!_wired.has(s)) { _wired.add(s); connectStorageEmulator(s, "${ST_HOST}", ${ST_PORT}); }
  return s;
}
export async function getDownloadURL(r) {
  const raw = await _getDownloadURL(r);
  const u = new URL(raw);
  if (u.hostname === "127.0.0.1" || u.hostname === "localhost") {
    return "https://storage-emulator.e2e.invalid" + u.pathname + u.search;
  }
  return raw;
}`,
};

function startHarnessServer() {
  const coachRaw = fs.readFileSync(path.join(REPO, 'vdsen-coach.html'), 'utf8');
  const clientRaw = fs.readFileSync(path.join(REPO, 'vdsen-cliente.html'), 'utf8');
  const coachEnabledHtml = transformHtml(coachRaw, true);
  const coachDisabledHtml = transformHtml(coachRaw, false);
  const clientHtml = transformHtml(clientRaw, false);

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/coach') {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return res.end(coachEnabledHtml);
    }
    if (u.pathname === '/coach-disabled') {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return res.end(coachDisabledHtml);
    }
    if (u.pathname === '/cliente') {
      res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
      return res.end(clientHtml);
    }
    if (u.pathname.startsWith('/__emu__/')) {
      const key = u.pathname.slice('/__emu__/'.length);
      if (EMU_STUBS[key]) {
        res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-store' });
        return res.end(EMU_STUBS[key]);
      }
      res.writeHead(404);
      return res.end('missing emu stub');
    }
    const rel = path.normalize(u.pathname.replace(/^\/+/, ''));
    const full = path.join(REPO, rel);
    if (full.startsWith(REPO + path.sep) && !rel.includes('..') && fs.existsSync(full) && fs.statSync(full).isFile()) {
      res.writeHead(200, { 'content-type': MIME[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
      return res.end(fs.readFileSync(full));
    }
    res.writeHead(404);
    return res.end('not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

async function generateNoisyPngBuffer(page, opts) {
  const b64 = await page.evaluate(({ label, bgA, bgB, w, h }) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    const d = img.data;
    // Deterministic high-entropy pattern so lossless PNG exceeds 2 MiB cleanly
    let seed = (label.charCodeAt(0) * 16777619) >>> 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const p = (y * w + x) * 4;
        const half = x < w / 2;
        d[p] = ((half ? bgA[0] : bgB[0]) + (seed & 0x3f)) & 0xff;
        d[p + 1] = ((half ? bgA[1] : bgB[1]) + ((seed >> 8) & 0x3f)) & 0xff;
        d[p + 2] = ((half ? bgA[2] : bgB[2]) + ((seed >> 16) & 0x3f)) & 0xff;
        d[p + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = '#09090b';
    ctx.fillRect(60, 60, 820, 180);
    ctx.fillStyle = '#C6FF00';
    ctx.font = 'bold 64px sans-serif';
    ctx.fillText(label, 96, 175);
    return c.toDataURL('image/png').split(',')[1];
  }, opts);
  return Buffer.from(b64, 'base64');
}

async function generateExifJpegBuffer(page, opts) {
  const { b64, w, h } = await page.evaluate(({ label, bgA, bgB, startW, startH }) => {
    function renderAt(width, height) {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(width, height);
      const d = img.data;
      let seed = (label.charCodeAt(0) * 16777619) >>> 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const p = (y * width + x) * 4;
          const half = x < width / 2;
          d[p] = ((half ? bgA[0] : bgB[0]) + (seed & 0x5f)) & 0xff;
          d[p + 1] = ((half ? bgA[1] : bgB[1]) + ((seed >> 8) & 0x5f)) & 0xff;
          d[p + 2] = ((half ? bgA[2] : bgB[2]) + ((seed >> 16) & 0x5f)) & 0xff;
          d[p + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      ctx.fillStyle = '#09090b';
      ctx.fillRect(60, 60, 820, 180);
      ctx.fillStyle = '#C6FF00';
      ctx.font = 'bold 64px sans-serif';
      ctx.fillText(label, 96, 175);
      return c.toDataURL('image/jpeg', 0.99).split(',')[1];
    }
    let width = startW;
    let height = startH;
    let encoded = renderAt(width, height);
    if (encoded.length * 0.75 <= 2.05 * 1024 * 1024) {
      width = 2800;
      height = 1900;
      encoded = renderAt(width, height);
    }
    return { b64: encoded, w: width, h: height };
  }, {
    label: opts.label,
    bgA: opts.bgA,
    bgB: opts.bgB,
    startW: opts.w || 2400,
    startH: opts.h || 1600,
  });

  const rawJpg = Buffer.from(b64, 'base64');
  assert.equal(rawJpg[0], 0xff, 'JPEG SOI byte 0');
  assert.equal(rawJpg[1], 0xd8, 'JPEG SOI byte 1');
  const exifPayload = Buffer.from('Exif\0\0GPSLatitude:19.4326,GPSLongitude:-99.1332,CameraTest\0', 'ascii');
  const segLen = exifPayload.length + 2;
  const app1 = Buffer.alloc(4 + exifPayload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1[2] = (segLen >> 8) & 0xff;
  app1[3] = segLen & 0xff;
  exifPayload.copy(app1, 4);
  const out = Buffer.concat([rawJpg.subarray(0, 2), app1, rawJpg.subarray(2)]);
  assert.ok(w >= 2400 && h >= 1600, 'Rendered camera JPEG canvas');
  assert.equal(out.includes(Buffer.from('Exif')), true, 'Raw input JPEG carries Exif header before upload');
  assert.equal(out.includes(Buffer.from('19.4326')), true, 'Raw input JPEG carries GPS coordinates before upload');
  return out;
}

async function installStorageBridgeRoute(context) {
  await context.route('https://storage-emulator.e2e.invalid/**', async (route) => {
    const u = new URL(route.request().url());
    const localUrl = `http://${ST_HOST}:${ST_PORT}${u.pathname}${u.search}`;
    const r = await fetch(localUrl);
    const body = Buffer.from(await r.arrayBuffer());
    const contentType = r.headers.get('content-type') || 'application/octet-stream';
    await route.fulfill({ status: r.status, contentType, body });
  });
}

async function runWorker() {
  requireDemoProject();
  const runtime = getArg('runtime', '');
  const screenshotsDir = getArg('screenshots-dir', os.tmpdir());
  fs.mkdirSync(screenshotsDir, { recursive: true });

  const reqFromRuntime = (m) => require(path.join(runtime, 'node_modules', m));
  const { chromium } = reqFromRuntime('playwright');
  const { initializeApp, deleteApp } = reqFromRuntime('firebase/app');
  const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } = reqFromRuntime('firebase/auth');
  const { getFirestore, connectFirestoreEmulator, doc, getDoc, updateDoc, collection, query, where, getDocs } = reqFromRuntime('firebase/firestore');
  const { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes } = reqFromRuntime('firebase/storage');
  const pathsMod = require('../../assets/coach-image-upload/paths.js');
  const sniffMod = require('../../assets/coach-image-upload/sniff.js');

  function makeSdk(name) {
    const app = initializeApp({
      apiKey: 'demo-e2e-key',
      authDomain: `${PROJECT}.firebaseapp.com`,
      projectId: PROJECT,
      storageBucket: `${PROJECT}.appspot.com`,
    }, name);
    const auth = getAuth(app); connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
    const db = getFirestore(app); connectFirestoreEmulator(db, FS_HOST, FS_PORT);
    const storage = getStorage(app); connectStorageEmulator(storage, ST_HOST, ST_PORT);
    return { app, auth, db, storage };
  }

  async function ensureUser(ctx, email) {
    try { return await createUserWithEmailAndPassword(ctx.auth, email, PASSWORD); }
    catch (e) {
      if (e && e.code === 'auth/email-already-in-use') return signInWithEmailAndPassword(ctx.auth, email, PASSWORD);
      throw e;
    }
  }

  const coachASdk = makeSdk('e2e-coach-a');
  const coachBSdk = makeSdk('e2e-coach-b');
  const athleteASdk = makeSdk('e2e-athlete-a');
  const athleteA2Sdk = makeSdk('e2e-athlete-a2');
  const athleteBSdk = makeSdk('e2e-athlete-b');

  const results = [];
  const stepRec = (name, detail) => {
    results.push({ name, detail });
    console.log('  OK  ' + name.padEnd(40) + ' ' + detail);
  };

  let harness = null;
  let browser = null;

  try {
    const ca = await ensureUser(coachASdk, 'coach.a.photo@harness.invalid');
    const cb = await ensureUser(coachBSdk, 'coach.b.photo@harness.invalid');
    const aa = await ensureUser(athleteASdk, 'ana.espejo@harness.invalid');
    const aa2 = await ensureUser(athleteA2Sdk, 'mismo.coach.cliente2@harness.invalid');
    const ab = await ensureUser(athleteBSdk, 'otro.cliente@harness.invalid');
    const coachAUid = ca.user.uid;
    const coachBUid = cb.user.uid;
    const athleteAUid = aa.user.uid;
    const athleteA2Uid = aa2.user.uid;
    const athleteBUid = ab.user.uid;

    const PLAN_ID = 'pMirrorActive1';
    const EX_CATALOGED_ID = 'exPressBancaA';

    await seedFirestoreDocs([
      [`coaches/${coachAUid}`, { role: 'coach', email: 'coach.a.photo@harness.invalid', displayName: 'Coach E2E' }],
      [`coaches/${coachBUid}`, { role: 'coach', email: 'coach.b.photo@harness.invalid', displayName: 'Coach B E2E' }],
      [`clients/${athleteAUid}`, {
        coachId: coachAUid,
        displayName: 'Ana Espejo',
        email: 'ana.espejo@harness.invalid',
        phone: '+525500000001',
        phoneConfirmedAt: 1759320000000,
        activePlanId: PLAN_ID,
        status: 'active',
        gimnasio: 'Smart Fit San Diego',
      }],
      [`clients/${athleteA2Uid}`, {
        coachId: coachAUid,
        displayName: 'Carlos Mismo Coach',
        email: 'mismo.coach.cliente2@harness.invalid',
        activePlanId: null,
        status: 'active',
        gimnasio: 'Smart Fit San Diego',
      }],
      [`clients/${athleteBUid}`, {
        coachId: coachBUid,
        displayName: 'Atleta B',
        email: 'otro.cliente@harness.invalid',
        activePlanId: null,
        status: 'active',
      }],
      [`plans/${PLAN_ID}`, {
        coachId: coachAUid,
        clientId: athleteAUid,
        status: 'active',
        weeks: 6,
        daysPerWeek: 1,
        startDate: '2026-10-01',
        activatedAt: '2026-10-01T12:00:00Z',
        gym: 'Smart Fit San Diego',
        days: [{
          name: 'Día 1 Empuje y Brazos',
          label: 'Día 1 Empuje y Brazos',
          exercises: [
            {
              prescriptionExerciseId: 'pid-press-banca-1',
              exerciseId: 'ex-press-banca-logical',
              exerciseName: 'Press Banca',
              equipment: 'Barra y banco plano',
              variant: 'Plano',
              sets: [
                { setIndex: 0, repsTarget: 10, rirTarget: 2, load: 60, restSeconds: 90 },
                { setIndex: 1, repsTarget: 10, rirTarget: 2, load: 60, restSeconds: 90 },
                { setIndex: 2, repsTarget: 10, rirTarget: 2, load: 60, restSeconds: 90 },
              ],
              reps: 10,
              repsTarget: '8-10',
              load: 60,
              rir: 2,
              muscleGroup: 'Pecho',
            },
            {
              prescriptionExerciseId: 'pid-curl-martillo-2',
              exerciseName: 'Curl Martillo',
              sets: [
                { setIndex: 0, repsTarget: 12, rirTarget: 1, load: 14, restSeconds: 60 },
                { setIndex: 1, repsTarget: 12, rirTarget: 1, load: 14, restSeconds: 60 },
                { setIndex: 2, repsTarget: 12, rirTarget: 1, load: 14, restSeconds: 60 },
              ],
              reps: 12,
              repsTarget: '10-12',
              load: 14,
              rir: 1,
              muscleGroup: 'Bíceps',
            },
            {
              prescriptionExerciseId: 'pid-press-hammer-3',
              exerciseId: 'ex-press-banca-logical',
              exerciseName: 'Press Banca',
              equipment: 'Máquina Hammer',
              variant: 'Inclinado',
              sets: [
                { setIndex: 0, repsTarget: 10, rirTarget: 2, load: 50, restSeconds: 90 },
                { setIndex: 1, repsTarget: 10, rirTarget: 2, load: 50, restSeconds: 90 },
                { setIndex: 2, repsTarget: 10, rirTarget: 2, load: 50, restSeconds: 90 },
              ],
              reps: 10,
              repsTarget: '8-10',
              load: 50,
              rir: 2,
              muscleGroup: 'Pecho',
            },
          ],
        }],
      }],
      [`logs/${athleteAUid}`, {
        coachId: coachAUid,
        planId: PLAN_ID,
        activePlanId: PLAN_ID,
        currentWeek: 2,
        lastWorkout: '2026-10-14',
        entries: { '1_0_0': { carga: 60, reps: 10, rir: 2 } },
        logs: { '0': { date: '2026-10-08', sets: [{ kg: 60, reps: 10 }] } },
      }],
      [`logs/${athleteAUid}/mesos/${PLAN_ID}`, {
        coachId: coachAUid,
        planId: PLAN_ID,
        activePlanId: PLAN_ID,
        currentWeek: 2,
        updatedAt: '2026-10-14T10:00:00Z',
      }],
      [`exercises/${EX_CATALOGED_ID}`, {
        coachId: coachAUid,
        exerciseId: 'ex-press-banca-logical',
        name: 'Press Banca',
        gym: 'Smart Fit San Diego',
        equipment: 'Barra y banco plano',
        variant: 'Plano',
        instructions: 'Mantener retracción escapular y pies firmes',
        setup: 'Banco horizontal bajo rack',
        execution: 'Bajar controlado al pecho y empujar explosivo',
      }],
    ]);

    const snapshotPlanBefore = await readRawFirestoreDoc(`plans/${PLAN_ID}`);
    const snapshotRootLogBefore = await readRawFirestoreDoc(`logs/${athleteAUid}`);
    const snapshotMesoLogBefore = await readRawFirestoreDoc(`logs/${athleteAUid}/mesos/${PLAN_ID}`);
    const snapshotClientBefore = await readRawFirestoreDoc(`clients/${athleteAUid}`);

    async function assertVisualOnlyInvariants(label) {
      assert.equal(await readRawFirestoreDoc(`plans/${PLAN_ID}`), snapshotPlanBefore, `plans/${PLAN_ID} mutated during ${label}`);
      assert.equal(await readRawFirestoreDoc(`logs/${athleteAUid}`), snapshotRootLogBefore, `logs root mutated during ${label}`);
      assert.equal(await readRawFirestoreDoc(`logs/${athleteAUid}/mesos/${PLAN_ID}`), snapshotMesoLogBefore, `logs meso mutated during ${label}`);
      assert.equal(await readRawFirestoreDoc(`clients/${athleteAUid}`), snapshotClientBefore, `client doc mutated during ${label}`);
    }

    async function queryCoachExercises() {
      const snap = await getDocs(query(collection(coachASdk.db, 'exercises'), where('coachId', '==', coachAUid)));
      return snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    }

    harness = await startHarnessServer();
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });

    // -------------------------------------------------------------------------
    // Coach mobile session (412x915, Samsung S25 Ultra width)
    // -------------------------------------------------------------------------
    const coachCtx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
    await installStorageBridgeRoute(coachCtx);
    const coachPage = await coachCtx.newPage();
    coachPage.on('pageerror', (e) => { throw new Error('Coach pageerror: ' + e.message); });

    await coachPage.goto(`${harness.baseUrl}/coach`, { waitUntil: 'domcontentloaded' });
    await coachPage.waitForSelector('#loginEmail');
    await coachPage.fill('#loginEmail', 'coach.a.photo@harness.invalid');
    await coachPage.fill('#loginPass', PASSWORD);
    await coachPage.click('#loginBtn');

    // Navigate Clientes -> Ana Espejo -> Plan activo
    await coachPage.waitForSelector('.nav-item-mobile[data-section="clientes"]', { state: 'visible', timeout: 25000 });
    await coachPage.click('.nav-item-mobile[data-section="clientes"]');
    await coachPage.waitForSelector('._client-row', { state: 'visible', timeout: 15000 });
    await coachPage.locator('._client-row', { hasText: 'Ana Espejo' }).locator('button:has-text("Expediente")').click();
    await coachPage.waitForSelector('#ctab_plan', { state: 'visible', timeout: 15000 });
    await coachPage.click('#ctab_plan');
    await coachPage.waitForSelector('.vdsen-plan-ex-row', { state: 'visible', timeout: 15000 });

    // 1) Coach active plan exercise list (3 rows, >=44px touch targets, 0 horizontal overflow)
    const listMetrics = await coachPage.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.vdsen-plan-ex-row'));
      const btns = Array.from(document.querySelectorAll('.vdsen-ex-photo-btn')).map((b) => {
        const r = b.getBoundingClientRect();
        return { h: Math.round(r.height), w: Math.round(r.width), text: b.textContent.trim() };
      });
      return {
        rowCount: rows.length,
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        btns,
      };
    });
    assert.equal(listMetrics.rowCount, 3, 'Expected 3 active plan exercises');
    assert.equal(listMetrics.overflowX, 0, 'Zero horizontal overflow on Coach active plan list');
    for (const b of listMetrics.btns) assert.ok(b.h >= 44, `Photo button height ${b.h} < 44px`);
    await coachPage.evaluate(() => {
      const rows = document.querySelectorAll('.vdsen-plan-ex-row');
      if (rows.length) rows[rows.length - 1].scrollIntoView({ block: 'end' });
    });
    await coachPage.screenshot({ path: path.join(screenshotsDir, 'qa-plan-ex-list-412x915.png') });
    stepRec('COACH_PLAN_LIST_412x915', `rows=${listMetrics.rowCount} overflowX=0 btnH=${listMetrics.btns.map(x => x.h).join(',')}`);

    // Generate EXIF+GPS JPEG (>2 MiB) for camera upload + distinct PNGs for machine/variant and prescription override
    const cameraExifJpeg = await generateExifJpegBuffer(coachPage, { label: 'CAM-A', bgA: [180, 40, 20], bgB: [220, 120, 30] });
    const galleryPngB = await generateNoisyPngBuffer(coachPage, { label: 'GAL-B', bgA: [25, 115, 200], bgB: [70, 170, 40], w: 2200, h: 1500 });
    const rxOverridePng = await generateNoisyPngBuffer(coachPage, { label: 'RX-0', bgA: [120, 20, 160], bgB: [210, 80, 140], w: 2200, h: 1500 });
    assert.ok(cameraExifJpeg.length > 1.5 * 1024 * 1024, `Camera EXIF JPEG (${cameraExifJpeg.length} bytes) must be high-res`);
    assert.ok(galleryPngB.length > 2 * 1024 * 1024, `Gallery PNG (${galleryPngB.length} bytes) must exceed 2 MiB`);

    // 2) Camera EXIF/GPS strip + default Catalog scope (`Guardar en catálogo y reutilizar`)
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]').click();
    await coachPage.waitForSelector('#vm-photo-camera-btn', { state: 'visible', timeout: 15000 });
    const modalDefaults = await coachPage.evaluate(() => {
      const cIn = document.getElementById('vm-photo-camera');
      const gIn = document.getElementById('vm-photo-file');
      const cBtn = document.getElementById('vm-photo-camera-btn').getBoundingClientRect();
      const gBtn = document.getElementById('vm-photo-pick').getBoundingClientRect();
      return {
        catChecked: document.getElementById('planPhotoScopeCatalog').getAttribute('aria-checked'),
        rxChecked: document.getElementById('planPhotoScopePrescription').getAttribute('aria-checked'),
        camCapture: cIn.getAttribute('capture'),
        galHasCapture: gIn.hasAttribute('capture'),
        cBtnH: Math.round(cBtn.height),
        gBtnH: Math.round(gBtn.height),
      };
    });
    assert.equal(modalDefaults.catChecked, 'true', 'Catalog scope must be selected by default');
    assert.equal(modalDefaults.rxChecked, 'false', 'Prescription scope must be unselected by default');
    assert.equal(modalDefaults.camCapture, 'environment');
    assert.equal(modalDefaults.galHasCapture, false);
    assert.ok(modalDefaults.cBtnH >= 44 && modalDefaults.gBtnH >= 44, 'Camera and gallery buttons >= 44px');

    await coachPage.setInputFiles('#vm-photo-camera', { name: 'camera-exif-gps.jpg', mimeType: 'image/jpeg', buffer: cameraExifJpeg });
    await coachPage.waitForSelector('#vm-photo-preview img[src^="blob:"]', { state: 'visible', timeout: 15000 });
    await coachPage.waitForFunction(() => /Foto lista/.test((document.getElementById('vm-photo-status') || {}).textContent || ''));
    const prepMeta = await coachPage.locator('#vm-photo-meta').textContent();
    assert.match(prepMeta, /×.*KiB \(procesada\)/);

    await coachPage.click('#planPhotoSaveBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 20000 });
    await coachPage.waitForSelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"].has-photo', { timeout: 15000 });

    const exDocAfterCam = (await getDoc(doc(coachASdk.db, 'exercises', EX_CATALOGED_ID))).data();
    assert.equal(pathsMod.isManagedPathFor(exDocAfterCam.assetRef, coachAUid, EX_CATALOGED_ID), true, 'Managed path matches Coach A + Doc ID');
    assert.match(exDocAfterCam.imageUrl, /^https:\/\/storage-emulator\.e2e\.invalid\//);
    assert.equal(exDocAfterCam.equipment, 'Barra y banco plano', 'Catalog equipment preserved');
    assert.equal(exDocAfterCam.instructions, 'Mantener retracción escapular y pies firmes', 'Catalog instructions preserved');
    const storedBytesA = new Uint8Array(await getBytes(ref(coachASdk.storage, exDocAfterCam.assetRef)));
    const storedBufA = Buffer.from(storedBytesA);
    assert.ok(storedBytesA.length > 0 && storedBytesA.length <= 480 * 1024, `Uploaded processed image ${storedBytesA.length} <= 480 KiB`);
    assert.equal(storedBufA.includes(Buffer.from('Exif')), false, 'Uploaded image stripped Exif header');
    assert.equal(storedBufA.includes(Buffer.from('19.4326')), false, 'Uploaded image stripped GPS coordinates');
    assert.equal(storedBufA.includes(Buffer.from('GPS')), false, 'Uploaded image stripped GPS string');
    const sniffedA = sniffMod.sniff(storedBytesA);
    assert.equal(sniffedA.ok, true, 'Uploaded bytes must pass real image magic-byte sniff');
    await assertVisualOnlyInvariants('camera_exif_catalog');
    stepRec('CAMERA_EXIF_STRIP_AND_DEFAULT_CATALOG', `assetRef=${exDocAfterCam.assetRef} (${Math.round(storedBytesA.length / 1024)} KiB ${sniffedA.type}) exif=stripped`);

    // 3) Distinct machine + variant of same exercise name (`Press Banca · Máquina Hammer · Inclinado`)
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:2"]').click();
    await coachPage.waitForSelector('#vm-photo-pick', { state: 'visible', timeout: 15000 });
    const hammerMeta = await coachPage.evaluate(() => ({
      equip: document.getElementById('planPhotoEquipInput').value,
      variant: document.getElementById('planPhotoVariantInput').value,
      warnDisplay: getComputedStyle(document.getElementById('planPhotoSharedWarning')).display,
    }));
    assert.equal(hammerMeta.equip, 'Máquina Hammer');
    assert.equal(hammerMeta.variant, 'Inclinado');
    assert.equal(hammerMeta.warnDisplay, 'none', 'No shared warning when creating separate machine/variant doc');

    await coachPage.setInputFiles('#vm-photo-file', { name: 'press-hammer.png', mimeType: 'image/png', buffer: galleryPngB });
    await coachPage.waitForSelector('#vm-photo-preview img[src^="blob:"]', { state: 'visible', timeout: 15000 });
    await coachPage.waitForFunction(() => /Foto lista/.test((document.getElementById('vm-photo-status') || {}).textContent || ''));
    await coachPage.click('#planPhotoSaveBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 20000 });
    await coachPage.waitForSelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:2"].has-photo', { timeout: 15000 });

    const hammerThumbSrc = await coachPage.locator('.vdsen-plan-ex-row[data-ex-idx="2"] .vdsen-ex-thumb img').getAttribute('src');
    const hammerMatch = hammerThumbSrc.match(/exercise-media%2F([^%]+)%2F([^%?]+)/);
    assert.ok(hammerMatch, 'Created Máquina Hammer Storage path inside Coach A namespace');
    const hammerDocId = decodeURIComponent(hammerMatch[2]);
    assert.notEqual(hammerDocId, EX_CATALOGED_ID, 'Distinct machine/variant created separate catalog document');
    const hammerDoc = (await getDoc(doc(coachASdk.db, 'exercises', hammerDocId))).data();
    assert.equal(hammerDoc.coachId, coachAUid);
    assert.equal(hammerDoc.equipment, 'Máquina Hammer');
    assert.equal(hammerDoc.variant, 'Inclinado');
    assert.equal((await getDoc(doc(coachASdk.db, 'exercises', EX_CATALOGED_ID))).data().assetRef, exDocAfterCam.assetRef, 'Original Barra Press Banca untouched');
    await assertVisualOnlyInvariants('separate_machine_variant');
    stepRec('SEPARATE_MACHINE_VARIANT_CATALOG', `created ${hammerDocId} (Máquina Hammer / Inclinado)`);

    // 4) Choose existing photo from Biblioteca VDSEN on Curl Martillo -> reuse with zero duplicate Storage upload
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:1"]').click();
    await coachPage.waitForSelector('#planPhotoLibraryBtn', { state: 'visible', timeout: 15000 });
    await coachPage.click('#planPhotoLibraryBtn');
    await coachPage.waitForSelector('#planPhotoLibraryPanel', { state: 'visible', timeout: 10000 });
    await coachPage.fill('#planPhotoLibSearch', 'Press Banca');
    await coachPage.waitForSelector(`[data-lib-pick-id="${EX_CATALOGED_ID}"]`, { state: 'visible', timeout: 10000 });
    await coachPage.screenshot({ path: path.join(screenshotsDir, 'qa-plan-ex-photo-library-412x915.png') });
    await coachPage.click(`[data-lib-pick-id="${EX_CATALOGED_ID}"]`);
    await coachPage.waitForSelector('#planPhotoReusePreview img', { state: 'visible', timeout: 10000 });
    await coachPage.click('#planPhotoSaveBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 20000 });
    await coachPage.waitForSelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:1"].has-photo', { timeout: 15000 });

    const curlThumbSrc = await coachPage.locator('.vdsen-plan-ex-row[data-ex-idx="1"] .vdsen-ex-thumb img').getAttribute('src');
    assert.equal(curlThumbSrc, exDocAfterCam.imageUrl, 'Curl Martillo thumb renders exact reused catalog imageUrl');
    const allCoachDocsAfterReuse = await queryCoachExercises();
    const curlEntry = allCoachDocsAfterReuse.find((d) => d.name === 'Curl Martillo');
    assert.ok(curlEntry, 'Curl Martillo catalog doc created');
    const curlDocId = curlEntry.id;
    const curlDoc = curlEntry;
    assert.equal(curlDoc.assetRef, exDocAfterCam.assetRef, 'Curl Martillo reuses exact Storage assetRef without duplicate file');
    assert.equal(curlDoc.imageUrl, exDocAfterCam.imageUrl);
    await assertVisualOnlyInvariants('library_reuse_zero_dup');
    stepRec('LIBRARY_REUSE_ZERO_DUP', `exercises/${curlDocId} reuses ${curlDoc.assetRef}`);

    // 5) Shared warning + Prescription override (`Usar únicamente en este ejercicio del plan`) + Client Priority 1/2/3 & Lightbox
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]').click();
    await coachPage.waitForSelector('#planPhotoSharedWarning', { state: 'visible', timeout: 10000 });
    await coachPage.click('#planPhotoScopePrescription');
    await coachPage.waitForFunction(() => {
      const rx = document.getElementById('planPhotoScopePrescription');
      const warn = document.getElementById('planPhotoSharedWarning');
      return rx && rx.getAttribute('aria-checked') === 'true' && warn && getComputedStyle(warn).display === 'none';
    }, { timeout: 10000 });
    await coachPage.setInputFiles('#vm-photo-file', { name: 'rx-override.png', mimeType: 'image/png', buffer: rxOverridePng });
    await coachPage.waitForSelector('#vm-photo-preview img[src^="blob:"]', { state: 'visible', timeout: 15000 });
    await coachPage.waitForFunction(() => /Foto lista/.test((document.getElementById('vm-photo-status') || {}).textContent || ''));
    await coachPage.click('#planPhotoSaveBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 20000 });
    await coachPage.waitForFunction(() => {
      const btn = document.querySelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]');
      return btn && btn.classList.contains('has-photo') && /Particular/.test(btn.textContent || '');
    }, { timeout: 15000 });

    const exCatalogUnchanged = (await getDoc(doc(coachASdk.db, 'exercises', EX_CATALOGED_ID))).data();
    assert.equal(exCatalogUnchanged.imageUrl, exDocAfterCam.imageUrl, 'Shared catalog imageUrl untouched by prescription override');
    assert.equal(exCatalogUnchanged.assetRef, exDocAfterCam.assetRef, 'Shared catalog assetRef untouched by prescription override');
    const docsAfterRx = await queryCoachExercises();
    assert.equal(docsAfterRx.some((d) => d.visualScope === 'prescription'), false, 'Particular prescription overrides must NOT reside in top-level exercises collection');
    const rxSnap = await getDocs(collection(coachASdk.db, 'clients', athleteAUid, 'exercise_photos'));
    const rxDocs = rxSnap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
    const rxDoc = rxDocs.find((d) => d.planId === PLAN_ID && d.prescriptionExerciseId === 'pid-press-banca-1');
    assert.ok(rxDoc, 'Created particular photo document inside clients/{clientId}/exercise_photos');
    assert.equal(rxDoc.coachId, coachAUid);
    assert.equal(rxDoc.clientId, athleteAUid);
    assert.equal(pathsMod.isManagedClientPhotoPathFor(rxDoc.assetRef, coachAUid, athleteAUid, rxDoc.id), true, 'Particular photo Storage path isolated under clients/{clientId}/{photoId}');
    assert.notEqual(rxDoc.imageUrl, exDocAfterCam.imageUrl);

    // Same-Coach client-to-client isolation: Client A2 (same Coach A!) MUST be denied both Firestore and Storage on Client A1's particular photo
    let a2FsDocDenied = false;
    try { await getDoc(doc(athleteA2Sdk.db, 'clients', athleteAUid, 'exercise_photos', rxDoc.id)); }
    catch (e) { a2FsDocDenied = /permission|denied|unauthorized/i.test(String(e && (e.code || e.message))); }
    assert.equal(a2FsDocDenied, true, 'Same-Coach Client A2 denied Firestore read of Client A1 particular photo doc');

    let a2FsListDenied = false;
    try { await getDocs(collection(athleteA2Sdk.db, 'clients', athleteAUid, 'exercise_photos')); }
    catch (e) { a2FsListDenied = /permission|denied|unauthorized/i.test(String(e && (e.code || e.message))); }
    assert.equal(a2FsListDenied, true, 'Same-Coach Client A2 denied listing Client A1 exercise_photos');

    let a2StDenied = false;
    try { await getBytes(ref(athleteA2Sdk.storage, rxDoc.assetRef)); }
    catch (e) { a2StDenied = /unauthorized|permission|403/i.test(String(e && (e.code || e.message))); }
    assert.equal(a2StDenied, true, 'Same-Coach Client A2 denied Storage read of Client A1 particular photo bytes');

    const a2SharedHammer = new Uint8Array(await getBytes(ref(athleteA2Sdk.storage, hammerDoc.assetRef)));
    assert.ok(a2SharedHammer.length > 0, 'Same-Coach Client A2 CAN read shared Coach A catalog photo');

    await assertVisualOnlyInvariants('prescription_override');

    async function openClientSession() {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      await ctx.addInitScript(() => {
        try {
          localStorage.setItem('vdsen_wn_v7', '1');
          localStorage.setItem('vdsen_bitacora_info_seen', '1');
        } catch (_) {}
      });
      await installStorageBridgeRoute(ctx);
      const page = await ctx.newPage();
      page.on('pageerror', (e) => { throw new Error('Client pageerror: ' + e.message); });
      page.on('console', (msg) => { if (msg.type() === 'error') console.error('[client console.error]', msg.text()); });

      await page.goto(`${harness.baseUrl}/cliente`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#scrLogin.on, #liEmail', { timeout: 25000 });
      await page.fill('#liEmail', 'ana.espejo@harness.invalid');
      await page.fill('#liPass', PASSWORD);
      await page.click('.login-btn');
      await page.waitForSelector('#scrApp.on', { state: 'visible', timeout: 25000 });
      await page.waitForSelector('.exercise-name-trigger', { state: 'visible', timeout: 15000 });
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        ['wnModal', 'biModal', 'phoneConfirmOverlay'].forEach((id) => {
          const el = document.getElementById(id);
          if (el) el.remove();
        });
      });
      return { ctx, page };
    }

    const { ctx: clientCtx, page: clientPage } = await openClientSession();
    const weekInfo = await clientPage.evaluate(() => ({
      CURRENT_WEEK: typeof CURRENT_WEEK !== 'undefined' ? CURRENT_WEEK : null,
    }));
    assert.equal(weekInfo.CURRENT_WEEK, 2, 'Client active plan preserved CURRENT_WEEK === 2');

    // Priority 1 on 0:0 + tap-to-enlarge Lightbox
    await clientPage.evaluate(() => window.openExerciseVisualSheet(0, 0));
    await clientPage.waitForFunction(() => {
      const img = document.querySelector('#exerciseSheetBody img');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 15000 });
    const clientRxSrc = await clientPage.locator('#exerciseSheetBody img').getAttribute('src');
    assert.equal(clientRxSrc, rxDoc.imageUrl, 'Client Priority 1 renders prescription-specific photo over catalog');
    const zoomBtnH = await clientPage.evaluate(() => {
      const b = document.querySelector('.exercise-sheet-zoom-btn');
      return b ? Math.round(b.getBoundingClientRect().height) : 0;
    });
    assert.ok(zoomBtnH >= 44, 'Zoom button >= 44px');

    await clientPage.click('#exerciseSheetBody img');
    await clientPage.waitForSelector('#exercisePhotoLightbox.open', { state: 'visible', timeout: 10000 });
    await clientPage.waitForFunction(() => {
      const img = document.getElementById('exercisePhotoLightboxImg');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 15000 });
    assert.equal(await clientPage.locator('#exercisePhotoLightboxImg').getAttribute('src'), rxDoc.imageUrl, 'Lightbox shows Priority 1 image');
    await clientPage.screenshot({ path: path.join(screenshotsDir, 'qa-client-ex-lightbox-390x844.png') });
    await clientPage.keyboard.press('Escape');
    await clientPage.waitForFunction(() => {
      const lb = document.getElementById('exercisePhotoLightbox');
      const sh = document.getElementById('exerciseSheetOverlay');
      return lb && !lb.classList.contains('open') && sh && sh.classList.contains('open');
    }, { timeout: 10000 });
    await clientPage.click('#exerciseSheetClose');

    // Priority 2 on 0:2 (distinct Maschine/Variant catalog photo)
    await clientPage.evaluate(() => window.openExerciseVisualSheet(0, 2));
    await clientPage.waitForFunction(() => {
      const img = document.querySelector('#exerciseSheetBody img');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 15000 });
    assert.equal(await clientPage.locator('#exerciseSheetBody img').getAttribute('src'), hammerDoc.imageUrl, 'Client renders distinct Hammer Inclinado photo on 0:2');
    await clientPage.click('#exerciseSheetClose');

    // Reused catalog photo on 0:1 (Curl Martillo)
    await clientPage.evaluate(() => window.openExerciseVisualSheet(0, 1));
    await clientPage.waitForFunction(() => {
      const img = document.querySelector('#exerciseSheetBody img');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 15000 });
    assert.equal(await clientPage.locator('#exerciseSheetBody img').getAttribute('src'), exDocAfterCam.imageUrl, 'Client renders reused photo on Curl Martillo 0:1');
    await clientPage.click('#exerciseSheetClose');
    await clientCtx.close();
    stepRec('PRESCRIPTION_OVERRIDE_CLIENT_PRIORITY_LIGHTBOX', 'week=2 p1=RX-0 sameCoachIsolation=DENY lightbox=OK p2=Hammer p3=CurlReused');

    // 6) Remove override (reverts 0:0 to catalog) + remove shared catalog entry (ref-safe delete preserves Storage bytes!)
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]').click();
    await coachPage.waitForSelector('#planPhotoRemoveOverrideBtn', { state: 'visible', timeout: 10000 });
    await coachPage.click('#planPhotoRemoveOverrideBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 15000 });
    await coachPage.waitForFunction(() => {
      const btn = document.querySelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]');
      return btn && btn.classList.contains('has-photo') && !/Particular/.test(btn.textContent || '');
    }, { timeout: 15000 });

    const { ctx: clientCtx2, page: cp2 } = await openClientSession();
    await cp2.evaluate(() => window.openExerciseVisualSheet(0, 0));
    await cp2.waitForFunction(() => {
      const img = document.querySelector('#exerciseSheetBody img');
      return img && img.complete && img.naturalWidth > 0;
    }, { timeout: 15000 });
    assert.equal(await cp2.locator('#exerciseSheetBody img').getAttribute('src'), exDocAfterCam.imageUrl, 'After override removal Client reverts to catalog photo');
    await clientCtx2.close();

    // Remove catalog photo from exPressBancaA while Curl Martillo still references exDocAfterCam.assetRef
    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:0"]').click();
    await coachPage.waitForSelector('#planPhotoSharedWarning', { state: 'visible', timeout: 10000 });
    await coachPage.waitForSelector('#vm-photo-remove', { state: 'visible', timeout: 10000 });
    await coachPage.click('#vm-photo-remove');
    await coachPage.waitForFunction(() => /eliminará al guardar/.test((document.getElementById('vm-photo-status') || {}).textContent || ''));
    await coachPage.click('#planPhotoSaveBtn');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 20000 });

    const exDocAfterRem = (await getDoc(doc(coachASdk.db, 'exercises', EX_CATALOGED_ID))).data();
    assert.equal(exDocAfterRem.imageUrl, '');
    assert.equal(exDocAfterRem.assetRef, '');
    const stillReferencedBytes = new Uint8Array(await getBytes(ref(coachASdk.storage, exDocAfterCam.assetRef)));
    assert.ok(stillReferencedBytes.length > 0, 'Reference-safe deletion preserved Storage file still used by Curl Martillo');
    await assertVisualOnlyInvariants('remove_override_and_ref_safe_delete');
    stepRec('REMOVE_OVERRIDE_REVERT_AND_REF_SAFE_DELETE', `reverted=OK sharedAssetPreserved=${stillReferencedBytes.length}B`);

    // 7) Ownership & Storage/Firestore security matrix + SVG spoof defense
    let coachBFsDenied = false;
    try { await updateDoc(doc(coachBSdk.db, 'exercises', EX_CATALOGED_ID), { imageUrl: 'https://evil.invalid/x.jpg' }); }
    catch (e) { coachBFsDenied = /permission|denied|unauthorized/i.test(String(e && (e.code || e.message))); }
    assert.equal(coachBFsDenied, true, 'Coach B denied Firestore update on Coach A exercise');

    let coachBStDenied = false;
    const validSmallJpeg = new Uint8Array(64);
    validSmallJpeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    validSmallJpeg[62] = 0xff; validSmallJpeg[63] = 0xd9;
    try {
      await uploadBytes(ref(coachBSdk.storage, pathsMod.newPath(coachAUid, EX_CATALOGED_ID)), validSmallJpeg, { contentType: 'image/jpeg' });
    } catch (e) { coachBStDenied = /unauthorized|permission|403/i.test(String(e && (e.code || e.message))); }
    assert.equal(coachBStDenied, true, 'Coach B denied Storage upload into Coach A exercise namespace');

    let athleteBReadDenied = false;
    try { await getBytes(ref(athleteBSdk.storage, hammerDoc.assetRef)); }
    catch (e) { athleteBReadDenied = /unauthorized|permission|403/i.test(String(e && (e.code || e.message))); }
    assert.equal(athleteBReadDenied, true, 'Athlete of Coach B denied reading Coach A exercise media');

    const athleteABytesHammer = new Uint8Array(await getBytes(ref(athleteASdk.storage, hammerDoc.assetRef)));
    const athleteABytesCurl = new Uint8Array(await getBytes(ref(athleteASdk.storage, curlDoc.assetRef)));
    assert.ok(athleteABytesHammer.length > 0 && athleteABytesCurl.length > 0, 'Athlete of Coach A allowed reading Coach A exercise media');

    await coachPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:2"]').click();
    await coachPage.waitForSelector('#vm-photo-pick', { state: 'visible', timeout: 15000 });
    await coachPage.setInputFiles('#vm-photo-file', {
      name: 'spoof.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    });
    await coachPage.waitForFunction(() => /válida|SVG|permitidos/i.test((document.getElementById('vm-photo-status') || {}).textContent || ''));
    const hammerAfterSpoof = (await getDoc(doc(coachASdk.db, 'exercises', hammerDocId))).data();
    assert.equal(hammerAfterSpoof.assetRef, hammerDoc.assetRef, 'Spoofed SVG left Firestore untouched');
    await coachPage.keyboard.press('Escape');
    await coachPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 10000 });
    stepRec('OWNERSHIP_SECURITY_MATRIX', 'CoachB_FS=DENY CoachB_ST=DENY AthleteB_Read=DENY AthleteA_Read=ALLOW SVG=REJECTED');

    // 8) Disabled production gate (`COACH_IMAGE_UPLOAD_ENABLED=false`) + PR #259 `#planMoreMenu` regression check
    await coachCtx.close();
    const disCtx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2 });
    await installStorageBridgeRoute(disCtx);
    const disPage = await disCtx.newPage();
    disPage.on('pageerror', (e) => { throw new Error('Coach disabled pageerror: ' + e.message); });

    await disPage.goto(`${harness.baseUrl}/coach-disabled`, { waitUntil: 'domcontentloaded' });
    await disPage.waitForSelector('#loginEmail', { timeout: 25000 });
    await disPage.fill('#loginEmail', 'coach.a.photo@harness.invalid');
    await disPage.fill('#loginPass', PASSWORD);
    await disPage.click('#loginBtn');
    await disPage.waitForSelector('.nav-item-mobile[data-section="clientes"]', { state: 'visible', timeout: 25000 });
    await disPage.click('.nav-item-mobile[data-section="clientes"]');
    await disPage.waitForSelector('._client-row', { state: 'visible', timeout: 15000 });
    await disPage.locator('._client-row', { hasText: 'Ana Espejo' }).locator('button:has-text("Expediente")').click();
    await disPage.waitForSelector('#ctab_plan', { state: 'visible', timeout: 15000 });
    await disPage.click('#ctab_plan');
    await disPage.waitForSelector('.vdsen-ex-photo-btn[data-plan-ex-photo="0:1"]', { state: 'visible', timeout: 15000 });

    await disPage.locator('.vdsen-ex-photo-btn[data-plan-ex-photo="0:1"]').click();
    await disPage.waitForSelector('#planPhotoDisabledPreview', { state: 'visible', timeout: 15000 });
    await disPage.waitForFunction(() => {
      const im = document.querySelector('#planPhotoDisabledPreview img');
      return im && im.complete && im.naturalWidth > 0;
    }, { timeout: 15000 });
    const disState = await disPage.evaluate(() => ({
      hasVmSection: !!document.getElementById('vm-photo-section'),
      saveDisplay: getComputedStyle(document.getElementById('planPhotoSaveBtn')).display,
      notice: document.getElementById('planPhotoDisabledPreview').textContent,
      imgSrc: (document.querySelector('#planPhotoDisabledPreview img') || {}).src || '',
    }));
    assert.equal(disState.hasVmSection, false, 'Disabled gate must not mount upload controls');
    assert.equal(disState.saveDisplay, 'none');
    assert.match(disState.notice, /COACH_IMAGE_UPLOAD_ENABLED=false/);
    assert.equal(disState.imgSrc, curlDoc.imageUrl, 'Disabled gate still previews existing photo read-only');
    await disPage.screenshot({ path: path.join(screenshotsDir, 'qa-plan-ex-photo-disabled-412x915.png') });

    await disPage.keyboard.press('Escape');
    await disPage.waitForSelector('#planExercisePhotoModal', { state: 'detached', timeout: 10000 });
    const modalStillOpen = await disPage.evaluate(() => getComputedStyle(document.getElementById('clientModal')).display === 'flex');
    assert.equal(modalStillOpen, true, 'Escape closes photo modal while keeping #clientModal open');

    await disPage.click('#planMoreMenuBtn');
    await disPage.waitForSelector('#vdsenMenuHost[data-mode="sheet"]', { state: 'visible', timeout: 10000 });
    assert.equal(await disPage.evaluate(() => !!(window._vdsenMenu && window._vdsenMenu.isOpen())), true, 'PR #259 menu reports open');
    const menuCheck = await disPage.evaluate(() => {
      const host = document.getElementById('vdsenMenuHost');
      const items = Array.from(host.querySelectorAll('.vdsen-menu-portaled button'));
      const minH = items.reduce((m, el) => {
        const s = getComputedStyle(el);
        if (s.display === 'none') return m;
        return Math.min(m, el.getBoundingClientRect().height);
      }, 999);
      return { visibleCount: items.filter(el => getComputedStyle(el).display !== 'none').length, minH: Math.round(minH) };
    });
    assert.ok(menuCheck.visibleCount > 0 && menuCheck.minH >= 44, 'PR #259 sheet items >= 44px');
    await disPage.keyboard.press('Escape');
    await disPage.waitForFunction(() => !(window._vdsenMenu && window._vdsenMenu.isOpen()));
    await disCtx.close();
    stepRec('DISABLED_GATE_AND_PR259_MENU', `notice=OK escapeOrder=OK sheetItems=${menuCheck.visibleCount}`);

    console.log('\nPLAN_EXERCISE_PHOTO_E2E_STEPS=' + results.length + '/' + results.length);
    console.log('PLAN_EXERCISE_PHOTO_E2E=PASS');
  } finally {
    const withTimeout = (p) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    if (browser) await withTimeout(browser.close());
    if (harness && harness.server) try { harness.server.close(); } catch (_) {}
    await Promise.all([coachASdk, coachBSdk, athleteASdk, athleteA2Sdk, athleteBSdk].map(async (sdk) => {
      await withTimeout(signOut(sdk.auth));
      await withTimeout(deleteApp(sdk.app));
    }));
  }
}

if (hasFlag('worker')) {
  runWorker().then(
    () => process.exit(0),
    (err) => {
      console.error('[plan-photo-e2e worker FAILED]', err && err.stack || err);
      process.exit(1);
    }
  );
} else {
  runOuter();
}
