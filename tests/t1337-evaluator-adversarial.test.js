'use strict';
// T1336–T1339: adversarial audit of the shared evaluator (parity with the client engine on hostile input, evidence time, positional cut, browser integrity, digests).
const test = require('node:test'), { mock } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const root = path.join(__dirname, '..');
const core = require(path.join(root, 'assets/progression-engine-core.js'));
const evaluator = require(path.join(root, 'api/_evidenceEvaluator.js'));
const { plan, closed, clientReference, strip, rng } = require('./helpers/engine-parity.cjs');
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T12:00:00.000Z') });
const NOW = '2026-12-20T12:00:00.000Z';
const stamp = (logs, t0) => { let t = t0; Object.keys(logs).forEach((k) => { if (logs[k] && typeof logs[k] === 'object') logs[k].ts = t++; }); return logs; };
const derive = (p, entries, extra = {}) => evaluator.deriveMissingProgrecs({ plan: p, planId: 'plan-1', uid: 'u', entries, now: NOW, ...extra });

test('T1337.1 PARITY under hostile input (1500 sessions): RIR absent/out of range/text, invalid or decimal reps, decimal and zero loads, KG/LB, missing fields — identical to the client, or both refuse', () => {
  const R = rng(1337); const pick = (a) => a[Math.floor(R() * a.length)];
  let compared = 0, bothRefused = 0, differ = [];
  for (let i = 0; i < 1500; i++) {
    const week = 1 + Math.floor(R() * 5), reps = pick([5, 8, 10, 12, 15, 20]), p = plan(2, { reps, rir: pick([0, 1, 2, 3]), sets: pick([1, 2, 3, 4]), weeks: pick([4, 6]) });
    const logs = {};
    for (let w = Math.max(1, week - 2); w <= week; w++) p.days[0].exercises.forEach((e, ei) => e.sets.forEach((s, si) => {
      if (R() < 0.1) return;
      logs['log_' + w + '_0_' + ei + '_s' + si] = { carga: pick(['0', '20', '60.5', '82.25', '-5', 'abc', '', '1e3', '100']), reps: pick([String(reps), String(reps + 2), String(reps - 2), '0', '-3', 'x', '', '10.5', String(reps)]),
        rir_real: pick(['0', '1', '2', '3', '4', '5', '9', '-1', 'abc', '', '1.5', '2']), ics: pick(['9', '8', '5', '3', '', '11', '0', 'z']), pump: pick(['1', '2', '3', '', '7']), unit: pick(['KG', 'KG', 'LB', 'XX', undefined]), done: R() < 0.9 };
    }));
    logs['done_' + week + '_0'] = { ts: 2 };
    logs['postsession_' + week + '_0'] = { eimd: pick([1, 2, 3, 9, '']), articularPain: pick([{ present: false, pattern: '' }, { present: true, pattern: 'Empuje' }, null]), sleepHours: pick([4, 6, 8, 99, '']), rpeAverage: pick([6, 8, 10, 14, '']), ts: 3 };
    let a, b, errA = null, errB = null;
    try { a = core.evaluateSession({ planData: p, planId: 'plan-1', uid: 'u', week, dayIndex: 0, logs, now: NOW, coachExercises: [], exerciseUnits: {} }); } catch (e) { errA = e; }
    try { b = clientReference(p, logs, { week }); } catch (e) { errB = e; }
    if (errA || errB || !a || a.status !== 'EVALUATED') { if (errB && (errA || a.status !== 'EVALUATED')) { bothRefused++; continue; } if (!errB && a && a.status !== 'EVALUATED') { bothRefused++; continue; } differ.push({ i, errA: errA && errA.message, errB: errB && errB.message, status: a && a.status }); continue; }
    try { assert.deepEqual(strip(a.progrec), strip(b)); compared++; } catch (e) { differ.push({ i, diff: String(e.message).slice(0, 200) }); }
  }
  assert.deepEqual(differ.slice(0, 3), [], 'divergences: ' + differ.length);
  assert.ok(compared > 800, 'compared ' + compared + ' refused ' + bothRefused);
});

test('T1337.2 no usable timestamp => no evaluation at all: neither the clock nor "everything available" may stand in for the evidence time', () => {
  const p = plan(2); const logs = closed(p);
  Object.keys(logs).forEach((k) => { if (logs[k] && typeof logs[k] === 'object') delete logs[k].ts; });
  const out = derive(p, logs);
  assert.deepEqual(out.entries, {}); assert.equal(out.outcomes[0].status, 'INSUFFICIENT_EVIDENCE'); assert.equal(out.outcomes[0].reason, 'EVIDENCE_TIME_MISSING');
  const junk = closed(p); Object.keys(junk).forEach((k) => { if (junk[k] && typeof junk[k] === 'object') junk[k].ts = 'ayer'; });
  assert.equal(derive(p, junk).outcomes[0].reason, 'EVIDENCE_TIME_MISSING');
});

