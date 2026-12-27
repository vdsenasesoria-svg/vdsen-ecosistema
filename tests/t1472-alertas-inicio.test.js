'use strict';
// T1472: two read-only training alerts in the Coach home queue: stalled main lift and low session adherence. All data here is synthetic.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const PQ = require('../assets/ux/vdsen-coach-priorities.js');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');

const DAY = 86400000, NOW = 1000 * DAY;
const ago = (days) => NOW - days * DAY;
const squat = { exerciseName: 'Sentadilla', prescriptionExerciseId: 'pid-a' };
const bench = { exerciseName: 'Press banca', prescriptionExerciseId: 'pid-b' };
const plan = (extra) => Object.assign({ weeks: 6, daysPerWeek: 2, createdAt: ago(60), days: [
  { exercises: [squat, { exerciseName: 'Accesorio' }] }, { exercises: [bench] }] }, extra || {});

// sets: one [carga, reps, extra] per week, starting at week 1
function lift(sets, di = 0, ei = 0) {
  const out = {};
  sets.forEach((s, i) => {
    if (!s) return;
    const w = i + 1;
    out['log_' + w + '_' + di + '_' + ei + '_s0'] = Object.assign({ carga: String(s[0]), reps: String(s[1]), unit: 'KG', done: true, ts: ago((sets.length - i) * 7) }, s[2] || {});
  });
  return out;
}
const flags = (training, over) => PQ.buildPriorityQueue([Object.assign({ id: 'c1', displayName: 'Atleta', hasPlan: true, activePlanId: 'p1', training }, over || {})], NOW);
const stall = (entries, currentWeek, p, more) => flags(Object.assign({ plan: p || plan(), entries, currentWeek }, more || {})).find((i) => i.kind === 'estancado');
const low = (entries, p, more) => flags(Object.assign({ plan: p || plan(), entries, currentWeek: 3 }, more || {})).find((i) => i.kind === 'adherencia_baja');
// n completed sessions, one every `step` days, most recent first
const sessions = (n, step = 1, extra) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['done_' + (i + 1) + '_0', Object.assign({ ts: ago(i * step + 1) }, extra || {})]));
const oldLog = { log_9_0_0_s0: { carga: '50', reps: '8', done: true, ts: ago(40) } };   // a session of its own, long before the window

test('T1472-1 two weeks in a row without more load or reps flags the main exercise with a factual detail', () => {
  const item = stall(lift([[100, 8], [100, 8], [100, 7]]), 4);
  assert.equal(item.severity, 'medium');
  assert.equal(item.actionLabel, 'Ver entrenamientos');
  assert.equal(item.detail, 'Sentadilla (2 sem) sin subir carga ni reps');
});

test('T1472-2 more reps at the same load, or more load, is progress; one flat week or short history is not a stall', () => {
  assert.equal(stall(lift([[100, 8], [100, 8], [100, 9]]), 4), undefined);
  assert.equal(stall(lift([[100, 8], [100, 8], [102.5, 6]]), 4), undefined);
  assert.equal(stall(lift([[100, 8], [100, 8]]), 3), undefined);
  assert.equal(stall(lift([[100, 8]]), 2), undefined);
  assert.equal(stall({}, 4), undefined);
});

test('T1472-3 a dip followed by a return to the old mark is still no progress', () => {
  assert.ok(stall(lift([[100, 8], [90, 8], [100, 8]]), 4));
});

test('T1472-4 lb is compared in kg', () => {
  const lb = { unit: 'LB' };
  assert.ok(stall(lift([[100, 8], [220, 8, lb], [100, 8]]), 4), '220 lb is the same load as 100 kg');
  assert.equal(stall(lift([[100, 8], [100, 8], [225, 8, lb]]), 4), undefined, '225 lb is more than 100 kg');
});

