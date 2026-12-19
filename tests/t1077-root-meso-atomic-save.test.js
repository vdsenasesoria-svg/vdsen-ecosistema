'use strict';
// T1077: deterministic reproduction of the two-device same-set race. REAL functions of vdsen-cliente.html in a vm against an in-memory Firestore (harness of T593-R + a commit gate).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const client = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
function extract(src, decl) { const start = src.indexOf(decl), b = src.indexOf('{', start); let d = 0; assert.ok(start >= 0, decl); for (let i = b; i < src.length; i++) { d += (src[i] === '{') - (src[i] === '}'); if (!d) return src.slice(start, i + 1); } throw Error(decl); }
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));
const J = (v) => JSON.parse(JSON.stringify(v));

class FieldPath { constructor(...segments) { this.segments = segments; } }
const DELETE = { __delete: true };
// ── in-memory Firestore: documents, field-path merge writes, shared by every device ──────────────────────────────────────────────────────────────────────────
function makeServer(init) {
  const docs = J(init || {}); const log = [];
  const setAt = (obj, segs, v) => { let o = obj; for (let i = 0; i < segs.length - 1; i++) { if (typeof o[segs[i]] !== 'object' || o[segs[i]] === null) o[segs[i]] = {}; o = o[segs[i]]; } if (v === DELETE) delete o[segs[segs.length - 1]]; else o[segs[segs.length - 1]] = J(v); };
  const getAt = (obj, segs) => segs.reduce((o, s) => (o === undefined || o === null ? undefined : o[s]), obj);
  return { docs, log, apply(p, data, opts) {
    log.push({ path: p, fields: opts.mergeFields.map((f) => (f instanceof FieldPath ? f.segments.join('.') : f)) });
    const d = (docs[p] = docs[p] || {});
    opts.mergeFields.forEach((f) => { const segs = f instanceof FieldPath ? f.segments : [f]; const v = getAt(data, segs); if (v === undefined) throw new Error('mask field without data: ' + segs.join('.')); setAt(d, segs, v); });
  } };
}
function makeDevice(server, name, o) {
  o = o || {}; const calls = { toasts: [] }, stored = {}; let online = true; const queue = [];
  const box = { USER: { uid: 'ath' }, ACTIVE_PLAN_ID: 'planA', LOGS: {}, REAL_WEEK: 2, EXERCISE_UNITS: {}, EXERCISE_HISTORY: {}, _saveLogsTimer: null, _logsReqSeq: 0, _logsAckedSeq: 0, _logsWriteInFlight: 0,
    _logsAuthorityUpdatedAt: 0, _rootLogUnbound: false, _sraSaveGeneration: 0, _sraPersisted: { version: 0, entries: {} }, console: { warn() {}, error() {} }, document: { getElementById: () => ({ style: {} }) },
    showToast: (m) => calls.toasts.push(m), _showSaveOk() {}, _maybeConsumeOverlays() {}, _scheduleTrustedProgression() {}, _syncPending: 0, _WRITE_GRACE_MS: 15, _renderSyncBadge() {}, _deferredWriteFailed() {},
    localStorage: { setItem: (k, v) => { stored[k] = v; }, getItem: (k) => (k in stored ? stored[k] : null) }, navigator: { get onLine() { return online; } }, setTimeout, clearTimeout, Date,
    FB: { db: {}, doc: (_db, ...a) => a.join('/'), FieldPath, deleteField: () => DELETE,
      setDoc: (ref, data, opts) => new Promise((resolve) => { const run = () => { server.apply(ref, data, opts); resolve(); }; if (!online) queue.push(run); else if (o.gate) o.gate('setDoc', ref).then(run); else run(); }),
      // T891 test double: the binding transaction reads the server (clients/{uid} defaults to this device's plan when the sandbox has no client doc).
      runTransaction: async (_db, fn) => {
        if (!online || o.txFail) throw Object.assign(new Error('offline'), { code: 'unavailable' });
        if (o.txAbortOnce && !o.__aborted) { o.__aborted = true; throw Object.assign(new Error('aborted'), { code: 'aborted' }); }
        const writes = [];
        const r = await fn({ get: async (ref) => { const d = server.docs[ref] || (/^clients\//.test(ref) ? { activePlanId: box.ACTIVE_PLAN_ID } : undefined); return { exists: () => !!d, data: () => J(d) }; },
          set: (ref, data, opts) => writes.push([ref, data, opts]) });
        if (o.gate) await o.gate('tx', writes.map((w) => w[0]).join('+'));
        writes.forEach(([ref, data, opts]) => server.apply(ref, data, opts));
        return r;
      } } };
  vm.createContext(box);
  const helpers = ['function _cloneJ(', 'function _deepEq(', 'function _hasKey(', 'function _logsMirrorDiverged(', 'function _noSts(', 'function _mapDiff(', 'function _setBaselines(', 'function _resetLogsConcurrencyState(', 'function _applyDiffToBaseline(', 'function _commitSentToBaseline(',
    'function _overlayDirty(', 'function _journalLogConflicts(', 'function _adoptRemoteLogs(', 'function _remoteHasNews(', 'function _buildMergeWrite(', 'function _acceptSraPersisted(', 'function _guardedRootWrite(', 'function _fbWriteOrQueue(', 'function _writeLocalBackup(', 'async function _doSaveLogs('];
  vm.runInContext('var _logsBaseline = null, _unitsBaseline = null, _histBaseline = null, _logsHeal = true, _remoteWeekSeen = 0;\n' + helpers.map((h) => extract(client, h)).join('\n'), box);
  return { name, box, calls, stored, server,
    set online(v) { online = v; }, get online() { return online; },
    reconnect: async () => { online = true; while (queue.length) { queue.shift()(); await tick(1); } await tick(5); },
    // what the athlete does in the UI: the entry is written into LOGS, then the app saves
    log(key, v) { box.LOGS[key] = Object.assign({ done: true, ts: Date.now() }, v); },
    remove(key) { delete box.LOGS[key]; },
    save: async () => { const r = await box._doSaveLogs(); await tick(5); return r; },
    // what the app does when this device loads the logbook from the server (loadPlan) / receives a snapshot (listener)
    load() { const d = server.docs['logs/ath/mesos/planA'] || {}; box.LOGS = J(d.entries || {}); box.EXERCISE_UNITS = J(d.exerciseUnits || {}); box.EXERCISE_HISTORY = J(d.exerciseHistory || {}); box.REAL_WEEK = d.currentWeek || 2; box.__m = server.docs['logs/ath/mesos/planA'] || null; box.__r = server.docs['logs/ath'] || null; vm.runInContext('_resetLogsConcurrencyState(); _setBaselines(LOGS, EXERCISE_UNITS, EXERCISE_HISTORY); _remoteWeekSeen = REAL_WEEK; _logsHeal = _logsMirrorDiverged(__m, __r);', box); },
    snapshot(confirmed) { const d = server.docs['logs/ath'] || {}; box.__d = d; box.__c = confirmed !== false; vm.runInContext('_adoptRemoteLogs(__d.entries || {}, __d.exerciseUnits, __d.exerciseHistory, __c)', box); },
    news() { box.__d = server.docs['logs/ath'] || {}; return vm.runInContext('_remoteHasNews(__d.entries || {})', box); },
    keys: () => Object.keys(box.LOGS).sort() };
}
const E = (carga, ts) => ({ carga: String(carga), reps: '10', unit: 'KG', ts });
const serverKeys = (s, p) => Object.keys((s.docs[p || 'logs/ath'] || {}).entries || {}).sort();
const base = () => ({ 'logs/ath': { planId: 'planA', currentWeek: 2, entries: { log_1_0_0_s0: E(100, 1) }, progressionApplications: { x: { state: 'APPLIED' } } },
  'logs/ath/mesos/planA': { planId: 'planA', currentWeek: 2, entries: { log_1_0_0_s0: E(100, 1) }, progressionApplications: { x: { state: 'APPLIED' } }, summary: { n: 1 } } });
async function twoDevices() { const s = makeServer(base()); const a = makeDevice(s, 'A'), b = makeDevice(s, 'B'); a.load(); b.load(); return { s, a, b }; }


// ── T1077: the root log and the plan-bound mesocycle log must end with the SAME winner when two devices save the same set at the same moment ──────────────────────────────────────
// Defect reproduced deterministically (the CI flake "P2-6a simultaneous save of the SAME set from two browsers"): the save wrote logs/{uid} (transaction) and logs/{uid}/mesos/{plan}
// (setDoc) as two independent operations. When the server commits them in opposite order for the two devices the documents keep DIFFERENT winners and nothing reconciles them
// until a reload: the Coach (root) and the engine (mesocycle) then read different loads for the same set.
const raceBase = () => ({ 'logs/ath': { planId: 'planA', currentWeek: 2, entries: { log_1_0_0_s0: { carga: '100', reps: '10', unit: 'KG', ts: 1 } } },
  'logs/ath/mesos/planA': { planId: 'planA', currentWeek: 2, entries: { log_1_0_0_s0: { carga: '100', reps: '10', unit: 'KG', ts: 1 } } } });
function scheduler() {
  const ops = [];
  return { gateFor: (name) => (kind, path) => new Promise((res) => ops.push({ name, kind, path, res })),
    count: () => ops.length,
    async release(rank) { const sorted = ops.splice(0).sort((x, y) => rank(x) - rank(y)); for (const op of sorted) { op.res(); await tick(4); } await tick(20); } };
}
async function race(rank) {
  const s = makeServer(raceBase()), sch = scheduler();
  const a = makeDevice(s, 'A', { gate: sch.gateFor('A') }), b = makeDevice(s, 'B', { gate: sch.gateFor('B') });
  a.load(); b.load();
  const KEY = 'log_2_0_1_s1';
  a.log(KEY, { carga: '13', reps: '10', unit: 'KG', ts: 1000 }); b.log(KEY, { carga: '14', reps: '10', unit: 'KG', ts: 1001 });
  const pa = a.box._doSaveLogs(), pb = b.box._doSaveLogs();
  for (let i = 0; i < 40 && sch.count() < 2; i++) await tick(5);
  await tick(40);
  await sch.release(rank);
  await Promise.all([pa, pb]); await tick(20);
  const root = ((s.docs['logs/ath'] || {}).entries || {})[KEY], meso = ((s.docs['logs/ath/mesos/planA'] || {}).entries || {})[KEY];
  return { root, meso, s };
}
const touchesMeso = (op) => /mesos/.test(op.path);
const mixed = (op) => (touchesMeso(op) ? (op.name === 'B' ? 0 : 1) : (op.name === 'A' ? 2 : 3));   // meso: B then A. root: A then B.
const aFirst = (op) => (op.name === 'A' ? 0 : 1);
const bFirst = (op) => (op.name === 'B' ? 0 : 1);

test('T1077-1 opposite commit order on the two documents: both documents keep the SAME winner (no divergence between the Coach copy and the engine copy)', async () => {
  const { root, meso } = await race(mixed);
  assert.ok(root && meso, 'both documents carry the set');
  assert.equal(root.carga, meso.carga, 'root and mesocycle disagree on the same set: ' + JSON.stringify({ root: root.carga, meso: meso.carga }));
  assert.ok(['13', '14'].includes(root.carga));
});
test('T1077-2 device A commits first on every document: one coherent winner', async () => {
  const { root, meso } = await race(aFirst); assert.equal(root.carga, meso.carga); assert.ok(['13', '14'].includes(root.carga));
});
test('T1077-3 device B commits first on every document: one coherent winner', async () => {
  const { root, meso } = await race(bFirst); assert.equal(root.carga, meso.carga); assert.ok(['13', '14'].includes(root.carga));
});
test('T1077-4 the earlier entry of the logbook survives the race on both documents (nothing erased, nothing invented)', async () => {
  const { s } = await race(mixed);
  for (const p of ['logs/ath', 'logs/ath/mesos/planA']) assert.equal(s.docs[p].entries.log_1_0_0_s0.carga, '100', p);
  for (const p of ['logs/ath', 'logs/ath/mesos/planA']) assert.deepEqual(Object.keys(s.docs[p].entries).sort(), ['log_1_0_0_s0', 'log_2_0_1_s1'], p);
});

test('T1077-5 the transaction cannot run (server unreachable although the device reports a connection): the mesocycle copy is still written on its own, the root is deferred and healed later', async () => {
  const s = makeServer(raceBase()), a = makeDevice(s, 'A', { txFail: true }); a.load();
  a.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 1000 });
  assert.equal(await a.box._doSaveLogs(), true); await tick(30);
  assert.equal(s.docs['logs/ath/mesos/planA'].entries.log_2_0_1_s1.carga, '13', 'plan-bound copy durable');
  assert.equal((s.docs['logs/ath'].entries || {}).log_2_0_1_s1, undefined, 'the root is not written without its transaction');
  assert.equal(vm.runInContext('_logsHeal', a.box), true, 'the next save rewrites every local key');
});
test('T1077-6 offline (device reports no connection): behaves exactly as before, only the plan-bound copy is queued and replayed on reconnection', async () => {
  const s = makeServer(raceBase()), a = makeDevice(s, 'A'); a.load(); a.online = false;
  a.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 1000 });
  assert.equal(await a.box._doSaveLogs(), true);
  assert.equal(s.docs['logs/ath/mesos/planA'].entries.log_2_0_1_s1, undefined, 'held on the device, nothing on the server yet');
  await a.reconnect(); await tick(20);
  assert.equal(s.docs['logs/ath/mesos/planA'].entries.log_2_0_1_s1.carga, '13');
});
test('T1077-7 single device online: both documents receive the same entry in one save and the other entries stay untouched', async () => {
  const s = makeServer(raceBase()), a = makeDevice(s, 'A'); a.load();
  a.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 1000 });
  assert.equal(await a.box._doSaveLogs(), true); await tick(20);
  for (const p of ['logs/ath', 'logs/ath/mesos/planA']) { assert.equal(s.docs[p].entries.log_2_0_1_s1.carga, '13', p); assert.equal(s.docs[p].entries.log_1_0_0_s0.carga, '100', p); }
  assert.equal(s.log.filter((l) => l.path === 'logs/ath/mesos/planA').length, 1, 'the mesocycle is written exactly once per save (no duplicate standalone write)');
});

