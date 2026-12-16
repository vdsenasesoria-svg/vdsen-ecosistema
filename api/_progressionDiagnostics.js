'use strict';
const { randomUUID } = require('node:crypto');

const GRPC_CATEGORY = { 3: 'INVALID_ARGUMENT', 4: 'DEADLINE', 5: 'NOT_FOUND', 7: 'PERMISSION_DENIED', 9: 'FAILED_PRECONDITION', 10: 'CONTENTION', 14: 'UNAVAILABLE', 16: 'UNAUTHENTICATED' };
const STRING_CATEGORY = { aborted: 'CONTENTION', unavailable: 'UNAVAILABLE', 'deadline-exceeded': 'DEADLINE', 'permission-denied': 'PERMISSION_DENIED', 'not-found': 'NOT_FOUND', 'invalid-argument': 'INVALID_ARGUMENT', 'failed-precondition': 'FAILED_PRECONDITION', unauthenticated: 'UNAUTHENTICATED' };
function errorCategoryOf(e) {
  const code = e && e.code;
  if (typeof code === 'number' && Object.hasOwn(GRPC_CATEGORY, code)) return GRPC_CATEGORY[code];
  if (typeof code === 'string' && Object.hasOwn(STRING_CATEGORY, code)) return STRING_CATEGORY[code];
  const name = e && e.name;
  if (name === 'TypeError' || name === 'ReferenceError' || name === 'RangeError') return 'CODE_' + name.replace('Error', '').toUpperCase();
  return 'PROCESSING';
}
const ERROR_CATEGORIES = new Set([
  ...Object.values(GRPC_CATEGORY), 'CODE_TYPE', 'CODE_REFERENCE', 'CODE_RANGE', 'PROCESSING',
  'ACTIVE_PLAN_MISMATCH', 'PLAN_EVIDENCE_MISMATCH', 'AUTHORIZATION_BINDING_MISMATCH',
  'DUPLICATE_COHORT_MEMBERSHIP', 'AUTHORIZATION_FLAG_INVALID', 'COHORT_CAP_VIOLATED', 'V2_REQUEST_FAILED', 'V2_STOP_ACTIVE', 'V2_REQUEST_LOCK_NOT_OWNED',
  'V2_REQUEST_BINDING_INVALID', 'V2_REQUEST_PIDS_MISMATCH', 'V2_TIME_EXPIRED',
  'CONCURRENT_RENEWAL_IN_PROGRESS', 'OPERATION_ALREADY_EXISTS', 'COMMERCIAL_ROSTER_UNAVAILABLE',
  'COMMERCIAL_ROSTER_MISSING', 'COMMERCIAL_ROSTER_INVALID', 'COMMERCIAL_ROSTER_INVALID_SCHEMA',
  'COMMERCIAL_ROSTER_PROJECT_MISMATCH', 'COMMERCIAL_ROSTER_UNAPPROVED', 'COMMERCIAL_ROSTER_INVALID_CONFIRMED_AT',
  'COMMERCIAL_ROSTER_EMPTY_ACTIVE_UIDS', 'COMMERCIAL_ROSTER_INVALID_UID', 'COMMERCIAL_ROSTER_DUPLICATE_ACTIVE_UID',
  'COMMERCIAL_ROSTER_INVALID_INACTIVE_UID', 'COMMERCIAL_ROSTER_DUPLICATE_INACTIVE_UID', 'COMMERCIAL_ROSTER_OVERLAP', 'COMMERCIAL_ROSTER_PIN_MISMATCH',
  'ACTIVE_PLAN_REQUIRED', 'OPERATION_SEARCH_INCOMPLETE', 'V2_DISCOVERY_CONTRACT_UNAVAILABLE', 'OPERATION_AMBIGUOUS',
  'LOG_EVIDENCE_MISMATCH', 'OPERATION_IDENTITY_INVALID', 'DISCOVERY_INCOMPATIBLE', 'ACTIVATION_STATUS_CONFLICT', 'IDENTITY_MISMATCH',
  'STOP_INCOMPLETE', 'POST_RENEWAL_VERIFY_FAILED', 'RENEWAL_EXECUTION_ERROR',
]);
const V2_REQUEST_DIAGNOSTIC_CATEGORIES = new Set([
  'V2_REQUEST_CLIENT_INVALID', 'V2_REQUEST_PLAN_INVALID', 'V2_REQUEST_WINDOW_INVALID',
]);
const PROGRESSION_STAGES = Object.freeze({
  MATERIALIZATION: 'MATERIALIZATION', APPLICATION: 'APPLICATION', CONSUMPTION: 'CONSUMPTION',
});
function isDiagnosticCategory(code) {
  return ERROR_CATEGORIES.has(code) || V2_REQUEST_DIAGNOSTIC_CATEGORIES.has(code);
}
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const NO_AUTHORITY = new Set(['DISARMED', 'OUT_OF_ALLOWLIST', 'OUT_OF_CANARY', 'OUT_OF_NUMERIC_PILOT']);
const NOT_EVALUABLE = new Set(['PLAN_MISMATCH', 'SOURCE_INVALID', 'UNSTARTED_MESOCYCLE', 'READ_FAILED']);
// T911: what a request ended in, as one fixed word, so received, refused, expired, lacking authority, new, unchanged
// and persisted can be told apart without reading any record.
function resultClassOf(trace) {
  const t = trace || {}, outcome = t.outcome || '', status = Number(t.httpStatus) || 200;
  if (outcome === 'WINDOW_CLOSED_BEFORE_COMMIT') return 'EXPIRED';
  if (NO_AUTHORITY.has(outcome)) return 'NO_AUTHORITY';
  if (status === 401 || status === 403) return 'REJECTED';
  if (status >= 500) return 'FAILED_RETRYABLE';
  if (status >= 400) return 'REJECTED';
  if (NOT_EVALUABLE.has(outcome)) return 'NOT_EVALUABLE';
  if (t.applied > 0 || t.consumed > 0) return 'PERSISTED';
  if (t.created > 0) return 'NEW_RECOMMENDATION_PENDING';
  if (outcome === 'MATERIALIZED') return 'PERSISTED';
  return 'NOTHING_NEW';
}