test('T1472-5 the last plan week and a reactive deload week never count', () => {
  const p = plan({ weeks: 4 });
  assert.equal(stall(lift([[100, 8], [101, 8], [101, 8], [60, 8]]), 4, p), undefined, 'one flat week plus the closing week');
  assert.equal(stall(lift([[100, 8], [102, 8], [102, 8], [60, 8]]), 4, p), undefined);
  const entries = Object.assign(lift([[100, 8], [100, 8], [60, 8]]), { progrec_2_0: { deloadTriggers: ['a', 'b'] } });
  assert.equal(stall(entries, 4), undefined, 'week 3 after a deload signal is not a second flat week');
  const skipOver = Object.assign(lift([[100, 8], [100, 8], [60, 8], [100, 8]]), { progrec_2_0: { recommendations: [{ action: 'deload' }] } });
  assert.match(stall(skipOver, 5).detail, /\(2 sem\)/, 'the deload week is stepped over, not a break in the streak');
});

test('T1472-6 missing weeks break the streak and old data is not reported', () => {
  assert.equal(stall(lift([[100, 8], [100, 8], null, [100, 8]]), 5), undefined, 'gap in week 3');
  assert.equal(stall(lift([[100, 8], [100, 8], [100, 8]]), 6), undefined, 'nothing logged since week 3');
});

test('T1472-7 the week in progress counts only once the session is closed', () => {
  const entries = lift([[100, 8], [100, 8], [100, 8]]);
  assert.equal(stall(entries, 3), undefined);
  assert.ok(stall(Object.assign({ done_3_0: { ts: ago(1) } }, entries), 3));
});

test('T1472-8 only real working sets of the prescribed exercise are compared', () => {
  const flat = [[100, 8], [100, 8], [100, 8]];
  [{ autoFilled: true }, { warmup: true }, { express: true }, { done: false }, { substitutedFrom: { exerciseName: 'x' } }, { exType: 'calistenia' }, { prescriptionExerciseId: 'other' }].forEach((extra) => {
    assert.equal(stall(lift(flat.map((s) => [s[0], s[1], extra])), 4), undefined, JSON.stringify(extra));
  });
  assert.equal(stall(lift(flat.map((s) => [s[0], s[1], { exerciseNameSnapshot: 'Prensa' }])), 4, plan({ days: [{ exercises: [{ exerciseName: 'Sentadilla' }] }] })), undefined);
  assert.equal(stall(lift(flat, 0, 1), 4), undefined, 'a second exercise of the day is not a main one');
});

test('T1472-9 cardio and calisthenics are skipped when picking the main exercise; Y3T is left out', () => {
  const p = plan({ days: [{ exercises: [{ exerciseName: 'Bici', exerciseType: 'cardio' }, squat] }] });
  assert.ok(stall(lift([[100, 8], [100, 8], [100, 8]], 0, 1), 4, p));
  assert.equal(stall(lift([[100, 8], [100, 8], [100, 8]]), 4, plan(), { isY3T: (ex) => ex === squat }), undefined);
});

test('T1472-10 under 70% of the expected sessions in 14 days flags, with the count', () => {
  const item = low(Object.assign(sessions(2), oldLog));
  assert.equal(item.severity, 'medium');
  assert.equal(item.detail, '2 de 4 sesiones registradas en los últimos 14 días');
  assert.equal(low(Object.assign(sessions(3), oldLog)), undefined, '75% is fine');
  assert.ok(low(Object.assign(sessions(4, 1), oldLog), plan({ daysPerWeek: 3, days: [{}, {}, {}] })), '4 de 6 = 67%');
  assert.match(low({}).detail, /^0 de 4 /, 'an old plan with no record at all');
});

test('T1472-11 skipped and closed-without-data sessions do not count; partial and logged-but-open ones do', () => {
  const bad = { done_1_0: { ts: ago(1), skipped: true }, done_1_1: { ts: ago(2), autoClosed: true, skipped: true }, done_2_0: null };
  assert.match(low(Object.assign(bad, oldLog)).detail, /^0 de 4 /);
  const good = Object.assign({ done_2_0: { ts: ago(1), partial: true }, done_2_1: { ts: ago(2) }, log_3_0_0_s0: { done: true, ts: ago(3) } }, oldLog);
  assert.equal(low(good), undefined);
  const synthetic = Object.assign({ log_3_0_0_s0: { done: true, autoFilled: true, ts: ago(3) } }, oldLog);
  assert.match(low(synthetic).detail, /^0 de 4 /);
});

