'use strict';
// T891: log initialization after assigning a plan must READY (never silently stick on PENDING) for clients with history whose root
// log diverged from its archive, while never overwriting or dropping evidence. Real functions of vdsen-coach.html run against an
// in-memory Firestore with optimistic transactions and mergeFields. Firestore Rules are NOT exercised here (see t890-log-init-emulator.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

function makeDb(init) {
  const data = JSON.parse(JSON.stringify(init)), ver = {}; let commits = 0;
  const doc = (_d, ...p) => ({ path: p.join('/') });
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const setPath = (o, path, v) => { const parts = path.split('.'); let c = o; parts.slice(0, -1).forEach(k => { c[k] = c[k] || {}; c = c[k]; }); c[parts.at(-1)] = v; };
  const getPath = (o, path) => path.split('.').reduce((c, k) => (c == null ? undefined : c[k]), o);
  const runTransaction = async (_d, fn) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const reads = {}, writes = [];
      const tx = { get: async r => { reads[r.path] = ver[r.path] || 0; return { exists: () => data[r.path] !== undefined, data: () => clone(data[r.path]) }; },
        set: (r, v, o) => writes.push([r.path, clone(v), o]) };
      const out = await fn(tx);
      await Promise.resolve();
      if (Object.keys(reads).some(p => (ver[p] || 0) !== reads[p])) continue;   // concurrent commit: retry like the SDK
      for (const [p, v, o] of writes) {
        if (o && o.mergeFields) { data[p] = data[p] || {}; for (const f of o.mergeFields) setPath(data[p], f, getPath(v, f)); }
        else data[p] = v;
        ver[p] = (ver[p] || 0) + 1;
      }
      if (writes.length) commits++;
      return out;
    }
    throw new Error('aborted');
  };
  const src = ['_matchingInitializedLogs', '_hasVerifiedLogPredecessor', '_recoverAmbiguousLogInitialization', '_initNewPlanWeekOne'].map(fnSrc).join('\n') +
    '\nreturn {_initNewPlanWeekOne,_recoverAmbiguousLogInitialization};';
  const f = new Function('db', 'doc', 'runTransaction', 'currentCoach', src)({}, doc, runTransaction, { uid: 'c1' });
  return { data, f, commits: () => commits };
}
const client = { coachId: 'c1', activePlanId: 'NEW' };
const chain = { 'plans/OLD': { coachId: 'c1', clientId: 'cl', status: 'superseded', supersededBy: 'NEW' }, 'plans/NEW': { coachId: 'c1', clientId: 'cl', status: 'active' } };
const E = { log_1_0_0_s0: { carga: 50, reps: 8, done: true } }, E2 = Object.assign({}, E, { log_2_0_0_s0: { carga: 55, reps: 8, done: true } });
const root = (x) => Object.assign({ planId: 'OLD', currentWeek: 3, entries: E, exerciseHistory: { Press: [1] }, exerciseUnits: { Press: 'kg' } }, x);
const base = (extra) => Object.assign({ 'clients/cl': client }, chain, extra);

