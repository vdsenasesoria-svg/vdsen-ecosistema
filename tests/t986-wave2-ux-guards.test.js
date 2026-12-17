'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const ergUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-training-ergonomics.js'));
const timerUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-rest-timer.js'));
const coachUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-coach-ux.js'));
const renewalUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-renewal-ux.js'));

const clientHtml = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
const coachHtml = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
const swJs = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const renewalsJs = fs.readFileSync(path.join(ROOT, 'assets', 'coach-renewals.js'), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const s = source.indexOf(startMarker);
  assert.ok(s >= 0, 'Missing start marker: ' + startMarker);
  const e = source.indexOf(endMarker, s);
  assert.ok(e > s, 'Missing end marker: ' + endMarker);
  return source.slice(s, e);
}

test('Frente 1: _ensureClientJsPDF enforces timeout on hanging CDN script and recovers cleanly for both callers', async () => {
  const ensureSrc = extractBlock(clientHtml, 'var _clientJsPdfPromise = null;', 'window._uxClientCtx = function()');
  const dlSrc = extractBlock(clientHtml, 'async function downloadMyPlanPDF(){', 'window.downloadMyPlanPDF = downloadMyPlanPDF;');
  const expHead = extractBlock(clientHtml, 'async function exportPDF() {', "const doc = new jsPDF({format:'a4', unit:'mm'});") + '\n  return true;\n}';

  assert.ok(ensureSrc.includes('12000'), '_ensureClientJsPDF must default to 12000ms timeout');

  const toasts = [];
  const removed = [];
  let hangScript = true;
  const sandbox = {
    Error,
    Promise,
    String,
    RegExp,
    Object,
    Date,
    setTimeout,
    clearTimeout,
    __VDSEN_JSPDF_TIMEOUT_MS: 35,
    navigator: { onLine: true },
    localStorage: { getItem: () => 'uid-w2' },
    PLAN: { nombre: 'Wave 2 Plan' },
    FB: {
      auth: { currentUser: { uid: 'uid-w2' } },
      doc: (_db, col, id) => col + '/' + id,
      getDoc: async (ref) => ({
        exists: () => true,
        data: () => (ref.startsWith('clients/')
          ? { displayName: 'Atleta W2', activePlanId: 'p-w2', nutritionPlan: { calorias: 2100 } }
          : { days: [] }),
      }),
    },
    document: {
      head: {
        appendChild(node) {
          if (!hangScript) {
            queueMicrotask(() => {
              sandbox.window.jspdf = { jsPDF: class OkPdf { save() {} } };
              if (typeof node.onload === 'function') node.onload();
            });
          }
        },
      },
      createElement: () => ({
        parentNode: { removeChild: (n) => removed.push(n) },
      }),
    },
    showToast: (msg, isErr) => toasts.push({ msg: String(msg), isErr: !!isErr }),
    VDSEN_PDF: {
      buildPlanPDF: async () => {
        const JsPdf = await sandbox._ensureClientJsPDF();
        return new JsPdf();
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(ensureSrc + '\n' + dlSrc + '\n' + expHead, sandbox);

  // Hanging script -> downloadMyPlanPDF times out cleanly
  await sandbox.downloadMyPlanPDF();
  assert.ok(toasts.some((t) => t.isErr && /Tiempo de espera agotado/i.test(t.msg) && /conexi[óo]n/i.test(t.msg)));
  assert.equal(sandbox._clientJsPdfPromise, null);
  assert.equal(removed.length, 1);

  // Hanging script -> exportPDF times out cleanly
  toasts.length = 0;
  const expRes = await sandbox.exportPDF();
  assert.equal(expRes, undefined);
  assert.ok(toasts.some((t) => t.isErr && /Tiempo de espera agotado/i.test(t.msg)));
  assert.equal(sandbox._clientJsPdfPromise, null);
  assert.equal(removed.length, 2);

  // Subsequent retry succeeds once script responds
  hangScript = false;
  toasts.length = 0;
  const okRes = await sandbox.exportPDF();
  assert.equal(okRes, true);
  assert.equal(toasts.filter((t) => t.isErr).length, 0);
});

test('Frente 1/2/3 pure helpers: network banners, timer announcements/vibration, Coach search & Renewal steps', () => {
  assert.deepEqual(ergUx.formatNetworkBannerState(false, false), {
    visible: true,
    state: 'offline',
    text: 'Sin conexión · modo solo lectura local',
  });
  assert.deepEqual(ergUx.formatNetworkBannerState(true, true), {
    visible: true,
    state: 'online',
    text: 'Conexión restablecida',
  });
  assert.equal(ergUx.formatNetworkBannerState(true, false).visible, false);

  assert.equal(coachUx.formatCoachNetworkState(false, false).visible, true);
  assert.equal(coachUx.formatCoachNetworkState(true, true).state, 'online');

  assert.equal(timerUx.shouldAnnounceRemaining(45, null), false);
  assert.equal(timerUx.shouldAnnounceRemaining(10, 11), true);
  assert.equal(timerUx.shouldAnnounceRemaining(10, 10), false);
  assert.equal(timerUx.shouldAnnounceRemaining(0, 10), true);
  assert.equal(timerUx.triggerSafeVibrate([100], { vibrate: () => true }), true);
  assert.equal(timerUx.triggerSafeVibrate([100], { vibrate: () => { throw new Error('blocked'); } }), false);

  assert.equal(coachUx.isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(coachUx.isEditableTarget({ tagName: 'DIV', isContentEditable: false }), false);
  const picked = coachUx.pickVisibleCoachSearch([
    { id: 'hidden', visible: false, focus() {} },
    { id: 'shown', visible: true, focus() {} },
  ]);
  assert.equal(picked && picked.id, 'shown');

  assert.equal(renewalUx.computeRenewalStep(0, 14, false).step, 1);
  assert.equal(renewalUx.computeRenewalStep(3, 14, false).step, 2);
  assert.equal(renewalUx.computeRenewalStep(14, 14, false).step, 3);
  assert.equal(renewalUx.computeRenewalStep(2, 14, true).step, 3);
});

test('Wave 1 invariants & T897 boundaries remain 100% intact', () => {
  assert.ok(coachHtml.includes("const COACH_BUILD = '17dic-a';"));
  assert.ok(coachHtml.includes('function _setServerReads(on)'));
  assert.ok(coachHtml.includes('¿Falta un cliente?'));
  const uxIdx = coachHtml.indexOf('<script src="assets/ux/vdsen-coach-ux.js"></script>');
  const listIdx = coachHtml.indexOf('<script src="assets/coach-client-list.js"></script>');
  assert.ok(uxIdx > 0 && listIdx > uxIdx);

  const draftBlock = extractBlock(clientHtml, 'var _SET_DRAFTS = Object.create(null);', 'function _showSaveOk()');
  assert.equal(/rootScope|obsTarget/.test(draftBlock), false);
  assert.ok(clientHtml.includes('function _historyBehind('));
  assert.ok(clientHtml.includes('var _rootLagged = _rootLagsMeso('));

  assert.ok(swJs.includes("'legacy-v13'"));
  const precacheBlock = extractBlock(swJs, 'const PRECACHE = [', '];');
  assert.equal(/cdnjs/i.test(precacheBlock), false);

  assert.ok(renewalsJs.includes("return 'exercise-media/' + state.uid + '/clients/' + clientId + '/' + photoId + '/image-'"));
  assert.ok(renewalsJs.includes('consentAt: Date.now()'));

  const renewalSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-renewal-ux.js'), 'utf8');
  assert.equal(/firebase-auth|clients\/|'clients'|'plans'|localStorage|persistentLocalCache/.test(renewalSrc), false);
});
