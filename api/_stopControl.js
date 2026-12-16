'use strict';
// T907/T909: the one reading of STOP for everything the engine does. A release bound to a temporary window dies by itself:
// past its end (or before its start, or for another cohort) STOP is in force, whether or not anybody re-engaged it,
// any watcher is alive or any terminal is open. Server time only.
var COHORT = /^cohort-(0[1-9]|10)$/;
var ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
var MAX_SCOPE_MS = 24 * 3600 * 1000;
// Firestore cannot make a commit conditional on time. The deciding instant is therefore the last reading of the server
// clock taken inside the transaction, after its reads and before its writes are queued. A bound release stops accepting
// new writes this long before its end, which is the room the commit has to land inside it. Other fences (release list,
// cohort window) keep their own meaning: open while the clock is before their end.
var COMMIT_GUARD_MS = 5 * 1000;
var CLOSED_CODE = 'WINDOW_CLOSED_BEFORE_COMMIT';

function instant(now) { return typeof now === 'number' ? now : Date.parse(now); }

// undefined: the release is not bound to a window. null: it is, and the binding cannot be trusted (closed).
function boundScope(stop) {
  var scope = stop ? stop.releaseScope : undefined;
  if (scope === undefined || scope === null) return undefined;
  if (typeof scope !== 'object' || !COHORT.test(scope.cohortId || '') || !ISO_UTC.test(scope.startsAt || '') ||
      !ISO_UTC.test(scope.expiresAt || '') || !Number.isSafeInteger(stop.stopEpoch) || stop.stopEpoch < 0) return null;
  var from = Date.parse(scope.startsAt), to = Date.parse(scope.expiresAt);
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from) || to - from > MAX_SCOPE_MS) return null;
  return { cohortId: scope.cohortId, windowOperationId: scope.windowOperationId, from: from, to: to };
}

function inside(scope, now) { var at = instant(now); return Number.isFinite(at) && at >= scope.from && at < scope.to; }

// A bound release says nothing about a caller that does not name its cohort: omitting it never widens the window.
function scopeAllows(stop, now, cohortId) {
  var scope = boundScope(stop);
  if (scope === undefined) return true;
  return !!scope && scope.cohortId === cohortId && inside(scope, now);
}

function released(stop) { return !!stop && stop.enabled === true && stop.stopped === false; }

// Open only when explicitly released and, for a bound release, inside its window, for its cohort and on the runtime it was issued for.
function stopOpen(stop, now, cohortId, runtime) {
  if (!released(stop) || !scopeAllows(stop, now, cohortId)) return false;
  if (runtime && boundScope(stop) && (stop.runtimeSha !== runtime.sha || stop.deploymentId !== runtime.deploymentId)) return false;
  return true;
}

// The fleet-level question ("is anything released right now?"), for callers that then filter cohort by cohort.
function anyCohortReleased(stop, now) {
  var scope = boundScope(stop);
  return released(stop) && (scope === undefined || (!!scope && inside(scope, now)));
}

// Past its end, a bound release is still written as released until somebody engages STOP. This tells that apart.
function releaseLapsed(stop, now) {
  var scope = boundScope(stop), at = instant(now);
  return released(stop) && scope !== undefined && (scope === null || (Number.isFinite(at) && at >= scope.to));
}

// A cohort on a TEMPORARY window operates only under a release bound to that very window.
function temporaryWindowBound(stop, windowState, cohortId) {
  if (!windowState || windowState.mode !== 'TEMPORARY') return true;
  var scope = boundScope(stop);
  return !!scope && scope.cohortId === cohortId && scope.windowOperationId === windowState.windowOperationId;
}

// The last instant at which a bound release still admits queuing a write.
function releaseDeadline(stop) {
  var scope = boundScope(stop);
  if (scope === undefined) return undefined;
  return scope ? new Date(scope.to - COMMIT_GUARD_MS).toISOString() : 'UNREADABLE';
}

// true while the clock is before every bound that exists. A bound that cannot be read is closed.
function canCommit(expiries, now) {
  var at = instant(now);
  if (!Number.isFinite(at)) return false;
  return expiries.every(function(value) {
    if (value === undefined || value === null) return true;
    var end = Date.parse(value);
    return Number.isFinite(end) && at < end;
  });
}

// The same transaction, refusing to queue a write once a bound has been reached. The throw aborts the whole
// transaction, so nothing of it is committed. `bounds` may keep growing while the transaction reads.
function guardTransaction(tx, bounds, clock) {
  function check() {
    // Nothing bounds this transaction: the clock is not consulted.
    if (bounds.every(function(value) { return value === undefined || value === null; }) || canCommit(bounds, clock())) return;
    var error = new Error(CLOSED_CODE);
    error.code = CLOSED_CODE;
    throw error;
  }
  var guarded = {
    get: function() { return tx.get.apply(tx, arguments); },
    set: function() { check(); return tx.set.apply(tx, arguments); },
  };
  ['update', 'create', 'delete'].forEach(function(name) {
    if (typeof tx[name] === 'function') guarded[name] = function() { check(); return tx[name].apply(tx, arguments); };
  });
  if (typeof tx.getAll === 'function') guarded.getAll = function() { return tx.getAll.apply(tx, arguments); };
  return guarded;
}

module.exports = {
  COMMIT_GUARD_MS: COMMIT_GUARD_MS,
  WINDOW_CLOSED: CLOSED_CODE,
  stopOpen: stopOpen,
  scopeAllows: scopeAllows,
  anyCohortReleased: anyCohortReleased,
  releaseLapsed: releaseLapsed,
  temporaryWindowBound: temporaryWindowBound,
  releaseDeadline: releaseDeadline,
  canCommit: canCommit,
  guardTransaction: guardTransaction,
};
