'use strict';
// T1283–T1287: the server evaluator is the client's own engine; these tests pin that, its refusal to invent evidence and its parity with the client.
const test = require('node:test'), { mock } = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.join(__dirname, '..');
const core = require(path.join(root, 'assets/progression-engine-core.js'));
const gen = require(path.join(root, 'scripts/engine/build-engine-core.cjs'));
const L = require(path.join(root, 'scripts/engine/extract-lib.cjs'));
const evaluator = require(path.join(root, 'api/_evidenceEvaluator.js'));
const shadow = require(path.join(root, 'assets/progression-auto-apply-shadow.js'));
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T12:00:00.000Z') });   // every time in this file is injected; the wall clock is frozen so nothing can depend on it
const NOW = '2026-12-20T12:00:00.000Z';

function plan(nEx = 2, { reps = 10, rir = 2, sets = 3, weeks = 6, rirByWeek } = {}) {
  return { weeks, rirByWeek, days: [{ dayIndex: 0, label: 'D1', exercises: Array.from({ length: nEx }, (_, i) => ({ exerciseName: 'Ejercicio ' + i, prescriptionExerciseId: 'pid-' + i, exerciseId: 'ex-' + i,
    sets: Array.from({ length: sets }, (_, s) => ({ setIndex: s, repsTarget: reps, rirTarget: rir, restSeconds: 90 })) })) }] };
}
function closed(p, { week = 1, di = 0, carga = '60', reps, rir = '2', ics = '9', pump = '1', unit = 'KG', post = {} } = {}) {
  const logs = {};
  p.days[di].exercises.forEach((e, ei) => e.sets.forEach((s, si) => { logs['log_' + week + '_' + di + '_' + ei + '_s' + si] = { carga, reps: String(reps || s.repsTarget), rir_real: rir, ics, pump, unit, done: true, ts: 1 }; }));
  logs['done_' + week + '_' + di] = { ts: 2 };
  logs['postsession_' + week + '_' + di] = Object.assign({ eimd: 1, articularPain: { present: false, pattern: '' }, sleepHours: 8, rpeAverage: 7, ts: 3 }, post);
  return logs;
}
const ev = (p, logs, extra = {}) => core.evaluateSession(Object.assign({ planData: p, planId: 'plan-1', uid: 'u', week: 1, dayIndex: 0, logs, now: NOW }, extra));

test('T1283.1 the committed core IS the client engine text: regenerating produces the same file', () => {
  assert.equal(gen.build(), fs.readFileSync(gen.OUT, 'utf8'), 'vdsen-cliente.html engine changed: run node scripts/engine/build-engine-core.cjs');
});

test('T1283.2 explicit refusal when evidence is insufficient: nothing is invented', () => {
  const p = plan(), logs = closed(p);
  const noDone = Object.assign({}, logs); delete noDone.done_1_0;
  assert.equal(ev(p, noDone).reason, 'SESSION_NOT_CLOSED');
  const noPost = Object.assign({}, logs); delete noPost.postsession_1_0;
  assert.equal(ev(p, noPost).reason, 'POSTSESSION_MISSING');
  const onlyMarks = { done_1_0: { ts: 1 }, postsession_1_0: { eimd: 1 } };
  assert.equal(ev(p, onlyMarks).reason, 'NO_CONFIRMED_SETS');
  const unconfirmed = closed(p); Object.keys(unconfirmed).filter((k) => k.startsWith('log_')).forEach((k) => { unconfirmed[k].done = false; });
  assert.equal(ev(p, unconfirmed).reason, 'NO_CONFIRMED_SETS');
  const auto = closed(p); Object.keys(auto).filter((k) => k.startsWith('log_')).forEach((k) => { auto[k].autoFilled = true; });
  assert.equal(ev(p, auto).reason, 'NO_CONFIRMED_SETS', 'autofilled sets are not evidence');
  assert.equal(core.evaluateSession({ planData: null, week: 1, dayIndex: 0, logs }).reason, 'INPUT_INVALID');
  assert.equal(ev(p, logs, { week: 0 }).reason, 'INPUT_INVALID');
});

