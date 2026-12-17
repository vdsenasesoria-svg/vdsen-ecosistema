'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const clientHtml = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
const coachHtml = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
const swJs = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
const manifestJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const renewalsJs = fs.readFileSync(path.join(ROOT, 'assets', 'coach-renewals.js'), 'utf8');
const matrixMjs = fs.readFileSync(path.join(ROOT, 'tests', 'antigravity-ux', 'e2e-matrix.mjs'), 'utf8');

function extractBlock(source, startMarker, endMarker) {
  const s = source.indexOf(startMarker);
  assert.ok(s >= 0, 'Missing start marker: ' + startMarker);
  const e = source.indexOf(endMarker, s);
  assert.ok(e > s, 'Missing end marker: ' + endMarker);
  return source.slice(s, e);
}

test('Block 1: vdsen-cliente.html keeps global _SET_DRAFTS MutationObserver without #tabEntr rootScope short-circuit', () => {
  const draftBlock = extractBlock(clientHtml, 'var _SET_DRAFTS = Object.create(null);', 'function _showSaveOk()');
  assert.equal(/rootScope|obsTarget/.test(draftBlock), false, 'Reverted rootScope/obsTarget must not short-circuit body modals');
  assert.ok(draftBlock.includes("document.querySelectorAll('input[id]')"));
  assert.ok(draftBlock.includes('.observe(document.documentElement, { childList: true, subtree: true })'));
});

test('Block 2: sw.js keeps legacy-v13 fallback, adds the 4 client /assets/ux/* entries, and excludes cdnjs', () => {
  assert.ok(swJs.includes("'legacy-v13'"));
  const precacheBlock = extractBlock(swJs, 'const PRECACHE = [', '];');
  for (const p of [
    '/assets/ux/vdsen-tokens.css',
    '/assets/ux/vdsen-components.css',
    '/assets/ux/vdsen-rest-timer.js',
    '/assets/ux/vdsen-training-ergonomics.js',
  ]) {
    assert.ok(precacheBlock.includes("'" + p + "'"), 'sw.js PRECACHE missing ' + p);
  }
  assert.equal(/cdnjs/i.test(precacheBlock), false, 'cdnjs must never be added to sw.js PRECACHE');
});

