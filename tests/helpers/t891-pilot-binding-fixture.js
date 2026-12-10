'use strict';
// Fictional fixture of the T891 incident shape (no production data): an interrupted replacement left the client
// unbound, the newest plan active, and the new plan's logbook carrying a copy of the predecessor's records.

const OLD = 'fictional-old-plan', MID = 'fictional-mid-plan', NEW = 'fictional-new-plan', UID = 'fictional-client', COACH = 'fictional-coach';

function toWire(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toWire) } };
  if (v && v.__ts) return { timestampValue: v.__ts };
  return { mapValue: { fields: toFields(v) } };
}
function toFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = toWire(v);
  return out;
}

function plan(id, status, pids, extra = {}) {
  return { clientId: UID, coachId: COACH, status, weeks: 6, daysPerWeek: 1,
    days: [{ dayIndex: 0, label: 'A', exercises: pids.map((pid, i) => ({ exerciseName: 'Ejercicio ' + pid, prescriptionExerciseId: pid, sets: [{ setIndex: 0, repsTarget: 10 }] })) }],
    ...extra };
}

function archiveEntries() {
  return {
    log_1_0_0_s1: { carga: 50, reps: 10, done: true, prescriptionExerciseId: 'old-pid-1', exerciseNameSnapshot: 'Press', sts: { __ts: '2026-11-01T10:00:00.000001Z' } },
    log_1_0_1_s1: { carga: 30.5, reps: 12, done: true, prescriptionExerciseId: 'old-pid-2', exerciseNameSnapshot: 'Remo', sts: { __ts: '2026-11-01T10:05:00.000001Z' } },
    log_2_0_0_s1: { carga: 52, reps: 9, done: true, prescriptionExerciseId: 'old-pid-1', exerciseNameSnapshot: 'Press' },
    done_1_0: true,
    done_2_1: { partial: true },
    progrec_1_0: { recommendations: [{ prescriptionExerciseId: 'old-pid-1', action: 'LOAD_UP' }], deloadTriggers: [] },
    ci_sem_1: { peso: 80 },
  };
}

function copyEntries() {
  const e = JSON.parse(JSON.stringify(archiveEntries()));
  e.done_2_1 = null; // the copy lost the partial-session marker; the archive keeps it
  e.log_1_0_0_s1.sts = { __ts: '2026-12-09T20:05:00.000001Z' }; // copies get their own server stamps
  delete e.log_1_0_1_s1.sts;
  return e;
}

const HISTORY = { __pid__old_pid_1: { load: '52', reps: '9' }, 'Ejercicio new-pid-1': { load: '40' }, Sentadilla: { load: '100' } };

function docs() {
  return {
    ['clients/' + UID]: { coachId: COACH, activePlanId: null, nombre: 'Ficticio' },
    ['coaches/' + COACH]: { role: 'coach', autoApplyCanary: { enabled: false, cohorts: { 'cohort-01': { enabled: false, clientIds: ['fictional-a'] },
      'cohort-02': { enabled: false, clientIds: ['fictional-b'] }, 'cohort-03': { enabled: false, clientIds: [UID] } } } },
    ['plans/' + OLD]: plan(OLD, 'superseded', ['old-pid-1', 'old-pid-2'], { supersededBy: MID }),
    ['plans/' + MID]: plan(MID, 'superseded', ['mid-pid-1'], { supersededBy: NEW }),
    ['plans/' + NEW]: plan(NEW, 'active', ['new-pid-1', 'new-pid-2', 'new-pid-3']),
    ['logs/' + UID]: { clientId: UID, planId: NEW, currentWeek: 2, entries: copyEntries(), exerciseHistory: HISTORY, exerciseUnits: {},
      seguimientoRequests: { r1: { estado: 'abierta' } }, seguimientoSummary: { abiertas: 1 }, updatedAt: 1765310700000 },
    ['logs/' + UID + '/mesos/' + NEW]: { planId: NEW, currentWeek: 2, entries: copyEntries(), exerciseHistory: HISTORY, exerciseUnits: {}, updatedAt: 1765310700000 },
    ['logs/' + UID + '/mesos/' + OLD]: { planId: OLD, currentWeek: 2, entries: archiveEntries(), exerciseHistory: HISTORY, exerciseUnits: {} },
    ['logs/' + UID + '/mesos/fictional-older-1']: { planId: 'fictional-older-1', currentWeek: 6, entries: { done_6_0: true }, exerciseHistory: {}, exerciseUnits: {} },
    ['logs/' + UID + '/mesos/fictional-older-2']: { planId: 'fictional-older-2', currentWeek: 4, entries: { ci_sem_4: { peso: 81 } }, exerciseHistory: {}, exerciseUnits: {} },
    'releaseControl/numericPilot_cohort_cohort-03': { cohortId: 'cohort-03', enabled: false, windows: { [UID]: { planId: OLD, pids: ['old-pid-1'] } } },
    'releaseControl/autonomousProgression_cohort_cohort-03': { cohortId: 'cohort-03', enabled: false, clientIds: [UID] },
    'releaseControl/numericPilot': { stopped: true },
    'releaseControl/numericPilot_cohort_cohort-01': { cohortId: 'cohort-01', enabled: false },
    'releaseControl/numericPilot_cohort_cohort-02': { cohortId: 'cohort-02', enabled: false },
    'releaseControl/autonomousProgression_cohort_cohort-01': { cohortId: 'cohort-01', enabled: false },
    'releaseControl/autonomousProgression_cohort_cohort-02': { cohortId: 'cohort-02', enabled: false },
    // Production barriers: STOP active, renewal OFF, Numeric Apply GLOBAL OFF, no numeric operation in flight.
    'releaseControl/autoCohortRenewalControl': { enabled: false, stopped: true },
    'releaseControl/autonomousProgression': { enabled: false },
    'releaseControl/numericPilotGlobalLock': { status: 'IDLE', activeOperationId: null, pendingQueue: [], leaseExpiresAt: null },
  };
}

