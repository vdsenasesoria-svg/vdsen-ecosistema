'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const F = require('./helpers/carryover-fixture.cjs');
const CR = require('../scripts/pilot/plan-carryover-recovery.cjs');

const enc = (v) => v === null ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'string' ? { stringValue: v }
  : typeof v === 'number' ? { integerValue: String(v) } : v instanceof Date ? { timestampValue: v.toISOString() }
    : Array.isArray(v) ? { arrayValue: { values: v.map(enc) } } : { mapValue: { fields: fields(v) } };
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));

// Minimal raw-REST database: updateMask and currentDocument preconditions as Firestore applies them.
function rawDb(seed) {
  let version = 0; const store = new Map(); const commits = [];
  const put = (p, f) => store.set(p, { name: p, fields: f, updateTime: 'v' + (++version) });
  for (const [p, d] of Object.entries(seed)) put(p, fields(d));
  return { store, commits, put,
    name: (p) => p,
    listDocumentNames: async (c) => [...store.keys()].filter(p => p.startsWith(c + '/') && p.split('/').length === 2),
    beginTransaction: async () => 'tx', rollback: async () => {},
    batchGet: async (paths) => new Map(paths.map(p => [p, store.has(p) ? structuredClone(store.get(p)) : null])),
    async commit(_tx, writes) {
      for (const w of writes) {
        const cur = store.get(w.update.name), pre = w.currentDocument || {};
        if (pre.exists === false) assert.ok(!cur, 'ALREADY_EXISTS');
        if (pre.updateTime) assert.equal(cur?.updateTime, pre.updateTime, 'FAILED_PRECONDITION');
      }
      for (const w of writes) {
        const cur = store.get(w.update.name);
        put(w.update.name, w.updateMask ? { ...cur.fields, ...Object.fromEntries(w.updateMask.fieldPaths.map(k => [k, w.update.fields[k]])) } : w.update.fields);
      }
      commits.push(writes);
    },
  };
}
const ROOT = 'logs/' + F.clientId, MESO = ROOT + '/mesos/' + F.planId, ARCHIVE = ROOT + '/mesos/' + F.archivePlanId;
const run = (db, req, action = CR.ACTIONS.REMOVE, extra = {}) =>
  CR.runCarryover(db, CR.parseRequest(req, action), { action, operationId: 'carryover-op-1', approvedBy: 'approver', barrierProbe: F.probe, ...extra });
const commitRequest = (dry, extra) => F.request({ mode: 'commit', keysDigest: dry.keysDigest,
  expected: { rootUpdateTime: dry.rootUpdateTime, mesoUpdateTime: dry.mesoUpdateTime }, ...extra });
const logbook = (db) => JSON.stringify([db.store.get(ROOT).fields.entries, db.store.get(MESO).fields.entries]);

test('simulación: identifica solo las copias arrastradas y no escribe', async () => {
  const db = rawDb(F.docs()); const dry = await run(db, F.request());
  assert.equal(dry.status, 'READY'); assert.equal(dry.records, 2); assert.equal(dry.marks, 3);
  assert.equal(db.commits.length, 0);
  const { keys } = CR.planCarryover({ plan: F.docs()['plans/' + F.planId], root: db.store.get(ROOT), meso: db.store.get(MESO), archive: db.store.get(ARCHIVE) });
  assert.deepEqual(keys, F.CARRIED, 'done_2_0 y done_1_1 pertenecen a sesiones del plan activo');
});

test('retirada: quita exactamente esas claves, no toca archivo ni historial; repetir no escribe; restaurar devuelve los valores originales', async () => {
  const db = rawDb(F.docs()); const before = logbook(db), archive = JSON.stringify(db.store.get(ARCHIVE));
  const dry = await run(db, F.request());
  const out = await run(db, commitRequest(dry));
  assert.equal(out.status, 'REMOVED'); assert.equal(out.writesCommitted, 3);
  for (const p of [ROOT, MESO]) {
    const e = db.store.get(p).fields.entries.mapValue.fields;
    assert.deepEqual(Object.keys(e).sort(), ['done_1_1', 'done_2_0', 'log_1_1_0_s0', 'log_2_0_0_s0']);
    assert.ok(e.log_2_0_0_s0.mapValue.fields.sts.timestampValue, 'el sello sigue siendo timestamp');
    assert.deepEqual(db.store.get(p).fields.exerciseHistory, { mapValue: { fields: { x: { integerValue: '1' } } } });
  }
  assert.equal(JSON.stringify(db.store.get(ARCHIVE)), archive);
  assert.equal((await run(db, commitRequest(dry))).status, 'ALREADY_REMOVED'); assert.equal(db.commits.length, 1);
  const back = await run(db, F.request(), CR.ACTIONS.RESTORE);
  assert.equal(back.status, 'READY');
  const restored = await run(db, commitRequest({ ...back, keysDigest: dry.keysDigest }), CR.ACTIONS.RESTORE);
  assert.equal(restored.status, 'RESTORED');
  const sorted = (s) => JSON.parse(s).map(m => Object.fromEntries(Object.entries(m.mapValue.fields).sort()));
  assert.deepEqual(sorted(logbook(db)), sorted(before));
  assert.equal((await run(db, F.request(), CR.ACTIONS.RESTORE)).status, 'ALREADY_RESTORED');
});