test('Block 3 (T979): head removes blocking jsPDF script and both PDF entry points fail cleanly offline', async () => {
  const head = clientHtml.slice(0, clientHtml.indexOf('</head>'));
  assert.equal(/jspdf\.umd\.min\.js/.test(head), false, 'Blocking jsPDF script tag removed from <head>');
  assert.match(clientHtml, /async function _ensureClientJsPDF\s*\(/);
  assert.ok(clientHtml.includes('async function buildPlanPDF(data){\n    const jsPDF = await _ensureClientJsPDF();') || clientHtml.includes('const jsPDF = await _ensureClientJsPDF();'));

  const ensureSrc = extractBlock(clientHtml, 'var _clientJsPdfPromise = null;', 'window._uxClientCtx = function()');
  const dlSrc = extractBlock(clientHtml, 'async function downloadMyPlanPDF(){', 'window.downloadMyPlanPDF = downloadMyPlanPDF;');
  const expHead = extractBlock(clientHtml, 'async function exportPDF() {', "const doc = new jsPDF({format:'a4', unit:'mm'});") + '\n  return true;\n}';

  function makeSandbox({ online, scriptMode }) {
    const toasts = [];
    const appended = [];
    const sandbox = {
      Error,
      Promise,
      String,
      RegExp,
      Object,
      Date,
      setTimeout,
      clearTimeout,
      navigator: { onLine: online },
      localStorage: { getItem: () => 'uid-test' },
      PLAN: { nombre: 'Plan Prueba' },
      FB: {
        auth: { currentUser: { uid: 'uid-test' } },
        doc: (_db, col, id) => col + '/' + id,
        getDoc: async (ref) => ({
          exists: () => true,
          data: () => (ref.startsWith('clients/')
            ? { displayName: 'Atleta Prueba', activePlanId: 'plan-1', nutritionPlan: { calorias: 2200 } }
            : { days: [] }),
        }),
      },
      document: {
        head: {
          appendChild(node) {
            appended.push(node);
            queueMicrotask(() => {
              if (scriptMode === 'error' && typeof node.onerror === 'function') node.onerror(new Error('network'));
              else if (scriptMode === 'empty-onload' && typeof node.onload === 'function') node.onload();
              else if (scriptMode === 'ok') {
                sandbox.window.jspdf = { jsPDF: class MockJsPdf { save() {} } };
                if (typeof node.onload === 'function') node.onload();
              }
            });
          },
        },
        createElement: () => ({ parentNode: { removeChild() {} } }),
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
    return { sandbox, toasts, appended };
  }

  // Case A: navigator.onLine === false
  {
    const { sandbox, toasts, appended } = makeSandbox({ online: false, scriptMode: 'error' });
    await sandbox.downloadMyPlanPDF();
    const dlErr = toasts.find((t) => t.isErr);
    assert.ok(dlErr && /conexi[óo]n/i.test(dlErr.msg), 'downloadMyPlanPDF offline toast must explain connection required');
    assert.equal(appended.length, 0, 'Must not inject CDN script when navigator.onLine === false');

    toasts.length = 0;
    const expRes = await sandbox.exportPDF();
    assert.equal(expRes, undefined, 'exportPDF must return cleanly without throwing when offline');
    const expErr = toasts.find((t) => t.isErr);
    assert.ok(expErr && /conexi[óo]n/i.test(expErr.msg), 'exportPDF offline toast must explain connection required');
  }

  // Case B: navigator.onLine === true, CDN fails (onerror), then recovers cleanly on retry
  {
    const { sandbox, toasts } = makeSandbox({ online: true, scriptMode: 'error' });
    await sandbox.downloadMyPlanPDF();
    assert.ok(toasts.some((t) => t.isErr && /conexi[óo]n/i.test(t.msg)));
    toasts.length = 0;
    await sandbox.exportPDF();
    assert.ok(toasts.some((t) => t.isErr && /conexi[óo]n/i.test(t.msg)));
    assert.equal(sandbox._clientJsPdfPromise, null, 'Failed jsPDF load must clear cached promise for retry');
  }
});

test('Block 4: coach-renewals addPhotos keeps consent, exercise-media path, and R_PHOTO_POLICY guard', () => {
  assert.ok(/async function addPhotos\s*\(\s*c\s*,\s*r\s*,\s*files\s*,\s*hostEl\s*\)/.test(renewalsJs));
  assert.ok(renewalsJs.includes("return 'exercise-media/' + state.uid + '/clients/' + clientId + '/' + photoId + '/image-'"));
  assert.ok(renewalsJs.includes('consentAt: Date.now()'));
  assert.ok(renewalsJs.includes('voluntariamente, con ropa deportiva habitual, y autoriza que las guardes'));
  assert.ok(matrixMjs.includes("'R_PHOTO_POLICY'") && matrixMjs.includes("'NOT_SUPPORTED_BY_SECURITY_CONTRACT'"));
});

test('Block 5: vdsen-coach.html and vdsen-cliente.html preserve Coach 17dic-a controls and script order', () => {
  assert.ok(coachHtml.includes("const COACH_BUILD = '17dic-a';"));
  assert.ok(coachHtml.includes('function _setServerReads(on)'));
  assert.ok(coachHtml.includes('¿Falta un cliente?'));
  const setServerBlock = extractBlock(coachHtml, 'function _setServerReads(on)', 'const _SERVER_READS_BUTTON');
  assert.equal((setServerBlock.match(/location\.reload\(\)/g) || []).length, 1, 'CN1.4 single reload guard');
  const uxScriptIdx = coachHtml.indexOf('<script src="assets/ux/vdsen-coach-ux.js"></script>');
  const listScriptIdx = coachHtml.indexOf('<script src="assets/coach-client-list.js"></script>');
  assert.ok(uxScriptIdx > 0 && listScriptIdx > uxScriptIdx, 'vdsen-coach-ux.js must load strictly before coach-client-list.js');
  assert.ok(clientHtml.includes('function _historyBehind('));
  assert.ok(clientHtml.includes('var _rootLagged = _rootLagsMeso('));
});

test('Block 6: manifest.json uses #C6FF00 accent and removes #D4A843', () => {
  const src = JSON.stringify(manifestJson);
  assert.ok(src.includes('%23C6FF00'));
  assert.equal(src.includes('%23D4A843'), false);
});
