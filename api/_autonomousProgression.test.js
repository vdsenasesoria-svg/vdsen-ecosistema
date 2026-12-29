'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const executor = require('./_autonomousProgression');
const trigger = require('./autonomous-progression-trigger');

function fakeDb(seed, directGet) {
  const docs = new Map(Object.entries(seed || {}));
  const snapshot = path => ({ exists: docs.has(path), data: () => structuredClone(docs.get(path)) });
  const ref = path => ({ path, collection: name => ref(path + '/' + name), doc: id => ref(path + '/' + id),
    get: async () => directGet ? directGet(path) : snapshot(path),
    orderBy: () => ({ limit: () => ({ path, query: true }) }),
  });
  const tx = { get: async r => r.query ? { docs: [...docs.keys()].filter(p => p.startsWith(r.path + '/'))
    .map(p => ({ id: p.split('/').pop(), ...snapshot(p) })) } : snapshot(r.path),
    set: (r, value) => docs.set(r.path, Object.assign({}, docs.get(r.path) || {}, structuredClone(value))),
    update: (r, value) => docs.set(r.path, Object.assign({}, docs.get(r.path), structuredClone(value))) };
  return { docs, collection: name => ref(name), runTransaction: async fn => fn(tx) };
}
// The release fence expires relative to the EXECUTOR clock, so a fixture that is run with an injected clock must derive expiresAt from that same clock (the real clock
// is the default). A fixed-January clock against a real-time expiry is >31 days ahead and the fence correctly stays closed.
function seed(nowIso) {
  const base = nowIso ? Date.parse(nowIso) : Date.now();
  const pid = 'pid-1', planId = 'plan-1', uid = 'athlete-1';
  const logs = {};
  [[1, 0], [1, 2]].forEach(([w, d]) => [0, 1, 2].forEach(s => { logs['log_' + w + '_' + d + '_0_s' + s] = { done: true, carga: '100', reps: '10', unit: 'KG', rir: 2, rir_real: 3, prescriptionExerciseId: pid, ts: 1 + s }; }));
  logs.progrec_1_2 = { calculatedAt: '2026-01-02T00:00:00.000Z', recommendations: [{ prescriptionExerciseId: pid, exerciseId: 'ex-1', exerciseName: 'Press', action: 'increase_reps', newReps: 11 }] };
  return { uid, planId, docs: {
    ['clients/' + uid]: { activePlanId: planId, coachId: 'coach-1' },
    'releaseControl/autonomousProgression': { schema: 'vdsen-autonomous-release-v1', enabled: true, expiresAt: new Date(base + 36e5).toISOString(), clientIds: [uid] },
    'coaches/coach-1': { autoApplyCanary: { enabled: true, clientIds: [uid], prescriptionExerciseIds: [] } },
    ['plans/' + planId]: { clientId: uid, weeks: 3, updatedAt: '2026-01-01T00:00:00.000Z', days: [0, 2].map(dayIndex => ({ dayIndex, exercises: [{ prescriptionExerciseId: pid, exerciseId: 'ex-1', exerciseName: 'Press', sets: [0, 1, 2].map(setIndex => ({ setIndex, repsTarget: 10, rirTarget: 2, restSeconds: 90 })) }] })) },
    ['logs/' + uid]: { planId, entries: logs, updatedAt: 2 },
    ['logs/' + uid + '/mesos/' + planId]: { planId, entries: logs, updatedAt: 2 }
  }};
}
test('T570-R trusted executor is disarmed by default and does not read or write', async () => {
  const s = seed(), db = fakeDb(s.docs), before = structuredClone([...db.docs]);
  const out = await executor.processProgression({ db, clientId: s.uid, planId: s.planId });
  assert.deepEqual(out, { status: 'DISARMED', writes: 0 });
  assert.deepEqual([...db.docs], before);
});
test('T570-R materializes only from server-re-read athlete evidence and rejects a foreign plan assertion', async () => {
  const CLOCK = '2026-01-03T00:00:00.000Z', s = seed(CLOCK), db = fakeDb(s.docs);
  const wrong = await executor.processProgression({ db, clientId: s.uid, planId: 'other', enabled: true });
  assert.equal(wrong.status, 'PLAN_MISMATCH');
  const out = await executor.processProgression({ db, clientId: s.uid, planId: s.planId, enabled: true, clock: () => CLOCK });
  assert.equal(out.status, 'MATERIALIZED');
  const meso = db.docs.get('logs/' + s.uid + '/mesos/' + s.planId);
  assert.equal(Object.keys(meso.progressionApplications).length, 1);
  assert.equal(Object.values(meso.progressionApplications)[0].sraTrace.mutation, 'NONE', 'SRA is persisted as read-only trace only');
  assert.deepEqual(meso.entries, s.docs['logs/' + s.uid + '/mesos/' + s.planId].entries, 'executor never rewrites execution evidence');
  assert.equal(db.docs.get('plans/' + s.planId).updatedAt, '2026-01-01T00:00:00.000Z', 'executor never edits plan');
});
test('T570-R trigger authenticates the athlete token and never accepts body client identity', async () => {
  const s = seed(), db = fakeDb(s.docs), calls = [];
  const handler = trigger.makeHandler({ db, enabled: false, verifyIdToken: async token => { calls.push(token); return { uid: s.uid }; } });
  const response = { statusCode: 0, body: null, status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; return this; } };
  await handler({ method: 'POST', headers: { authorization: 'Bearer verified-token' }, body: { planId: s.planId, clientId: 'other' } }, response);
  assert.equal(response.statusCode, 202); assert.equal(response.body.status, 'DISARMED'); assert.deepEqual(calls, ['verified-token']);
});
test('T570-R cron GET on the single function requires CRON_SECRET and is disarmed by default', async () => {
  const handler = trigger.makeHandler({ db: fakeDb({}), enabled: false, cronSecret: 's3cret', verifyIdToken: async () => { throw new Error('unused'); } });
  const res = () => ({ statusCode: 0, body: null, status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; return this; } });
  let r = res(); await handler({ method: 'GET', headers: {} }, r); assert.equal(r.statusCode, 401);
  r = res(); await handler({ method: 'GET', headers: { authorization: 'Bearer wrong!' } }, r); assert.equal(r.statusCode, 401);
  r = res(); await handler({ method: 'GET', headers: { authorization: 'Bearer s3cret' } }, r); assert.equal(r.statusCode, 202);
});
test('T570-R no canary document => OUT_OF_CANARY and zero writes (fake db)', async () => {
  const s = seed(); delete s.docs['coaches/coach-1']; const db = fakeDb(s.docs), before = structuredClone([...db.docs]);
  const out = await executor.processProgression({ db, clientId: s.uid, planId: s.planId, enabled: true, numericApplyEnabled: true });
  assert.equal(out.status, 'OUT_OF_CANARY'); assert.deepEqual([...db.docs], before);
});