function request(mode = 'dry-run', expected) {
  return { schema: 'vdsen-pilot-binding-recovery-request-v1', mode, clientId: UID, coachId: COACH, newPlanId: NEW, archivePlanId: OLD,
    supersessionChain: [OLD, MID, NEW], ...(expected ? { expected } : {}) };
}

function expectedFrom(observed) {
  const keys = ['clientUpdateTime', 'newPlanUpdateTime', 'chainUpdateTimes', 'rootUpdateTime', 'newMesoUpdateTime', 'archiveUpdateTime',
    'rootEntriesSha256', 'newMesoEntriesSha256', 'archiveEntriesSha256', 'otherMesosSha256', 'releaseControlSha256'];
  return Object.fromEntries(keys.map(k => [k, observed[k]]));
}

// In-memory Firestore REST double with the same interface as createRawFirestore: atomic commits, exact
// updateTime preconditions and monotonic server versions.
function createMemoryDb(initial = docs()) {
  const store = new Map();
  let clock = 0;
  const stamp = () => '2026-12-10T00:00:' + String(++clock).padStart(2, '0') + '.000001Z';
  for (const [p, d] of Object.entries(initial)) store.set(p, { fields: toFields(d), updateTime: stamp() });
  const name = (p) => 'projects/demo/databases/(default)/documents/' + p;
  const db = {
    store, commits: 0, failNextCommit: null,
    name,
    async beginTransaction(readOnly) { return (readOnly ? 'ro-' : 'rw-') + (++clock); },
    async batchGet(paths) {
      const out = new Map();
      for (const p of paths) {
        const d = store.get(p);
        out.set(p, d ? { name: name(p), fields: JSON.parse(JSON.stringify(d.fields)), updateTime: d.updateTime } : null);
      }
      return out;
    },
    async listDocumentNames(collection) {
      const depth = collection.split('/').length + 1;
      return [...store.keys()].filter(p => p.startsWith(collection + '/') && p.split('/').length === depth).sort();
    },
    async commit(transaction, writes) {
      if (db.failNextCommit) { const e = db.failNextCommit; db.failNextCommit = null; throw new Error(e); }
      for (const w of writes) {
        const p = w.update.name.split('/documents/')[1];
        const cur = store.get(p);
        if (w.currentDocument && w.currentDocument.updateTime && (!cur || cur.updateTime !== w.currentDocument.updateTime)) {
          throw new Error('PBR_FIRESTORE_COMMIT_FAILED_400:FAILED_PRECONDITION');
        }
      }
      const time = stamp();
      for (const w of writes) {
        const p = w.update.name.split('/documents/')[1];
        const cur = store.get(p) || { fields: {} };
        const fields = Object.assign({}, cur.fields);
        for (const k of w.updateMask.fieldPaths) {
          if (Object.prototype.hasOwnProperty.call(w.update.fields, k)) fields[k] = w.update.fields[k]; else delete fields[k];
        }
        store.set(p, { fields, updateTime: time });
      }
      db.commits++;
      return { commitTime: time, writeResults: writes.map(() => ({ updateTime: time })) };
    },
    async rollback() {},
    // test helpers
    put(p, data) { store.set(p, { fields: toFields(data), updateTime: stamp() }); },
    patch(p, fieldsData) { const cur = store.get(p); store.set(p, { fields: Object.assign({}, cur.fields, toFields(fieldsData)), updateTime: stamp() }); },
    snapshot() { return JSON.parse(JSON.stringify([...store.entries()])); },
  };
  return db;
}

// External barriers probed between the transactional reads and the commit (Vercel production env + release contract).
const OFF = () => ({ numericGuard: 'DISARMED', releaseContractNumericApply: false });

module.exports = { OFF, OLD, MID, NEW, UID, COACH, toWire, toFields, docs, request, expectedFrom, createMemoryDb, archiveEntries, copyEntries, HISTORY };