test('T1283.3 deterministic, clock-injected, does not mutate its inputs', () => {
  const p = plan(), logs = closed(p, { rir: '4' }), before = JSON.stringify([p, logs]);
  const a = ev(p, logs), b = ev(p, logs);
  assert.equal(a.status, 'EVALUATED'); assert.deepEqual(a, b);
  assert.equal(a.progrec.calculatedAt, NOW); assert.equal(a.progrec.engineState.generatedAt, NOW);
  assert.equal(JSON.stringify([p, logs]), before);
  const later = ev(p, logs, { now: '2026-12-21T00:00:00.000Z' });
  assert.deepEqual(later.progrec.recommendations, a.progrec.recommendations);
});

test('T1283.4 a late set confirmation changes the evidence digest; evaluator never overwrites a browser progrec', () => {
  const p = plan(), logs = closed(p);
  const browser = { calculatedAt: '2026-12-20T11:00:00.000Z', recommendations: [{ exerciseName: 'X', action: 'maintain' }] };
  const out = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: Object.assign({ progrec_1_0: browser }, logs), now: NOW });
  assert.deepEqual(out.entries, {}); assert.equal(out.outcomes[0].status, 'BROWSER_PROGREC_PRESENT');
  const d1 = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: logs, now: NOW });
  assert.equal(d1.outcomes[0].status, 'DERIVED'); assert.equal(d1.entries.progrec_1_0.source, 'SERVER_EVALUATOR');
  const logs2 = JSON.parse(JSON.stringify(logs)); logs2.log_1_0_0_s0.reps = '9';
  const d2 = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: logs2, now: NOW });
  assert.notEqual(d1.entries.progrec_1_0.evaluator.evidenceDigest, d2.entries.progrec_1_0.evaluator.evidenceDigest);
});

test('T1283.5 a session without closure or post-session is reported, never promoted to completed by inference', () => {
  const p = plan(), logs = closed(p); delete logs.done_1_0;
  const out = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: logs, now: NOW });
  assert.deepEqual(out.entries, {}); assert.deepEqual(out.outcomes, []);   // no done_ key => not even a candidate session
  const half = closed(p); delete half.postsession_1_0;
  const o2 = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: half, now: NOW });
  assert.equal(o2.outcomes[0].reason, 'POSTSESSION_MISSING'); assert.deepEqual(o2.entries, {});
});

