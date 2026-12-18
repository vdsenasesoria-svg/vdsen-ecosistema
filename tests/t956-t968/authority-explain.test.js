'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const stop = require('../../api/_stopControl.js');
const temporal = require('../../scripts/pilot/authority-grant.cjs');
const { evaluateIndividual } = require('../../scripts/engine-validation/individual-authority.cjs');
const { explain } = require('../../scripts/engine-validation/explain.cjs');
const { grant, request, who, RT, T0, HOUR } = require('../helpers/t906-authority-fixture.js');
const until = T0 + HOUR;
const iso = n => new Date(n).toISOString();

function scenario() {
  const g = grant({ stage: 4, permissions: ['EVALUATE', 'MATERIALIZE', 'APPLY_NUMERIC'], window: { from: T0, to: until } });
  const context = { environment: 'emulator', projectId: 'demo-vdsen-rehearsal', emulatorHost: '127.0.0.1:12345',
    now: T0, principal: who, stop: { stopped: false, epoch: 10 }, runtimeSha: RT, numericApplyGlobal: true,
    membership: ['synthetic-a', 'synthetic-b'], cohort: { id: 'cohort-x', generation: 33, open: true, members: ['synthetic-a'] },
    plan: g.planRef, goal: 'hypertrophy', deploymentId: 'synthetic-deployment', loadUnit: 'KG' };
  const scope = { schema: 'vdsen-individual-rehearsal-v1', identityKey: who.identityKey, grantId: g.id, stage: 2,
    deploymentId: context.deploymentId, planRef: g.planRef, goal: context.goal, loadUnit: 'KG', pids: ['synthetic-pid'], limits: { LOAD: 2.5 } };
  const change = { pid: 'synthetic-pid', dimension: 'LOAD', previous: 100, value: 102.5, unit: 'KG' };
  return { scope, grant: g, context, request: request({ operation: { week: 2, day: 0, changes: [change] } }), action: 'APPLY_NUMERIC' };
}

const cases = [
  ['before', c => { c.context.now--; }, 'GRANT_NOT_YET'],
  ['expiry', c => { c.context.now = until; }, 'GRANT_EXPIRED'],
  ['epoch rollover', c => { c.context.stop.epoch++; }, 'STOP_EPOCH_MISMATCH'],
  ['stopped', c => { c.context.stop.stopped = true; }, 'STOP_ACTIVE'],
  ['runtime drift', c => { c.context.runtimeSha = 'b'.repeat(40); }, 'RUNTIME_MISMATCH'],
  ['generation drift', c => { c.context.cohort.generation++; }, 'COHORT_GENERATION'],
  ['revocation at the instant', c => { c.grant.revokedAt = T0; }, 'GRANT_REVOKED'],
  ['wrong subject in same membership', c => { c.context.principal = { identityKey: 'synthetic-b' }; }, 'SCOPE_IDENTITY'],
  ['numeric switch', c => { c.context.numericApplyGlobal = false; }, 'NUMERIC_GLOBAL_OFF'],
];
for (const [name, change, reason] of cases) test(name, () => {
  const config = scenario();
  change(config);
  const result = evaluateIndividual(config);
  assert.equal(result.allow, false);
  assert.ok(result.details.includes(reason), JSON.stringify(result));
});

test('an individual at the exact start can rehearse a bounded operation', () => {
  const cfg = scenario();
  const result = evaluateIndividual(cfg);
  assert.equal(result.allow, true);
  assert.equal(result.productionEffect, false);
  assert.equal(result.operationFingerprint, evaluateIndividual(cfg).operationFingerprint);
  cfg.request.operation.changes[0].value = 101;
  assert.notEqual(result.operationFingerprint, evaluateIndividual(cfg).operationFingerprint);
  cfg.request.operation.changes[0].value = 103;
  assert.equal(evaluateIndividual(cfg).reason, 'INDIVIDUAL_LIMIT');
});

test('deployment, PID and one-member lane are checked separately', () => {
  for (const [change, reason] of [
    [c => { c.context.deploymentId = 'synthetic-other'; }, 'INDIVIDUAL_BINDING'],
    [c => { c.request.operation.changes[0].pid = 'synthetic-other'; }, 'INDIVIDUAL_LIMIT'],
    [c => { c.context.cohort.members.push('synthetic-b'); }, 'INDIVIDUAL_LANE_MEMBERSHIP'],
    [c => { c.context.emulatorHost = 'example.com:8080'; }, 'ISOLATED_CONTEXT_REQUIRED'],
    [c => { c.scope.stage = 1; }, 'INDIVIDUAL_STAGE'],
  ]) {
    const cfg = scenario(); change(cfg);
    assert.equal(evaluateIndividual(cfg).reason, reason);
  }
});

