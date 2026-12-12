'use strict';
// T894 línea A — shorten-cohort-window-operational (transacción real, Firestore en memoria, sin red).
// Fixture = estado marcado operationalSource, cohorte cerrada, STOP activo (mismo shape que el helper operational-writer).
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const { shortenClosedCohortWindowsTransaction } = require('../scripts/pilot/operational-source-migration.cjs');
const { computeServedCohortDigestV2 } = require('../api/_planActivationSync.js');
const { seed, runtime, coachId } = require('./helpers/operational-writer.cjs');
const { paths, uid, cohortId } = require('./helpers/operational-shadow.cjs');
const { createMemoryDb } = require('./helpers/memory-firestore.cjs');

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const STOP_PATH = paths.stop;

function closed(now, mutate, { historicRuntime = false } = {}) {
  const docs = seed(now);
  { // wide predecessor envelope like production (start in the past, expiry weeks ahead); every holder carries identical dates
    const a = iso(now - 5 * 86400000), b = iso(now + 25 * 86400000);
    const holders = [docs[paths.num], docs[paths.rel], docs[paths.coach].autoApplyCanary.cohorts[cohortId], ...Object.values(docs[paths.num].windows)];
    for (const h of holders) { h.startsAt = a; h.expiresAt = b; }
  }
  if (!historicRuntime) { // cohort-02 style: windows already carry the production runtime
    docs[paths.num].runtimeSha = runtime.sha;
    for (const w of Object.values(docs[paths.num].windows)) w.runtimeSha = runtime.sha;
    for (const k of Object.keys(docs)) if (k.includes('/operations/') && docs[k].runtimeSha) docs[k].runtimeSha = runtime.sha;
  }
  docs[STOP_PATH] = { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: 2 };
  docs[paths.global].enabled = false;
  docs[paths.coach].autoApplyCanary.enabled = false;
  if (mutate) mutate(docs);
  return docs;
}
function inputs(db, now, docs, extra = {}) {
  const num = docs[paths.num];
  return { db, coachId, cohortId, operationId: num.operationId, newOperationId: 'shorten-op-1', generation: num.fenceGeneration,
    stopEpoch: 2, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId,
    startsAt: iso(now + 600000), expiresAt: iso(now + 600000 + 7200000), windowKind: 'TEMPORARY',
    envelopeStartsAt: iso(now - 5 * 86400000), envelopeExpiresAt: iso(now + 25 * 86400000),
    inventoryDigest: num.windowInventory.digest, windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)),
    approvedBy: 'trusted-test-approver', clock: () => now, allowEmulator: true, ...extra };
}
const rig = (mutate, now = Date.now(), o) => { const docs = closed(now, mutate, o); const db = createMemoryDb(docs); return { now, docs, db, args: (x) => inputs(db, now, docs, x) }; };
const snap = db => db.dump();
async function rejectsClean(r, re, extra) {
  const before = snap(r.db), c = r.db.commits;
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args(extra)), re);
  assert.equal(r.db.commits, c, 'sin commits'); assert.equal(snap(r.db), before, 'sin escrituras');
}

test('reducción válida: estrecha fechas, conserva membresía/PID/hash/plan, nuevo op RESERVED sin autoridad de escritura', async () => {
  const r = rig(); const prev = structuredClone(r.docs[paths.num].windows[uid]);
  const out = await shortenClosedCohortWindowsTransaction(r.args());
  assert.equal(out.status, 'SHORTENED_CLOSED'); assert.equal(out.generation, r.docs['releaseControl/numericPilotGlobalLock'].version + 1);
  const num = r.db.raw(paths.num), w = num.windows[uid];
  assert.equal(num.enabled, false); assert.equal(num.startsAt, iso(r.now + 600000)); assert.equal(num.expiresAt, iso(r.now + 7800000));
  assert.deepEqual(Object.keys(num.windows), [uid]);
  for (const k of ['planId', 'planContentHash', 'pidsHash', 'pids', 'pidCount', 'planVersion']) assert.deepEqual(w[k], prev[k], k + ' conservado');
  assert.equal(w.enabled, false); assert.equal(w.operationId, 'shorten-op-1'); assert.equal(w.fenceGeneration, out.generation);
  assert.equal(num.operationalSource.schema, r.docs[paths.num].operationalSource.schema);
  const op = r.db.raw('releaseControl/numericPilot/operations/shorten-op-1');
  assert.equal(op.status, 'RESERVED'); assert.notEqual(op.renewalStatus, 'RENEWED_VERIFIED'); assert.equal(op.enabled, false);
  assert.equal(op.operationalWindowShortening.previousOperationId, r.docs[paths.num].operationId);
  // el op, grants y recibos previos no se mutan
  const prevOp = 'releaseControl/numericPilot/operations/' + r.docs[paths.num].operationId;
  assert.deepEqual(r.db.raw(prevOp), r.docs[prevOp]);
  // bitácoras, planes y clientes intactos
  for (const k of [paths.root, paths.meso, paths.plan, paths.client]) assert.deepEqual(r.db.raw(k), r.docs[k], 'sin escrituras en ' + k);
  assert.equal(r.db.raw(paths.rel).expiresAt, num.expiresAt);
  assert.equal(r.db.raw(paths.coach).autoApplyCanary.cohorts[cohortId].expiresAt, num.expiresAt);
  assert.equal(r.db.raw(paths.coach).autoApplyCanary.enabled, false);
});

