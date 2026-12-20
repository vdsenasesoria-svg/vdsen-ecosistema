'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const COACH = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');

function extractFn(src, sig) {
  const idx = src.indexOf(sig);
  assert.ok(idx !== -1, 'Missing signature: ' + sig);
  const open = sig.endsWith('{') ? idx + sig.length - 1 : src.indexOf('{', idx);
  let depth = 0, inSq = false, inDq = false, inTpl = false, esc = false;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (esc) { esc = false; continue; }
    if (ch === '\\' && (inSq || inDq || inTpl)) { esc = true; continue; }
    if (ch === "'" && !inDq && !inTpl) inSq = !inSq;
    else if (ch === '"' && !inSq && !inTpl) inDq = !inDq;
    else if (ch === '`' && !inSq && !inDq) inTpl = !inTpl;
    else if (!inSq && !inDq && !inTpl) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) return src.slice(idx, i + 1);
      }
    }
  }
  throw new Error('Unclosed function for ' + sig);
}

test('Coach head preserves T156-H (no competing manifest) while setting mobile theme and Apple icon', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'manifest-coach.json')), false, 'No separate manifest-coach.json competing with Client PWA');
  const head = COACH.slice(0, COACH.indexOf('</head>'));
  assert.equal(/rel="manifest"/.test(head), false, 'T156-H Item9: Coach must not link a manifest');
  assert.match(head, /<meta\s+name="theme-color"\s+content="#0A0A0A">/);
  assert.match(head, /<meta\s+name="apple-mobile-web-app-capable"\s+content="yes">/);
  assert.match(head, /<link\s+rel="apple-touch-icon"\s+href="data:image\/svg\+xml,/);
});

test('Coach head removes duplicate Inter font and lazy-loads jsPDF + PDF.js on demand', () => {
  const head = COACH.slice(0, COACH.indexOf('</head>'));
  const fontLinks = head.match(/fonts\.googleapis\.com\/css2\?family=Inter/g) || [];
  assert.equal(fontLinks.length, 1, 'Exact 1 Inter font stylesheet link in head');
  assert.equal(/jspdf\.umd\.min\.js/.test(head), false, 'No blocking jsPDF script tag in head');
  assert.equal(/pdf\.min\.js/.test(head), false, 'No blocking pdf.min.js script tag in head');

  const ensureJsPdf = extractFn(COACH, 'async function _ensureJsPDF()');
  assert.match(ensureJsPdf, /_loadExternalScriptOnce\('https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jspdf\/2\.5\.1\/jspdf\.umd\.min\.js'\)/);
  const ensurePdfJs = extractFn(COACH, 'async function _ensurePdfJs()');
  assert.match(ensurePdfJs, /_loadExternalScriptOnce\('https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/pdf\.js\/3\.11\.174\/pdf\.min\.js'\)/);

  assert.equal((COACH.match(/window\.jspdf\b/g) || []).length, (ensureJsPdf.match(/window\.jspdf\b/g) || []).length, 'Only _ensureJsPDF references window.jspdf directly');
  assert.equal((COACH.match(/pdfjs-dist\/build\/pdf/g) || []).length, (ensurePdfJs.match(/pdfjs-dist\/build\/pdf/g) || []).length, 'Only _ensurePdfJs references pdfjs-dist/build/pdf directly');
  assert.match(extractFn(COACH, 'async function generateMesocyclePDF('), /await _ensureJsPDF\(\)/);
  assert.match(extractFn(COACH, 'async function generateFullClientReport('), /await _ensureJsPDF\(\)/);
  assert.match(extractFn(COACH, 'async function parsePlanFromPDF('), /await _ensurePdfJs\(\)/);
  assert.match(extractFn(COACH, 'async function buildPlanPDF('), /await _ensureJsPDF\(\)/);
  assert.match(extractFn(COACH, 'async function buildFichaPDF({ nombre, codigoDx, fechaDx, fot }) {'), /await _ensureJsPDF\(\)/);
});

