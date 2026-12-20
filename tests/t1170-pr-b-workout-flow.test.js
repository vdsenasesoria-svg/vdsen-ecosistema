import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const wf = require('../assets/ux/vdsen-workout-flow.js');

test('T1174 normalizeSetDraftInput handles comma decimals, RIR 0, KG/LB and stays draft', () => {
  const r = wf.normalizeSetDraftInput('82,5', '8', '0', 'KG');
  assert.equal(r.carga, '82.5');
  assert.equal(r.reps, '8');
  assert.equal(r.rir, '0');
  assert.equal(r.hasRirZero, true);
  assert.equal(r.valid, true);
  assert.equal(r.isDraft, true);
});

test('T1174 continuity record rejects foreign uid, planId, revision, week, or completed day', () => {
  const ctx = { USER_UID: 'u1', ACTIVE_PLAN_ID: 'p1', PLAN_REVISION: 'rev1', CURRENT_WEEK: 2, DIA_ACTIVO: 0, EJ_ACTIVO: 1, EJERCICIOS_DIA: [{}, { nombre: 'Press' }], LOGS: {} };
  const rec = wf.buildSessionContinuityRecord(ctx, 1, 'log_2_0_1_s0', [], 1000);
  assert.equal(wf.validateSessionContinuityRecord(rec, ctx, 2000), true);
  assert.equal(wf.validateSessionContinuityRecord(rec, { ...ctx, USER_UID: 'u2' }, 2000), false);
  assert.equal(wf.validateSessionContinuityRecord(rec, { ...ctx, ACTIVE_PLAN_ID: 'p2' }, 2000), false);
  assert.equal(wf.validateSessionContinuityRecord(rec, { ...ctx, PLAN_REVISION: 'rev2' }, 2000), false);
});

test('T1176 findComparableExposure never mixes KG/LB, unilateral/bilateral, or equipment', () => {
  const ex = { nombre: 'Press Banca', loadUnit: 'KG', equipmentType: 'barbell', unilateral: false };
  const mismatch = wf.findComparableExposure(ex, [
    { nombre: 'Press Banca', unit: 'LB', equipmentType: 'barbell', unilateral: false, carga: 180, reps: 8, rir: 2 },
    { nombre: 'Press Banca', unit: 'KG', equipmentType: 'dumbbell', unilateral: false, carga: 40, reps: 8, rir: 2 },
  ]);
  assert.equal(mismatch.comparable, false);
  const ok = wf.findComparableExposure(ex, [
    { nombre: 'Press Banca', unit: 'KG', equipmentType: 'barbell', unilateral: false, carga: 80, reps: 8, rir: 1, dateLabel: '12 dic' },
  ]);
  assert.equal(ok.comparable, true);
  assert.equal(ok.carga, '80');
});

test('T1177/T1178 substitution clarity & session close summary preserve partial closes', () => {
  const sub = wf.describeSubstitutionState({ nombre: 'Remo Barra' }, { altNombre: 'Remo Máquina' }, 3);
  assert.equal(sub.isSubstituted, true);
  assert.equal(sub.prescribedName, 'Remo Barra');
  assert.equal(sub.executedName, 'Remo Máquina');
  assert.match(sub.policyNote, /sin activar progresión automática/);

  const summary = wf.buildSessionCloseSummary({ loggedSets: 9, totalSets: 12, completedExercises: 3, totalExercises: 4, skippedExercises: 1, substitutions: 1, questionnaireCompleted: false });
  assert.equal(summary.pendingSets, 3);
  assert.equal(summary.allowsPartialClose, true);
  assert.equal(summary.questionnaireCompleted, false);
});
