'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { createObservationLane, digest } = require('../scripts/engine-continuity/observation.cjs');
const { sample } = require('./t986-t1005/fixture.cjs');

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
  const persistLogbook = (entries, ref = grant.planRef) => store('logbook-' + cfg.key.clientId, { ...ref, entries });
  await Promise.all([store('authority', state), store('plan-' + cfg.key.clientId, { ...grant.planRef, plan: cfg.plan }),
    store('grant-' + cfg.key.clientId, { grant, scope }), persistLogbook(cfg.entries)]);
  return { cfg, clock, collection, refs, store, persistLogbook, lane, principal, state, grant, scope, other };
}

test('persisted close survives producer exit and concurrent recovery writes once', async () => {
  const s = await setup(), { cfg, lane, principal } = s;
  assert.equal((await lane.observe(cfg.key, principal)).status, 'INCOMPLETE_OR_UNSYNCED');
  const noDone = { ...cfg.entries }; delete noDone.done_1_2;
  await s.persistLogbook(noDone);
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'INCOMPLETE_OR_UNSYNCED');
  await s.persistLogbook(cfg.entries);
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  const restarted = createObservationLane(db, s.collection);
  const results = await Promise.all([restarted.observe(cfg.key, principal), lane.observe(cfg.key, principal)]);
  assert.equal(results.filter(x => x.status === 'RECORDED_UNCONFIRMED').length, 1);
  const proved = await restarted.observe(cfg.key, principal, { confirmOnly: true });
  assert.equal(proved.status, 'CONFIRMED_OBSERVATION');
  assert.equal(proved.numericAuthority, false);
  assert.equal(proved.observation.decisions[0].status, 'PROPOSAL');
  const succeeded = await s.refs.get();
  assert.equal(succeeded.docs.filter(d => d.id.startsWith('decision-')).length, 1);
  assert.equal(succeeded.docs.filter(d => /overlay|ledger/.test(d.id)).length, 0);
  assert.deepEqual((await s.refs.doc('logbook-' + cfg.key.clientId).get()).data().entries, cfg.entries);
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'EXISTS');
  assert.deepEqual(await restarted.observe(cfg.key, principal), proved);
});

test('another client in the same cohort receives no observation', async () => {
  const s = await setup();
  assert.equal((await s.lane.observe(s.cfg.key, { identityKey: s.other })).reason, 'IDENTITY_MISMATCH');
  const otherKey = { ...s.cfg.key, clientId: s.other };
  await s.store('plan-' + s.other, { ...s.grant.planRef, plan: { ...s.cfg.plan, clientId: s.other } });
  assert.equal((await s.lane.observe(otherKey, { identityKey: s.other })).status, 'BLOCKED');
});

test('an original recommendation arriving after seal is preserved without a second decision', async () => {
  const s = await setup();
  const { cfg, lane, principal, grant } = s;
  await s.persistLogbook(cfg.entries, { ...grant.planRef, revision: 2 });
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'INCOMPLETE_OR_UNSYNCED');
  await s.persistLogbook(cfg.entries);
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  const messages = { ...cfg.entries, progrec_1_2: { recommendations: [] } };
  await s.persistLogbook(messages);
  assert.equal((await lane.observe(cfg.key, principal)).status, 'ORIGINAL_PRESENT');
  assert.equal((await s.refs.get()).docs.filter(d => d.id.startsWith('decision-')).length, 0);
});

test('a later logbook edit cannot change the sealed evidence and remains intact', async () => {
  const s = await setup(), { cfg, lane, principal } = s;
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  const amended = { ...cfg.entries, log_1_2_0_s2: { ...cfg.entries.log_1_2_0_s2, reps: 6, rir_real: 0 } };
  await s.persistLogbook(amended);
  await lane.observe(cfg.key, principal);
  const confirmed = await lane.observe(cfg.key, principal, { confirmOnly: true });
  assert.equal(confirmed.observation.decisions[0].evidence.repsExecuted, 12);
  assert.equal((await s.refs.doc('logbook-' + cfg.key.clientId).get()).data().entries.log_1_2_0_s2.reps, 6);
});

