'use strict';
// T1288–T1290: recovery cases A–L. Each case states what evidence exists, what the server may decide, and proves no duplicate decision and no promotion of incomplete evidence.
// One "pass" = what the hosted sweep does with persisted evidence: derive the missing recommendation (evaluator) and materialize (same shadow code as production).
const test = require('node:test'), { mock } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const root = path.join(__dirname, '..');
const evaluator = require(path.join(root, 'api/_evidenceEvaluator.js'));
const shadow = require(path.join(root, 'assets/progression-auto-apply-shadow.js'));
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T12:00:00.000Z') });
const NOW = '2026-12-20T12:00:00.000Z', BASE = Date.parse('2026-12-20T10:00:00.000Z');   // evidence timestamps are real instants, as the app writes them
const plan = { updatedAt: '2026-12-01T00:00:00.000Z', clientId: 'u', weeks: 6, days: [{ dayIndex: 0, label: 'D1', exercises: [0, 1].map((i) => ({ exerciseName: 'Ejercicio ' + i, prescriptionExerciseId: 'pid-' + i, exerciseId: 'ex-' + i,
  sets: [0, 1, 2].map((s) => ({ setIndex: s, repsTarget: 10, rirTarget: 2, restSeconds: 90 })) })) }] };
const sets = (week = 1, { rir = '4', ts = BASE, only } = {}) => { const o = {}; plan.days[0].exercises.forEach((e, ei) => e.sets.forEach((_, si) => { if (only && !only(ei, si)) return; o['log_' + week + '_0_' + ei + '_s' + si] = { carga: '60', reps: '10', rir_real: rir, ics: '9', pump: '1', unit: 'KG', done: true, ts: ts + si }; })); return o; };
const closure = (week = 1, ts = BASE + 100000) => ({ ['done_' + week + '_0']: { ts } });
const post = (week = 1, ts = BASE + 200000) => ({ ['postsession_' + week + '_0']: { eimd: 1, articularPain: { present: false, pattern: '' }, sleepHours: 8, rpeAverage: 7, ts } });
const progrec = (week = 1, at = '2026-12-20T11:00:00.000Z') => { const d = evaluator.deriveMissingProgrecs({ plan, planId: 'plan-1', uid: 'u', entries: Object.assign({}, sets(week), closure(week), post(week)), now: NOW }); return { ['progrec_' + week + '_0']: Object.assign({}, d.entries['progrec_' + week + '_0'], { calculatedAt: at, source: undefined, evaluator: undefined }) }; };

function pass(entries, records = {}) {
  const d = evaluator.deriveMissingProgrecs({ plan, planId: 'plan-1', uid: 'u', entries, now: NOW });
  const m = shadow.materializeRecords({ clientId: 'u', planId: 'plan-1', activePlanId: 'plan-1', plan, interventions: [], entries: Object.assign({}, entries, d.entries), records, overlays: {}, structural: true, at: NOW, isStarted: () => false });
  const tagged = {}; Object.entries(m.records).forEach(([k, r]) => { tagged[k] = records[k] ? r : Object.assign({}, r, Object.keys(d.entries).length ? { evidenceSource: 'SERVER_EVALUATOR' } : {}); });
  return { outcomes: d.outcomes, created: m.created, records: tagged, derived: d.entries };
}
const apply = (records) => { const o = {}; Object.entries(records).forEach(([k, r]) => { o[k] = r.state === 'PENDING' ? Object.assign({}, r, { state: 'APPLIED' }) : r; }); return o; };