test('reintento idempotente: segundo intento devuelve ALREADY_SHORTENED sin nuevas escrituras', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  const before = snap(r.db), c = r.db.commits;
  const again = await shortenClosedCohortWindowsTransaction(r.args());
  assert.equal(again.status, 'ALREADY_SHORTENED'); assert.equal(r.db.commits, c); assert.equal(snap(r.db), before);
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args({ expiresAt: iso(r.now + 600000 + 3600000) })), /SHORTEN_OPERATION_CONFLICT/);
});

const REJECT = [
  ['ampliación: expira después de la ventana vigente', null, { expiresAt: 'FAR' }, /SHORTEN_EXTENSION_FORBIDDEN|SHORTEN_IDENTITY_INVALID/],
  ['inicio anterior al de la ventana vigente', d => { const t = Date.now() - 1800000; for (const h of [d[paths.num], d[paths.rel], d[paths.coach].autoApplyCanary.cohorts[cohortId], ...Object.values(d[paths.num].windows)]) h.startsAt = iso(t); }, { startsAt: 'EARLY' }, /SHORTEN_EXTENSION_FORBIDDEN/],
  ['expiración en el pasado', null, { startsAt: 'PAST_S', expiresAt: 'PAST_E' }, /SHORTEN_EXPIRY_NOT_IN_FUTURE/],
  ['duración > 24 h', null, { expiresAt: 'LONG' }, /SHORTEN_IDENTITY_INVALID/],
  ['fecha con formato no canónico', null, { expiresAt: '2030-01-01T00:00:00.000Z' }, /SHORTEN_IDENTITY_INVALID/],
  ['digest de inventario incompatible', null, { inventoryDigest: 'f'.repeat(64) }, /SHORTEN_STATE_DIGEST_MISMATCH|SHORTEN_INVENTORY_INVALID/],
  ['digest de ventanas incompatible', null, { windowsDigest: 'e'.repeat(64) }, /SHORTEN_STATE_DIGEST_MISMATCH/],
  ['generación obsoleta', null, { generation: 'STALE' }, /SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED/],
  ['stopEpoch distinto', null, { stopEpoch: 3 }, /SHORTEN_STOP_EPOCH_MISMATCH/],
  ['runtime erróneo', null, { runtimeSha: 'a'.repeat(40) }, /SHORTEN_RUNTIME_MISMATCH/],
  ['deployment erróneo', null, { deploymentId: 'dpl_Wrong1' }, /SHORTEN_RUNTIME_MISMATCH/],
  ['STOP inactivo', d => { d[STOP_PATH] = { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: true, stopped: false, stopEpoch: 2 }; }, {}, /SHORTEN_STOP_NOT_ACTIVE/],
  ['Numeric Apply global activo', d => { d[paths.global].enabled = true; }, {}, /SHORTEN_FLEET_NOT_CLOSED/],
  ['lock ocupado', d => { d['releaseControl/numericPilotGlobalLock'].status = 'BUSY'; d['releaseControl/numericPilotGlobalLock'].activeOperationId = 'x'; }, {}, /SHORTEN_FLEET_NOT_CLOSED/],
  ['cola pendiente', d => { d['releaseControl/numericPilotGlobalLock'].pendingQueue = [{ operationId: 'q' }]; }, {}, /SHORTEN_FLEET_NOT_CLOSED/],
  ['cohorte sin marca operationalSource', d => { delete d[paths.num].operationalSource; }, {}, /SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED/],
  ['fence de la cohorte abierto', d => { d[paths.num].enabled = true; }, {}, /SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED/],
  ['canary del coach abierto', d => { d[paths.coach].autoApplyCanary.enabled = true; }, {}, /SHORTEN_ANOTHER_COHORT_OPEN/],
  ['alteración de membresía (miembro extra en la release)', d => { d[paths.rel].clientIds = [uid, 'intruder-uid-0000']; }, {}, /SHORTEN_INVENTORY_INVALID|SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED/],
  ['alteración de PID en la ventana', d => { d[paths.num].windows[uid].pids = [...d[paths.num].windows[uid].pids, 'foreign-pid']; }, {}, /SHORTEN_WINDOW_INVALID|SHORTEN_PLAN_CHANGED/],
  ['plan activo cambiado', d => { d[paths.client].activePlanId = 'other-plan'; }, {}, /SHORTEN_PLAN_CHANGED/],
  ['contenido del plan cambiado', d => { d[paths.plan].days[0].exercises[0].sets[0].repsTarget = 99; }, {}, /SHORTEN_PLAN_CHANGED/],
];
for (const [name, mutate, extra, re] of REJECT) {
  test('rechazo sin escrituras: ' + name, async () => {
    const r = rig(mutate); const e = { ...extra };
    const w = r.docs[paths.num].windows[uid];
    if (e.expiresAt === 'FAR') e.expiresAt = iso(Date.parse(w.expiresAt) + 3600000);
    if (e.expiresAt === 'LONG') e.expiresAt = iso(Date.parse(e.startsAt || iso(r.now + 600000)) + 25 * 3600000);
    if (e.startsAt === 'EARLY') { e.startsAt = iso(Date.now() - 5400000); e.expiresAt = iso(Date.now() + 1800000); e.envelopeStartsAt = w.startsAt; }
    if (e.startsAt === 'PAST_S') { e.startsAt = iso(r.now - 7200000); e.expiresAt = iso(r.now - 3600000); }
    if (e.generation === 'STALE') e.generation = r.docs[paths.num].fenceGeneration - 1;
    await rejectsClean(r, re, e);
  });
}

