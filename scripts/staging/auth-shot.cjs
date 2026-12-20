'use strict';
// T1260-T1262: an authenticated screenshot is only a valid piece of evidence if the page proves, at capture time, that it is the
// expected synthetic user on the expected route/tab, showing characteristic elements of that screen, with no login screen, no console
// errors and a picture that differs from every other accredited screen. Any failed condition THROWS: a training screen can never be
// "accredited" with a login capture. The manifest records each verdict and the sha256 of the PNG; it never stores a credential.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LOGIN_MARKERS = ['#liEmail', '#liPass', '#loginEmail', '#loginPass', '#loginBtn', '.login-btn'];

// The signed-in identity as the page itself persisted it (Firebase Auth keeps the user in IndexedDB). Only the e-mail is read, to compare it with the expected synthetic user.
async function sessionEmail(page) {
  return page.evaluate(() => new Promise((resolve) => {
    try {
      const open = indexedDB.open('firebaseLocalStorageDb');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        try {
          const db = open.result; const tx = db.transaction('firebaseLocalStorage', 'readonly'); const all = tx.objectStore('firebaseLocalStorage').getAll();
          all.onsuccess = () => { const hit = (all.result || []).map((r) => r && r.value).find((v) => v && v.email); resolve(hit ? hit.email : null); };
          all.onerror = () => resolve(null);
        } catch (e) { resolve(null); }
      };
    } catch (e) { resolve(null); }
  }));
}

class ShotRecorder {
  constructor({ dir, app, expectedUser }) {
    this.dir = dir; this.app = app; this.expectedUser = expectedUser; // expectedUser: { displayName, email }
    this.manifest = []; this.hashes = new Map(); this.consoleErrors = []; this.failedRequests = [];
    fs.mkdirSync(dir, { recursive: true });
  }
  attach(page) {
    page.on('pageerror', (e) => this.consoleErrors.push('PAGEERROR ' + String(e.message).slice(0, 160)));
    page.on('console', (m) => { if (m.type() === 'error') this.consoleErrors.push('CONSOLE ' + m.text().slice(0, 160)); });
    page.on('response', (r) => { if (r.status() >= 400) this.failedRequests.push(r.status() + ' ' + r.url().replace(/\?.*$/, '').slice(0, 160)); });
  }
  // spec: { name, view, tab, route, anyText:[...], allText:[...], selectors:[...], viewport, userText }
  async shot(page, spec) {
    const verdict = { name: spec.name, app: this.app, view: spec.view, tab: spec.tab || null, viewport: spec.viewport || null, at: new Date().toISOString(), checks: {} };
    const fail = (code) => { verdict.verdict = 'FAIL'; verdict.code = code; this.manifest.push(verdict); throw new Error('AUTH_SHOT_REFUSED ' + spec.name + ': ' + code); };
    const state = await page.evaluate(({ markers, selectors, visible }) => ({
      path: location.pathname, title: document.title, text: document.body.innerText || '',
      loginVisible: markers.some((m) => { const e = document.querySelector(m); return !!(e && e.offsetParent !== null); }),
      selectors: selectors.map((s) => !!document.querySelector(s)),
      visible: visible.map((s) => { const e = document.querySelector(s); return !!(e && e.offsetParent !== null && e.getBoundingClientRect().height > 20); }),
      banner: /ENTORNO DE PRUEBAS/.test(document.body.innerText || ''), env: (window.VDSEN_ENV || {}).env || null,
      project: ((window.VDSEN_ENV || {}).firebase || {}).projectId || null,
    }), { markers: LOGIN_MARKERS, selectors: spec.selectors || [], visible: spec.visible || [] });
    verdict.checks.noLoginScreen = !state.loginVisible; if (state.loginVisible) fail('LOGIN_SCREEN_VISIBLE');
    verdict.checks.stagingEnv = state.env === 'staging' && state.project === 'vdsen-ecosistema-staging'; if (!verdict.checks.stagingEnv) fail('NOT_STAGING_ENV');
    verdict.checks.stagingBanner = state.banner; if (!state.banner) fail('STAGING_BANNER_MISSING');
    verdict.checks.route = spec.route ? state.path.endsWith(spec.route) : true; if (!verdict.checks.route) fail('WRONG_ROUTE ' + state.path);
    const txt = state.text.toLowerCase();
    const email = await sessionEmail(page);
    verdict.checks.sessionIdentity = !!email && email === this.expectedUser.email; if (!verdict.checks.sessionIdentity) fail('SESSION_IDENTITY_MISMATCH');
    const user = spec.userOnScreen === false ? '' : (spec.userText || this.expectedUser.displayName || '').toLowerCase();
    verdict.checks.expectedUser = user ? txt.includes(user) : true; if (!verdict.checks.expectedUser) fail('EXPECTED_USER_ABSENT');
    if (spec.absentText) { verdict.checks.absentText = spec.absentText.every((t) => !txt.includes(String(t).toLowerCase())); if (!verdict.checks.absentText) fail('FOREIGN_DATA_VISIBLE'); }
    verdict.checks.allText = (spec.allText || []).every((t) => txt.includes(t.toLowerCase())); if (!verdict.checks.allText) fail('CHARACTERISTIC_TEXT_MISSING');
    verdict.checks.anyText = spec.anyText && spec.anyText.length ? spec.anyText.some((t) => txt.includes(t.toLowerCase())) : true; if (!verdict.checks.anyText) fail('CHARACTERISTIC_TEXT_MISSING_ANY');
    verdict.checks.selectors = state.selectors.every(Boolean); if (!verdict.checks.selectors) fail('CHARACTERISTIC_ELEMENT_MISSING');
    verdict.checks.visible = state.visible.every(Boolean); if (!verdict.checks.visible) fail('CHARACTERISTIC_ELEMENT_NOT_VISIBLE');
    verdict.checks.noConsoleErrors = this.consoleErrors.length === 0; if (!verdict.checks.noConsoleErrors) fail('CONSOLE_ERRORS ' + this.consoleErrors.slice(0, 2).join(' | '));
    const file = path.join(this.dir, spec.name + '.png');
    const buf = await page.screenshot({ path: file, fullPage: !!spec.fullPage });
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    verdict.sha256 = sha; verdict.file = path.basename(file);
    verdict.checks.distinct = !this.hashes.has(sha); if (!verdict.checks.distinct) fail('IDENTICAL_TO ' + this.hashes.get(sha));
    this.hashes.set(sha, spec.name);
    verdict.verdict = 'PASS'; this.manifest.push(verdict); return verdict;
  }
  summary() {
    return { app: this.app, total: this.manifest.length, pass: this.manifest.filter((m) => m.verdict === 'PASS').length, fail: this.manifest.filter((m) => m.verdict === 'FAIL').length,
      consoleErrors: this.consoleErrors.slice(0, 20), failedRequests: [...new Set(this.failedRequests)].slice(0, 20) };
  }
}
module.exports = { ShotRecorder, LOGIN_MARKERS, sessionEmail };