// ── start markers: the Firestore rules accept an exposure start marker only when get() of the committed mesocycle already holds the set it points to. The T599 sandbox (real
// rules) caught the first atomic version issuing the marker BEFORE the transaction that carries the mesocycle: every marker was denied and the server never saw the exposure start.
function markerProbe(dev, server) {
  const seen = [];
  dev.box._writeStartMarkers = (uid, planId, setMap) => { seen.push(Object.keys(setMap).map((k) => !!(((server.docs['logs/' + uid + '/mesos/' + planId] || {}).entries || {})[k]))); };
  return seen;
}
test('T1077-8 the start marker goes out only after the mesocycle that holds its set is committed (atomic path)', async () => {
  const s = makeServer(raceBase()), d = makeDevice(s, 'A'); d.load(); const seen = markerProbe(d, s);
  d.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 1000 });
  assert.equal(await d.save(), true);
  assert.ok(seen.length >= 1, 'markers were requested');
  assert.ok(seen.every((flags) => flags.length && flags.every(Boolean)), 'the set was already in the committed mesocycle: ' + JSON.stringify(seen));
});
test('T1077-9 same guarantee when the transaction is unavailable and the standalone mesocycle write takes over', async () => {
  const s = makeServer(raceBase()), d = makeDevice(s, 'A', { txFail: true }); d.load(); const seen = markerProbe(d, s);
  d.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 1000 });
  await d.save();
  assert.ok(seen.length >= 1 && seen.every((flags) => flags.every(Boolean)), JSON.stringify(seen));
});