for (const route of ['_initNewPlanWeekOne', '_recoverAmbiguousLogInitialization']) {
  const run = (m) => route === '_initNewPlanWeekOne' ? m.f._initNewPlanWeekOne('cl', 'NEW', 'OLD') : m.f._recoverAmbiguousLogInitialization('cl', 'NEW');

  test(route + ': root omitting a map field (omitted != invalid) initializes and archives the root verbatim', async () => {
    const m = makeDb(base({ 'logs/cl': { planId: 'OLD', currentWeek: 2, entries: E } }));
    assert.equal(await run(m), 'READY');
    assert.deepEqual(m.data['logs/cl/mesos/OLD'], { planId: 'OLD', currentWeek: 2, entries: E });
    assert.equal(m.data['logs/cl'].planId, 'NEW'); assert.deepEqual(m.data['logs/cl/mesos/NEW'].entries, {});
    assert.equal(await run(m), 'READY');
  });

  test(route + ': divergent root/archive (root has newer sets + extra field) is merged additively and the root is backed up verbatim', async () => {
    const arch = root({ entries: E }), r = root({ entries: E2, ciWeekly: { a: 1 } });
    const m = makeDb(base({ 'logs/cl': r, 'logs/cl/mesos/OLD': arch }));
    assert.equal(await run(m), 'READY');
    const a = m.data['logs/cl/mesos/OLD'];
    assert.deepEqual(a.entries, E2); assert.deepEqual(a.ciWeekly, { a: 1 }); assert.deepEqual(a.exerciseHistory, arch.exerciseHistory);
    assert.deepEqual(m.data['plans_backup/logroot__OLD__to__NEW'].root, r);
    assert.equal(m.data['logs/cl'].planId, 'NEW'); assert.deepEqual(m.data['logs/cl/mesos/NEW'].exerciseHistory, { Press: [1] });
    const before = JSON.stringify(m.data), c = m.commits();
    assert.equal(await run(m), 'READY'); assert.equal(JSON.stringify(m.data), before); assert.equal(m.commits(), c);   // idempotent, zero writes
  });

  test(route + ': a same-key disagreement never overwrites the archive; it is reported in the backup', async () => {
    const arch = root({ entries: { log_1_0_0_s0: { carga: 40, reps: 8, done: true } } });
    const m = makeDb(base({ 'logs/cl': root(), 'logs/cl/mesos/OLD': arch }));
    assert.equal(await run(m), 'READY');
    assert.equal(m.data['logs/cl/mesos/OLD'].entries.log_1_0_0_s0.carga, 40);
    assert.deepEqual(m.data['plans_backup/logroot__OLD__to__NEW'].conflicts, ['entries.log_1_0_0_s0']);
    assert.equal(m.data['plans_backup/logroot__OLD__to__NEW'].root.entries.log_1_0_0_s0.carga, 50);
  });

  test(route + ': divergent root WITHOUT a verified predecessor chain stays PENDING with zero writes', async () => {
    for (const bad of [{ 'plans/OLD': { coachId: 'c2', clientId: 'cl', supersededBy: 'NEW' } }, { 'plans/OLD': { coachId: 'c1', clientId: 'other', supersededBy: 'NEW' } }, { 'plans/OLD': undefined }]) {
      const init = base({ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root() }); Object.assign(init, bad); if (bad['plans/OLD'] === undefined) delete init['plans/OLD'];
      const m = makeDb(init), before = JSON.stringify(m.data);
      assert.equal(await run(m), 'PENDING'); assert.equal(JSON.stringify(m.data), before);
    }
  });

  test(route + ': LEGACY_UNBOUND root evidence is never rewritten; the plan-bound mesocycle is created and confirmed', async () => {
    const legacy = { currentWeek: 2, entries: E, exerciseHistory: {}, exerciseUnits: {} };
    const m = makeDb(base({ 'logs/cl': legacy }));
    assert.equal(await run(m), 'READY');
    assert.deepEqual(m.data['logs/cl'], legacy); assert.equal(m.data['logs/cl/mesos/NEW'].planId, 'NEW');
    assert.equal(await run(m), 'READY');
  });

  test(route + ': client without history and client whose active plan changed meanwhile', async () => {
    const m = makeDb(base({})); assert.equal(await run(m), 'READY'); assert.equal(m.data['logs/cl'].planId, 'NEW');
    const n = makeDb(base({ 'clients/cl': { coachId: 'c1', activePlanId: 'NEWER' } })); assert.equal(await run(n), 'PENDING'); assert.equal(n.data['logs/cl'], undefined);
    const o = makeDb(base({ 'clients/cl': { coachId: 'c2', activePlanId: 'NEW' } })); assert.equal(await run(o), 'PENDING');
  });

  test(route + ': existing logged sets of the new plan are never replaced (READY only when root and meso agree)', async () => {
    const mine = { planId: 'NEW', currentWeek: 2, entries: E, exerciseHistory: {}, exerciseUnits: {} };
    const m = makeDb(base({ 'logs/cl': mine, 'logs/cl/mesos/NEW': mine })); assert.equal(await run(m), 'READY'); assert.equal(m.commits(), 0);
    const n = makeDb(base({ 'logs/cl': mine })); assert.equal(await run(n), 'PENDING'); assert.deepEqual(n.data['logs/cl'], mine);
  });

  test(route + ': concurrent recoveries commit once and end consistent', async () => {
    const m = makeDb(base({ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root() }));
    const r = await Promise.all([run(m), run(m), run(m)]);
    assert.deepEqual(r, ['READY', 'READY', 'READY']); assert.equal(m.commits(), 1);
    assert.equal(m.data['logs/cl'].planId, 'NEW'); assert.deepEqual(m.data['logs/cl/mesos/OLD'].entries, E2);
  });
}

test('automatic recovery: an unconfirmed attempt on the ACTIVE plan is confirmed without re-import; foreign / superseded attempts are ignored', async () => {
  const m = makeDb(base({ 'logs/cl': root({ entries: E2 }), 'logs/cl/mesos/OLD': root() }));
  const journal = { 'import:cl:abc': { planId: 'NEW', coach: 'c1', at: Date.now(), logInitializationPending: true },
    'import:cl:old': { planId: 'OLD', coach: 'c1', at: Date.now(), logInitializationPending: true },
    'import:cl:foreign': { planId: 'NEW', coach: 'c2', at: Date.now(), logInitializationPending: true } };
  const src = ['_recoverPendingLogInitializations'].map(fnSrc).join('\n') + '\nreturn _recoverPendingLogInitializations;';
  const getDoc = async (r) => ({ exists: () => m.data[r.path] !== undefined, data: () => JSON.parse(JSON.stringify(m.data[r.path])) });
  const run = new Function('db', 'currentCoach', '_journalRead', 'getDoc', 'doc', '_recoverAmbiguousLogInitialization', src)({}, 
    { uid: 'c1' }, () => journal, getDoc, (_d, ...p) => ({ path: p.join('/') }), m.f._recoverAmbiguousLogInitialization);
  const r = await run();
  assert.deepEqual(r, [{ clientId: 'cl', planId: 'NEW', logInitialization: 'READY' }]);
  assert.equal(m.data['logs/cl'].planId, 'NEW'); assert.equal(Object.keys(m.data).filter(k => k.startsWith('plans/')).length, 2);   // no plan created
  const c = m.commits(); await run(); assert.equal(m.commits(), c);   // second pass: zero writes
});
