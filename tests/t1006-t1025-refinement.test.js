'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const workoutFlow = require(path.join(ROOT, 'assets', 'ux', 'vdsen-workout-flow.js'));
const restTimer = require(path.join(ROOT, 'assets', 'ux', 'vdsen-rest-timer.js'));
const comparator = require(path.join(ROOT, 'assets', 'ux', 'vdsen-photo-comparator.js'));
const grantValidator = require(path.join(ROOT, 'docs', 'antigravity-t1006-t1025', 'prototypes', 'photo-grant-validator.cjs'));

test('T1006 findReusablePreviousSet prefers same-session set, respects unit matching, never auto-saves', () => {
  const ctx = {
    CURRENT_WEEK: 2,
    unit: 'KG',
    LOGS: {
      log_2_0_0_s0: { done: true, carga: '80', reps: '8', unit: 'KG', rir_real: 2 },
    },
    prevWeekReuseFn: () => ({ load: 77.5, reps: 9, unit: 'KG' }),
    exNoteCtxFn: () => ({ id: 'ex0' }),
  };

  const fromToday = workoutFlow.findReusablePreviousSet(ctx, 0, 0, 1);
  assert.equal(fromToday.source, 'today_set');
  assert.equal(fromToday.carga, '80');
  assert.equal(fromToday.reps, '8');

  const fromPrevWeek = workoutFlow.findReusablePreviousSet(ctx, 0, 0, 0);
  assert.equal(fromPrevWeek.source, 'prev_week');
  assert.equal(fromPrevWeek.carga, '77.5');

  const mismatchUnit = workoutFlow.findReusablePreviousSet({ ...ctx, unit: 'LB' }, 0, 0, 0);
  assert.equal(mismatchUnit, null, 'Must never cross-reuse KG into LB');

  const flowSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-workout-flow.js'), 'utf8');
  const reuseBlock = flowSrc.slice(flowSrc.indexOf('reuseBtn.onclick'), flowSrc.indexOf('activeCard.dataset.uxFlowWired'));
  assert.equal(/completeSet|saveLogs/.test(reuseBlock), false, 'Reuse button only prepares draft and focuses RIR');
});

test('T1007 contextual keyboard dock lives outside .set-actions and preserves T593F static rule', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-components.css'), 'utf8');
  const flowSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-workout-flow.js'), 'utf8');
  assert.match(flowSrc, /document\.body\.appendChild\(bar\)/);
  assert.match(css, /\.ux-kb-next,\s*\.ux-kb-save\s*\{[\s\S]*?min-height:\s*44px/);
  assert.match(css, /body\.ux-kb-open\s+#tabEntr[\s\S]*?padding-bottom:\s*65vh\s*!important;/);
});

test('T1009 session continuity isolates user/plan/revision/week/completion/expiry and performs zero Firestore log writes', () => {
  const now = 1_760_000_000_000;
  const ctx = {
    USER_UID: 'u_a',
    ACTIVE_PLAN_ID: 'plan_1',
    PLAN_REVISION: 'rev_2',
    CURRENT_WEEK: 2,
    DIA_ACTIVO: 1,
    EJ_ACTIVO: 2,
    EJERCICIOS_DIA: [{}, {}, { nombre: 'Prensa 45' }],
    LOGS: {},
  };
  const rec = workoutFlow.buildSessionContinuityRecord(ctx, 1, 'log_2_1_2_s0', ['log_2_1_2_s1'], now);
  assert.equal(rec.uid, 'u_a');
  assert.equal(rec.exerciseName, 'Prensa 45');

  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, ctx, now + 60_000), true);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, { ...ctx, USER_UID: 'u_b' }, now + 60_000), false);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, { ...ctx, ACTIVE_PLAN_ID: 'plan_2' }, now + 60_000), false);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, { ...ctx, PLAN_REVISION: 'rev_3' }, now + 60_000), false);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, { ...ctx, CURRENT_WEEK: 3 }, now + 60_000), false);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, { ...ctx, LOGS: { done_2_1: true } }, now + 60_000), false);
  assert.equal(workoutFlow.validateSessionContinuityRecord(rec, ctx, now + 73 * 3600 * 1000), false);

  const flowSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-workout-flow.js'), 'utf8');
  assert.equal(/setDoc|updateDoc|_doSaveLogs|saveLogs\(/.test(flowSrc), false);
});

test('T1010 rest timer validates uid/plan/revision scope and clamps against device clock skew', () => {
  const scope = { uid: 'u1', planId: 'p1', planRevision: 'r1' };
  assert.equal(restTimer.isContextMatchingScope({ uid: 'u1', planId: 'p1', planRevision: 'r1' }, scope), true);
  assert.equal(restTimer.isContextMatchingScope({ uid: 'u2', planId: 'p1', planRevision: 'r1' }, scope), false);
  assert.equal(restTimer.isContextMatchingScope({ uid: 'u1', planId: 'p2', planRevision: 'r1' }, scope), false);
  assert.equal(restTimer.isContextMatchingScope({ uid: 'u1', planId: 'p1', planRevision: 'r2' }, scope), false);

  // Device clock pushed backward by 2 hours while page session matches monotonic clock
  const state = {
    total: 90,
    paused: false,
    sessionId: 'sess_1',
    endAt: 1_700_000_090_000,
    monoEndAt: 50_000,
  };
  const jumpedWallNow = 1_700_000_000_000 - 7_200_000;
  assert.equal(restTimer.computeClampedRemainingSeconds(state, jumpedWallNow, 20_000, 'sess_1'), 30);
  // Cross-reload fallback cannot exceed state.total even if clock jumped backward
  assert.equal(restTimer.computeClampedRemainingSeconds(state, jumpedWallNow, 20_000, 'other_sess'), 90);
});

