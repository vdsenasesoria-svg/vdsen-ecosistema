'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyTriggerOutcome: c, CLASSES } = require('../api/_triggerOutcome.js');

test('T1145 every known engine status maps to one of the ten classes; evidence is never discarded', () => {
  const known = ['MATERIALIZED', 'NO_CHANGE', 'DUPLICATE', 'ALREADY_PROCESSED', 'DISARMED', 'OUT_OF_ALLOWLIST', 'OUT_OF_CANARY', 'OUT_OF_NUMERIC_PILOT', 'PLAN_MISMATCH', 'SOURCE_INVALID', 'INACTIVE_CLIENT', 'NOT_ELIGIBLE',
    'NO_VERIFIABLE_APP_USAGE', 'AWAITING_FIRST_ACTIVITY', 'NEW_CLIENT_AWAITING_FIRST_ACTIVITY', 'NEEDS_VERIFIED_ACTIVITY', 'NO_TEMPORAL_EVIDENCE', 'SAFETY_HOLD', 'READ_FAILED', 'STARTS_READ_FAILED'];
  for (const s of known) { const r = c({ httpStatus: 200, engineStatus: s }); assert.ok(CLASSES.includes(r.class), s); assert.equal(r.evidenceDiscarded, false, s); }
});
test('T1145 lack of authority waits (bounded) and a closed STOP/fence is distinguished; neither is success or permanent', () => {
  for (const s of ['DISARMED', 'OUT_OF_ALLOWLIST', 'OUT_OF_CANARY', 'OUT_OF_NUMERIC_PILOT']) assert.equal(c({ httpStatus: 200, engineStatus: s }).class, 'WAITING_FOR_AUTHORITY');
  assert.equal(c({ httpStatus: 200, engineStatus: 'OUT_OF_NUMERIC_PILOT', authorityDetail: 'STOP_OR_CONTROL_MISSING' }).class, 'BLOCKED_BY_STOP');
  assert.equal(c({ httpStatus: 200, engineStatus: 'OUT_OF_NUMERIC_PILOT', authorityDetail: 'FENCE_CLOSED_OR_REVOKED' }).class, 'BLOCKED_BY_STOP');
  assert.equal(c({ httpStatus: 200, engineStatus: 'OUT_OF_ALLOWLIST', authorityDetail: 'DYNAMIC_SOURCE_ABSENT' }).class, 'WAITING_FOR_AUTHORITY');
  for (const s of ['WAITING_FOR_AUTHORITY', 'BLOCKED_BY_STOP']) assert.ok(c({ engineStatus: s === 'BLOCKED_BY_STOP' ? 'OUT_OF_NUMERIC_PILOT' : 'DISARMED', authorityDetail: s === 'BLOCKED_BY_STOP' ? 'STOP_ACTIVE' : undefined, httpStatus: 200 }).retryAfterSeconds >= 300, 'spaced, never a tight loop');
});
test('T1145 retries are never tight: nothing asks again in under 30 s, and "nothing can change" classes never ask again', () => {
  for (const r of [c({ httpStatus: 500 }), c({ httpStatus: 429 }), c({ httpStatus: 200, engineStatus: 'READ_FAILED' }), c({ httpStatus: 200, engineStatus: 'SAFETY_HOLD' })]) assert.ok(r.retryAfterSeconds >= 30);
  for (const s of ['MATERIALIZED', 'NO_CHANGE', 'DUPLICATE', 'PLAN_MISMATCH', 'SOURCE_INVALID']) assert.equal(c({ httpStatus: 200, engineStatus: s }).retryAfterSeconds, 0, s);
  assert.equal(c({ httpStatus: 200, engineStatus: 'MATERIALIZED' }).loopable, false);
});
test('T1145 HTTP errors and unknown answers', () => {
  assert.equal(c({ httpStatus: 401 }).class, 'RECOVERABLE_ERROR'); assert.equal(c({ httpStatus: 503 }).class, 'RECOVERABLE_ERROR');
  assert.equal(c({ httpStatus: 400 }).class, 'PERMANENT_ERROR'); assert.equal(c({ httpStatus: 404 }).class, 'PERMANENT_ERROR');
  assert.equal(c({ httpStatus: 200, engineStatus: 'SOMETHING_NEW' }).class, 'RECOVERABLE_ERROR', 'unknown is neither success nor permanent');
  assert.equal(c({}).class, 'RECOVERABLE_ERROR');
});
