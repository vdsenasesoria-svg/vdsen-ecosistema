'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const timerUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-rest-timer.js'));
const ergUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-training-ergonomics.js'));
const coachUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-coach-ux.js'));
const renewalUx = require(path.join(ROOT, 'assets', 'ux', 'vdsen-renewal-ux.js'));

test('T971 normalizeDecimalInput normalizes commas and keeps valid decimal strings', () => {
  assert.equal(ergUx.normalizeDecimalInput('82,5'), '82.5');
  assert.equal(ergUx.normalizeDecimalInput(' 100.25 '), '100.25');
  assert.equal(ergUx.normalizeDecimalInput('67,,5a'), '67.5');
  assert.equal(ergUx.normalizeDecimalInput('12.3.4'), '12.34');
  assert.equal(ergUx.normalizeDecimalInput(''), '');
});

test('T972 rest timer state pauses, resumes and adjusts anchored by timestamp without drift', () => {
  const t0 = 1_700_000_000_000;
  const base = { endAt: t0 + 90_000, total: 90, paused: false, pausedRemainingMs: 0 };
  assert.equal(timerUx.computeRemainingSeconds(base.endAt, t0 + 29_500), 61);

  const paused = timerUx.pauseState(base, t0 + 30_000);
  assert.equal(paused.paused, true);
  assert.equal(paused.endAt, null);
  assert.equal(paused.pausedRemainingMs, 60_000);

  const adjustedPaused = timerUx.adjustState(paused, -15, t0 + 40_000);
  assert.equal(adjustedPaused.pausedRemainingMs, 45_000);
  assert.equal(adjustedPaused.total, 75);

  const resumed = timerUx.resumeState(adjustedPaused, t0 + 100_000);
  assert.equal(resumed.paused, false);
  assert.equal(resumed.endAt, t0 + 145_000);
  assert.equal(timerUx.computeRemainingSeconds(resumed.endAt, t0 + 100_000), 45);
  assert.equal(timerUx.formatCountdown(75), '1:15');
});

test('T973 classifyExerciseBadges derives only truthful badges from real exercise fields', () => {
  const badges = ergUx.classifyExerciseBadges({
    exerciseType: 'strength',
    equipmentType: 'machine',
    unilateral: true,
    weightedBodyweight: true,
    technique: 'dropset',
    loadUnit: 'lb',
  });
  const labels = badges.map((b) => b.label);
  assert.deepEqual(labels, ['Unilateral', 'Con lastre', 'Máquina', 'Dropset', 'LB']);
  assert.deepEqual(ergUx.classifyExerciseBadges(null), []);
});

test('T981 classifySyncState maps all 7 explicit Spanish states deterministically', () => {
  assert.deepEqual(ergUx.classifySyncState({ requiresIntervention: true }), { code: 'intervention', label: 'Requiere intervención' });
  assert.deepEqual(ergUx.classifySyncState({ online: false }), { code: 'offline', label: 'Sin conexión' });
  assert.deepEqual(ergUx.classifySyncState({ online: true, lastSaveError: true }), { code: 'retryable', label: 'Error recuperable' });
  assert.deepEqual(ergUx.classifySyncState({ online: true, inFlight: 1 }), { code: 'syncing', label: 'Sincronizando' });
  assert.deepEqual(ergUx.classifySyncState({ online: true, hasPendingWrites: true }), { code: 'pending', label: 'Guardado pendiente' });
  assert.deepEqual(ergUx.classifySyncState({ online: true, hasLocalDrafts: true }), { code: 'local', label: 'Datos locales' });
  assert.deepEqual(ergUx.classifySyncState({ online: true }), { code: 'confirmed', label: 'Guardado confirmado' });
});

test('T978 renewal progress count & T897 static security boundaries hold', () => {
  const prog = renewalUx.countAnsweredFields({ a: 'ok', b: ' ', c: 'si', d: '3' });
  assert.equal(prog.answered, 3);
  assert.equal(prog.total, 14);
  assert.ok(renewalUx.PHOTO_GUIDE_ITEMS.length >= 3);
  assert.match(renewalUx.formatRenewalStatusNotice('expired'), /fecha límite/i);

  const renewalSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-renewal-ux.js'), 'utf8');
  assert.equal(/firebase-auth|clients\/|'clients'|'plans'|localStorage|persistentLocalCache/.test(renewalSrc), false);

  const coachUxSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-coach-ux.js'), 'utf8');
  assert.equal(/toDataURL|getDownloadURL|renewal_photos/.test(coachUxSrc), false);
});

test('T977/T978 Coach photo helpers format sizes, metadata and lightbox zoom bounds', () => {
  const meta = coachUx.summarizePhotoMeta({ name: 'frente.jpg', size: 256000, type: 'image/jpeg' }, 1200, 1600);
  assert.equal(meta.sizeLabel, '250 KB');
  assert.equal(meta.dimensions, '1200×1600 px');
  assert.equal(coachUx.computeLightboxZoom(1, 'toggle'), 2);
  assert.equal(coachUx.computeLightboxZoom(2, 'toggle'), 1);
  assert.equal(coachUx.computeLightboxZoom(3, 'in'), 3);
  assert.equal(coachUx.computeLightboxZoom(1, 'out'), 1);
});

test('T979 Client jsPDF deferred loader removes blocking script in head', () => {
  const clientHtml = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');
  const head = clientHtml.slice(0, clientHtml.indexOf('</head>'));
  assert.equal(/jspdf\.umd\.min\.js/.test(head), false, 'Blocking jsPDF script tag removed from <head>');
  assert.ok(clientHtml.includes('async function _ensureClientJsPDF()'));
});
