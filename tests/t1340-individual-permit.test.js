'use strict';
// T1340–T1344: the individual permit is an extra verifiable requirement. Cohort of five synthetic clients A–E: only A holds a permit.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const P = require(path.join(__dirname, '..', 'api', '_individualPermit.js'));
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const base = () => ({ ownerId: 'owner-1', clientId: 'A', planId: 'plan-A', planRevision: 'rev-1', planContentHash: 'hash-1', pids: ['pid-1'], adjustmentTypes: ['LOAD'],
  limits: { maxLoadPct: 5, maxLoadAbs: 5 }, maxApplications: 1, targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z',
  runtime: { sha: 'abc', deploymentId: 'dpl_1' }, generation: 4, stopEpoch: 2 });
const ctxFor = (over = {}) => ({ nowMs: NOW, ownerId: 'owner-1', clientId: 'A', planId: 'plan-A', planRevision: 'rev-1', planContentHash: 'hash-1', pid: 'pid-1', dimension: 'LOAD',
  target: { week: 2, dayIndex: 0 }, runtime: { sha: 'abc', deploymentId: 'dpl_1' }, generation: 4, stopEpoch: 2, key: 'k1', previous: 80, applied: 84, representable: true, ...over });
const permit = (over) => Object.assign(P.buildPermit(base()), over || {});

test('T1340.1 A, with a matching permit, is allowed one application', () => { assert.deepEqual(P.verifyPermit(permit(), ctxFor()), { ok: true, reason: null }); });

test('T1340.2 B, C, D, E (same cohort, same PIDs, same plan content) hold no permit and receive nothing; A\'s permit is useless for them', () => {
  const permits = { A: permit() };
  for (const c of ['B', 'C', 'D', 'E']) {
    assert.equal(P.verifyPermit(permits[c], ctxFor({ clientId: c, planId: 'plan-' + c })).reason, 'PERMIT_ABSENT', c);
    assert.equal(P.verifyPermit(permits.A, ctxFor({ clientId: c })).reason, 'CLIENT_MISMATCH', 'A\'s permit presented for ' + c);
  }
  const ids = new Set(['A', 'B', 'C', 'D', 'E'].map(P.permitId)); assert.equal(ids.size, 5, 'one deterministic document per client');
});

test('T1340.3 every binding denies when it changes (closed by default)', () => {
  const table = [['ownerId', 'owner-2', 'OWNER_MISMATCH'], ['planId', 'plan-X', 'PLAN_MISMATCH'], ['planRevision', 'rev-2', 'PLAN_REVISION_MISMATCH'], ['planContentHash', 'hash-2', 'PLAN_HASH_MISMATCH'],
    ['pid', 'pid-2', 'PID_NOT_AUTHORIZED'], ['dimension', 'REPS', 'ADJUSTMENT_TYPE_NOT_AUTHORIZED'], ['target', { week: 3, dayIndex: 0 }, 'TARGET_EXPOSURE_MISMATCH'], ['target', { week: 2, dayIndex: 1 }, 'TARGET_EXPOSURE_MISMATCH'],
    ['runtime', { sha: 'zzz', deploymentId: 'dpl_1' }, 'RUNTIME_MISMATCH'], ['runtime', { sha: 'abc', deploymentId: 'dpl_2' }, 'RUNTIME_MISMATCH'], ['generation', 5, 'GENERATION_MISMATCH'], ['stopEpoch', 3, 'STOP_EPOCH_MISMATCH']];
  for (const [f, v, want] of table) assert.equal(P.verifyPermit(permit(), ctxFor({ [f]: v })).reason, want, f + '=' + JSON.stringify(v));
  assert.equal(P.verifyPermit(permit(), ctxFor({ nowMs: NOW - 4 * 3600000 })).reason, 'PERMIT_NOT_STARTED');
  assert.equal(P.verifyPermit(permit(), ctxFor({ nowMs: Date.parse('2026-12-20T18:00:00.000Z') })).reason, 'PERMIT_EXPIRED', 'expiry is exclusive');
  assert.equal(P.verifyPermit(permit(), ctxFor({ nowMs: NaN })).reason, 'CLOCK_UNAVAILABLE');
  assert.equal(P.verifyPermit(permit({ revoked: true }), ctxFor()).reason, 'PERMIT_REVOKED');
  assert.equal(P.verifyPermit(permit({ status: 'PENDING' }), ctxFor()).reason, 'PERMIT_REVOKED');
});