test('fallo parcial: si el commit falla no queda ninguna escritura (atomicidad)', async () => {
  const r = rig(); const before = snap(r.db);
  r.db.beforeCommit = () => { throw new Error('boom-commit'); };
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args()), /boom-commit/);
  assert.equal(snap(r.db), before); assert.equal(r.db.commits, 0);
});

test('plan cambia concurrentemente durante la transacción: reintento detecta el cambio y rechaza sin escrituras', async () => {
  const r = rig(); const before = snap(r.db); let fired = false;
  r.db.beforeCommit = () => { if (!fired) { fired = true; const pp = 'plans/' + r.docs[paths.client].activePlanId, d = r.db.raw(pp); d.days[0].exercises[0].sets[0].repsTarget = 77; r.db.put(pp, d); } };
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args()), /SHORTEN_PLAN_CHANGED/);
  assert.equal(r.db.committedPaths.some(p => p.startsWith('releaseControl/')), false, 'ninguna escritura de control');
  assert.notEqual(snap(r.db), before); // solo el plan tocado por el actor concurrente
});

test('operación concurrente (otro actor sube la versión del lock): reintento rechaza o reevalúa sobre estado vigente', async () => {
  const r = rig(); let fired = false;
  r.db.beforeCommit = () => { if (!fired) { fired = true; const lp = 'releaseControl/numericPilotGlobalLock', d = r.db.raw(lp); r.db.put(lp, { ...d, status: 'BUSY', activeOperationId: 'racer' }); } };
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args()), /SHORTEN_FLEET_NOT_CLOSED/);
  assert.equal(r.db.raw('releaseControl/numericPilot/operations/shorten-op-1'), null);
});

test('aprobación reutilizada con otra operación: el recibo ya consumido se rechaza', async () => {
  const r = rig(); const ctx = { authorizationNonce: 'n1', nonce: 'n1' };
  // sin contexto de gobernanza real en emulador: se verifica que newOperationId no puede repetirse con otras fechas
  await shortenClosedCohortWindowsTransaction(r.args());
  await assert.rejects(shortenClosedCohortWindowsTransaction(r.args({ startsAt: iso(r.now + 900000) })), /SHORTEN_OPERATION_CONFLICT/);
});

test('cohorte con runtime histórico en sus ventanas (estilo cohort-01) NO se reduce: requiere realineación previa', async () => {
  const r = rig(null, Date.now(), { historicRuntime: true });
  await rejectsClean(r, /SHORTEN_WINDOW_IDENTITY_INVALID/);
});