test('T571 no release allowlist document => OUT_OF_ALLOWLIST and zero writes even with an open Coach canary (fake db)', async () => {
  const s = seed(); delete s.docs['releaseControl/autonomousProgression']; const db = fakeDb(s.docs), before = structuredClone([...db.docs]);
  const out = await executor.processProgression({ db, clientId: s.uid, planId: s.planId, enabled: true, numericApplyEnabled: true });
  assert.equal(out.status, 'OUT_OF_ALLOWLIST'); assert.deepEqual([...db.docs], before);
});
test('T571 default handler without Firebase Admin configuration fails closed with 503 (no function crash)', async () => {
  const saved = ['FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY'].map(k => [k, process.env[k]]);
  saved.forEach(([k]) => delete process.env[k]);
  try {
    const res = { statusCode: 0, body: null, status(n) { this.statusCode = n; return this; }, json(v) { this.body = v; return this; } };
    await trigger({ method: 'GET', headers: {} }, res);
    assert.deepEqual([res.statusCode, res.body], [503, { error: 'RUNTIME_NOT_CONFIGURED' }]);
  } finally { saved.forEach(([k, v]) => { if (v !== undefined) process.env[k] = v; }); }
});


for (const [stage, state, code, category] of [
  ['APPLICATION', 'PENDING', 7, 'PERMISSION_DENIED'],
  ['CONSUMPTION', 'APPLIED', 14, 'UNAVAILABLE'],
]) {
  test('T570-R trigger reports synthetic ' + stage + ' read failure through the evidence collector', async t => {
    const now = '2026-01-03T00:00:00.000Z';
    const s = seed(now), logPath = 'logs/' + s.uid, mesoPath = logPath + '/mesos/' + s.planId;
    delete s.docs[logPath].entries.progrec_1_2;
    s.docs[mesoPath].progressionApplications = { example: { planId: s.planId, state } };
    s.docs[logPath + '/starts/' + s.planId + '_1_0_0'] = {
      planId: s.planId, week: 1, dayIndex: 0, exerciseIndex: 0, setKey: 'log_1_0_0_s0', at: '2026-01-02T08:00:00Z',
    };
    if (stage === 'APPLICATION') {
      // Exercise the real application pre-read without configuring a runtime window.
      t.mock.method(require('./_numericPilotContract'), 'runtimeAuthorization', () => ({ uid: s.uid, planId: s.planId }));
    }
    const fault = Object.assign(new Error('fixture path and credential'), { code });
    const reads = [];
    const db = fakeDb(s.docs, path => { reads.push(path); throw fault; });
    const before = structuredClone([...db.docs]);
    const logs = [], res = { headers: {}, setHeader(k, v) { this.headers[k] = v; },
      status(n) { this.statusCode = n; return this; }, json(payload) { this.body = payload; return this; } };
    const handler = trigger.makeHandler({ db, enabled: true, numericApplyEnabled: true, clock: () => now,
      verifyIdToken: async () => ({ uid: s.uid }), log: line => logs.push(line) });
    await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic-token' }, body: { planId: s.planId } }, res);
    const { summarizeRuntimeLogs } = require('../scripts/release/vercel-runtime-log-diag.cjs');
    const [evidence] = summarizeRuntimeLogs([{ requestPath: '/api/autonomous-progression-trigger', message: logs[0] }]);
    assert.deepEqual([res.statusCode, res.body], [500, { error: 'PROGRESSION_PROCESSING_FAILED' }]);
    assert.equal(evidence.structuredTrigger.requestId, res.headers['x-vdsen-progression-request-id']);
    assert.equal(evidence.structuredTrigger.failureStage, stage);
    assert.equal(evidence.structuredTrigger.errorCategory, category);
    assert.doesNotMatch(JSON.stringify(logs), /credential|synthetic-token|athlete-1|plan-1/);
    assert.deepEqual(reads, [mesoPath]);
    assert.deepEqual([...db.docs], before);
  });
}

