'use strict';
// T917: the engine's own materializer and application transaction under the authority ledger, synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const J = require('../scripts/pilot/authority-staging-journey.cjs');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');
const { who, grant, world, T0, HOUR } = F;
const PLAN = { planId: 'plan-1', revision: 3 };

function setup(over) {
  const clock = { at: T0 + 1000 };
  const initial = Object.assign(world({ 'grant:grant-1': grant({ permissions: ['EVALUATE', 'MATERIALIZE', 'APPLY_NUMERIC'], stage: 2 }) }),
    J.syntheticWorld('synthetic-a', 'plan-1', T0), over);
  const store = F.memoryStore(initial, () => clock.at);
  const ledger = A.createLedger({ store, clock: () => clock.at, macKey: 'k' });
  const meso = () => store.docs.get('meso:synthetic-a');
  const go = (runId) => J.runJourney({ ledger, principal: who, grantId: 'grant-1', planRef: PLAN, now: () => clock.at, runId });
  return { clock, store, ledger, meso, go };
}
const stages = (steps) => steps.map((s) => s.stage + '=' + s.ok);

test('event to confirmed recommendation, then application, with an intact audit chain', async () => {
  const s = setup();
  const run = await s.go('journey-a');
  assert.equal(run.ok, true, JSON.stringify(run.steps));
  const records = Object.values(s.meso().progressionApplications);
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'PENDING');
  assert.equal(Object.keys(s.meso().nextExposureOverlays).length, 0, 'materialising applies nothing');
  const applied = await run.apply(records[0].key);
  assert.ok(applied, JSON.stringify(run.steps));
  assert.equal(Object.values(s.meso().progressionApplications)[0].state, 'APPLIED');
  assert.equal(Object.keys(s.meso().nextExposureOverlays).length, 1);
  assert.deepEqual(stages(run.steps), ['evaluation=true', 'materialisation:reserved=true', 'materialisation:persisted=true', 'materialisation:confirmed=true',
    'application:reserved=true', 'application:persisted=true', 'application:confirmed=true']);
  assert.equal(run.steps[2].resultClass, 'NEW_RECOMMENDATION_PENDING');
  assert.equal(run.steps[5].resultClass, 'PERSISTED');
  assert.ok(!JSON.stringify(run.steps).includes('synthetic-a'), 'the trace names nobody');
  const head = s.store.docs.get('head');
  assert.deepEqual(s.ledger.verify(Array.from({ length: head.seq }, (_, i) => s.store.docs.get('audit:' + (i + 1))), head, []), { ok: true, reason: null });
});

test('repeating the same event creates nothing and applies nothing twice', async () => {
  const s = setup();
  const first = await s.go('journey-a');
  const key = Object.keys(s.meso().progressionApplications)[0];
  await first.apply(key);
  const before = JSON.stringify(s.meso());
  const again = await s.go('journey-a');
  assert.equal(again.ok, false);
  const fresh = await s.go('journey-b');
  assert.equal(fresh.ok, true);
  assert.equal(fresh.steps[2].resultClass, 'PERSISTED', 'a new request over the same evidence creates no record');
  assert.equal(Object.keys(s.meso().progressionApplications).length, 1);
  assert.equal(await fresh.apply(key), null);
  assert.equal(JSON.stringify(s.meso()), before);
});

test('STOP, expiry and revocation stop the path with nothing written', async () => {
  for (const change of [['authority:stop', { stopped: true, epoch: 10 }], ['grant:grant-1', grant({ permissions: ['EVALUATE', 'MATERIALIZE'], revokedAt: T0 })], ['expiry', null]]) {
    const s = setup();
    if (change[0] === 'expiry') s.clock.at = T0 + 3 * HOUR; else s.store.docs.set(change[0], change[1]);
    const run = await s.go('journey-a');
    assert.equal(run.ok, false);
    assert.deepEqual(stages(run.steps), ['evaluation=false']);
    assert.equal(Object.keys(s.meso().progressionApplications).length, 0);
  }
});

test('without permission to apply, or with the global switch off, the recommendation stays pending', async () => {
  const s = setup({ 'authority:global': { runtimeSha: F.RT, numericApply: false } });
  const run = await s.go('journey-a');
  assert.equal(run.ok, true);
  assert.equal(await run.apply(Object.keys(s.meso().progressionApplications)[0]), null);
  assert.ok(run.steps.at(-1).reasons.includes('NUMERIC_GLOBAL_OFF'));
  assert.equal(Object.values(s.meso().progressionApplications)[0].state, 'PENDING');
});