// ── ventanas sucesivas dentro del envelope original ─────────────────────────────────────────────────────────────────────
function chain(r, op, newOp, startMs, durMs, extra = {}) {
  const num = r.db.raw(paths.num);
  return { ...inputs(r.db, r.now, { [paths.num]: num }, {}), operationId: op, newOperationId: newOp, generation: num.fenceGeneration,
    inventoryDigest: num.windowInventory.digest, windowsDigest: computeServedCohortDigestV2(Object.values(num.windows)),
    startsAt: iso(r.now + startMs), expiresAt: iso(r.now + startMs + durMs), ...extra };
}
test('ventana sucesiva: tras una ventana (cerrada) se puede fijar otra dentro del envelope original; el envelope se conserva', async () => {
  const r = rig(); const env = { startsAt: r.docs[paths.num].startsAt, expiresAt: r.docs[paths.num].expiresAt };
  const o1 = await shortenClosedCohortWindowsTransaction(r.args());
  const o2 = await shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', 86400000, 7200000));
  assert.equal(o2.status, 'SHORTENED_CLOSED'); assert.equal(o2.generation, o1.generation + 1);
  const op2 = r.db.raw('releaseControl/numericPilot/operations/shorten-op-2');
  assert.deepEqual(op2.operationalWindowShortening.envelope, env);
  assert.equal(op2.operationalWindowShortening.previousOperationId, 'shorten-op-1');
  assert.notEqual(op2.renewalStatus, 'RENEWED_VERIFIED');
  // la ventana 1 y su ledger quedan intactos (historia), ventana 2 no la reutiliza
  assert.equal(r.db.raw('releaseControl/numericPilot/operations/shorten-op-1').operationalWindowShortening.previousOperationId, r.docs[paths.num].operationId);
  assert.equal(r.db.raw(paths.num).operationId, 'shorten-op-2'); assert.equal(r.db.raw(paths.num).windows[uid].operationId, 'shorten-op-2');
});
test('ventana sucesiva: fuera del envelope original se rechaza sin escrituras', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  const before = snap(r.db);
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', 26 * 86400000, 7200000)), /SHORTEN_EXTENSION_FORBIDDEN/);
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', -6 * 86400000, 7200000)), /SHORTEN_EXTENSION_FORBIDDEN|SHORTEN_EXPIRY_NOT_IN_FUTURE/);
  assert.equal(snap(r.db), before);
});
test('ventana sucesiva: misma ventana (sin cambio) y operationId reutilizado se rechazan', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args()); const before = snap(r.db);
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', 600000, 7200000)), /SHORTEN_NOT_REDUCING/);
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-1', 86400000, 7200000)), /SHORTEN_IDENTITY_INVALID/);
  assert.equal(snap(r.db), before);
});
test('ventana sucesiva con generación obsoleta (la de antes de la ventana 1) se rechaza', async () => {
  const r = rig(); const g0 = r.docs[paths.num].fenceGeneration; await shortenClosedCohortWindowsTransaction(r.args());
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', 86400000, 7200000, { generation: g0 })), /SHORTEN_COHORT_NOT_CLOSED_OR_UNMARKED/);
});
test('envelope vencido: la cohorte no admite nuevas ventanas (hace falta nueva autorización de migración)', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  const later = r.now + 40 * 86400000;
  await assert.rejects(shortenClosedCohortWindowsTransaction({ ...chain(r, 'shorten-op-1', 'shorten-op-2', 3600000, 7200000), clock: () => later, startsAt: iso(later + 3600000), expiresAt: iso(later + 10800000) }), /SHORTEN_ENVELOPE_EXPIRED/);
});

// ── secuencia: ventana reducida → STOP no se libera antes del inicio → ruta de activación no amplía → expiración exacta ──
const { executeProtectedOperationalStopRelease, engageOperationalStop } = require('../scripts/pilot/operational-source-migration.cjs');
const { createV2Request } = require('../scripts/pilot/renewal-fence-v2.cjs');
function closeSiblingCohorts(db) { // production keeps cohort-01..03 closed; the release gate requires them to exist and be closed
  const coach = db.raw(paths.coach);
  for (const id of ['cohort-01', 'cohort-02', 'cohort-03']) {
    for (const base of ['numericPilot_cohort_', 'autonomousProgression_cohort_']) if (!db.raw('releaseControl/' + base + id)) db.put('releaseControl/' + base + id, { enabled: false });
    coach.autoApplyCanary.cohorts[id] = coach.autoApplyCanary.cohorts[id] || { enabled: false };
  }
  db.put(paths.coach, coach);
}
const C = require('../api/_numericPilotContract.js');

