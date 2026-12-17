// Block 2 verification: real headless Chrome Service Worker installation & CacheStorage check.
// Verifies HTTP 200 on all 4 client /assets/ux/* entries, cache.addAll without error, and zero cdnjs precache.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchUxBrowser } from './browser-helper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const NEW_CLIENT_UX_PATHS = [
  '/assets/ux/vdsen-tokens.css',
  '/assets/ux/vdsen-components.css',
  '/assets/ux/vdsen-rest-timer.js',
  '/assets/ux/vdsen-training-ergonomics.js',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

const ALIAS = {
  '/': 'vdsen-cliente.html',
  '/cliente': 'vdsen-cliente.html',
};

async function startStaticServer() {
  const httpLog = [];
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url || '/', 'http://127.0.0.1').pathname);
    const rel = ALIAS[pathname] || pathname.replace(/^\/+/, '');
    const abs = path.resolve(ROOT, rel);
    if (!abs.startsWith(ROOT + path.sep) && abs !== ROOT) {
      httpLog.push({ pathname, status: 403 });
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
      httpLog.push({ pathname, status: 404 });
      res.writeHead(404);
      res.end('Not found: ' + rel);
      return;
    }
    const ext = path.extname(abs).toLowerCase();
    httpLog.push({ pathname, status: 200 });
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    fs.createReadStream(abs).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    httpLog,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function main() {
  const srv = await startStaticServer();
  let browser = null;
  try {
    // 1. Direct HTTP 200 verification for each new PRECACHE route
    const directStatuses = {};
    for (const p of NEW_CLIENT_UX_PATHS) {
      const r = await fetch(srv.origin + p);
      const txt = await r.text();
      assert.equal(r.status, 200, `Expected HTTP 200 for ${p}, got ${r.status}`);
      assert.ok(txt.length > 0, `Empty body for ${p}`);
      directStatuses[p] = r.status;
    }

    // 2. Real headless Chrome with Service Workers ENABLED
    browser = await launchUxBrowser();
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      serviceWorkers: 'allow',
    });
    await ctx.route((url) => url.hostname !== '127.0.0.1' && url.hostname !== 'localhost', async (route) => {
      const u = route.request().url();
      if (/^https:\/\/fonts\.googleapis\.com/.test(u)) {
        return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      }
      if (/^https:\/\/www\.gstatic\.com\/firebasejs\//.test(u)) {
        return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'export {};' });
      }
      return route.abort();
    });

    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`${srv.origin}/vdsen-cliente.html`, { waitUntil: 'domcontentloaded', timeout: 25000 });
    const swResult = await page.evaluate(async () => {
      if (!('serviceWorker' in navigator)) throw new Error('ServiceWorker API missing');
      const buildTag = 't969-headless-verify';
      const reg = await navigator.serviceWorker.register('/sw.js?build=' + buildTag);
      const sw = reg.installing || reg.waiting || reg.active;
      if (sw && sw.state !== 'activated') {
        await new Promise((resolve, reject) => {
          sw.addEventListener('statechange', () => {
            if (sw.state === 'activated') resolve();
            else if (sw.state === 'redundant') reject(new Error('SW became redundant (cache.addAll failed)'));
          });
          setTimeout(() => reject(new Error('SW activation timeout: state=' + sw.state)), 15000);
        });
      }
      await navigator.serviceWorker.ready;
      const cacheNames = await caches.keys();
      const cacheName = cacheNames.find((k) => k === 'vdsen-' + buildTag) || cacheNames[0];
      if (!cacheName) throw new Error('No CacheStorage entries found');
      const cache = await caches.open(cacheName);
      const keys = await cache.keys();
      const cached = [];
      for (const req of keys) {
        const match = await cache.match(req);
        cached.push({ pathname: new URL(req.url).pathname, url: req.url, status: match ? match.status : null });
      }
      return {
        state: reg.active ? reg.active.state : null,
        cacheName,
        cachedCount: cached.length,
        cached,
      };
    });

    assert.equal(swResult.state, 'activated', 'SW must reach activated state');
    const byPath = Object.fromEntries(swResult.cached.map((c) => [c.pathname, c.status]));
    for (const p of NEW_CLIENT_UX_PATHS) {
      assert.equal(byPath[p], 200, `Expected ${p} in CacheStorage with status 200`);
    }
    assert.equal(
      swResult.cached.some((c) => /cdnjs\.cloudflare\.com/i.test(c.url)),
      false,
      'cdnjs must NOT appear in CacheStorage'
    );

    const serverUxReqs = srv.httpLog.filter((l) => NEW_CLIENT_UX_PATHS.includes(l.pathname));
    assert.ok(serverUxReqs.every((l) => l.status === 200));

    await ctx.close();
    console.log(
      'SW_HEADLESS_PASS',
      JSON.stringify({
        directStatuses,
        swState: swResult.state,
        cacheName: swResult.cacheName,
        cachedCount: swResult.cachedCount,
        verifiedPaths: NEW_CLIENT_UX_PATHS.map((p) => ({ path: p, cacheStatus: byPath[p] })),
        pageErrorsCount: pageErrors.length,
      })
    );
  } finally {
    if (browser) await browser.close();
    await srv.close();
  }
}

main().catch((err) => {
  console.error('SW_HEADLESS_FAIL', err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