test('T1011 home summary copy uses human language without internal telemetry/flag terms', () => {
  const ergSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-training-ergonomics.js'), 'utf8');
  const start = ergSrc.indexOf('function enhanceHomeSummary()');
  const end = ergSrc.indexOf('// ── T975', start);
  assert.ok(start !== -1 && end > start);
  const fnBody = ergSrc.slice(start, end);
  assert.equal(/NUMERIC_APPLY_ENABLED|STOP_ACTIVE|Apply OFF|Motor científico|Solo observación|LEDGER|CANARY|RUNTIME|FENCE/.test(fnBody), false);
  assert.match(fnBody, /Tu entrenamiento está listo/);
  assert.match(fnBody, /Tu entrenamiento quedó guardado/);
});

test('T1012 buildComparableHistorySummary guards against substitutions and unit mismatches', () => {
  const baseCtx = {
    CURRENT_WEEK: 3,
    unit: 'KG',
    EJERCICIOS_DIA: [{ nombre: 'Press banca', prescriptionExerciseId: 'px_1', loadUnit: 'KG' }],
    LOGS: {},
    getExposuresFn: () => [
      { week: 2, confidence: 'HIGH', sets: [{ carga: 80, reps: 8, rir_real: 2, unit: 'KG' }, { carga: 80, reps: 7, rir_real: 1, unit: 'KG' }] },
    ],
  };

  const ok = workoutFlow.buildComparableHistorySummary(baseCtx, 0, 0);
  assert.equal(ok.compatible, true);
  assert.equal(ok.topLoad, 80);
  assert.equal(ok.topReps, 8);

  const substituted = workoutFlow.buildComparableHistorySummary({
    ...baseCtx,
    LOGS: { exsub_3_0_0: { nombre: 'Press mancuernas', prescriptionExerciseId: 'px_other' } },
  }, 0, 0);
  assert.equal(substituted.compatible, false);

  const mixedUnit = workoutFlow.buildComparableHistorySummary({
    ...baseCtx,
    unit: 'LB',
  }, 0, 0);
  assert.equal(mixedUnit.compatible, false);
});

test('T1013 summarizeCheckinFieldState & T1021 formatSubstitutionBanner produce truthful states', () => {
  assert.equal(workoutFlow.summarizeCheckinFieldState('', '', true).code, 'omitted');
  assert.equal(workoutFlow.summarizeCheckinFieldState('8h', '8h', true).code, 'saved');
  assert.equal(workoutFlow.summarizeCheckinFieldState('9h', '8h', true).code, 'entered');
  assert.equal(workoutFlow.summarizeCheckinFieldState('9h', '8h', false).code, 'pending');

  const banner = workoutFlow.formatSubstitutionBanner(
    'Pechuga de pollo',
    { nombre: 'Clara de huevo', gramos: 250, u: 'g' }
  );
  assert.equal(banner.original, 'Pechuga de pollo');
  assert.equal(banner.chosen, 'Clara de huevo (250g)');
  assert.equal(workoutFlow.formatSubstitutionBanner({ nombre: 'Pollo' }, { nombre: 'Pollo' }), null);
});