test('the seal uses the persisted logbook time even if the observation worker clock is ahead', async () => {
  const { cfg, lane, principal, clock } = await setup();
  clock.now = Date.now() + 5_000;
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  const first = await lane.observe(cfg.key, principal);
  assert.equal(first.status, 'RECORDED_UNCONFIRMED', JSON.stringify(first));
  assert.equal((await lane.observe(cfg.key, principal, { confirmOnly: true })).status, 'CONFIRMED_OBSERVATION');
});

for (const [label, apply, reason] of [
  ['STOP after seal', s => s.store('authority', { ...s.state, stop: { epoch: 8, stopped: true } }), 'STOP_ACTIVE'],
  ['revocation', s => s.store('grant-' + s.cfg.key.clientId, { scope: s.scope, grant: { ...s.grant, revokedAt: Date.now() } }), 'GRANT_REVOKED'],
  ['replacement', s => s.store('plan-' + s.cfg.key.clientId, { ...s.grant.planRef, revision: 2, plan: s.cfg.plan }), 'PLAN_REPLACED'],
  ['expiry exact', s => { s.clock.now = s.grant.window.to; }, 'GRANT_EXPIRED'],
  ['generation replacement', s => s.store('authority', { ...s.state, cohort: { ...s.state.cohort, generation: 3 } }), 'COHORT_GENERATION'],
]) test(label + ' preserves prior history, denies new proof', async () => {
  const s = await setup(), { cfg, lane, principal } = s;
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  assert.equal((await lane.observe(cfg.key, principal)).status, 'RECORDED_UNCONFIRMED');
  await apply(s);
  assert.equal((await lane.observe(cfg.key, principal)).reason, reason);
  const docs = (await s.refs.get()).docs;
  assert.equal(docs.filter(d => d.id.startsWith('decision-')).length, 1);
});

function runChild(collection, key, identityKey, startAt) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [path.join(__dirname, 't986-t1005', 'observe-child.cjs'), collection, JSON.stringify(key), identityKey, String(startAt)], { env: process.env });
    let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
    c.on('close', code => code === 0 ? resolve(JSON.parse(out)) : reject(new Error('child ' + code + ': ' + err)));
  });
}

test('T1078 several OS processes observing the same sealed exposure at the same instant produce exactly one decision (3 rounds)', async () => {
  for (let round = 0; round < 3; round++) {
    const s = await setup(), { cfg, lane } = s;
    assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
    const results = await Promise.all(Array.from({ length: 4 }, () => runChild(s.collection, cfg.key, s.principal.identityKey, Date.now() + 2500)));
    assert.equal(results.filter(r => r.status === 'RECORDED_UNCONFIRMED').length, 1, JSON.stringify(results));
    assert.ok(results.every(r => r.numericAuthority === false));
    assert.ok(results.every(r => ['RECORDED_UNCONFIRMED', 'CONFIRMED_OBSERVATION'].includes(r.status)), 'every process gets a defined outcome: ' + JSON.stringify(results));
    const docs = (await s.refs.get()).docs;
    assert.equal(docs.filter(d => d.id.startsWith('decision-')).length, 1, 'one decision document');
    assert.equal(docs.filter(d => /overlay|ledger/.test(d.id)).length, 0, 'no numeric effect');
    assert.deepEqual((await s.refs.doc('logbook-' + cfg.key.clientId).get()).data().entries, cfg.entries, 'history intact');
    assert.equal((await lane.observe(cfg.key, s.principal, { confirmOnly: true })).status, 'CONFIRMED_OBSERVATION');
  }
});

test('T1078 a process observing for another client of the same cohort is denied while the owner is served, concurrently', async () => {
  const s = await setup(), { cfg, lane } = s;
  assert.equal((await lane.closeSyntheticSession(cfg.key)).status, 'SEALED');
  const at = Date.now() + 2500;
  const [owner, intruder] = await Promise.all([runChild(s.collection, cfg.key, s.principal.identityKey, at), runChild(s.collection, cfg.key, s.other, at)]);
  assert.equal(owner.status, 'RECORDED_UNCONFIRMED'); assert.equal(intruder.reason, 'IDENTITY_MISMATCH');
  assert.equal((await s.refs.get()).docs.filter(d => d.id.startsWith('decision-')).length, 1);
});