test('stage 0 evaluates, stage 1 materializes and stage 4 requires continuity evidence', () => {
  const cfg = scenario();
  cfg.scope.stage = 0; cfg.action = 'EVALUATE'; cfg.request.kind = 'EVALUATE'; cfg.request.operation.changes = [];
  assert.equal(evaluateIndividual(cfg).allow, true);
  cfg.scope.stage = 1; cfg.action = 'MATERIALIZE'; cfg.request.kind = 'MATERIALIZE';
  assert.equal(evaluateIndividual(cfg).allow, true);
  const continuing = scenario();
  continuing.scope.stage = 4; continuing.action = 'CONTINUE';
  assert.equal(evaluateIndividual(continuing).reason, 'CONTINUITY_NOT_VERIFIED');
  continuing.context.continuityVerified = true;
  assert.equal(evaluateIndividual(continuing).allow, true);
});

test('a materialized decision and a late commit cannot be consumed', () => {
  const cfg = scenario();
  cfg.scope.stage = 3; cfg.action = 'CONSUME';
  cfg.confirmation = { grantId: cfg.grant.id, stopEpoch: cfg.context.stop.epoch, runtimeSha: cfg.context.runtimeSha,
    deploymentId: cfg.context.deploymentId, planRef: cfg.request.planRef, changes: cfg.request.operation.changes,
    record: { key: 'synthetic-operation', clientId: who.identityKey, planId: cfg.request.planRef.planId,
      state: 'PENDING', prescriptionExerciseId: 'synthetic-pid', nextExposure: { week: 2, dayIndex: 0 },
      confirmation: { schema: 'vdsen-decision-confirmation-v1', windowStartsAt: iso(T0), windowEndsAt: iso(until),
        committedAt: { seconds: T0 / 1000, nanoseconds: 0 } } },
  };
  assert.equal(evaluateIndividual(cfg).reason, 'CONFIRMATION_NOT_USABLE');
  cfg.confirmation.record.state = 'APPLIED';
  assert.equal(evaluateIndividual(cfg).allow, true);
  cfg.confirmation.record.confirmation.committedAt.seconds = until / 1000;
  assert.equal(evaluateIndividual(cfg).reason, 'CONFIRMATION_NOT_USABLE');
});

test('real STOP closes before start, at expiry, on another cohort or for another deployment', () => {
  const doc = { enabled: true, stopped: false, stopEpoch: 10, runtimeSha: RT, deploymentId: 'synthetic-deployment',
    releaseScope: { cohortId: 'cohort-01', windowOperationId: 'synthetic-window', startsAt: iso(T0), expiresAt: iso(until) } };
  const runtime = { sha: RT, deploymentId: 'synthetic-deployment' };
  assert.equal(stop.stopOpen(doc, T0 - 1, 'cohort-01', runtime), false);
  assert.equal(stop.stopOpen(doc, T0, 'cohort-01', runtime), true);
  assert.equal(stop.stopOpen(doc, until, 'cohort-01', runtime), false);
  assert.equal(stop.stopOpen(doc, T0, 'cohort-02', runtime), false);
  assert.equal(stop.stopOpen(doc, T0, 'cohort-01', { ...runtime, deploymentId: 'synthetic-other' }), false);
  assert.equal(stop.temporaryWindowBound(doc, { mode: 'TEMPORARY', windowOperationId: 'synthetic-old' }, 'cohort-01'), false);
  assert.equal(stop.canCommit([stop.releaseDeadline(doc)], until - 5000), false);
  const legacy = scenario();
  assert.equal(temporal.decide(legacy.grant, legacy.request, legacy.context).allow, true);
});

test('explanation is bounded to recorded reasons and keeps raw and resolved magnitudes separate', () => {
  const record = { state: 'PENDING', revision: 1, clientId: 'synthetic-private', reasonCode: 'MAGNITUDE_POLICY_MISSING',
    source: { week: 1, dayIndex: 0 }, magnitude: { ruleId: 'DP', direction: 'UP', directionConsistency: 'CONSISTENT',
      evidence: { week: 1, dayIndex: 0, repsExecuted: 12, rirObserved: 1, unit: 'KG' },
      candidates: [{ dimension: 'LOAD', previousValue: 100, rawCandidate: 102.5, finalCandidate: null }],
      reasonCodes: ['EQUIPMENT_INCREMENT_POLICY_MISSING', 'synthetic-sensitive-token'] } };
  const result = explain(record);
  assert.equal(result.outcome, 'PENDING');
  assert.equal(result.audit.proposal.proposed, 102.5);
  assert.equal(result.audit.proposal.resolved, null);
  assert.ok(!JSON.stringify(result).includes('synthetic-'));
  record.magnitude.evidence.dayIndex = 4;
  assert.equal(explain(record).audit.proposal, null);
  assert.equal(explain({}).outcome, 'INDETERMINATE');
});