// ---- parity with the CLIENT engine, executed from vdsen-cliente.html's own text with a hand-built renderer-shape plan (independent of the adapter) ----
function clientReference(p, logs, { week = 1, di = 0, coach = [], units = {} } = {}) {
  const decls = (clientReference.decls = clientReference.decls || L.load(path.join(root, 'vdsen-cliente.html')));
  const names = L.closure(decls, ['calculateProgression', 'getExUnit']).filter((n) => !/^(ciKey|_exNote\w*|toggleExNoteHistory|_escHTml)$/.test(n));
  const src = names.map((n) => decls.get(n).text.replace(/^(?:var|let|const)\s/, 'var ')).join('\n\n');
  const sandbox = { window: { VDSEN_VARIANT_IDENTITY: require(path.join(root, 'assets/progression-variant-identity.js')) }, console, Date, JSON, Math };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: 'client-engine.vm' });
  const sesiones = p.days.map((d, i) => ({ dia: d.label, nombre: d.label, exercises: d.exercises.map((e) => {
    const rts = e.sets.map((s) => s.repsTarget), homog = rts.every((x) => x === rts[0]);
    return { nombre: e.exerciseName, exerciseName: e.exerciseName, numSeries: e.sets.length, repsRange: homog ? String(rts[0]) : Math.min(...rts) + '-' + Math.max(...rts), rir: String(e.sets[0].rirTarget), sets: e.sets.map((s, si) => Object.assign({ setIndex: si, load: s.load || 0, restSeconds: s.restSeconds ?? 90 }, s)),
      technique: 'straight', alternatives: [], prescriptionExerciseId: e.prescriptionExerciseId, exerciseId: e.exerciseId }; }) }));
  const cat = {}; const byId = {};
  coach.forEach((x) => { const e = Object.assign({ exerciseId: x.exerciseId, aliases: [] }, x); cat[String(x.name).toLowerCase().trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')] = e; byId[String(x.exerciseId)] = e; });
  vm.runInContext('LOGS = ' + JSON.stringify(logs) + '; CURRENT_WEEK = ' + week + '; ACTIVE_PLAN_ID = "plan-1"; USER = { uid: "u" }; EXERCISE_UNITS = ' + JSON.stringify(units) + ';', ctx);
  ctx.PLAN = { id: 'plan-1', entrenamiento: { sesiones }, rirByWeek: p.rirByWeek || null, totalWeeks: parseInt(p.weeks) || 6 };
  ctx.EXERCISE_CATALOG = cat; ctx.EXERCISE_CATALOG_BY_ID = byId;
  const idx = { log: {}, progrec: {} }; Object.keys(logs).forEach((k) => { const m = /^(log|progrec)_(\d+)_/.exec(k); if (m) (idx[m[1]][m[2]] = idx[m[1]][m[2]] || []).push(k); }); ctx.LOGS_BY_WEEK = idx;   // the client rebuilds this index on load
  const rec = vm.runInContext('calculateProgression(' + di + ', LOGS["postsession_' + week + '_' + di + '"])', ctx);
  return JSON.parse(JSON.stringify(rec));
}
function strip(rec) { const r = JSON.parse(JSON.stringify(rec)); delete r.calculatedAt; if (r.engineState) { delete r.engineState.generatedAt; delete r.engineState.updatedAt; } return r; }
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

test('T1283.6 PARITY: 300 randomized sessions give the same classification, rule, magnitude, direction, unit, reason, identity and constraints as the client engine', () => {
  const R = rng(1283); const pick = (a) => a[Math.floor(R() * a.length)];
  const coachCat = [{ name: 'Ejercicio 0', exerciseId: 'ex-0', fatigueCost: 4, resistanceCurve: 'elongated', muscleType: 'typeIIx', motorPattern: 'Empuje' }, { name: 'Ejercicio 1', exerciseId: 'ex-1', fatigueCost: 2, resistanceCurve: 'shortened', muscleType: 'typeI', motorPattern: 'Halar' }];
  const seen = new Set(); let compared = 0;
  for (let i = 0; i < 300; i++) {
    const week = 1 + Math.floor(R() * 6), reps = pick([6, 8, 10, 12, 15]), rirT = pick([0, 1, 2, 3]), nSets = pick([2, 3, 4]);
    const p = plan(2, { reps, rir: rirT, sets: nSets, weeks: pick([4, 6, 8]), rirByWeek: R() < 0.3 ? { 1: 3, 2: 2, 3: 2, 4: 1, 5: 0, 6: 3 } : undefined });
    const unit = pick(['KG', 'LB']), logs = {};
    for (let w = Math.max(1, week - 1); w <= week; w++) p.days[0].exercises.forEach((e, ei) => e.sets.forEach((s, si) => {
      if (R() < 0.08) return;
      logs['log_' + w + '_0_' + ei + '_s' + si] = { carga: String(pick([20, 45, 60, 82.5, 100])), reps: String(reps + pick([-3, -1, 0, 0, 1, 2])), rir_real: R() < 0.1 ? '' : String(pick([0, 1, 2, 3, 4])), ics: R() < 0.1 ? '' : String(pick([5, 6.5, 7.5, 9, 10])), pump: pick(['1', '2', '3']), unit, done: R() > 0.05, autoFilled: R() < 0.04, ts: 1 };
    }));
    logs['done_' + week + '_0'] = { ts: 2 };
    logs['postsession_' + week + '_0'] = { eimd: pick([1, 2, 3]), articularPain: R() < 0.1 ? { present: true, pattern: 'Empuje' } : { present: false, pattern: '' }, sleepHours: pick([5, 6.5, 8]), rpeAverage: pick([6, 8, 9.5]), ts: 3 };
    if (R() < 0.2) logs['ci_sem_' + week] = { who5: pick(['40', '70']), energia: pick(['2', '7']) };
    const mine = core.evaluateSession({ planData: p, planId: 'plan-1', uid: 'u', week, dayIndex: 0, logs, now: NOW, coachExercises: R() < 0.5 ? coachCat : [], exerciseUnits: {} });
    if (mine.status !== 'EVALUATED') { assert.ok(['NO_CONFIRMED_SETS'].includes(mine.reason), mine.reason); continue; }
    const coachUsed = mine.progrec && JSON.stringify(mine) && null;
    void coachUsed;
    // the same catalog choice must be fed to both sides: recompute with a fixed catalog per iteration
    const useCoach = R() < 0.5;
    const a = core.evaluateSession({ planData: p, planId: 'plan-1', uid: 'u', week, dayIndex: 0, logs, now: NOW, coachExercises: useCoach ? coachCat : [] });
    const b = clientReference(p, logs, { week, coach: useCoach ? coachCat : [] });
    assert.deepEqual(strip(a.progrec), strip(b), 'iteration ' + i);
    a.progrec.recommendations.forEach((r) => seen.add(r.action)); compared++;
  }
  assert.ok(compared > 250, 'compared ' + compared);
  assert.ok(seen.size >= 5, 'scenario variety: ' + [...seen].join(','));
});

test('T1283.7 derived progrec feeds the SAME materializer: the record equals the one built from an identical browser progrec', () => {
  const p = plan(), logs = closed(p, { rir: '4', reps: 10 });
  const out = evaluator.deriveMissingProgrecs({ plan: Object.assign({ updatedAt: '2026-12-01T00:00:00.000Z', clientId: 'u' }, p), planId: 'plan-1', uid: 'u', entries: logs, now: NOW });
  const parent = out.entries.progrec_1_0; assert.ok(parent);
  const run = (entries) => shadow.materializeRecords({ clientId: 'u', planId: 'plan-1', activePlanId: 'plan-1', plan: Object.assign({ updatedAt: '2026-12-01T00:00:00.000Z', clientId: 'u' }, p), interventions: [], entries, records: {}, overlays: {}, structural: true, at: NOW, isStarted: () => false });
  const asServer = run(Object.assign({}, logs, out.entries));
  const asBrowser = run(Object.assign({}, logs, { progrec_1_0: { recommendations: parent.recommendations, deloadTriggers: parent.deloadTriggers, weekNum: parent.weekNum, calculatedAt: parent.calculatedAt, engineState: parent.engineState } }));
  assert.deepEqual(asServer.created, asBrowser.created); assert.deepEqual(asServer.records, asBrowser.records);
});

test('T1283.8 the evaluator is reachable ONLY through the staging gate: production configuration can never turn it on', () => {
  const g = require(path.join(root, 'api/_stagingAuthorityRoutes.js'));
  assert.equal(g.stagingAuthorityGate({ env: { VDSEN_STAGING_AUTHORITY_ROUTES: 'true' }, appProjectId: 'vdsen-ecosistema' }).enabled, false);
  assert.equal(g.stagingAuthorityGate({ env: {}, appProjectId: 'vdsen-ecosistema-staging' }).enabled, false);
  const trig = fs.readFileSync(path.join(root, 'api/autonomous-progression-trigger.js'), 'utf8');
  assert.match(trig, /serverEvaluation: stagingGate\.enabled === true/);
  assert.ok((trig.match(/serverEvaluation/g) || []).length >= 3);
  assert.equal((trig.match(/serverEvaluation: stagingGate/g) || []).length, 1, 'the only producer of the flag is the staging gate');
  const sweepSrc = fs.readFileSync(path.join(root, 'api/_autonomousProgressionSweep.js'), 'utf8');
  assert.doesNotMatch(sweepSrc, /serverEvaluation: true/);
  const mat = fs.readFileSync(path.join(root, 'api/_autonomousProgression.js'), 'utf8');
  assert.match(mat, /opts\.serverEvaluation === true/);
});

test('T1283.9 the same evidence yields the SAME decision identity on every pass (calculatedAt comes from the evidence, not from the clock)', () => {
  const p = plan(), logs = closed(p, { rir: '4' });
  const at = (now) => evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: logs, now }).entries.progrec_1_0.calculatedAt;
  assert.equal(at('2026-12-20T12:00:00.000Z'), at('2026-12-25T09:30:00.000Z'));
  assert.equal(at('2026-12-20T12:00:00.000Z'), new Date(3).toISOString());   // closed() stamps ts 1, 2 and 3: the latest is the post-session
});

