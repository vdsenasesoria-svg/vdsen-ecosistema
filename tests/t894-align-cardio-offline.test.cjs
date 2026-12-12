'use strict';
// W3 / align-closed-cohort — reproducción OFFLINE de la transacción completa con fixture sanitizado (sin red, sin Firestore real).
// Cubre: (1) estado actual de cohort-02 (marcado operationalSource) frente a la precondición; (2) control sin marca;
// (3) defecto de cardio en el espejo; (4) separación PID de ejecución (incluye cardio) vs PID autorizados (excluyen cardio);
// (5) rechazos sin escrituras.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'; // solo satisface assertEmulator; no hay conexión
const { alignClosedCohortWindowsTransaction } = require('../scripts/pilot/operational-source-migration.cjs');
const { seed, runtime, coachId } = require('./helpers/operational-writer.cjs');
const { paths, uid, cohortId } = require('./helpers/operational-shadow.cjs');

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
function merge(dst, src) {
  const out = { ...(dst || {}) };
  for (const [k, v] of Object.entries(src)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v;
  return out;
}
function makeDb(docs) {
  const store = new Map(Object.entries(structuredClone(docs)));
  const db = { projectId: 'demo-w3-align', store, writes: [], doc: p => ({ path: p }),
    async runTransaction(fn) {
      const buf = [];
      const tx = {
        get: async r => ({ exists: store.has(r.path), data: () => structuredClone(store.get(r.path)), ref: r, updateTime: { seconds: 123, nanoseconds: 1 } }),
        set: (r, v, o) => buf.push(['set', r.path, v, o]),
        update: (r, v) => buf.push(['update', r.path, v]),
        create: (r, v) => { if (store.has(r.path)) throw new Error('ALREADY_EXISTS'); buf.push(['create', r.path, v]); },
      };
      const out = await fn(tx);
      for (const [kind, p, v, o] of buf) {
        if (kind === 'set') store.set(p, o && o.merge ? merge(store.get(p), v) : structuredClone(v));
        else if (kind === 'update') store.set(p, { ...store.get(p), ...structuredClone(v) });
        else store.set(p, structuredClone(v));
        db.writes.push(p);
      }
      return out;
    } };
  return db;
}
function closedDocs(now, { marked = true, cardio = false, mutate } = {}) {
  const docs = seed(now);
  docs[paths.stop] = { enabled: false, stopped: true };
  docs[paths.global].enabled = false;
  if (!marked) delete docs[paths.num].operationalSource;
  // El fixture comparte referencias entre raíz y mesociclo: se separan para poder probar divergencias.
  for (const k of ['entries', 'exerciseHistory', 'exerciseUnits']) docs[paths.meso][k] = JSON.parse(JSON.stringify(docs[paths.root][k]));
  if (cardio) {
    docs[paths.plan].days[0].exercises.push({ prescriptionExerciseId: 'shadow-cardio', exerciseId: 'shadow-cardio-ex', exerciseType: 'cardio', sets: [] });
    for (const key of [paths.root, paths.meso]) {
      docs[key].entries.log_1_0_1_s0 = { done: true, carga: '0', reps: '20', unit: 'MIN', prescriptionExerciseId: 'shadow-cardio', ts: 1, sts: 1 };
    }
  }
  if (mutate) mutate(docs);
  return docs;
}
const args = (db, now, extra = {}) => ({ db, coachId, cohortId, operationId: 'shadow-operation', newOperationId: 'shadow-aligned-op', generation: 7,
  runtimeSha: runtime.sha, approvedBy: 'trusted-test-approver', startsAt: iso(now - 60000), expiresAt: iso(now + 7200000),
  clock: () => now, allowEmulator: true, ...extra });
const snapshotStore = db => JSON.stringify([...db.store.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));

test('estado actual (cohorte marcada operationalSource) es rechazado sin escrituras: ALIGN_CLOSED_COHORT_NOT_CLOSED', async () => {
  const now = Date.now(); const db = makeDb(closedDocs(now, { marked: true })); const before = snapshotStore(db);
  await assert.rejects(alignClosedCohortWindowsTransaction(args(db, now)), /ALIGN_CLOSED_COHORT_NOT_CLOSED/);
  assert.equal(db.writes.length, 0); assert.equal(snapshotStore(db), before);
});

test('control: cohorte cerrada SIN marca se alinea y conserva membresía, plan, PID y hash; expiración = la pedida', async () => {
  const now = Date.now(); const docs = closedDocs(now, { marked: false }); const db = makeDb(docs);
  const prev = docs[paths.num].windows[uid];
  const r = await alignClosedCohortWindowsTransaction(args(db, now));
  assert.equal(r.status, 'ALIGNED_CLOSED'); assert.equal(r.generation, 8);
  const num = db.store.get(paths.num), w = num.windows[uid];
  assert.equal(num.enabled, false); assert.equal(num.expiresAt, iso(now + 7200000)); assert.equal(w.expiresAt, num.expiresAt);
  assert.equal(db.store.get(paths.rel).expiresAt, num.expiresAt);
  assert.deepEqual(Object.keys(num.windows), [uid]); assert.equal(w.planId, prev.planId);
  assert.equal(w.planContentHash, prev.planContentHash); assert.equal(w.pidsHash, prev.pidsHash);
  assert.equal(Object.hasOwn(num, 'operationalSource'), false);
  for (const k of [paths.root, paths.meso, paths.plan, paths.client]) assert.deepEqual(db.store.get(k), structuredClone(docs[k]), 'sin escrituras en ' + k);
});

test('cardio legítimo en raíz y mesociclo: espejo correcto y PID de ventana EXCLUYEN cardio', async () => {
  const now = Date.now(); const db = makeDb(closedDocs(now, { marked: false, cardio: true }));
  const r = await alignClosedCohortWindowsTransaction(args(db, now));
  assert.equal(r.status, 'ALIGNED_CLOSED');
  const w = db.store.get(paths.num).windows[uid];
  const pids = w.pids || [];
  assert.ok(!pids.includes('shadow-cardio'), 'cardio fuera de los PID autorizados para progresión');
  assert.ok(!db.store.get('releaseControl/numericPilot/operations/shadow-aligned-op').scope.prescriptionExerciseIds.includes('shadow-cardio'));
  assert.ok(!db.store.get(paths.coach).autoApplyCanary.cohorts[cohortId].prescriptionExerciseIds.includes('shadow-cardio'));
});

const rejects = [
  ['PID ajeno al plan (no cardio) en la bitácora', d => { for (const k of [paths.root, paths.meso]) d[k].entries.log_1_0_1_s0 = { done: true, prescriptionExerciseId: 'foreign-pid', ts: 1, sts: 1 }; }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
  ['PID ajeno en recommendations de progrec', d => { for (const k of [paths.root, paths.meso]) d[k].entries.progrec_1_2.recommendations.push({ prescriptionExerciseId: 'foreign-pid', action: 'increase_reps' }); }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
  ['mesociclo de otro plan', d => { d[paths.meso].planId = 'shadow-old-plan'; }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
  ['entradas diferentes entre raíz y mesociclo', d => { d[paths.meso].entries.extra = { done: true, ts: 9, sts: 9 }; }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
  ['exerciseUnits diferentes', d => { d[paths.meso].exerciseUnits = { 'shadow-pid': 'LB' }; }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
  ['exerciseHistory diferente', d => { d[paths.meso].exerciseHistory = { 'shadow-pid': { lastWeight: 1 } }; }, /ALIGN_CLOSED_LOG_MIRROR_REQUIRED/],
];
for (const [name, mutate, re] of rejects) {
  test('rechazo sin escrituras: ' + name, async () => {
    const now = Date.now(); const db = makeDb(closedDocs(now, { marked: false, cardio: true, mutate })); const before = snapshotStore(db);
    await assert.rejects(alignClosedCohortWindowsTransaction(args(db, now)), re);
    assert.equal(db.writes.length, 0); assert.equal(snapshotStore(db), before);
  });
}

test('precondiciones de fleet: STOP inactivo o cola pendiente => sin escrituras', async () => {
  for (const mutate of [d => { d[paths.stop] = { enabled: true, stopped: false }; }, d => { d['releaseControl/numericPilotGlobalLock'].pendingQueue = [{ operationId: 'q' }]; }]) {
    const now = Date.now(); const db = makeDb(closedDocs(now, { marked: false, mutate })); const before = snapshotStore(db);
    await assert.rejects(alignClosedCohortWindowsTransaction(args(db, now)), /ALIGN_CLOSED_FLEET_NOT_CLOSED/);
    assert.equal(db.writes.length, 0); assert.equal(snapshotStore(db), before);
  }
});

// Same defect class in the V1->V2 logbook initialization path: an intact logbook with legitimate cardio records is
// ALREADY_INITIALIZED_INTACT, not "inconsistent"; foreign PIDs are still refused.
test('initializeEmptyLogbooksTransaction: legitimate cardio records keep the mirror intact; foreign PID still refused', async () => {
  const { initializeEmptyLogbooksTransaction } = require('../scripts/pilot/v2-transition-runner.cjs');
  const coachId = 'c'.repeat(12), uidFull = 'u'.repeat(12), planId = 'plan-cardio';
  const plan = { clientId: uidFull, coachId, status: 'active', updatedAt: '2026-01-01T00:00:00Z', weeks: 4, days: [{ dayIndex: 0, exercises: [
    { prescriptionExerciseId: 'pid-s', exerciseId: 'ex-s', sets: [{ setIndex: 0, repsTarget: 10, rirTarget: 2, restSeconds: 60 }] },
    { prescriptionExerciseId: 'pid-c', exerciseId: 'ex-c', exerciseType: 'cardio', sets: [] }] }] };
  const log = (foreign) => ({ planId, currentWeek: 1, exerciseHistory: {}, exerciseUnits: {}, entries: {
    log_1_0_0_s0: { done: true, prescriptionExerciseId: 'pid-s' }, log_1_0_1_s0: { done: true, prescriptionExerciseId: foreign ? 'pid-x' : 'pid-c' } } });
  const run = async (foreign) => {
    const docs = { ['clients/' + uidFull]: { coachId, activePlanId: planId }, ['plans/' + planId]: plan,
      ['logs/' + uidFull]: log(foreign), ['logs/' + uidFull + '/mesos/' + planId]: log(foreign) };
    const db = { doc: p => ({ path: p }), runTransaction: async fn => fn({ get: async r => ({ exists: r.path in docs, data: () => structuredClone(docs[r.path]) }), set() { throw new Error('UNEXPECTED_WRITE'); } }) };
    return initializeEmptyLogbooksTransaction(db, { coachId, cohortId: 'cohort-02', clientIds: [uidFull], expectedPlanIdsByUid: { [uidFull]: planId },
      commercialRegistry: { activeSet: new Set([uidFull]), inactiveSet: new Set() }, listSubcollectionDocs: async () => [] });
  };
  const ok = await run(false);
  assert.match(JSON.stringify(ok), /ALREADY_INITIALIZED_INTACT/);
  await assert.rejects(run(true), /LOGBOOK_EXISTING_INCONSISTENT_REFUSING_INIT/);
});