test('bloqueos: cualquier condición inesperada => cero escrituras', async () => {
  const cases = [
    ['STOP liberado', d => { d['releaseControl/autoCohortRenewalControl'] = { stopped: false, enabled: true }; }, /PBR_BARRIER_STOP_NOT_ACTIVE/],
    ['cohorte abierta', d => { d['releaseControl/numericPilot_cohort_cohort-02'] = { enabled: true }; }, /PBR_BARRIER_COHORTS_NOT_CLOSED/],
    ['lock ocupado', d => { d['releaseControl/numericPilotGlobalLock'].status = 'REQUESTED'; }, /PBR_BARRIER_NUMERIC_LOCK_NOT_IDLE/],
    ['plan activo distinto', d => { d['clients/' + F.clientId].activePlanId = 'plan-other'; }, /CARRYOVER_ACTIVE_PLAN_CHANGED/],
    ['cliente ajeno', d => { d['clients/' + F.clientId].coachId = 'other'; }, /CARRYOVER_CLIENT_NOT_OWNED/],
    ['registro ajeno sin copia en el archivo', d => { delete d[ARCHIVE].entries.log_1_0_0_s1; }, /CARRYOVER_FOREIGN_RECORD_NOT_PRESERVED/],
    ['copia del archivo distinta', d => { d[ARCHIVE].entries = { ...d[ARCHIVE].entries, log_1_0_0_s0: { done: true, carga: '99', prescriptionExerciseId: 'pid-old' } }; }, /CARRYOVER_FOREIGN_RECORD_NOT_PRESERVED/],
    ['raíz y espejo divergentes', d => { d[MESO].entries = { ...d[MESO].entries, done_9_9: true }; }, /CARRYOVER_MIRROR_DIVERGED/],
    ['sin archivo', d => { delete d[ARCHIVE]; }, /CARRYOVER_ARCHIVE_INVALID/],
  ];
  for (const [label, mutate, re] of cases) {
    const d = F.docs(); mutate(d); const db = rawDb(d);
    const out = await run(db, F.request({ mode: 'commit', keysDigest: 'a'.repeat(64), expected: { rootUpdateTime: 'v', mesoUpdateTime: 'v' } }));
    assert.equal(out.status, 'BLOCKED', label); assert.match(out.blockers.join(','), re, label); assert.equal(db.commits.length, 0, label);
  }
});

test('bitácora cambiada tras la simulación, o lista de claves distinta => sin escrituras', async () => {
  const db = rawDb(F.docs()); const dry = await run(db, F.request());
  assert.deepEqual((await run(db, commitRequest(dry, { keysDigest: 'b'.repeat(64) }))).blockers, ['CARRYOVER_KEYS_CHANGED']);
  db.put(ROOT, structuredClone(db.store.get(ROOT).fields));
  assert.deepEqual((await run(db, commitRequest(dry))).blockers, ['CARRYOVER_LOGBOOK_CHANGED_SINCE_DRY_RUN']);
  assert.equal(db.commits.length, 0);
});

test('restaurar no pisa registros escritos después de la retirada', async () => {
  const db = rawDb(F.docs()); const dry = await run(db, F.request()); await run(db, commitRequest(dry));
  const f = structuredClone(db.store.get(ROOT).fields); f.entries.mapValue.fields.log_1_0_0_s0 = enc({ done: true });
  db.put(ROOT, f);
  assert.deepEqual((await run(db, F.request(), CR.ACTIONS.RESTORE)).blockers, ['CARRYOVER_RESTORE_CONFLICT']);
  assert.equal(db.commits.length, 1);
});

test('petición inválida y cableado protegido', () => {
  assert.throws(() => CR.parseRequest(F.request({ archivePlanId: F.planId }), CR.ACTIONS.REMOVE), /CARRYOVER_ARCHIVE_IS_ACTIVE_PLAN/);
  assert.throws(() => CR.parseRequest(F.request({ mode: 'commit' }), CR.ACTIONS.REMOVE), /CARRYOVER_KEYS_DIGEST_REQUIRED/);
  const fs = require('node:fs'), path = require('node:path'), read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  const wf = read('.github/workflows/vdsen-numeric-pilot.yml');
  for (const a of ['remove-plan-carryover', 'restore-plan-carryover']) assert.match(wf, new RegExp('\\n {10}- ' + a + '\\r?\\n'));
  assert.match(wf, /VDSEN_PLAN_CARRYOVER_REMOVE_APPROVAL: \$\{\{ vars\.VDSEN_PLAN_CARRYOVER_REMOVE_APPROVAL \}\}/);
  assert.match(read('scripts/pilot/numeric-cohort-ops.cjs'), /PBR\.resolveGovernance\(env, cmd, request\);/);
});