test('A series + closure + post-session + browser progrec: the browser recommendation is used, the evaluator stays out', () => {
  const r = pass(Object.assign({}, sets(), closure(), post(), progrec()));
  assert.equal(r.outcomes[0].status, 'BROWSER_PROGREC_PRESENT'); assert.deepEqual(r.derived, {}); assert.ok(r.created.length >= 1);
});
test('B series + closure + post-session, NO progrec: the server recovers it (explicit provenance)', () => {
  const r = pass(Object.assign({}, sets(), closure(), post()));
  assert.equal(r.outcomes[0].status, 'DERIVED'); assert.ok(r.created.length >= 1); assert.ok(Object.values(r.records).every((x) => x.state === 'PENDING'), 'live decisions, not retired');
  Object.values(r.records).forEach((x) => assert.equal(x.evidenceSource, 'SERVER_EVALUATOR'));
});
test('C series without closure: no decision, ever (an unfinished session is not completed by inference)', () => {
  const r = pass(Object.assign({}, sets(), post())); assert.deepEqual(r.outcomes, []); assert.deepEqual(r.created, []);
});
test('D series only on the device (nothing reached the server): nothing to decide', () => {
  const r = pass({}); assert.deepEqual(r.outcomes, []); assert.deepEqual(r.created, []);
});
test('E closure without post-session: explicit insufficiency, no decision', () => {
  const r = pass(Object.assign({}, sets(), closure())); assert.equal(r.outcomes[0].reason, 'POSTSESSION_MISSING'); assert.deepEqual(r.created, []);
});
test('F post-session arrives late: nothing before, one decision after, the same decision identity on every later pass', () => {
  const before = pass(Object.assign({}, sets(), closure())); assert.deepEqual(before.created, []);
  const ev = Object.assign({}, sets(), closure(), post());
  const first = pass(ev, before.records); assert.ok(first.created.length >= 1);
  const second = pass(ev, first.records); assert.deepEqual(second.created, [], 'replay creates nothing');
  const third = pass(ev, second.records); assert.deepEqual(Object.keys(third.records).sort(), Object.keys(first.records).sort());
});
test('G a set is corrected after the server decided: a PENDING decision is replaced once; an APPLIED one is never decided again', () => {
  const ev = Object.assign({}, sets(), closure(), post());
  const first = pass(ev);
  const corrected = Object.assign({}, ev, { log_1_0_0_s0: Object.assign({}, ev.log_1_0_0_s0, { reps: '9', ts: BASE + 500000 }) });
  const replaced = pass(corrected, first.records);
  assert.ok(replaced.created.length >= 1); assert.ok(Object.values(replaced.records).filter((x) => x.state === 'PENDING').length <= first.created.length, 'old pending retired, not accumulated');
  const applied = apply(first.records);
  const later = pass(corrected, applied); assert.deepEqual(later.created, [], 'an applied session is decided once');
  assert.equal(Object.values(later.records).filter((x) => x.state === 'APPLIED').length, first.created.length);
});
test('H browser closed during the last write: the unsaved set is simply absent; nothing is invented for it', () => {
  const ev = Object.assign({}, sets(1, { only: (ei, si) => !(ei === 1 && si === 2) }), closure(), post());
  const r = pass(ev); assert.equal(r.outcomes[0].status, 'DERIVED');
  assert.equal(Object.keys(ev).filter((k) => /^log_1_0_1_s2$/.test(k)).length, 0);
  const recs = r.derived.progrec_1_0.recommendations; recs.forEach((x) => assert.ok(!/s2/.test(JSON.stringify(x.setsUsed || ''))));
});
test('I connection lost at the finish (series saved, closure and post-session never arrived): same as C', () => {
  const r = pass(sets()); assert.deepEqual(r.outcomes, []); assert.deepEqual(r.created, []);
});
test('J two devices complete the same session: the merged evidence yields ONE decision identity', () => {
  const a = Object.assign({}, sets(1, { only: (ei) => ei === 0 }), closure(1, BASE + 100000)), b = Object.assign({}, sets(1, { only: (ei) => ei === 1 }), post(1, BASE + 200000));
  const merged = Object.assign({}, a, b);
  const r1 = pass(merged), r2 = pass(Object.assign({}, b, a), r1.records);
  assert.equal(r1.outcomes[0].status, 'DERIVED'); assert.deepEqual(r2.created, []);
});
test('K browser and server evaluate at the same time: whichever lands first decides; the second never opens another decision', () => {
  const ev = Object.assign({}, sets(), closure(), post());
  const server = pass(ev);                                                         // server first
  const withBrowser = pass(Object.assign({}, ev, progrec(1, '2026-12-20T11:59:00.000Z')), apply(server.records));
  assert.deepEqual(withBrowser.created, [], 'browser progrec after an applied server decision opens nothing');
  const browser = pass(Object.assign({}, ev, progrec()));                          // browser first
  const serverAfter = pass(Object.assign({}, ev, progrec()), browser.records);
  assert.deepEqual(serverAfter.created, [], 'the evaluator does not run when a browser recommendation exists');
});
test('L the browser recommendation arrives after the server recovered the evidence (still PENDING): it supersedes it once, no duplicate', () => {
  const ev = Object.assign({}, sets(), closure(), post());
  const server = pass(ev);
  const late = pass(Object.assign({}, ev, progrec(1, '2026-12-20T11:30:00.000Z')), server.records);
  const live = Object.values(late.records).filter((x) => x.state === 'PENDING'), stale = Object.values(late.records).filter((x) => x.state === 'STALE');
  assert.equal(live.length, server.created.length, 'one live decision per exercise'); assert.ok(stale.length >= 1, 'the superseded one is retired, kept as evidence');
});