test('Firestore initializes persistentLocalCache with safe fallback', () => {
  assert.match(COACH, /initializeFirestore,\s*persistentLocalCache,\s*getFirestore/);
  assert.match(COACH, /initializeFirestore\(app,\s*\{\s*localCache:\s*persistentLocalCache\(\)\s*\}\)/);
  assert.match(COACH, /catch\s*\(_fsCacheErr\)\s*\{\s*db\s*=\s*getFirestore\(app\);\s*\}/);
});

test('_askConfirm avoids raw HTML injection, supports Escape, replaces legacy confirms, and preserves T145-H activation confirm', () => {
  const askFn = extractFn(COACH, 'function _askConfirm(msg)');
  assert.equal(askFn.includes('${msg}'), false, '_askConfirm must not interpolate raw msg into HTML');
  assert.match(askFn, /ov\.querySelector\('#_ack_msg'\)\.textContent\s*=\s*String\(/);
  assert.match(askFn, /ev\.key\s*===\s*'Escape'/);
  assert.match(askFn, /removeEventListener\('keydown',\s*onKey\)/);

  const assignFn = extractFn(COACH, 'async function assignLegacyClient(clientId)');
  assert.match(assignFn, /await _askConfirm\(/);
  assert.equal(/window\.confirm\(/.test(assignFn), false);

  const patchBlock = COACH.slice(COACH.indexOf('const { patch } = _buildPatchPayload(fd);'), COACH.indexOf('updatedBy: \'coach-patch\''));
  assert.match(patchBlock, /await _askConfirm\(/);
  assert.equal(/confirm\(/.test(patchBlock), false);

  const repairBlock = COACH.slice(COACH.indexOf("overlay.querySelector('#eci-repairuid-btn').onclick"), COACH.indexOf('// 2. Crear doc en el nuevo UID'));
  assert.match(repairBlock, /await _askConfirm\(/);
  assert.equal(/(?<!_ask)confirm\(/.test(repairBlock), false);

  // T145-H contract preserved
  const activateIdx = COACH.indexOf("const confirmed = window.confirm(\n        '¿Activar plan para este cliente?");
  assert.ok(activateIdx !== -1, 'T145-H synchronous window.confirm preserved in plan activation');
});

test('WhatsApp messages use dynamic _getClientAppUrl() instead of hardcoded production URL', () => {
  assert.equal(COACH.includes('https://vdsen-ecosistema.vercel.app/cliente'), false, 'No hardcoded production /cliente link in WhatsApp messages');

  const urlFn = extractFn(COACH, 'function _getClientAppUrl()');
  const sb1 = { location: { origin: 'https://vdsen-preview.vercel.app' }, window: { VDSEN_ENV: { fallbackBaseUrl: 'https://vdsen-ecosistema.vercel.app' } } };
  vm.createContext(sb1);
  assert.equal(vm.runInContext(urlFn + '; _getClientAppUrl()', sb1), 'https://vdsen-preview.vercel.app/cliente');

  const sb2 = { location: { origin: 'file://' }, window: { VDSEN_ENV: { fallbackBaseUrl: 'https://vdsen-ecosistema.vercel.app' } } }; // T1239: the fallback comes from the build-selected environment (production here)
  vm.createContext(sb2);
  assert.equal(vm.runInContext(urlFn + '; _getClientAppUrl()', sb2), 'https://vdsen-ecosistema.vercel.app/cliente');
});

test('Exercise catalog exposes 1-tap photo filter (Sin foto / Con foto) and safety gates stay intact', () => {
  assert.match(COACH, /id="exFilterPhoto"[\s\S]*value="without"[\s\S]*value="with"/);
  const filterFn = extractFn(COACH, 'window._filterExercisesAdv = function()');
  assert.match(filterFn, /exFilterPhoto/);
  assert.match(filterFn, /photo === 'without' && hasPhoto/);
  assert.match(filterFn, /photo === 'with' && !hasPhoto/);

  assert.match(COACH, /var COACH_IMAGE_UPLOAD_ENABLED = true;/);
});
