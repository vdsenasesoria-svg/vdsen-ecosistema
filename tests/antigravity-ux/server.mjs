// Isolated UX, Performance, Accessibility & E2E HTTP server on 127.0.0.1:4179 (never uses repo defaults).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderStubAppJs,
  renderStubAuthJs,
  renderStubFirestoreJs,
  renderStubStorageJs,
} from './firebase-stubs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const ROUTE_ALIAS = {
  '/': 'vdsen-cliente.html',
  '/cliente': 'vdsen-cliente.html',
  '/vdsen-cliente': 'vdsen-cliente.html',
  '/coach': 'vdsen-coach.html',
  '/vdsen-coach': 'vdsen-coach.html',
  '/renovacion': 'renovacion.html',
  '/demo': 'docs/antigravity-t969-t985/design-system-demo.html',
};

export async function startUxServer({
  port = 4179,
  host = '127.0.0.1',
  mode = 'harness',
  projectId = 'demo-vdsen-ux-t969',
  authHost = '127.0.0.1:9179',
  firestoreHost = '127.0.0.1',
  firestorePort = 8979,
  storageHost = '127.0.0.1',
  storagePort = 9279,
} = {}) {
  const sdkCache = new Map();
  const apiLog = [];

  async function fetchRawFirebaseSdk(fileName) {
    const allowed = new Set([
      'firebase-app.js',
      'firebase-auth.js',
      'firebase-firestore.js',
      'firebase-storage.js',
    ]);
    if (!allowed.has(fileName)) return null;
    if (sdkCache.has(fileName)) return sdkCache.get(fileName);
    const r = await fetch(`https://www.gstatic.com/firebasejs/10.12.0/${fileName}`);
    if (!r.ok) throw new Error(`Failed fetching ${fileName}: ${r.status}`);
    let code = await r.text();
    // Keep internal SDK cross-imports on the same /__fb_emu/raw/ module graph so app/provider registries match.
    code = code.replace(
      /https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/(firebase-[a-z]+\.js)/g,
      `http://${host}:${port}/__fb_emu/raw/$1`
    );
    sdkCache.set(fileName, code);
    return code;
  }

  function renderEmuWrapper(fileName) {
    const rawBase = `http://${host}:${port}/__fb_emu/raw`;
    if (fileName === 'firebase-app.js') {
      return `
import * as realApp from '${rawBase}/firebase-app.js';
export * from '${rawBase}/firebase-app.js';
export function initializeApp(config, name) {
  const emuCfg = { ...(config || {}), projectId: ${JSON.stringify(projectId)}, authDomain: ${JSON.stringify(authHost)} };
  return realApp.initializeApp(emuCfg, name);
}
`;
    }
    if (fileName === 'firebase-auth.js') {
      return `
import * as realAuth from '${rawBase}/firebase-auth.js';
export * from '${rawBase}/firebase-auth.js';
const connected = new WeakSet();
export function getAuth(app) {
  const auth = realAuth.getAuth(app);
  if (!connected.has(auth)) {
    connected.add(auth);
    realAuth.connectAuthEmulator(auth, ${JSON.stringify('http://' + authHost)}, { disableWarnings: true });
  }
  return auth;
}
`;
    }
    if (fileName === 'firebase-firestore.js') {
      return `
import * as realFs from '${rawBase}/firebase-firestore.js';
export * from '${rawBase}/firebase-firestore.js';
const connected = new WeakSet();
function wire(db) {
  if (!connected.has(db)) {
    connected.add(db);
    realFs.connectFirestoreEmulator(db, ${JSON.stringify(firestoreHost)}, ${firestorePort});
  }
  return db;
}
export function persistentLocalCache() { return realFs.memoryLocalCache(); }
export function initializeFirestore(app, settings) {
  const clean = { ...(settings || {}), localCache: realFs.memoryLocalCache() };
  return wire(realFs.initializeFirestore(app, clean));
}
export function getFirestore(app) {
  return wire(realFs.getFirestore(app));
}
`;
    }
    if (fileName === 'firebase-storage.js') {
      return `
import * as realSt from '${rawBase}/firebase-storage.js';
export * from '${rawBase}/firebase-storage.js';
const connected = new WeakSet();
export function getStorage(app, bucketUrl) {
  const st = realSt.getStorage(app, bucketUrl);
  if (!connected.has(st)) {
    connected.add(st);
    realSt.connectStorageEmulator(st, ${JSON.stringify(storageHost)}, ${storagePort});
  }
  return st;
}
`;
    }
    return null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${host}:${port}`);
      const pathname = decodeURIComponent(url.pathname);

      if (pathname === '/__ux_health') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, mode, projectId }));
        return;
      }

      if (pathname === '/__ux_api_log') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ apiLog }));
        return;
      }

      if (pathname.startsWith('/__ux_stubs/')) {
        const name = pathname.slice('/__ux_stubs/'.length);
        let js = null;
        if (name === 'firebase-app.js') js = renderStubAppJs();
        else if (name === 'firebase-auth.js') js = renderStubAuthJs();
        else if (name === 'firebase-firestore.js') js = renderStubFirestoreJs();
        else if (name === 'firebase-storage.js') js = renderStubStorageJs();
        if (!js) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
        res.end(js);
        return;
      }

      if (pathname.startsWith('/__fb_emu/raw/')) {
        const fileName = pathname.slice('/__fb_emu/raw/'.length);
        const code = await fetchRawFirebaseSdk(fileName);
        if (!code) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
        res.end(code);
        return;
      }

      if (pathname.startsWith('/__fb_emu/')) {
        const fileName = pathname.slice('/__fb_emu/'.length);
        const js = renderEmuWrapper(fileName);
        if (!js) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
        res.end(js);
        return;
      }

      if (pathname.startsWith('/api/')) {
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        const rawBody = Buffer.concat(chunks).toString('utf8');
        apiLog.push({ path: pathname, method: req.method, at: new Date().toISOString(), bodyLength: rawBody.length });
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, skipped: true, reason: 'NUMERIC_APPLY_DISABLED_IN_UX_HARNESS', synthetic: true }));
        return;
      }

      const rel = ROUTE_ALIAS[pathname] || pathname.replace(/^\/+/, '');
      const abs = path.resolve(ROOT, rel);
      if (!abs.startsWith(ROOT + path.sep) && abs !== ROOT) {
        res.writeHead(403); res.end('Forbidden'); return;
      }
      if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404); res.end('Not found: ' + rel); return;
      }
      const ext = path.extname(abs).toLowerCase();
      res.writeHead(200, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      fs.createReadStream(abs).pipe(res);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Server error: ' + err.message);
    }
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  return {
    origin: `http://${host}:${port}`,
    apiLog,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// CLI mode when run directly
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const modeArg = process.argv.includes('--mode') ? process.argv[process.argv.indexOf('--mode') + 1] : 'harness';
  const srv = await startUxServer({ mode: modeArg });
  console.log('UX_SERVER_LISTENING', srv.origin, 'mode=' + modeArg);
}