// ── T1098: the other mutations of the logbook ride the same single writer ─────────────────────────────────────────────────────────────────────────────────────────
const sameWinner = (s, key) => { const r = ((s.docs['logs/ath'] || {}).entries || {})[key], m = ((s.docs['logs/ath/mesos/planA'] || {}).entries || {})[key]; return { r, m }; };
test('T1098-5 an EDIT of an already saved set from two devices at once ends with the same value on both documents', async () => {
  const s = makeServer(raceBase()), sch = scheduler();
  const a = makeDevice(s, 'A', { gate: sch.gateFor('A') }), b = makeDevice(s, 'B', { gate: sch.gateFor('B') }); a.load(); b.load();
  a.log('log_1_0_0_s0', { carga: '101', reps: '10', unit: 'KG', ts: 2000 }); b.log('log_1_0_0_s0', { carga: '102', reps: '10', unit: 'KG', ts: 2001 });
  const pa = a.box._doSaveLogs(), pb = b.box._doSaveLogs();
  for (let i = 0; i < 40 && sch.count() < 2; i++) await tick(5);
  await tick(40); await sch.release(mixed); await Promise.all([pa, pb]); await tick(20);
  const { r, m } = sameWinner(s, 'log_1_0_0_s0');
  assert.ok(r && m); assert.equal(r.carga, m.carga, 'root and mesocycle disagree'); assert.ok(['101', '102'].includes(r.carga));
});
test('T1098-6 an authorised DELETE is applied to both documents or to none', async () => {
  const s = makeServer(raceBase()); const d = makeDevice(s, 'A'); d.load();
  d.remove('log_1_0_0_s0'); assert.equal(await d.save(), true);
  const { r, m } = sameWinner(s, 'log_1_0_0_s0'); assert.equal(r, undefined); assert.equal(m, undefined);
});
test('T1098-7 the transaction aborts once and is retried: one coherent final state, nothing duplicated or lost', async () => {
  const s = makeServer(raceBase()); const d = makeDevice(s, 'A', { txAbortOnce: true }); d.load();
  d.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 3000 });
  await d.save(); await tick(30); await d.save(); await tick(30);
  const { r, m } = sameWinner(s, 'log_2_0_1_s1');
  assert.ok(r && m && r.carga === m.carga && r.carga === '13', JSON.stringify({ r, m }));
  assert.deepEqual(serverKeys(s).sort(), serverKeys(s, 'logs/ath/mesos/planA').sort(), 'same key set on both documents');
});
test('T1098-8 a late write from a device that still holds the REPLACED plan never reaches the new plan documents', async () => {
  const docs = raceBase(); docs['clients/ath'] = { activePlanId: 'planB' };
  const s = makeServer(docs); const d = makeDevice(s, 'A'); d.load();
  const before = JSON.stringify(s.docs['logs/ath']);
  d.log('log_2_0_1_s1', { carga: '13', reps: '10', unit: 'KG', ts: 4000 });
  await d.save(); await tick(30);
  assert.equal(JSON.stringify(s.docs['logs/ath']), before, 'the root of the new plan is untouched');
  assert.equal(((s.docs['logs/ath/mesos/planB'] || {}).entries || {}).log_2_0_1_s1, undefined, 'nothing written into the new plan mesocycle');
});