test('secuencia: STOP no se libera antes del inicio autorizado; sí a partir de él; la liberación solo escribe el control STOP', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args()); closeSiblingCohorts(r.db);
  const rel = (now) => ({ db: r.db, coachId, runtimeSha: runtime.sha, deploymentId: runtime.deploymentId, approvedBy: 'trusted-test-approver',
    releaseReason: 'W3_ACCEPTANCE_WINDOW', expectedStopEpoch: 2, windowOperationId: 'shorten-op-1', clock: () => now, allowEmulator: true });
  const before = snap(r.db);
  await assert.rejects(executeProtectedOperationalStopRelease(rel(r.now + 60000)), /STOP_RELEASE_BEFORE_AUTHORIZED_START/);
  assert.equal(snap(r.db), before, 'sin escrituras al rechazar');
  const c0 = r.db.committedPaths.length;
  await executeProtectedOperationalStopRelease(rel(r.now + 600000));
  assert.deepEqual(r.db.committedPaths.slice(c0), [STOP_PATH], 'solo el documento STOP');
  assert.equal(r.db.raw(STOP_PATH).stopped, false);
  assert.equal(r.db.raw(paths.num).enabled, false, 'el fence de la cohorte sigue cerrado: liberar STOP no abre ninguna cohorte');
  const w = r.db.raw(paths.num);
  assert.deepEqual(r.db.raw(STOP_PATH).releaseScope, { cohortId, windowOperationId: 'shorten-op-1', startsAt: w.startsAt, expiresAt: w.expiresAt });
});

// ── la liberación queda ligada a la ventana autorizada ────────────────────────────────────────────────────────────────
const WINDOW_PATH = 'releaseControl/numericPilot/cohortWindows/';
async function pendingRelease() {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args()); closeSiblingCohorts(r.db);
  const { startsAt, expiresAt } = r.db.raw(paths.num), start = Date.parse(startsAt), end = Date.parse(expiresAt); // ISO al segundo
  const release = (now, extra = {}) => executeProtectedOperationalStopRelease({ db: r.db, coachId, runtimeSha: runtime.sha,
    deploymentId: runtime.deploymentId, approvedBy: 'trusted-test-approver', releaseReason: 'W3_ACCEPTANCE_WINDOW', expectedStopEpoch: 2,
    windowOperationId: 'shorten-op-1', clock: () => now, allowEmulator: true, ...extra });
  const refuses = async (now, re, extra) => { const before = snap(r.db); await assert.rejects(release(now, extra), re); assert.equal(snap(r.db), before, 'sin escrituras'); };
  return { r, start, end, release, refuses };
}
const otherWindow = (r, extra) => ({ ...r.db.raw(WINDOW_PATH + cohortId), cohortId: 'cohort-02', windowOperationId: 'shorten-op-other', ...extra });

test('release: vencida, exactamente al expirar o sin nombrar la ventana => rechazo; dentro de la ventana => permitido', async () => {
  const x = await pendingRelease();
  await x.refuses(x.start - 1, /STOP_RELEASE_BEFORE_AUTHORIZED_START/);
  await x.refuses(x.end, /STOP_RELEASE_AUTHORIZED_WINDOW_EXPIRED/);
  await x.refuses(x.end + 3600000, /STOP_RELEASE_AUTHORIZED_WINDOW_EXPIRED/);
  await x.refuses(x.start, /STOP_RELEASE_WINDOW_BINDING_REQUIRED/, { windowOperationId: undefined });
  await x.refuses(x.start, /STOP_RELEASE_WINDOW_UNKNOWN/, { windowOperationId: 'shorten-op-9' });
  assert.equal((await x.release(x.end - 1)).status, 'STOP_RELEASED_FLEET_CLOSED');
  await assert.rejects(x.release(x.end - 1), /STOP_RELEASE_NOT_STOPPED/, 'no se repite');
});

test('release: una ventana vencida de otra cohorte no impide una autorización nueva y propia', async () => {
  const x = await pendingRelease();
  x.r.db.put(WINDOW_PATH + 'cohort-02', otherWindow(x.r, { startsAt: iso(x.r.now - 7200000), expiresAt: iso(x.r.now - 3600000) }));
  await x.refuses(x.start, /STOP_RELEASE_AUTHORIZED_WINDOW_EXPIRED/, { windowOperationId: 'shorten-op-other' });
  assert.equal((await x.release(x.start)).status, 'STOP_RELEASED_FLEET_CLOSED');
});

