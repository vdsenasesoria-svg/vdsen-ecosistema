'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { randomUUID } = require('node:crypto');
const { createObservationLane, digest } = require('../../scripts/engine-continuity/observation.cjs');
const { sample } = require('./fixture.cjs');

const projectId = process.env.GCLOUD_PROJECT, emulator = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(projectId || '', /^demo-[a-z0-9-]+$/);
assert.match(emulator || '', /^127\.0\.0\.1:[0-9]{1,5}$/);
const app = admin.initializeApp({ projectId }, 'a3-observation');
const db = admin.firestore(app);
test.after(() => app.delete());

async function setup() {
  const cfg = sample(Date.now()), clock = { now: null };
  const collection = 'a3-synthetic-' + randomUUID(), refs = db.collection(collection);
  const store = (key, value) => refs.doc(key).set(value);
  const lane = createObservationLane(db, collection, () => clock.now ?? Date.now());
  const principal = { identityKey: cfg.key.clientId }, other = 'synthetic-other';
  const state = { numericApplyGlobal: false, deployment: 'synthetic-deploy', runtimeSha: 'a'.repeat(40),
    membership: [cfg.key.clientId, other], cohort: { id: 'synthetic-cohort', generation: 2, members: [cfg.key.clientId, other], open: true },
    stop: { epoch: 7, stopped: false } };
  const grant = { id: 'synthetic-grant', stage: 1, permissions: ['MATERIALIZE'], subject: principal,
    planRef: { planId: cfg.key.planId, revision: cfg.key.revision }, window: { from: cfg.now - 10_000, to: cfg.now + 300_000 },
    runtimeSha: state.runtimeSha, stopEpoch: 7, cohortId: state.cohort.id, cohortGeneration: 2, revokedAt: null };
  const scope = { planHash: digest(cfg.plan), deployment: state.deployment, pids: cfg.pids };
  await Promise.all([store('authority', state), store('plan-' + cfg.key.clientId, { ...grant.planRef, plan: cfg.plan }),
    store('grant-' + cfg.key.clientId, { grant, scope })]);
  return { cfg, clock, collection, refs, store, lane, principal, state, grant, scope, other };
}

test('persisted close survives producer exit and concurrent recovery writes once', async () => {
  const s = await setup(), { cfg, lane, principal } = s;
  assert.equal((await lane.observe(cfg.key, principal)).status, 'INCOMPLETE_OR_UNSYNCED');
  const noDone = { ...cfg.entries }; delete noDone.done_1_2;
  assert.equal((await lane.closeSyntheticSession(cfg.key, noDone)).status, 'INCOMPLETE_OR_UNSYNCED');
  assert.equal((await lane.closeSyntheticSession(cfg.key, cfg.entries)).status, 'SEALED');
  const restarted = createObservationLane(db, s.collection);
  const results = await Promise.all([restarted.observe(cfg.key, principal), lane.observe(cfg.key, principal)]);
  assert.equal(results.filter(x => x.status === 'RECORDED_UNCONFIRMED').length, 1);
  const proved = await restarted.observe(cfg.key, principal, { confirmOnly: true });
  assert.equal(proved.status, 'CONFIRMED_OBSERVATION');
  assert.equal(proved.numericAuthority, false);
  assert.equal(proved.observation.decisions[0].status, 'PROPOSAL');
  const succeeded = await s.refs.get();
  assert.equal(succeeded.docs.filter(d => d.id.startsWith('decision-')).length, 1);
  assert.equal(succeeded.docs.filter(d => /overlay|bitacora|ledger/.test(d.id)).length, 0);
  assert.equal((await lane.closeSyntheticSession(cfg.key, cfg.entries)).status, 'EXISTS');
  assert.deepEqual(await restarted.observe(cfg.key, principal), proved);
});

test('another client in the same cohort receives no observation', async () => {
  const s = await setup();
  assert.equal((await s.lane.observe(s.cfg.key, { identityKey: s.other })).reason, 'IDENTITY_MISMATCH');
  const otherKey = { ...s.cfg.key, clientId: s.other };
  await s.store('plan-' + s.other, { ...s.grant.planRef, plan: { ...s.cfg.plan, clientId: s.other } });
  assert.equal((await s.lane.observe(otherKey, { identityKey: s.other })).status, 'BLOCKED');
});

for (const [label, apply, reason] of [
  ['STOP after seal', s => s.store('authority', { ...s.state, stop: { epoch: 8, stopped: true } }), 'STOP_ACTIVE'],
  ['revocation', s => s.store('grant-' + s.cfg.key.clientId, { scope: s.scope, grant: { ...s.grant, revokedAt: Date.now() } }), 'GRANT_REVOKED'],
  ['replacement', s => s.store('plan-' + s.cfg.key.clientId, { ...s.grant.planRef, revision: 2, plan: s.cfg.plan }), 'PLAN_REPLACED'],
  ['expiry exact', s => { s.clock.now = s.grant.window.to; }, 'GRANT_EXPIRED'],
  ['generation replacement', s => s.store('authority', { ...s.state, cohort: { ...s.state.cohort, generation: 3 } }), 'COHORT_GENERATION'],
]) test(label + ' preserves prior history, denies new proof', async () => {
  const s = await setup(), { cfg, lane, principal } = s;
  assert.equal((await lane.closeSyntheticSession(cfg.key, cfg.entries)).status, 'SEALED');
  assert.equal((await lane.observe(cfg.key, principal)).status, 'RECORDED_UNCONFIRMED');
  await apply(s);
  assert.equal((await lane.observe(cfg.key, principal)).reason, reason);
  const docs = (await s.refs.get()).docs;
  assert.equal(docs.filter(d => d.id.startsWith('decision-')).length, 1);
});
