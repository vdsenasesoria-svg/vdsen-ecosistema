'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const admin = require('firebase-admin');
const { createLedger, firestoreStore } = require('../../scripts/pilot/authority-grant.cjs');
const { evaluateIndividual } = require('../../scripts/engine-validation/individual-authority.cjs');
const { who, grant, request, world, RT } = require('../helpers/t906-authority-fixture.js');

const projectId = process.env.GCLOUD_PROJECT;
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(projectId || '', /^demo-[a-z0-9-]+$/);
assert.match(emulatorHost || '', /^127\.0\.0\.1:[1-9]\d{0,4}$/);
const app = admin.initializeApp({ projectId }, 't965-emulator');
const db = admin.firestore(app);
test.after(() => app.delete());

async function prepared() {
  const now = Date.now();
  const permission = grant({ window: { from: now - 30_000, to: now + 300_000 } });
  const collection = 't965synthetic-' + randomUUID();
  const entries = world({ 'grant:grant-1': permission });
  const setup = db.batch();
  for (const [key, value] of Object.entries(entries)) setup.set(db.collection(collection).doc(key), { v: value });
  await setup.commit();
  const store = firestoreStore(db, collection);
  const ledger = createLedger({ store, clock: Date.now, macKey: 'synthetic-emulator-ledger-key' });
  const config = { environment: 'emulator', projectId, emulatorHost, goal: 'hypertrophy',
    deploymentId: 'synthetic-deployment', loadUnit: 'KG' };
  const scope = { schema: 'vdsen-individual-rehearsal-v1', identityKey: who.identityKey, grantId: permission.id,
    stage: 3, planRef: permission.planRef, goal: config.goal, deploymentId: config.deploymentId,
    loadUnit: config.loadUnit, pids: ['synthetic-pid'], limits: { LOAD: 2.5 } };
  const changes = [{ pid: scope.pids[0], dimension: 'LOAD', previous: 100, value: 102.5, unit: 'KG' }];
  const req = request({ operation: { week: 2, day: 0, changes } });
  async function judge(tx, action, confirmation) {
    const [current, stop, global, members, cohort, plan] = await Promise.all([
      tx.get('grant:grant-1'), tx.get('authority:stop'), tx.get('authority:global'), tx.get('authority:membership'),
      tx.get('cohort:cohort-x'), tx.get('plan:' + who.identityKey),
    ]);
    return evaluateIndividual({ scope, grant: current, request: req, action, confirmation,
      context: { ...config, principal: who, now: Date.now(), stop, runtimeSha: global.runtimeSha,
        numericApplyGlobal: global.numericApply, membership: members.members, cohort, plan } });
  }
  const effect = {
    read: async tx => {
      const decision = await judge(tx, 'APPLY_NUMERIC');
      if (!decision.allow) return { refuse: [decision.reason] };
      const target = await tx.get('target');
      return { ...decision, applications: (target?.applications || 0) + 1 };
    },
    write: (tx, decision) => {
      tx.set('target', { fingerprint: decision.operationFingerprint, grantId: permission.id, stopEpoch: permission.stopEpoch,
        runtimeSha: RT, deploymentId: scope.deploymentId, planRef: scope.planRef, changes, applications: decision.applications,
        record: { key: 'synthetic-application', clientId: who.identityKey, planId: scope.planRef.planId, state: 'APPLIED',
          prescriptionExerciseId: scope.pids[0], nextExposure: { week: 2, dayIndex: 0 },
          confirmation: { schema: 'vdsen-decision-confirmation-v1',
            windowStartsAt: new Date(permission.window.from).toISOString(), windowEndsAt: new Date(permission.window.to).toISOString(),
            committedAt: admin.firestore.FieldValue.serverTimestamp() } } });
      return { identity: decision.operationFingerprint };
    },
  };
  return { ledger, req, effect, store, judge,
    readback: key => store.transact(tx => tx.get(key)),
    replace: (key, value) => db.collection(collection).doc(key).set({ v: value }) };
}

test('T965 emulator persists an individual change once and rechecks STOP before giving it standing', async () => {
  const s = await prepared();
  assert.equal((await s.ledger.reserve(s.req, who)).allow, true);
  const parallel = await Promise.all([s.ledger.execute(s.req, who, s.effect), s.ledger.execute(s.req, who, s.effect)]);
  assert.equal(parallel.filter(result => result.allow).length, 1);
  assert.ok(parallel.some(result => result.reasons.includes('ALREADY_APPLIED')));
  assert.deepEqual(await s.ledger.confirm(s.req.requestId, who), { usable: true, state: 'CONFIRMED', reasons: [] });
  const target = await s.readback('target');
  assert.equal(target.applications, 1);
  assert.equal(typeof target.record.confirmation.committedAt.toMillis, 'function');
  assert.equal((await s.store.transact(tx => s.judge(tx, 'CONSUME', target))).allow, true);

  await s.replace('authority:stop', { stopped: true, epoch: 11 });
  const stopped = await s.store.transact(tx => s.judge(tx, 'CONSUME', target));
  assert.equal(stopped.allow, false);
  assert.ok(stopped.details.includes('STOP_ACTIVE'));
  assert.deepEqual(await s.readback('target'), target);
});

test('T965 emulator refuses a reserved change after the plan revision is replaced', async () => {
  const s = await prepared();
  assert.equal((await s.ledger.reserve(s.req, who)).allow, true);
  await s.replace('plan:' + who.identityKey, { ...s.req.planRef, revision: s.req.planRef.revision + 1 });
  const result = await s.ledger.execute(s.req, who, s.effect);
  assert.equal(result.state, 'ABORTED');
  assert.equal(result.allow, false);
  assert.equal(await s.readback('target'), undefined);
  assert.equal((await s.readback('reservation:' + s.req.grantId)).opKey, null);
  assert.equal((await s.ledger.history(s.req.requestId, who)).state, 'ABORTED');
});