test('release: ventanas de un STOP anterior son historia y no exigen ni bloquean nada', async () => {
  const x = await pendingRelease();
  assert.equal((await engageOperationalStop({ db: x.r.db, reason: 'FLEET_STOP_NEW_EPOCH', allowEmulator: true })).stopEpoch, 3);
  await x.refuses(x.start, /STOP_RELEASE_WINDOW_UNKNOWN/, { expectedStopEpoch: 3 });
  await x.release(x.end + 1000, { expectedStopEpoch: 3, windowOperationId: undefined });
  assert.equal(x.r.db.raw(STOP_PATH).releaseScope, undefined);
});

test('alcance del release: solo su cohorte y solo dentro de su ventana; re-enganchar STOP lo borra', async () => {
  const x = await pendingRelease(); await x.release(x.start);
  const num = x.r.db.raw(paths.num);
  const attempt = (cohort, now) => createV2Request(x.r.db, { operationId: 'v2-activation-z', coachId, cohortId: cohort, startsAt: num.startsAt,
    expiresAt: num.expiresAt, runtimeSha: runtime.sha, acquireLock: true, operationalRenewal: true, previousFenceGeneration: num.fenceGeneration,
    members: [{ uid }], clock: () => now });
  const before = snap(x.r.db);
  await assert.rejects(attempt('cohort-02', x.start), /V2_STOP_RELEASE_SCOPE_VIOLATION/, 'otra cohorte');
  await assert.rejects(attempt(cohortId, x.end), /V2_STOP_RELEASE_SCOPE_VIOLATION/, 'exactamente al expirar');
  await assert.rejects(attempt(cohortId, x.end + 60000), /V2_STOP_RELEASE_SCOPE_VIOLATION/, 'después');
  assert.equal(snap(x.r.db), before, 'sin escrituras');
  await engageOperationalStop({ db: x.r.db, reason: 'FLEET_STOP_AFTER_WINDOW', allowEmulator: true });
  assert.equal(x.r.db.raw(STOP_PATH).releaseScope, undefined);
  await assert.rejects(attempt(cohortId, x.start), /V2_STOP_ACTIVE/);
});

test('ninguna ruta de activación puede ampliar la ventana reducida (createV2Request)', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  const num = r.db.raw(paths.num);
  const attempt0 = () => createV2Request(r.db, { operationId: 'v2-activation-y', coachId, cohortId, startsAt: num.startsAt, expiresAt: num.expiresAt, runtimeSha: runtime.sha,
    acquireLock: true, operationalRenewal: true, previousFenceGeneration: num.fenceGeneration, members: [{ uid }], clock: () => r.now + 700000 });
  await assert.rejects(attempt0(), /V2_STOP_ACTIVE/, 'con STOP activo ninguna activación avanza');
  r.db.put(STOP_PATH, { ...r.db.raw(STOP_PATH), stopped: false, enabled: true }); // STOP liberado (tras el inicio autorizado)
  const attempt = (startsAt, expiresAt) => createV2Request(r.db, { operationId: 'v2-activation-x', coachId, cohortId, startsAt, expiresAt, runtimeSha: runtime.sha,
    acquireLock: true, operationalRenewal: true, previousFenceGeneration: num.fenceGeneration, members: [{ uid }], clock: () => r.now + 700000 });
  const before = snap(r.db);
  await assert.rejects(attempt(num.startsAt, iso(Date.parse(num.expiresAt) + 1000)), /V2_OPERATIONAL_WINDOW_EXTENSION_FORBIDDEN/);
  await assert.rejects(attempt(iso(Date.parse(num.startsAt) - 1000), num.expiresAt), /V2_OPERATIONAL_WINDOW_EXTENSION_FORBIDDEN/);
  assert.equal(snap(r.db), before, 'sin escrituras');
});

test('límite exacto: la ventana es válida hasta expiresAt (excluido) y deja de serlo en expiresAt; nada se renueva solo', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  const w = r.db.raw(paths.num).windows[uid], s = Date.parse(w.startsAt), e = Date.parse(w.expiresAt);
  assert.equal(C.windowValid(w, s - 1), false, 'antes del inicio');
  assert.equal(C.windowValid(w, s), true, 'en el inicio');
  assert.equal(C.windowValid(w, e - 1), true, 'un ms antes de expirar');
  assert.equal(C.windowValid(w, e), false, 'exactamente en expiresAt');
  assert.equal(C.windowValid(w, e + 3600000), false, 'después');
  assert.equal(e - s, 7200000, 'W3: 120 min');
});