test('T1017 & T1022 Coach wrap rules, 44px controls, Alt+1..4 editor guard & focus trap exist', () => {
  const css = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-components.css'), 'utf8');
  const coachUx = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-coach-ux.js'), 'utf8');
  assert.match(css, /#clientModal\s+#clientNavBar,[\s\S]*?flex-wrap:\s*wrap/);
  assert.match(css, /\.vdsen-context-pill button\s*\{[\s\S]*?min-height:\s*44px\s*!important/);
  assert.match(coachUx, /function isEditableTarget/);
  assert.match(coachUx, /TEXTAREA[\s\S]*isContentEditable/);
  assert.match(coachUx, /ev\.key === 'Tab'/);
  assert.match(coachUx, /prevFocus\.focus/);
});

test('T1018 lightweight renewal CSS (~1.5 KB) & Alt-C photo-grant-validator security matrix', () => {
  const renHtml = fs.readFileSync(path.join(ROOT, 'renovacion.html'), 'utf8');
  assert.ok(renHtml.includes('assets/ux/vdsen-renewal.css'));
  assert.equal(renHtml.includes('assets/ux/vdsen-components.css'), false);
  const renCssSize = fs.statSync(path.join(ROOT, 'assets', 'ux', 'vdsen-renewal.css')).size;
  const fullCssSize = fs.statSync(path.join(ROOT, 'assets', 'ux', 'vdsen-components.css')).size;
  assert.ok(renCssSize < 4096 && renCssSize < fullCssSize / 5, `Expected compact CSS, got ${renCssSize} vs ${fullCssSize}`);

  const jpegMagic = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x11)]);
  const pngMagic = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0x22)]);
  const webpMagic = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(64, 0x33)]);

  assert.equal(grantValidator.inspectImageMagicBytes(jpegMagic).format, 'image/jpeg');
  assert.equal(grantValidator.inspectImageMagicBytes(pngMagic).format, 'image/png');
  assert.equal(grantValidator.inspectImageMagicBytes(webpMagic).format, 'image/webp');

  assert.equal(grantValidator.inspectImageMagicBytes(Buffer.from('<html><script>alert(1)</script></html>')).valid, false);
  assert.equal(grantValidator.inspectImageMagicBytes(Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00')).valid, false);
  assert.equal(grantValidator.inspectImageMagicBytes(Buffer.from('%PDF-1.7\n1 0 obj\n')).valid, false);
  assert.equal(grantValidator.inspectImageMagicBytes(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')).valid, false);
  const polyglot = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20, 0), Buffer.from('<script>alert(1)</script>')]);
  assert.equal(grantValidator.inspectImageMagicBytes(polyglot).valid, false);

  const now = 1_760_000_000_000;
  const grant = {
    grantId: 'g1',
    clientId: 'cli_1',
    coachId: 'coach_1',
    renewalId: 'ren_1',
    scope: 'renewal_photos_upload',
    expiresAt: now + 60_000,
    revoked: false,
  };

  const validSub = grantValidator.validatePhotoSubmission({
    grant,
    actorUid: 'cli_1',
    nowMs: now,
    files: [
      { angle: 'frente', bytes: jpegMagic, declaredMime: 'image/jpeg' },
      { angle: 'perfil', bytes: pngMagic, declaredMime: 'image/png' },
    ],
  });
  assert.equal(validSub.ok, true);
  assert.equal(validSub.acceptedFiles.length, 2);
  assert.equal(validSub.acceptedFiles[0].stripExifRequired, true);

  // Reject cross-tenant, expired, revoked, wrong scope, replay, duplicate, >3 files, >500KB
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_other', nowMs: now, files: [{ bytes: jpegMagic }] }).code, 'CROSS_TENANT_FORBIDDEN');
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_1', nowMs: now + 120_000, files: [{ bytes: jpegMagic }] }).code, 'GRANT_EXPIRED');
  assert.equal(grantValidator.validatePhotoSubmission({ grant: { ...grant, revoked: true }, actorUid: 'cli_1', nowMs: now, files: [{ bytes: jpegMagic }] }).code, 'GRANT_REVOKED');
  assert.equal(grantValidator.validatePhotoSubmission({ grant: { ...grant, scope: 'wrong' }, actorUid: 'cli_1', nowMs: now, files: [{ bytes: jpegMagic }] }).code, 'INVALID_SCOPE');
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_1', nowMs: now, usedGrantIds: new Set(['g1']), files: [{ bytes: jpegMagic }] }).code, 'GRANT_ALREADY_CONSUMED');
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_1', nowMs: now, files: [{ bytes: jpegMagic }, { bytes: jpegMagic }] }).code, 'DUPLICATE_PHOTO_SHA256');
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_1', nowMs: now, files: [{ bytes: jpegMagic }, { bytes: pngMagic }, { bytes: webpMagic }, { bytes: Buffer.concat([jpegMagic, Buffer.from([1])]) }] }).code, 'TOO_MANY_FILES');
  assert.equal(grantValidator.validatePhotoSubmission({ grant, actorUid: 'cli_1', nowMs: now, files: [{ bytes: Buffer.concat([jpegMagic, Buffer.alloc(500 * 1024)]) }] }).code, 'FILE_EXCEEDS_MAX_BYTES');
});

test('T1019 experimental photo comparator bounds, angle sorting & security/cleanup invariants', () => {
  assert.equal(comparator.clampZoom(0.5), 1);
  assert.equal(comparator.clampZoom(2.5), 2.5);
  assert.equal(comparator.clampZoom(6), 3);
  assert.equal(comparator.clampOffset(-300), -180);
  assert.equal(comparator.clampOffset(300), 180);

  const items = [
    { id: 'p2', angle: 'frente', dateTs: 2000 },
    { id: 'p1', angle: 'frente', dateTs: 1000 },
    { id: 'p3', angle: 'perfil', dateTs: 1500 },
  ];
  const pair = comparator.pickDefaultPair(items);
  assert.equal(pair.left.id, 'p1');
  assert.equal(pair.right.id, 'p2');
  assert.equal(comparator.filterPhotosByAngle(items, 'perfil').length, 1);

  const cmpSrc = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-photo-comparator.js'), 'utf8');
  assert.equal(/toDataURL|getDownloadURL|renewal_photos|localStorage/.test(cmpSrc), false);
  assert.match(cmpSrc, /URL\.revokeObjectURL/);
});