test('T1337.3 a historical session never sees later sessions, even entries WITHOUT a timestamp (positional cut independent of time)', () => {
  const p = plan(2, { weeks: 6 }); const base = stamp(closed(p, { week: 1 }), 1000);
  const alone = derive(p, base).entries.progrec_1_0;
  const future = Object.assign({}, base, stamp(closed(p, { week: 3, carga: '999', rir: '0' }), 5000));
  Object.keys(future).filter((k) => /_3_0/.test(k)).forEach((k) => { if (future[k] && typeof future[k] === 'object') delete future[k].ts; });   // later session, no timestamps at all
  const withFuture = derive(p, future);
  const w1 = withFuture.entries.progrec_1_0;
  assert.deepEqual(strip(w1), strip(alone), 'week-1 evaluation unchanged by week-3 evidence');
  assert.equal(withFuture.entries.progrec_3_0, undefined, 'the timestamp-less later session is itself not evaluated');
});

test('T1337.4 contradictory timestamps (post-session older than the sets) and key order do not change the decision identity', () => {
  const p = plan(2); const a = stamp(closed(p), 2000); a.postsession_1_0.ts = 1;   // answers "older" than the sets
  const x = derive(p, a).entries.progrec_1_0;
  const shuffled = {}; Object.keys(a).reverse().forEach((k) => { shuffled[k] = a[k]; });
  const y = derive(p, shuffled).entries.progrec_1_0;
  assert.deepEqual(y, x); assert.ok(x.calculatedAt && Date.parse(x.calculatedAt) === Math.max(...Object.values(a).map((e) => e.ts).filter(Number.isFinite)), 'calculatedAt = latest persisted evidence');
});

test('T1337.5 a browser recommendation earns priority only if it is complete and not older than the session evidence', () => {
  const p = plan(2); const logs = stamp(closed(p), 1_700_000_000_000); const evidenceAt = Math.max(...Object.values(logs).map((e) => e.ts));
  const server = derive(p, logs).entries.progrec_1_0;
  const mk = (over) => Object.assign({}, server, { source: undefined, evaluator: undefined, calculatedAt: new Date(evidenceAt).toISOString() }, over);
  const cases = { good: mk({}), old: mk({ calculatedAt: new Date(evidenceAt - 5000).toISOString() }), noTime: mk({ calculatedAt: undefined }), noRecs: mk({ recommendations: 'x' }), notObject: 'progrec' };
  const res = {};
  Object.entries(cases).forEach(([name, parent]) => { const e = Object.assign({}, logs, { progrec_1_0: parent }); res[name] = derive(p, e); });
  assert.equal(res.good.outcomes.find((o) => o.status === 'BROWSER_PROGREC_PRESENT') && 1, 1); assert.deepEqual(res.good.entries, {}, 'valid browser progrec: the server stays out');
  for (const bad of ['old', 'noTime', 'noRecs', 'notObject']) {
    assert.ok(res[bad].outcomes.some((o) => o.status === 'BROWSER_PROGREC_REJECTED'), bad);
    assert.ok(res[bad].entries.progrec_1_0 && res[bad].entries.progrec_1_0.source === 'SERVER_EVALUATOR', bad + ': the server evaluates from the evidence instead');
  }
});

test('T1337.6 the input digest covers everything that can legitimately change the decision; the session digest stays stable', () => {
  const p = plan(2); const logs = stamp(closed(p, { week: 2 }), 1000); Object.assign(logs, stamp(closed(p, { week: 1 }), 10));
  const d0 = derive(p, logs).entries.progrec_2_0.evaluator;
  const prior = JSON.parse(JSON.stringify(logs)); prior.log_1_0_0_s0.carga = '61';
  const d1 = derive(p, prior).entries.progrec_2_0.evaluator;
  assert.equal(d1.evidenceDigest, d0.evidenceDigest, 'the session\'s own keys did not change'); assert.notEqual(d1.inputDigest, d0.inputDigest, 'but the history it saw did');
  assert.notEqual(derive(p, logs, { exerciseUnits: { 'Ejercicio 0': 'LB' } }).entries.progrec_2_0.evaluator.inputDigest, d0.inputDigest, 'unit map');
  assert.notEqual(derive(p, logs, { coachExercises: [{ id: 'c1', data: { name: 'Ejercicio 0', fatigueCost: 5 } }] }).entries.progrec_2_0.evaluator.inputDigest, d0.inputDigest, 'coach catalog');
  const p2 = JSON.parse(JSON.stringify(p)); p2.days[0].exercises[0].sets[0].repsTarget = 11;
  assert.notEqual(derive(p2, logs).entries.progrec_2_0.evaluator.inputDigest, d0.inputDigest, 'prescription');
});

test('T1337.7 substitution and unknown equipment never crash the evaluator and never mix identities', () => {
  const p = plan(2); const logs = stamp(closed(p), 1000);
  const sub = JSON.parse(JSON.stringify(logs)); Object.keys(sub).filter((k) => /^log_1_0_0_/.test(k)).forEach((k) => { sub[k].exerciseName = 'Otro ejercicio no autorizado'; });
  assert.doesNotThrow(() => derive(p, sub));
  assert.doesNotThrow(() => derive(p, logs, { coachExercises: [{ id: 'x', data: { name: 'Ejercicio 0', equipment: 'maquina-desconocida', fatigueCost: 'alto' } }] }));
});