// ── resolución estructural de ALREADY_EXISTS y envelope inmutable ──────────────────────────────────────────────────────
const { operationForActivation, operationalActivationIdentity } = require('../scripts/pilot/renewal-fence-v2.cjs');
const nodeCrypto = require('node:crypto');
const { proposeInventory } = require('../scripts/pilot/window-inventory-proposal.cjs');
const ACT = { clientId: uid, planId: 'plan-1', planRevision: '1800000001:000000000', planContentHash: 'a'.repeat(64), pidsHash: 'b'.repeat(64) };

test('identidad de activación: histórica intacta; mismo plan+misma ventana = mismo op; mismo plan+ventana nueva = op nuevo', () => {
  const legacy = 'v2-activation-' + nodeCrypto.createHash('sha256').update(JSON.stringify(['FIRESTORE_OPERATIONAL_V1', coachId, cohortId, ACT])).digest('hex');
  const idOf = a => operationForActivation(coachId, cohortId, operationalActivationIdentity(a));
  assert.equal(idOf(ACT), legacy, 'sin windowOperationId el id es byte-idéntico al histórico');
  const w1 = idOf({ ...ACT, windowOperationId: 'shorten-op-1' }), w1b = idOf({ ...ACT, windowOperationId: 'shorten-op-1' }), w2 = idOf({ ...ACT, windowOperationId: 'shorten-op-2' });
  assert.equal(w1, w1b, 'reintento idempotente'); assert.notEqual(w1, w2, 'ventana nueva autorizada => operación nueva'); assert.notEqual(w1, legacy);
  assert.throws(() => operationalActivationIdentity({ ...ACT, windowOperationId: 'bad id!' }), /V2_OPERATIONAL_ACTIVATION_IDENTITY_INVALID/);
});

const STATE = 'releaseControl/numericPilot/cohortWindows/' + cohortId;
const envelopePath = id => 'releaseControl/numericPilot/windowEnvelopes/' + id;

test('envelope: se crea una sola vez, nunca cambia, y sobrevive a una reescritura de fences por activación', async () => {
  const r = rig(); const source = r.docs[paths.num].operationId; const env0 = { startsAt: r.docs[paths.num].startsAt, expiresAt: r.docs[paths.num].expiresAt };
  await shortenClosedCohortWindowsTransaction(r.args());
  const e = r.db.raw(envelopePath(source));
  assert.equal(e.schema, 'vdsen-window-envelope-v1'); assert.equal(e.startsAt, env0.startsAt); assert.equal(e.expiresAt, env0.expiresAt);
  const st = r.db.raw(STATE); assert.equal(st.mode, 'TEMPORARY'); assert.equal(st.envelopeId, source); assert.equal(st.windowOperationId, 'shorten-op-1');
  // activación simulada: num/rel/coach/ventanas pasan a un op 'v2-activation-*' SIN procedencia de reducción
  const act = 'v2-activation-' + 'c'.repeat(64), num = r.db.raw(paths.num), lockP = 'releaseControl/numericPilotGlobalLock', lock = r.db.raw(lockP);
  const g = lock.version + 1;
  const op1 = r.db.raw('releaseControl/numericPilot/operations/shorten-op-1'); delete op1.operationalWindowShortening;
  const patch = o => ({ ...o, operationId: act, fenceGeneration: g });
  r.db.put('releaseControl/numericPilot/operations/' + act, patch(op1));
  r.db.put(paths.num, { ...patch(num), windows: Object.fromEntries(Object.entries(num.windows).map(([k, w]) => [k, patch(w)])), windowInventory: { ...proposeInventory({ bindingVersion: 2, coachId, cohortId, operationId: act, fenceGeneration: g }, Object.keys(num.windows)), schema: 'vdsen-window-inventory-v1' } });
  r.db.put(paths.rel, patch(r.db.raw(paths.rel)));
  const coachDoc = r.db.raw(paths.coach); coachDoc.autoApplyCanary.cohorts[cohortId] = patch(coachDoc.autoApplyCanary.cohorts[cohortId]); r.db.put(paths.coach, coachDoc);
  r.db.put(lockP, { ...lock, version: g });
  const o = await shortenClosedCohortWindowsTransaction(chain(r, act, 'shorten-op-3', 86400000, 7200000));
  assert.equal(o.status, 'SHORTENED_CLOSED'); assert.deepEqual(r.db.raw(envelopePath(source)), e, 'el envelope no se reescribe');
  assert.equal(r.db.raw(STATE).envelopeId, source);
  assert.deepEqual(r.db.raw('releaseControl/numericPilot/operations/shorten-op-3').operationalWindowShortening.envelope, env0);
});