test('T1283.10 a session the server already decided is never decided twice (late browser progrec / corrected set)', () => {
  const p = Object.assign({ updatedAt: '2026-12-01T00:00:00.000Z', clientId: 'u' }, plan()), logs = closed(p, { rir: '4' });
  const base = (entries, records) => ({ clientId: 'u', planId: 'plan-1', activePlanId: 'plan-1', plan: p, interventions: [], entries, records: records || {}, overlays: {}, structural: true, at: NOW, isStarted: () => false });
  const d = evaluator.deriveMissingProgrecs({ plan: p, planId: 'plan-1', uid: 'u', entries: logs, now: NOW });
  const first = shadow.materializeRecords(base(Object.assign({}, logs, d.entries)));
  assert.ok(first.created.length >= 1);
  const tagged = {}; Object.entries(first.records).forEach(([k, r]) => { tagged[k] = Object.assign({}, r, { evidenceSource: 'SERVER_EVALUATOR' }); });
  const again = shadow.materializeRecords(base(Object.assign({}, logs, d.entries), tagged));
  assert.deepEqual(again.created, [], 'replay: no new key');
  const decided = {}; Object.entries(tagged).forEach(([k, r]) => { decided[k] = Object.assign({}, r, { state: 'APPLIED' }); });
  const late = Object.assign({}, d.entries.progrec_1_0, { calculatedAt: '2026-12-22T00:00:00.000Z' });   // browser recommendation arriving later, different calculatedAt
  const afterLate = shadow.materializeRecords(base(Object.assign({}, logs, { progrec_1_0: late }), decided));
  assert.deepEqual(afterLate.created, [], 'a decided session does not open a second decision');
  const undecidedBrowser = {}; Object.entries(first.records).forEach(([k, r]) => { undecidedBrowser[k] = Object.assign({}, r, { state: 'APPLIED' }); });   // browser-origin record: legacy behavior unchanged
  const legacy = shadow.materializeRecords(base(Object.assign({}, logs, { progrec_1_0: late }), undecidedBrowser));
  assert.ok(legacy.created.length >= 1, 'records without the server marker keep the previous behavior');
});

test('T1283.11 a session is evaluated with what existed when it closed: later sessions cannot change an earlier evaluation', () => {
  const p = plan(), base = Date.parse('2026-12-10T10:00:00.000Z');
  const stamp = (o, t) => { Object.values(o).forEach((v, i) => { if (v && typeof v === 'object') v.ts = t + i; }); return o; };
  const w1 = stamp(closed(p, { week: 1, rir: '4' }), base);
  const w2 = stamp(closed(p, { week: 2, rir: '1', carga: '70' }), base + 7 * 86400000);
  const solo = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: w1, now: NOW }).entries.progrec_1_0;
  const both = evaluator.deriveMissingProgrecs({ plan: p, planId: 'p', uid: 'u', entries: Object.assign({}, w1, w2), now: NOW }).entries.progrec_1_0;
  assert.deepEqual(both.recommendations, solo.recommendations); assert.deepEqual(both.engineState, solo.engineState); assert.equal(both.calculatedAt, solo.calculatedAt);
});