test('T1340.4 magnitude limits: percentage, absolute, representability, direction-agnostic, unknown values', () => {
  assert.equal(P.verifyPermit(permit(), ctxFor({ applied: 85 })).reason, 'LOAD_PCT_LIMIT', '80→85 = 6.25 % > 5 %');
  assert.equal(P.verifyPermit(permit({ limits: { maxLoadPct: 20, maxLoadAbs: 2 } }), ctxFor({ applied: 84 })).reason, 'LOAD_ABS_LIMIT');
  assert.equal(P.verifyPermit(permit(), ctxFor({ representable: false })).reason, 'LOAD_NOT_REPRESENTABLE');
  assert.equal(P.verifyPermit(permit({ requireRepresentable: false }), ctxFor({ representable: false })).ok, true, 'advisory allowed only if the owner said so');
  assert.equal(P.verifyPermit(permit(), ctxFor({ applied: 76 })).ok, true, 'a descent within the limit is within authority');
  assert.equal(P.verifyPermit(permit(), ctxFor({ applied: 80 })).reason, 'NO_CHANGE');
  assert.equal(P.verifyPermit(permit(), ctxFor({ applied: undefined })).reason, 'MAGNITUDE_UNKNOWN');
  assert.equal(P.verifyPermit(permit(), ctxFor({ previous: 0, applied: 2.5 })).reason, 'LOAD_BASE_INVALID');
  const reps = permit({ adjustmentTypes: ['REPS'], limits: { maxRepsDelta: 1 } });
  assert.equal(P.verifyPermit(reps, ctxFor({ dimension: 'REPS', previous: 10, applied: 11 })).ok, true);
  assert.equal(P.verifyPermit(reps, ctxFor({ dimension: 'REPS', previous: 10, applied: 12 })).reason, 'REPS_LIMIT');
});

test('T1340.5 one application only: the same key and any further key are refused after consumption (idempotent, not reusable)', () => {
  const p = permit(); const used = Object.assign({}, p, P.consume(p, 'k1', '2026-12-20T12:00:01.000Z'));
  assert.equal(P.verifyPermit(used, ctxFor({ key: 'k1' })).reason, 'ALREADY_APPLIED');
  assert.equal(P.verifyPermit(used, ctxFor({ key: 'k2' })).reason, 'MAX_APPLICATIONS_REACHED');
  assert.equal(p.appliedCount, 0, 'consume does not mutate the original');
});

test('T1340.6 changing A\'s plan (revision or content) invalidates the permit; revoking stops further use', () => {
  assert.equal(P.verifyPermit(permit(), ctxFor({ planRevision: 'rev-2' })).ok, false);
  assert.equal(P.verifyPermit(permit(), ctxFor({ planContentHash: 'hash-changed' })).ok, false);
  assert.equal(P.verifyPermit(permit({ revoked: true }), ctxFor()).ok, false);
});

test('T1340.7 a permit cannot be built without every binding, or with unreasonable authority', () => {
  for (const [f, v] of [['ownerId', ''], ['planContentHash', undefined], ['pids', []], ['adjustmentTypes', ['DELETE']], ['maxApplications', 0], ['maxApplications', 99], ['targetExposure', { week: 0, dayIndex: 0 }],
    ['expiresAt', '2026-12-20T10:00:00.000Z'], ['expiresAt', '2027-02-01T00:00:00.000Z'], ['runtime', { sha: 'x' }], ['generation', 0], ['limits', { maxLoadPct: 50 }], ['limits', {}]]) {
    assert.throws(() => P.buildPermit(Object.assign(base(), { [f]: v })), /PERMIT_INVALID/, f);
  }
});

test('T1340.8 an issued permit contains no undefined value (it is stored as is) and survives a JSON round trip', () => {
  const p = permit(); const hasUndefined = (o) => o && typeof o === 'object' && Object.values(o).some((v) => v === undefined || hasUndefined(v));
  assert.equal(hasUndefined(p), false); assert.deepEqual(JSON.parse(JSON.stringify(p)), p);
});