test('T1472-12 sessions are dated by their sets, so a late week close does not make old work recent', () => {
  const entries = { log_1_0_0_s0: { done: true, ts: ago(30) }, done_1_0: { ts: ago(1), autoClosed: true }, log_1_1_0_s0: { done: true, ts: ago(30) }, done_1_1: { ts: ago(1), autoClosed: true } };
  assert.match(low(entries).detail, /^0 de 4 /);
});

test('T1472-13 new plan, new first record, unknown age, finished mesocycle, draft, archived and no plan are never flagged', () => {
  assert.equal(low({}, plan({ createdAt: ago(13) })), undefined);
  assert.equal(low({}, plan({ createdAt: ago(60), activatedAt: ago(3) })), undefined);
  assert.equal(low(sessions(1)), undefined, 'first record is younger than 14 days');
  assert.equal(low({}, plan({ createdAt: undefined })), undefined);
  assert.equal(low({}, plan(), { mesoDone: true }), undefined);
  assert.equal(low({}, plan({ status: 'draft' })), undefined);
  const training = { plan: plan(), entries: {}, currentWeek: 3 };
  assert.deepEqual(flags(training, { archived: true }), []);
  assert.ok(!flags(training, { hasPlan: false, activePlanId: null }).some((i) => i.kind === 'adherencia_baja'));
  assert.deepEqual(flags(null), [], 'unreadable log: nothing is claimed');
});

test('T1472-14 ISO and Firestore timestamps are read; odd records do not empty the queue', () => {
  assert.ok(low({}, plan({ createdAt: new Date(ago(30)).toISOString() })));
  assert.ok(low({}, plan({ createdAt: { toMillis: () => ago(30) } })));
  const q = PQ.buildPriorityQueue([{ id: 'x', displayName: 'X', hasPlan: true, renewalDueSoon: true, training: { plan: { days: 5 }, entries: {}, currentWeek: 1 } }], NOW);
  assert.deepEqual(q.map((i) => i.kind), ['renovacion_proxima']);
});

test('T1472-15 exercise names are escaped in the rendered row', () => {
  const p = plan({ days: [{ exercises: [{ exerciseName: '<img src=x>' }] }] });
  const html = PQ.renderPriorityQueueHtml(flags({ plan: p, entries: lift([[100, 8], [100, 8], [100, 8]]), currentWeek: 4 }));
  assert.ok(html.includes('&lt;img src=x&gt;') && !html.includes('<img'));
});

test('T1472-16 the Coach home passes the loaded plan and log to the queue and both alerts open the training tab', () => {
  const from = COACH.indexOf('// T1255: the ranked priority queue'), to = COACH.indexOf('cont.innerHTML = `', from);
  const block = COACH.slice(from, to);
  const card = (id, over) => Object.assign({ c: { id, displayName: id, activePlanId: 'p1' }, week: 4, segPending: 0, mesoRenew: false, sysAlert: null, logReadError: false, hasActivity: true, daysSince: 1 }, over || {});
  const opened = [];
  const ctx = {
    window: { VDSEN_COACH_PRIORITIES: PQ }, cards: [card('uno'), card('dos', { logReadError: true })], now: NOW, DAY,
    logsMap: { uno: { entries: lift([[100, 8], [100, 8], [100, 8]]) }, dos: { entries: {} } }, planMap: { uno: plan(), dos: plan() }, rowDataMap: {},
    cont: {}, _escH: String, showClientDetail: (cid, opts) => opened.push([cid, opts]),
  };
  vm.createContext(ctx);
  vm.runInContext(block + '\nthis.html = prioHtml;', ctx);
  assert.match(ctx.html, /data-kind="estancado"/);
  assert.match(ctx.html, /data-kind="adherencia_baja"/);
  assert.ok(!ctx.html.includes('data-cid="dos"'), 'a log that could not be read raises no training alert');
  ['estancado', 'adherencia_baja'].forEach((kind) => {
    const button = { getAttribute: (a) => (a === 'data-prio-kind' ? kind : 'uno') };
    ctx.cont.onclick({ target: { closest: () => button } });
  });
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [['uno', { tab: 'monitor' }], ['uno', { tab: 'monitor' }]]);
});