test('envelope: una ventana ya reducida nunca se toma como original (estado perdido => rechazo)', async () => {
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  r.db.remove(STATE);
  const num = r.db.raw(paths.num), before = snap(r.db);
  await assert.rejects(shortenClosedCohortWindowsTransaction(chain(r, 'shorten-op-1', 'shorten-op-2', 86400000, 7200000,
    { envelopeStartsAt: num.startsAt, envelopeExpiresAt: num.expiresAt })), /SHORTEN_ENVELOPE_SOURCE_UNVERIFIED/);
  assert.equal(snap(r.db), before);
});

test('envelope declarado en la aprobación distinto del real => rechazo sin escrituras', async () => {
  const r = rig(); await rejectsClean(r, /SHORTEN_ENVELOPE_MISMATCH/, { envelopeExpiresAt: iso(r.now + 60 * 86400000) });
});

test('RESTORE devuelve la cohorte a la autoridad original restante y solo hasta el fin del envelope', async () => {
  const r = rig(); const env = { startsAt: r.docs[paths.num].startsAt, expiresAt: r.docs[paths.num].expiresAt };
  await shortenClosedCohortWindowsTransaction(r.args());
  const restore = (extra) => chain(r, 'shorten-op-1', 'restore-op-2', 86400000, 7200000, { windowKind: 'RESTORE', expiresAt: env.expiresAt, ...extra });
  const before = snap(r.db);
  await assert.rejects(shortenClosedCohortWindowsTransaction(restore({ expiresAt: iso(r.now + 10 * 86400000) })), /SHORTEN_RESTORE_INVALID/);
  await assert.rejects(shortenClosedCohortWindowsTransaction(restore({ expiresAt: iso(Date.parse(env.expiresAt) + 1000) })), /SHORTEN_EXTENSION_FORBIDDEN/);
  assert.equal(snap(r.db), before);
  const o = await shortenClosedCohortWindowsTransaction(restore());
  assert.equal(o.status, 'SHORTENED_CLOSED'); assert.equal(r.db.raw(STATE).mode, 'RESTORED'); assert.equal(r.db.raw(paths.num).expiresAt, env.expiresAt);
  assert.equal(r.db.raw(paths.num).enabled, false, 'restaurar no abre nada');
});

test('activación sobre ventana reducida: la petición avanza hasta la política (no usa el id histórico); la creación completa del op ligado requiere la política estándar (cubierta por t894-temporary-window-emulator)', async () => {
  const { requestOperationalActivation } = require('../scripts/pilot/renewal-fence-v2.cjs');
  const r = rig(); await shortenClosedCohortWindowsTransaction(r.args());
  r.db.put(STOP_PATH, { ...r.db.raw(STOP_PATH), stopped: false, enabled: true });
  const client = r.db.raw(paths.client), planPath = 'plans/' + client.activePlanId;
  const snap = await r.db.runTransaction(tx => tx.get(r.db.doc(planPath)), { readOnly: true });
  const plan = snap.data(), w = r.db.raw(paths.num).windows[uid], num = r.db.raw(paths.num);
  const rev = `${snap.updateTime.seconds}:${String(snap.updateTime.nanoseconds).padStart(9, '0')}`;
  const activation = { clientId: uid, planId: client.activePlanId, planRevision: rev, planContentHash: w.planContentHash, pidsHash: w.pidsHash };
  const input = { coachId, cohortId, activation, members: [{ uid }], previousFenceGeneration: num.fenceGeneration, startsAt: num.startsAt, expiresAt: num.expiresAt,
    runtimeSha: runtime.sha, runtimeDeploymentId: runtime.deploymentId, clock: () => r.now + 700000 };
  let id = null;
  try { id = (await requestOperationalActivation(r.db, input)).operationId; } catch (e) { id = 'ERR:' + e.message; }
  const bound = operationForActivation(coachId, cohortId, operationalActivationIdentity({ ...activation, windowOperationId: 'shorten-op-1' }));
  const legacy = operationForActivation(coachId, cohortId, operationalActivationIdentity(activation));
  assert.ok(id === bound || /POLICY|AUTHORIZATION|STANDING/.test(id), 'id ligado a la ventana (o rechazo de política posterior a la derivación): ' + id);
  assert.notEqual(id, legacy);
});