test('T1373.1 a bounded range of target weeks: inside is allowed, outside denied, never open-ended, never both forms, still one decision key once', () => {
  const rb = () => Object.assign(base(), { targetExposure: undefined, targetRange: { fromWeek: 2, toWeek: 4 }, maxApplications: 3 });
  const p = P.buildPermit(rb());
  assert.equal(p.targetExposure, undefined);
  for (const w of [2, 3, 4]) assert.equal(P.verifyPermit(p, ctxFor({ target: { week: w, dayIndex: 1 }, key: 'k' + w })).ok, true, 'week ' + w);
  for (const w of [1, 5]) assert.equal(P.verifyPermit(p, ctxFor({ target: { week: w, dayIndex: 0 } })).reason, 'TARGET_EXPOSURE_MISMATCH', 'week ' + w);
  assert.throws(() => P.buildPermit(Object.assign(rb(), { targetRange: { fromWeek: 2, toWeek: 9 } })), /TARGET_RANGE/);
  assert.throws(() => P.buildPermit(Object.assign(rb(), { targetRange: { fromWeek: 4, toWeek: 2 } })), /TARGET_RANGE/);
  assert.throws(() => P.buildPermit(Object.assign(rb(), { targetExposure: { week: 2, dayIndex: 0 } })), /TARGET_RANGE/);
  let q = p; for (const w of [2, 3, 4]) { assert.equal(P.verifyPermit(q, ctxFor({ target: { week: w, dayIndex: 0 }, key: 'k' + w })).ok, true); q = Object.assign({}, q, P.consume(q, 'k' + w, '2026-12-20T12:00:00.000Z')); }
  assert.equal(P.verifyPermit(q, ctxFor({ target: { week: 4, dayIndex: 0 }, key: 'k9' })).reason, 'MAX_APPLICATIONS_REACHED');
  assert.equal(P.verifyPermit(q, ctxFor({ target: { week: 3, dayIndex: 0 }, key: 'k3' })).reason, 'ALREADY_APPLIED');
});

test('T1423.1 a partially performed exercise is never evidence for a numeric change; a complete one is', () => {
  assert.equal(P.verifyPermit(permit(), ctxFor({ evidence: { plannedSets: 4, loggedSets: 1 } })).reason, 'EVIDENCE_PARTIAL');
  assert.equal(P.verifyPermit(permit(), ctxFor({ evidence: { plannedSets: 4, loggedSets: 3 } })).reason, 'EVIDENCE_PARTIAL');
  assert.deepEqual(P.verifyPermit(permit(), ctxFor({ evidence: { plannedSets: 4, loggedSets: 4 } })), { ok: true, reason: null });
  assert.deepEqual(P.verifyPermit(permit(), ctxFor({ evidence: { plannedSets: 3, loggedSets: 5 } })), { ok: true, reason: null }, 'extra sets are not partial');
});

test('T1431.1 revoking records the verified actor and only the owner can revoke', async () => {
  const writes = []; const doc = P.buildPermit({ ownerId: 'coach-1', clientId: 'A', planId: 'p', planRevision: 'r', planContentHash: 'h', pids: ['pid-1'], adjustmentTypes: ['LOAD'], limits: { maxLoadPct: 5 }, maxApplications: 1,
    targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z', runtime: { sha: 'a', deploymentId: 'd' }, generation: 3, stopEpoch: 2 });
  const db = { collection: () => ({ doc: () => ({ collection: (name) => ({ doc: () => ({ name }) }) }) }), runTransaction: async (fn) => fn({ get: async (r) => (r.name === 'individualPermits' ? { exists: true, data: () => doc } : { exists: false, data: () => undefined }), set: (r, d, o) => writes.push({ d, o }) }) };   // T1451: no lane state exists here, so only the permit is written
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  assert.deepEqual(await P.revokePermit({ db, coachId: 'coach-1', clientId: 'A', clock: () => now }), { status: 'REVOKED' });
  assert.equal(writes.length, 1); assert.equal(writes[0].d.revokedBy, 'coach-1'); assert.equal(writes[0].d.status, 'REVOKED'); assert.equal(writes[0].d.revokedAt, '2026-12-20T12:00:00.000Z');
  await assert.rejects(() => P.revokePermit({ db, coachId: 'someone-else', clientId: 'A', clock: () => now }), /NOT_YOUR_PERMIT/);
  assert.equal(writes.length, 1, 'a foreign revocation writes nothing');
});
