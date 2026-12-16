'use strict';
// T909: what a temporary window admits, instant by instant, through the real engine over a transactional store.
// Synthetic identities and controlled clocks only.
const test = require('node:test');
const assert = require('node:assert/strict');
const executor = require('../api/_autonomousProgression.js');
const stopControl = require('../api/_stopControl.js');
const C = require('../api/_numericPilotContract.js');
const { fixture, runtime, paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');
const { createMemoryDb } = require('./helpers/memory-firestore.cjs');

const GUARD = stopControl.COMMIT_GUARD_MS, MIN = 60000;
const NOW = Date.parse('2030-03-04T18:00:00Z');
const OPEN = NOW - 30 * MIN, END = NOW + 30 * MIN;
const iso = (ms) => new Date(ms).toISOString();

// The engine reads through collection()/doc(); the store knows document paths. Nothing else is adapted.
function engineDb(memory) {
  const ref = (path) => Object.assign(memory.doc(path), { collection: (name) => collection(path + '/' + name) });
  const collection = (path) => ({ doc: (id) => ref(path + '/' + id), orderBy: () => ({ limit: (count) => ({ collectionPath: path, count }) }) });
  return {
    projectId: memory.projectId, collection,
    runTransaction: (fn, options) => memory.runTransaction((tx) => fn(Object.assign({}, tx, {
      get: async (target) => {
        // The plan revision the evidence names is fixed; the store's own counter is not the subject here.
        if (target.path === paths.plan) return Object.assign(await tx.get(target), { updateTime: { seconds: 123, nanoseconds: 1 } });
        if (!target.collectionPath) return tx.get(target);
        const rows = [...memory.store].filter(([path]) => path.startsWith(target.collectionPath + '/'));
        return { docs: rows.slice(0, target.count).map(([path, entry]) => ({ id: path.split('/').pop(), data: () => structuredClone(entry.data) })) };
      },
    })), options),
  };
}

// A cohort on a temporary window, released only for it. The athlete has one recommendation waiting.
function world({ scope = {}, stop = {}, windowState } = {}) {
  const seeded = fixture(NOW);
  const docs = seeded.docs;
  delete docs[paths.meso].progressionApplications;
  delete docs[paths.meso].consumptionReceipts;
  delete docs[paths.meso].nextExposureOverlays;
  docs[paths.stop] = Object.assign({ enabled: true, stopped: false, stopEpoch: 12, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId,
    releaseScope: Object.assign({ cohortId, windowOperationId: 'window-1', startsAt: iso(OPEN), expiresAt: iso(END) }, scope) }, stop);
  if (windowState) docs['releaseControl/numericPilot/cohortWindows/' + cohortId] = windowState;
  // What makes the authority effective and not only observed: the consumed operational grant of this generation.
  const window = seeded.window, receipt = { committedAt: iso(OPEN) };
  Object.assign(docs[paths.op], { renewalSource: C.OPERATIONAL_RENEWAL, operationalReceipt: receipt });
  docs['releaseControl/numericPilot/operationalAuthorizations/' + window.operationId] = {
    schema: 'vdsen-operational-authorization-v1', status: 'CONSUMED', revoked: false, receipt, coachId: window.coachId, requesterUid: window.coachId,
    bindingVersion: 2, operationId: window.operationId, cohortId, fenceGeneration: window.fenceGeneration, runtimeSha: window.runtimeSha,
    startsAt: window.startsAt, expiresAt: window.expiresAt,
    members: { [uid]: { planId, planRevision: '123:000000001', planContentHash: window.planContentHash, pidsHash: window.pidsHash } },
  };
  const memory = createMemoryDb(docs);
  const clock = { now: NOW };
  const run = () => executor.processProgression({ db: engineDb(memory), clientId: uid, planId, enabled: true, numericApplyEnabled: false,
    operationalAuthority: { enabled: true, runtime }, clock: () => iso(clock.now) });
  const records = () => Object.keys((memory.raw(paths.meso) || {}).progressionApplications || {});
  return { memory, clock, run, records, untouched: memory.dump() };
}

test('TM00 inside its window a new recommendation is written, once', async () => {
  const w = world();
  const first = await w.run();
  assert.equal(first.status, 'MATERIALIZED');
  assert.equal(w.records().length, 1);
  const after = w.memory.dump();
  assert.equal((await w.run()).status, 'NO_CHANGE', 'a retry adds nothing');
  assert.equal(w.memory.dump(), after);
});

for (const [name, at, writes] of [
  ['before the opening', OPEN - 1, false],
  ['at the opening', OPEN, true],
  ['one millisecond before the commit guard', END - GUARD - 1, true],
  ['inside the commit guard', END - GUARD, false],
  ['one millisecond before the end', END - 1, false],
  ['at the exact end', END, false],
  ['after the end', END + MIN, false],
]) {
  test('TM01 ' + name + (writes ? ' writes' : ' writes nothing'), async () => {
    // The plan window of the fixture is wider than the release: only the release bounds the outcome.
    const w = world();
    w.clock.now = at;
    const out = await w.run();
    if (writes) assert.equal(out.status, 'MATERIALIZED');
    else {
      assert.ok(['OUT_OF_NUMERIC_PILOT', 'WINDOW_CLOSED_BEFORE_COMMIT', 'OUT_OF_ALLOWLIST'].includes(out.status), out.status);
      assert.equal(w.memory.dump(), w.untouched);
    }
  });
}

test('TM02 a request that starts inside and reaches its writes past the end commits nothing', async () => {
  const w = world();
  const base = engineDb(w.memory);
  // The clock jumps once the last evidence has been read: a slow lock, a stalled network, a paused instance.
  const db = Object.assign({}, base, { runTransaction: (fn, options) => base.runTransaction((tx) => fn(Object.assign({}, tx, {
    get: async (target) => { const snap = await tx.get(target); if (target.path === paths.root) w.clock.now = END + 1; return snap; },
  })), options) });
  const out = await executor.processProgression({ db, clientId: uid, planId, enabled: true, numericApplyEnabled: false,
    operationalAuthority: { enabled: true, runtime }, clock: () => iso(w.clock.now) });
  assert.equal(out.status, 'WINDOW_CLOSED_BEFORE_COMMIT');
  assert.equal(w.memory.dump(), w.untouched);
});

test('TM03 a retry forced by contention after the end reads the clock again and writes nothing', async () => {
  const w = world();
  let forced = false;
  w.memory.beforeCommit = ({ db }) => { if (!forced) { forced = true; db.touch(paths.client); w.clock.now = END + 1; } };
  const out = await w.run();
  assert.ok(out.status !== 'MATERIALIZED', out.status);
  assert.equal(w.records().length, 0);
});

for (const [name, path, change] of [
  ['STOP engaged', paths.stop, (doc) => ({ enabled: false, stopped: true, stopEpoch: 13 })],
  ['a later STOP epoch without its window', paths.stop, (doc) => ({ enabled: true, stopped: false, stopEpoch: 13,
    releaseScope: { cohortId: 'cohort-01', startsAt: iso(OPEN), expiresAt: iso(END) } })],
  ['a new cohort generation', paths.num, (doc) => Object.assign(doc, { fenceGeneration: doc.fenceGeneration + 1 })],
  ['another approved runtime', paths.runtime, (doc) => Object.assign(doc, { runtimeSha: 'c'.repeat(40) })],
  ['the window revoked for the athlete', paths.num, (doc) => { doc.windows[uid].revoked = true; return doc; }],
]) {
  test('TM04 ' + name + ' while the request is in flight leaves no write', async () => {
    const w = world();
    let done = false;
    w.memory.beforeCommit = ({ db }) => { if (!done) { done = true; db.put(path, change(db.raw(path))); } };
    const out = await w.run();
    assert.ok(out.status !== 'MATERIALIZED', out.status);
    assert.equal(w.records().length, 0);
  });
}

test('TM05 what was committed stays, and a lost answer is recovered without a second write', async () => {
  const w = world();
  const real = w.memory.runTransaction.bind(w.memory);
  let lose = true;
  w.memory.runTransaction = async (fn, options) => { const out = await real(fn, options); if (lose && w.records().length) { lose = false; throw new Error('CONNECTION_LOST'); } return out; };
  await assert.rejects(w.run(), /CONNECTION_LOST/);
  assert.equal(w.records().length, 1, 'committed before the answer was lost');
  const stored = JSON.stringify(w.memory.raw(paths.meso));
  assert.equal((await w.run()).status, 'NO_CHANGE');
  w.clock.now = END + MIN;
  assert.ok((await w.run()).status !== 'MATERIALIZED');
  assert.equal(JSON.stringify(w.memory.raw(paths.meso)), stored, 'neither retry rewrites it');
});

test('TM06 a restarted executor answers the same: nothing but the stored control and the clock', async () => {
  const w = world();
  w.clock.now = END + 1;
  delete require.cache[require.resolve('../api/_autonomousProgression.js')];
  const fresh = require('../api/_autonomousProgression.js');
  const out = await fresh.processProgression({ db: engineDb(w.memory), clientId: uid, planId, enabled: true, numericApplyEnabled: false,
    operationalAuthority: { enabled: true, runtime }, clock: () => iso(w.clock.now) });
  assert.ok(out.status !== 'MATERIALIZED', out.status);
  assert.equal(w.memory.dump(), w.untouched);
});

test('TM07 a temporary window needs a release bound to that very window', async () => {
  const state = { mode: 'TEMPORARY', windowOperationId: 'window-1' };
  assert.equal((await world({ windowState: state }).run()).status, 'MATERIALIZED');
  for (const [name, options] of [
    ['a standing release', { windowState: state, stop: { releaseScope: undefined } }],
    ['the release of another window', { windowState: state, scope: { windowOperationId: 'window-0' } }],
    ['the release of another cohort', { windowState: state, scope: { cohortId: 'cohort-01' } }],
    ['a release issued for another runtime', { stop: { runtimeSha: 'c'.repeat(40) } }],
    ['a release without its STOP epoch', { stop: { stopEpoch: undefined } }],
    ['a window longer than a day', { scope: { expiresAt: iso(OPEN + 25 * 3600000) } }],
  ]) {
    const w = world(options);
    assert.equal((await w.run()).status, 'OUT_OF_NUMERIC_PILOT', name);
    assert.equal(w.memory.dump(), w.untouched, name);
  }
  // A standing release keeps its meaning for a cohort that is on no temporary window.
  assert.equal((await world({ stop: { releaseScope: undefined } }).run()).status, 'MATERIALIZED');
});

test('TM08 naming no cohort never widens a bound release', () => {
  const stop = { enabled: true, stopped: false, stopEpoch: 1, releaseScope: { cohortId, startsAt: iso(OPEN), expiresAt: iso(END) } };
  for (const omitted of [undefined, null, '']) assert.equal(stopControl.stopOpen(stop, NOW, omitted), false);
  assert.equal(stopControl.anyCohortReleased(stop, NOW), true, 'the fleet gate only says there is something to filter');
  assert.equal(stopControl.anyCohortReleased(stop, END), false);
  assert.equal(stopControl.releaseLapsed(stop, END - 1), false);
  assert.equal(stopControl.releaseLapsed(stop, END), true);
  assert.equal(stopControl.releaseLapsed({ enabled: true, stopped: false }, END), false, 'a standing release never lapses');
});