test('T570-R a failing diagnostic callback preserves the original executor exception', async () => {
  const err = Object.freeze(new Error('database rejection'));
  await assert.rejects(executor.processProgression({ enabled: true,
    db: { runTransaction: async () => { throw err; } },
    onStageFailure() { throw new Error('diagnostic rejection'); },
  }), failure => failure === err);
});

test('T1485 a new decision slims the settled records already stored and archives what it moved', async () => {
  const CLOCK = '2026-01-03T00:00:00.000Z', s = seed(CLOCK), mesoPath = 'logs/' + s.uid + '/mesos/' + s.planId;
  const old = { key: 'v1_old', state: 'STALE', planId: s.planId, clientId: s.uid, prescriptionExerciseId: 'pid-old', source: { week: 1, dayIndex: 4, calculatedAt: 't0' },
    nextExposure: { week: 2, dayIndex: 4 }, sraTrace: { inputEvidence: [1] }, magnitude: { mode: 'SHADOW', evidence: { unit: 'KG' } } };
  s.docs[mesoPath].progressionApplications = { v1_old: old };
  const db = fakeDb(s.docs);
  const out = await executor.processProgression({ db, clientId: s.uid, planId: s.planId, enabled: true, clock: () => CLOCK });
  assert.equal(out.status, 'MATERIALIZED');
  const records = db.docs.get(mesoPath).progressionApplications;
  assert.equal(records.v1_old.sraTrace, undefined); assert.equal(records.v1_old.magnitude.evidence, undefined); assert.equal(records.v1_old.state, 'STALE');
  assert.equal(records[out.created[0]].sraTrace.mutation, 'NONE', 'the new one stays whole');
  assert.deepEqual(db.docs.get(mesoPath + '/motorArchive/v1_old'), { sraTrace: old.sraTrace, magnitude: { evidence: { unit: 'KG' } } });
});
