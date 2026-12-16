'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../assets/engine-diagnostics.js');
const sync = require('../api/_planActivationSync.js');

const UPDATED = '2026-12-01T00:00:00.000Z';
const ex = (pid, extra) => Object.assign({ exerciseName: 'Sintético', prescriptionExerciseId: pid, sets: [{ setIndex: 0 }] }, extra || {});
const plan = (exercises, extra) => Object.assign({ coachId: 'coach-synthetic-1', clientId: 'client-synthetic-1', updatedAt: UPDATED, days: [{ exercises }] }, extra || {});

test('the Coach diagnosis applies the same plan integrity rules as the server', () => {
  const fixtures = [
    null,
    plan([ex('p1'), ex('p2')]),
    plan([ex('p1'), ex('p1')]),
    plan([ex(undefined)]),
    plan([ex(42)]),
    plan([ex('con espacio')]),
    plan([ex('c1', { exerciseType: 'cardio' })]),
    plan([ex('p1'), ex(undefined, { exerciseType: 'cardio' })]),
    plan([ex('p1'), ex('p1', { tipo: 'Cardio' })]),
    plan([], { days: [] }),
    plan([ex('p1')], { updatedAt: 1764547200000 }),
  ];
  for (const fixture of fixtures) {
    const server = sync.validateNewPlanForEngine(fixture), client = D.planReadiness(fixture);
    assert.deepEqual({ ok: client.ok, reasons: client.reasons, pidCount: client.pidCount },
      { ok: server.ok, reasons: server.reasons, pidCount: server.pidCount || 0 }, JSON.stringify(fixture));
  }
});

test('authority is shown only for a verified server reply and eligibility is never assumed', () => {
  const base = { clientId: 'client-synthetic-1', activePlanId: 'plan-1', plan: plan([ex('p1')]), meso: { planId: 'plan-1', currentWeek: 2, entries: { done_1_0: true } } };
  const row = (rows, key) => rows.find((r) => r.key === key);
  const none = D.diagnose(Object.assign({ status: null }, base));
  assert.equal(row(none, 'contract').state, 'ok');
  assert.equal(row(none, 'log').state, 'ok');
  assert.equal(row(none, 'integration').state, 'unknown');
  assert.equal(row(none, 'eligibility').state, 'unknown');
  assert.equal(row(none, 'authority').state, 'pending');
  const claimed = D.diagnose(Object.assign({ status: { status: 'AUTHORIZATION_PENDING', engineState: 'AUTHORIZATION_PENDING', numericApplyAuthorized: true, commercialAuthorized: true } }, base));
  assert.equal(row(claimed, 'authority').state, 'pending', 'a flag without a verified status grants nothing');
  const outside = D.diagnose(Object.assign({ status: { status: 'NOT_COMMERCIALLY_AUTHORIZED', engineState: 'BLOCKED_COMMERCIAL', commercialAuthorized: false } }, base));
  assert.equal(row(outside, 'eligibility').state, 'blocked');
  assert.match(row(outside, 'integration').detail, /padrón/);
  const otherLog = D.diagnose(Object.assign({}, base, { meso: { planId: 'plan-0' }, status: null }));
  assert.equal(row(otherLog, 'log').state, 'blocked');
  assert.equal(row(D.diagnose(Object.assign({}, base, { meso: null })), 'log').state, 'pending');
  assert.equal(row(D.diagnose(Object.assign({}, base, { meso: undefined })), 'log').state, 'unknown');
  assert.equal(D.diagnose({ clientId: 'x' }).length, 1);
  assert.equal(D.explain('constructor'), 'Motivo técnico: constructor');
});

test('importing a plan for a client outside the roster reports readiness and grants nothing', async () => {
  const data = {
    'coaches/coach-synthetic-1': { role: 'coach' },
    'clients/client-synthetic-1': { coachId: 'coach-synthetic-1', activePlanId: 'plan-1' },
    'plans/plan-1': plan([ex('p1'), ex('p2')]),
  };
  const writes = [], lines = [];
  const ref = (key) => ({ get: async () => ({ exists: Object.hasOwn(data, key), data: () => structuredClone(data[key]) }),
    set: async () => writes.push(key), update: async () => writes.push(key) });
  const handler = sync.makeHandler({
    db: { collection: (col) => ({ doc: (id) => ref(col + '/' + id) }), runTransaction: async () => { throw new Error('no write expected'); } },
    verifyIdToken: async () => ({ uid: 'coach-synthetic-1' }), log: (line) => lines.push(line), singleCoachDynamicOnboarding: false,
    commercialRoster: { schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', activeUids: ['roster-member-1'] },
  });
  const call = async () => {
    const out = {};
    await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { clientId: 'client-synthetic-1', planId: 'plan-1' } },
      { setHeader() {}, status(c) { out.status = c; return this; }, json(b) { out.body = b; return out; } });
    return out;
  };
  const first = await call(), second = await call();
  assert.deepEqual(first.body, second.body);
  assert.equal(first.body.status, 'NOT_COMMERCIALLY_AUTHORIZED');
  assert.equal(first.body.technicalReady, true);
  assert.equal(first.body.commercialAuthorized, false);
  assert.equal(first.body.numericApplyAuthorized, false);
  assert.equal(first.body.cohortId, null);
  assert.deepEqual(writes, []);
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[0]).technicalReady, true);
  assert.ok(!lines.join(' ').includes('synthetic'), 'no identity reaches the log');
});