// One line per decision, without identities: what was answered and whether anything was granted. `planRef` is a prefix
// of the digest of the exercise identifiers, enough to follow a plan revision across requests.
function observedResponse(res, log, event = 'VDSEN_PLAN_ACTIVATION_SYNC') {
  let httpStatus = 200, target = res;
  return {
    setHeader(k, v) { if (typeof res.setHeader === 'function') res.setHeader(k, v); },
    status(code) { httpStatus = code; target = res.status(code) || res; return this; },
    json(body) {
      if (httpStatus < 400 && body && typeof body.status === 'string') {
        try {
          (log || console.info)(JSON.stringify({ event: event + '_OUTCOME', httpStatus, status: body.status,
            engineState: body.engineState || null, commercialAuthorized: body.commercialAuthorized === true,
            numericApplyAuthorized: body.numericApplyAuthorized === true, renewed: body.renewed === true,
            idempotent: body.idempotent === true, technicalReady: typeof body.technicalReady === 'boolean' ? body.technicalReady : null,
            pidCount: Number.isInteger(body.pidCount) ? body.pidCount : null,
            planRef: typeof body.pidsHash === 'string' ? body.pidsHash.slice(0, 12) : null }));
        } catch (_) { /* Diagnostics must never change a response. */ }
      }
      return target.json(body);
    },
  };
}

function activationReply(res, log, event = 'VDSEN_PLAN_ACTIVATION_SYNC') {
  const requestId = randomUUID();
  return (httpStatus, body, category) => {
    if (httpStatus === 409 || httpStatus === 500) {
      const code = category || body.errorCode || body.error;
      if (typeof res.setHeader === 'function') res.setHeader('x-vdsen-progression-request-id', requestId);
      const errorCategory = isDiagnosticCategory(code) ? code : (httpStatus === 500 ? 'PROCESSING' : event === 'VDSEN_PLAN_ACTIVATION_STATUS' ? 'ACTIVATION_STATUS_CONFLICT' : 'V2_REQUEST_FAILED');
      try { (log || console.info)(JSON.stringify({ event, requestId, httpStatus, errorCategory })); }
      catch (_) { /* Diagnostics must never change a response. */ }
    }
    return res.status(httpStatus).json(body);
  };
}

module.exports = { errorCategoryOf, ERROR_CATEGORIES, V2_REQUEST_DIAGNOSTIC_CATEGORIES, PROGRESSION_STAGES,
  isDiagnosticCategory, REQUEST_ID, resultClassOf, activationReply, observedResponse };
