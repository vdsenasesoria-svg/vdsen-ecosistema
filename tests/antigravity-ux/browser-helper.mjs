// Shared Playwright + Axe + Viewport + Network setup for Antigravity T969-T985.
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

function findDefaultChrome() {
  const pwRoot = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  if (fs.existsSync(pwRoot)) {
    const dirs = fs.readdirSync(pwRoot).filter((d) => /^chromium-/.test(d)).sort().reverse();
    for (const d of dirs) {
      const exe = path.join(pwRoot, d, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return '';
}

function resolvePackage(pkgName, toolsDir) {
  const candidates = [
    toolsDir ? path.join(toolsDir, 'node_modules', pkgName) : '',
    process.env.NODE_PATH ? process.env.NODE_PATH.split(path.delimiter).map((p) => path.join(p, pkgName)) : [],
  ].flat().filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return pkgName;
}

export const TOOLS_DIR = process.env.VDSEN_UX_TOOLS_DIR || '';
export const ARTIFACTS_DIR = process.env.VDSEN_UX_ARTIFACTS_DIR
  || path.join(os.tmpdir(), 'vdsen-ux-artifacts');
export const CHROME_PATH = process.env.VDSEN_UX_CHROME_PATH || findDefaultChrome();

const { chromium } = require(resolvePackage('playwright-core', TOOLS_DIR));
export const AXE_PATH = path.join(resolvePackage('axe-core', TOOLS_DIR), 'axe.min.js');

// Mandatory CSS viewports + landscape + Android Chromium emulation + 200% zoom simulation.
export const VIEWPORTS = [
  { id: '320x568', width: 320, height: 568, isMobile: true, hasTouch: true, deviceScaleFactor: 2, label: 'Mobile XS (320x568)' },
  { id: '360x800', width: 360, height: 800, isMobile: true, hasTouch: true, deviceScaleFactor: 3, label: 'Android Base (360x800)' },
  { id: '375x812', width: 375, height: 812, isMobile: true, hasTouch: true, deviceScaleFactor: 3, label: 'Mobile S (375x812)' },
  { id: '390x844', width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3, label: 'Mobile M (390x844)' },
  { id: '412x915', width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2.625, label: 'Android L (412x915)' },
  { id: '430x932', width: 430, height: 932, isMobile: true, hasTouch: true, deviceScaleFactor: 3, label: 'Mobile XL (430x932)' },
  { id: '768x1024', width: 768, height: 1024, isMobile: false, hasTouch: true, deviceScaleFactor: 2, label: 'Tablet Portrait (768x1024)' },
  { id: '1366x768', width: 1366, height: 768, isMobile: false, hasTouch: false, deviceScaleFactor: 1, label: 'Laptop Desktop (1366x768)' },
  { id: '1920x1080', width: 1920, height: 1080, isMobile: false, hasTouch: false, deviceScaleFactor: 1, label: 'Desktop Full (1920x1080)' },
  { id: '800x360-landscape', width: 800, height: 360, isMobile: true, hasTouch: true, deviceScaleFactor: 2, label: 'Landscape Phone (800x360)' },
  {
    id: 'galaxy-android-emu',
    width: 360,
    height: 800,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    label: 'Samsung Galaxy Android Chromium Emulation (NOT physical hardware)',
  },
  { id: 'zoom-200-683x384', width: 683, height: 384, isMobile: false, hasTouch: false, deviceScaleFactor: 2, label: '200% Reflow Equivalence (1366/2)' },
];

export async function launchUxBrowser() {
  return chromium.launch({
    executablePath: fs.existsSync(CHROME_PATH) ? CHROME_PATH : undefined,
    headless: true,
    args: ['--disable-gpu-sandbox', '--no-sandbox'],
  });
}

export async function createUxContext(browser, {
  origin,
  mode = 'harness',
  viewport = { width: 390, height: 844 },
  isMobile = true,
  hasTouch = true,
  deviceScaleFactor = 2,
  userAgent,
  seedDocs = null,
  authUser = null,
  authUsers = null,
  blockFontsAndCdn = false,
  recordNetwork = false,
} = {}) {
  const opts = {
    viewport,
    isMobile,
    hasTouch,
    deviceScaleFactor,
    serviceWorkers: 'block',
  };
  if (userAgent) opts.userAgent = userAgent;
  const ctx = await browser.newContext(opts);

  if (mode === 'harness' && (seedDocs || authUser || authUsers)) {
    await ctx.addInitScript(({ docs, user, users }) => {
      window.__UX_AUTH_STATE__ = window.__UX_AUTH_STATE__ || {
        currentUser: null,
        listeners: [],
        users: Object.create(null),
        failNextSignIn: null,
      };
      if (user !== undefined) window.__UX_AUTH_STATE__.currentUser = user;
      if (users) Object.assign(window.__UX_AUTH_STATE__.users, users);

      window.__UX_FS_STORE__ = window.__UX_FS_STORE__ || {
        docs: new Map(),
        listeners: [],
        pendingWrites: false,
        fromCache: false,
        failNextWrite: null,
        failNextRead: null,
      };
      if (docs) {
        window.__UX_FS_STORE__.docs = new Map(Object.entries(docs));
      }
      if (user && user.uid) {
        try {
          localStorage.setItem('vdsen_uid', user.uid);
          localStorage.setItem('vdsen_wn_v7', '1');
        } catch (_) {}
      }
    }, { docs: seedDocs, user: authUser, users: authUsers });
  }

  // Track requests for perf metrics
  const reqLog = [];
  if (recordNetwork) {
    ctx.on('response', async (res) => {
      try {
        const req = res.request();
        const url = req.url();
        const rt = req.resourceType();
        const headers = await res.allHeaders().catch(() => ({}));
        let size = Number(headers['content-length'] || 0);
        if (!size && (url.startsWith(origin) || rt === 'stylesheet' || rt === 'script' || rt === 'document')) {
          try {
            const buf = await res.body();
            size = buf ? buf.byteLength : 0;
          } catch (_) {}
        }
        reqLog.push({ url, resourceType: rt, status: res.status(), bytes: size });
      } catch (_) {}
    });
  }

  await ctx.route('**/*', async (route) => {
    const reqUrl = route.request().url();
    if (reqUrl.startsWith('https://www.gstatic.com/firebasejs/10.12.0/')) {
      const file = reqUrl.slice('https://www.gstatic.com/firebasejs/10.12.0/'.length).split('?')[0];
      const base = mode === 'emulator' ? '/__fb_emu/' : '/__ux_stubs/';
      const resp = await fetch(origin + base + file);
      const body = await resp.text();
      return route.fulfill({
        status: resp.status,
        contentType: 'text/javascript; charset=utf-8',
        headers: { 'access-control-allow-origin': '*' },
        body,
      });
    }
    if (blockFontsAndCdn && /^https?:\/\//.test(reqUrl) && !reqUrl.startsWith(origin) && !reqUrl.startsWith('http://127.0.0.1:')) {
      if (reqUrl.includes('fonts.googleapis.com')) {
        return route.fulfill({ status: 200, contentType: 'text/css; charset=utf-8', body: '' });
      }
      return route.abort();
    }
    return route.continue();
  });

  ctx.__reqLog = reqLog;
  return ctx;
}