test('the diagnosis panel is read-only', () => {
  const coach = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
  const body = coach.slice(coach.indexOf('async function _showEngineDiagnosis'), coach.indexOf('async function _recoverActivePlanIntegration'));
  assert.ok(body.length > 200);
  assert.doesNotMatch(body, /setDoc|updateDoc|addDoc|deleteDoc|runTransaction|method:\s*'POST'|<button/);
});

test('the diagnosis shows the commercial record, the last cloud save, the engine state and what is missing', () => {
  const base = { clientId: 'client-synthetic-1', activePlanId: 'plan-1', plan: plan([ex('p1')]), status: null };
  const row = (rows, key) => rows.find((r) => r.key === key);
  const record = { commercial: { code: 'ACTIVO', label: 'Activo confirmado' }, validity: { code: 'VENCIDO', label: 'Vencido' }, process: { code: 'ENVIADA', label: 'Ficha enviada' } };
  const rows = D.diagnose(Object.assign({ record, meso: { planId: 'plan-1', updatedAt: Date.parse(UPDATED), entries: {} } }, base));
  assert.deepEqual(['commercial', 'validity', 'renewal'].map((k) => row(rows, k).state), ['ok', 'blocked', 'pending']);
  assert.equal(row(rows, 'sync').detail, '2026-12-01 00:00 UTC');
  assert.equal(row(rows, 'engine').state, 'unknown');
  assert.equal(row(rows, 'next').state, 'ok');
  const missing = D.diagnose(Object.assign({ meso: null }, base, { plan: plan([ex(undefined)]) }));
  assert.match(row(missing, 'next').detail, /identificadores.*Recuperar integración/);
  assert.equal(row(missing, 'commercial'), undefined, 'no record, no claim');
  const stopped = D.diagnose(Object.assign({ meso: null }, base, { status: { status: 'NOT_COMMERCIALLY_AUTHORIZED', engineState: 'BLOCKED_COMMERCIAL', commercialAuthorized: false } }));
  assert.match(row(stopped, 'engine').detail, /padrón/);
  assert.equal(row(stopped, 'authority').state, 'pending');
  assert.equal(D.diagnose({ clientId: 'x', record }).length, 4, 'the record is shown even without a plan');
});

test('the last session and the last engine decision are reported, and a late decision is never shown as usable', () => {
  const shadow = require('../assets/progression-auto-apply-shadow.js');
  const stamp = (iso) => ({ seconds: Date.parse(iso) / 1000, nanoseconds: 0 });
  const record = (committed) => ({ planId: 'plan-1', state: 'PENDING', exerciseNameSnapshot: 'Synthetic press', updatedAt: '2026-12-16T18:00:00.000Z',
    confirmation: { schema: shadow.CONFIRMATION_SCHEMA, committedAt: stamp(committed), windowStartsAt: '2026-12-16T17:00:00.000Z', windowEndsAt: '2026-12-16T19:00:00.000Z' } });
  const view = (committed) => D.diagnose({ clientId: 'client-synthetic-1', activePlanId: 'plan-1', plan: plan([ex('p1')]), status: null, standing: shadow.decisionStanding,
    meso: { planId: 'plan-1', currentWeek: 2, entries: { done_1_0: true, done_1_1: true, done_2_0: false }, progressionApplications: { k: record(committed) } } });
  const row = (rows, key) => rows.find((r) => r.key === key);
  assert.match(row(view('2026-12-16T18:00:00.000Z'), 'session').detail, /Semana 1 · día 2/);
  assert.equal(row(view('2026-12-16T18:00:00.000Z'), 'decision').state, 'pending');
  assert.equal(row(view('2026-12-16T19:00:01.000Z'), 'decision').state, 'blocked');
  assert.match(row(view('2026-12-16T19:00:01.000Z'), 'decision').detail, /fuera de su ventana/);
  assert.equal(row(view('2026-12-16T19:00:01.000Z'), 'authority').state, 'pending');
});
