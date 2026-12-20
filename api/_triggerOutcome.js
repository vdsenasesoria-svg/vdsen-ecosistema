'use strict';
// T1145: one safe classification of what happened to a progression trigger. Pure, no I/O, no authority. A denial for lack of authority is NEVER a reason to discard
// persisted evidence: the evidence lives in the logbook; the trigger is only a request to evaluate it, and a later authorized pass (sweep) evaluates it.
const CLASSES = ['SUCCESS', 'NO_CHANGE', 'DUPLICATE', 'DEFERRED', 'WAITING_FOR_AUTHORITY', 'BLOCKED_BY_STOP', 'STALE', 'REJECTED', 'RECOVERABLE_ERROR', 'PERMANENT_ERROR'];
const BY_ENGINE = {
  MATERIALIZED: 'SUCCESS', NO_CHANGE: 'NO_CHANGE', DUPLICATE: 'DUPLICATE', ALREADY_PROCESSED: 'DUPLICATE',
  DISARMED: 'WAITING_FOR_AUTHORITY', OUT_OF_ALLOWLIST: 'WAITING_FOR_AUTHORITY', OUT_OF_CANARY: 'WAITING_FOR_AUTHORITY', OUT_OF_NUMERIC_PILOT: 'WAITING_FOR_AUTHORITY',
  PLAN_MISMATCH: 'STALE',
  SOURCE_INVALID: 'REJECTED', INACTIVE_CLIENT: 'REJECTED', NOT_ELIGIBLE: 'REJECTED',
  NO_VERIFIABLE_APP_USAGE: 'DEFERRED', AWAITING_FIRST_ACTIVITY: 'DEFERRED', NEW_CLIENT_AWAITING_FIRST_ACTIVITY: 'DEFERRED', NEEDS_VERIFIED_ACTIVITY: 'DEFERRED', NO_TEMPORAL_EVIDENCE: 'DEFERRED', SAFETY_HOLD: 'DEFERRED',
  READ_FAILED: 'RECOVERABLE_ERROR', STARTS_READ_FAILED: 'RECOVERABLE_ERROR'
};
// Authority detail (executor side): which control closed the gate.
const STOP_DETAILS = new Set(['STOP_OR_CONTROL_MISSING', 'FENCE_CLOSED_OR_REVOKED', 'STOP_ACTIVE']);
// Seconds before the SAME client should ask again. 0 = do not ask again for this evidence (nothing new can change it).
const RETRY_AFTER = { SUCCESS: 0, NO_CHANGE: 0, DUPLICATE: 0, DEFERRED: 900, WAITING_FOR_AUTHORITY: 300, BLOCKED_BY_STOP: 300, STALE: 0, REJECTED: 0, RECOVERABLE_ERROR: 30, PERMANENT_ERROR: 0 };

function classifyTriggerOutcome({ httpStatus, engineStatus, authorityDetail } = {}) {
  let cls;
  if (Number.isInteger(httpStatus) && httpStatus >= 400) {
    cls = (httpStatus === 401 || httpStatus === 403 || httpStatus === 408 || httpStatus === 429 || httpStatus >= 500) ? 'RECOVERABLE_ERROR' : 'PERMANENT_ERROR';
  } else if (typeof engineStatus === 'string' && Object.prototype.hasOwnProperty.call(BY_ENGINE, engineStatus)) {
    cls = BY_ENGINE[engineStatus];
    if (cls === 'WAITING_FOR_AUTHORITY' && STOP_DETAILS.has(authorityDetail)) cls = 'BLOCKED_BY_STOP';
  } else cls = 'RECOVERABLE_ERROR'; // an unknown answer is never treated as a processed result nor as permanent
  return { class: cls, retryAfterSeconds: RETRY_AFTER[cls], evidenceDiscarded: false, loopable: RETRY_AFTER[cls] > 0 };
}

module.exports = { classifyTriggerOutcome, CLASSES };
