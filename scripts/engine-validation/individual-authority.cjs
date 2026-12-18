'use strict';
const { createHash } = require('node:crypto');
const { decide, fingerprint, canonical } = require('../../scripts/pilot/authority-grant.cjs');
const { decisionStanding } = require('../../assets/progression-auto-apply-shadow.js');

const MIN_STAGE = Object.freeze({ EVALUATE: 0, MATERIALIZE: 1, APPLY_NUMERIC: 2, CONSUME: 3, CONTINUE: 4 });
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const refuse = reason => ({ allow: false, reason });
const equal = (a, b) => canonical(a) === canonical(b);

function evaluateIndividual({ scope, grant, context, request, action, confirmation = null } = {}) {
  if (!context || context.environment !== 'emulator' || !/^demo-[a-z0-9-]+$/.test(context.projectId || '') ||
      !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(context.emulatorHost || '') ||
      Number(context.emulatorHost.split(':')[1]) > 65535) return refuse('ISOLATED_CONTEXT_REQUIRED');
  if (!scope || scope.schema !== 'vdsen-individual-rehearsal-v1' ||
      !Number.isInteger(scope.stage) || scope.stage < 0 || scope.stage > 4 ||
      !id(scope.identityKey) || !id(scope.grantId) || !id(scope.deploymentId) ||
      !['strength', 'hypertrophy', 'recomposition'].includes(scope.goal) ||
      !Array.isArray(scope.pids) || !scope.pids.length || !scope.pids.every(id) ||
      new Set(scope.pids).size !== scope.pids.length || !scope.limits ||
      Object.keys(scope.limits).length === 0 ||
      !Object.entries(scope.limits).every(([key, n]) => ['LOAD', 'REPS', 'REST', 'SETS'].includes(key) &&
        Number.isFinite(n) && n > 0 && (key === 'LOAD' || Number.isSafeInteger(n)))) return refuse('INDIVIDUAL_SCOPE');
  if (!Object.hasOwn(MIN_STAGE, action) || scope.stage < MIN_STAGE[action]) return refuse('INDIVIDUAL_STAGE');
  if (!grant || scope.grantId !== grant.id || scope.identityKey !== grant.subject?.identityKey ||
      !equal(scope.planRef, grant.planRef) || scope.goal !== context.goal ||
      scope.deploymentId !== context.deploymentId || scope.loadUnit !== context.loadUnit ||
      !['KG', 'LB'].includes(scope.loadUnit)) return refuse('INDIVIDUAL_BINDING');
  // The grant names a one-member rehearsal lane. Global roster membership alone grants no authority.
  if (!equal(context.cohort?.members, [scope.identityKey])) return refuse('INDIVIDUAL_LANE_MEMBERSHIP');
  const kind = action === 'CONSUME' || action === 'CONTINUE' ? 'APPLY_NUMERIC' : action;
  if (request?.kind !== kind) return refuse('INDIVIDUAL_KIND');
  const decision = decide(grant, request, context);
  if (!decision.allow) return { ...refuse('BASE_AUTHORITY'), details: decision.reasons };
  const changes = request.operation.changes;
  if (kind !== 'APPLY_NUMERIC' && changes.length !== 0) return refuse('OBSERVATION_ONLY');
  const seen = new Set();
  for (const change of changes) {
    if (!change || !scope.pids.includes(change.pid) || !Object.hasOwn(scope.limits, change.dimension) ||
        !Number.isFinite(change.previous) || !Number.isFinite(change.value) ||
        change.previous < 0 || change.value <= 0 || change.previous === change.value ||
        Math.abs(change.value - change.previous) > scope.limits[change.dimension] ||
        (change.dimension === 'LOAD' ? change.unit !== scope.loadUnit
          : change.unit !== undefined || !Number.isSafeInteger(change.previous) || !Number.isSafeInteger(change.value))) {
      return refuse('INDIVIDUAL_LIMIT');
    }
    const key = JSON.stringify([change.pid, change.dimension]);
    if (seen.has(key)) return refuse('INDIVIDUAL_DUPLICATE_TARGET');
    seen.add(key);
  }
  if (action === 'CONTINUE' && context.continuityVerified !== true) return refuse('CONTINUITY_NOT_VERIFIED');
  if (action === 'CONSUME') {
    const { week, day } = request.operation;
    const record = confirmation?.record;
    const bound = confirmation?.grantId === grant.id && confirmation?.stopEpoch === context.stop.epoch &&
      confirmation?.runtimeSha === context.runtimeSha && confirmation?.deploymentId === context.deploymentId &&
      equal(confirmation?.planRef, request.planRef) && record?.clientId === scope.identityKey &&
      record.planId === request.planRef.planId && record.state === 'APPLIED' &&
      id(record.key) && record.nextExposure?.week === week && record.nextExposure?.dayIndex === day &&
      changes.length === 1 && changes[0].pid === record.prescriptionExerciseId &&
      equal(confirmation?.changes, changes) && decisionStanding(record) === 'CONFIRMED';
    if (!bound) return refuse('CONFIRMATION_NOT_USABLE');
  }
  const requestFingerprint = fingerprint(scope.identityKey, request);
  const operationFingerprint = createHash('sha256')
    .update(canonical([action, scope, requestFingerprint, confirmation?.record?.key || null])).digest('hex');
  return { allow: true, action, operationFingerprint, productionEffect: false };
}

module.exports = { evaluateIndividual };
