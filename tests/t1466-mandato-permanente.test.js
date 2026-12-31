'use strict';
// T1466: standing mandate, pure parts: the owner's caps, the target weeks, the eligibility rule and who can reach the writers. The end-to-end chain runs in the emulator
// (tests/t1451-individual-lane-emulator.cjs, T1466.*).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const M = require('../api/_standingMandate.js');
const P = require('../api/_individualPermit.js');
const ops = require('../scripts/pilot/individual-permit-ops.cjs');

const mandate = (over) => Object.assign({ schema: M.SCHEMA, enabled: true, revokedAt: null, ownerId: 'owner', clientId: 'owner', limits: Object.assign({}, M.HARD_CAPS), adjustmentTypes: ['LOAD', 'REPS', 'REST', 'SETS'],
  approvedStopEpoch: 1, approvedRuntime: { sha: 'a'.repeat(40), deploymentId: 'dpl_x' }, policyHash: M.policyHash(), issuedAt: '2026-10-01T00:00:00.000Z' }, over || {});

test('T1466/T1468 the caps are fixed in code: a mandate document can never be wider', () => {
  assert.deepEqual(Object.assign({}, M.HARD_CAPS), { maxLoadPct: 10, maxLoadAbs: 20, maxRepsDelta: 3, maxRestDeltaSeconds: 30 });
  assert.equal(M.mandateProblem(mandate()), null);
  for (const [k, v] of [['maxLoadPct', 11], ['maxLoadAbs', 25], ['maxRepsDelta', 4], ['maxRestDeltaSeconds', 60]])
    assert.equal(M.mandateProblem(mandate({ limits: Object.assign({}, M.HARD_CAPS, { [k]: v }) })), 'LIMIT_' + k, k + '=' + v);
  assert.equal(M.mandateProblem(mandate({ clientId: 'an-athlete-of-the-coach' })), null, 'T1489: whose athlete it is is proven against the live client document');
  assert.equal(M.mandateProblem(mandate({ clientId: '' })), 'BINDING');
  assert.equal(M.mandateProblem(mandate({ adjustmentTypes: ['DELOAD'] })), 'ADJUSTMENT_TYPES');
  assert.equal(M.mandateProblem(mandate({ schema: 'vdsen-standing-mandate-v1' })), 'SCHEMA', 'the dumbbell-only mandate is not silently widened');
});

const permit = (limits) => P.buildPermit({ ownerId: 'o', clientId: 'o', planId: 'p', planRevision: 'r', planContentHash: 'h', pids: ['x'], adjustmentTypes: ['LOAD'], limits, maxApplications: 1,
  targetRange: { fromWeek: 2, toWeek: 5 }, startsAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-10-10T00:00:00.000Z', runtime: { sha: 's', deploymentId: 'd' }, generation: 1, stopEpoch: 1 });
const verify = (p, previous, applied) => P.verifyPermit(p, { nowMs: Date.parse('2026-10-02T00:00:00.000Z'), ownerId: 'o', clientId: 'o', planId: 'p', planRevision: 'r', planContentHash: 'h', pid: 'x',
  dimension: 'LOAD', target: { week: 2, dayIndex: 0 }, runtime: { sha: 's', deploymentId: 'd' }, generation: 1, stopEpoch: 1, key: 'k', previous, applied, representable: true }).reason;

test('T1466 each optional permit limit denies on its own', () => {
  const p = permit({ maxLoadPct: 10, maxLoadAbs: 4, maxResultingLoad: 40, loadStep: 2 });
  assert.equal(verify(p, 20, 22), null);
  assert.equal(verify(p, 38, 40), null);
  assert.equal(verify(p, 12, 14), 'LOAD_PCT_LIMIT');
  assert.equal(verify(p, 50, 56), 'LOAD_PCT_LIMIT');
  assert.equal(verify(p, 45, 49.5), 'LOAD_ABS_LIMIT');
  assert.equal(verify(p, 40, 42), 'LOAD_CEILING');
  assert.equal(verify(p, 30, 33), 'LOAD_STEP');
  // hand-issued permits without the two new limits behave exactly as before
  assert.equal(verify(permit({ maxLoadPct: 10, maxLoadAbs: 4 }), 40, 42), null);
});

test('T1466 targets start the week after the last finished one and never reach the deload', () => {
  const r = (entries, weeks) => M.targetRangeFor({ entries, plan: { weeks } });
  assert.deepEqual(r({}, 6), { fromWeek: 2, toWeek: 5 });
  assert.deepEqual(r({ done_1_0: true, done_3_2: { ts: 1 }, done_4_0: false }, 6), { fromWeek: 4, toWeek: 5 });
  assert.equal(r({ done_5_0: true }, 6), null);
  assert.deepEqual(r({ done_1_0: true }, 4), { fromWeek: 2, toWeek: 4 });
  assert.deepEqual(r({ done_1_0: true }, undefined), { fromWeek: 2, toWeek: 5 });
});

test('T1466 the mandate channel takes a kind and a client, never limits, and only through the protected lane', async () => {
  const env = (body, over) => Object.assign({ VDSEN_PERMIT_CHANNEL: 'protected-lane', GITHUB_ACTIONS: 'true', PERMIT_REQUEST_JSON: JSON.stringify(body), PERMIT_COACH_ID: 'o',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: 'a'.repeat(40), VERCEL_DEPLOYMENT_ID: 'dpl_x' }, over || {});
  const db = { collection() { throw new Error('must not reach the database'); } };
  await assert.rejects(() => ops.issue({ db, env: env({ kind: 'STANDING_MANDATE', clientId: 'o', limits: { maxLoadPct: 20 } }) }), /PERMIT_REQUEST_MANDATE_FIELDS/);
  await assert.rejects(() => ops.issue({ db, env: env({ kind: 'SOMETHING', clientId: 'o' }) }), /PERMIT_REQUEST_KIND/);
  // T1489: the roster request names no athlete and takes nothing else
  for (const extra of [{ clientId: 'x' }, { limits: { maxLoadPct: 20 } }]) await assert.rejects(() => ops.issue({ db, env: env(Object.assign({ kind: 'MANDATE_ROSTER' }, extra)) }), /PERMIT_REQUEST_MANDATE_FIELDS/);
  await assert.rejects(() => ops.issue({ db, env: env({ kind: 'MANDATE_ROSTER' }, { VDSEN_PERMIT_CHANNEL: 'web' }) }), /PERMIT_CHANNEL_NOT_PROTECTED/);
  await assert.rejects(() => ops.issue({ db, env: env({ kind: 'STANDING_MANDATE', clientId: 'o' }, { VDSEN_PERMIT_CHANNEL: 'web' }) }), /PERMIT_CHANNEL_NOT_PROTECTED/);
});

test('T1466 nothing reachable from a web route or an executor verb writes a mandate', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['api/autonomous-progression-trigger.js', 'api/_permitSupervisionRoute.js', 'api/_stagingAuthorityRoutes.js', 'scripts/pilot/isolated-operational-executor.cjs', 'services/operational-executor/server.cjs'])
    assert.doesNotMatch(read(f), /issueMandate|restampMandate|rosterMandates/, f);
});

// T1492 (owner decision 2026-12-30): athletes registered after the Coach's rule get their mandate by themselves. End to end in the emulator (T1492.*).
test('T1492 the new-client rule covers only athletes the database registered after it, of that Coach, active', async () => {
  const rule = Object.assign(mandate({ clientId: undefined, issuedAt: '2026-10-05T00:00:00.000Z' }), { schema: 'vdsen-new-client-rule-v1', ownerId: 'coach' });
  const docs = (client, over) => Object.assign({ 'clients/a': client, ['newClientRules/' + P.permitId('coach')]: rule }, over || {});
  const covering = (map, created) => M.coveringRule({ db: { collection: (n) => ref(n) }, clientId: 'a',
    read: async (r) => ({ exists: !!map[r.path], data: () => map[r.path], createTime: r.path === 'clients/a' ? created : undefined }) });
  const ref = (p) => ({ path: p.replace(/^releaseControl\/numericPilot\//, ''), collection: (n) => ref(p + '/' + n), doc: (id) => ref(p + '/' + id) });
  const athlete = { coachId: 'coach', status: 'active' };
  assert.ok(await covering(docs(athlete), '2026-10-06T00:00:00.000Z'));
  assert.ok(await covering(docs(athlete), { toMillis: () => Date.parse('2026-10-06T00:00:00.000Z') }), 'Admin SDK timestamps');
  assert.equal(await covering(docs(athlete), '2026-10-04T00:00:00.000Z'), null, 'registered before the rule');
  assert.equal(await covering(docs(Object.assign({ createdAt: '2026-10-09T00:00:00.000Z' }, athlete)), undefined), null, 'a written date proves nothing');
  assert.equal(await covering(docs({ coachId: 'other', status: 'active' }), '2026-10-06T00:00:00.000Z'), null);
  assert.equal(await covering(docs({ coachId: 'coach', status: 'suspended' }), '2026-10-06T00:00:00.000Z'), null);
  assert.equal(await covering(docs(athlete, { 'advisory/a': { coachId: 'coach', status: 'INACTIVO' } }), '2026-10-06T00:00:00.000Z'), null);
  assert.equal(await covering(docs(athlete, { ['newClientRules/' + P.permitId('coach')]: Object.assign({}, rule, { enabled: false }) }), '2026-10-06T00:00:00.000Z'), null);
});

test('T1492 the switch takes no athlete and no limit, only through the protected lane, and no web route or executor verb turns it on', async () => {
  const env = (body, over) => Object.assign({ VDSEN_PERMIT_CHANNEL: 'protected-lane', GITHUB_ACTIONS: 'true', PERMIT_REQUEST_JSON: JSON.stringify(body), PERMIT_COACH_ID: 'o',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: 'a'.repeat(40), VERCEL_DEPLOYMENT_ID: 'dpl_x' }, over || {});
  const db = { collection() { throw new Error('must not reach the database'); } };
  for (const extra of [{ clientId: 'x' }, { limits: { maxLoadPct: 20 } }]) await assert.rejects(() => ops.issue({ db, env: env(Object.assign({ kind: 'NEW_CLIENT_RULE_ON' }, extra)) }), /PERMIT_REQUEST_MANDATE_FIELDS/);
  await assert.rejects(() => ops.issue({ db, env: env({ kind: 'NEW_CLIENT_RULE_ON' }, { VDSEN_PERMIT_CHANNEL: 'web' }) }), /PERMIT_CHANNEL_NOT_PROTECTED/);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const f of ['api/autonomous-progression-trigger.js', 'api/_permitSupervisionRoute.js', 'api/_stagingAuthorityRoutes.js', 'scripts/pilot/isolated-operational-executor.cjs', 'services/operational-executor/server.cjs'])
    assert.doesNotMatch(read(f), /setNewClientRule|newClientRules/, f);
});
