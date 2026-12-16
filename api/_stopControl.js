'use strict';
// T907: the one reading of STOP for everything the engine does. A release bound to a temporary window dies by itself:
// past its end (or before its start, or for another cohort) STOP is in force, whether or not anybody re-engaged it,
// any watcher is alive or any terminal is open. Server time only.
function scopeAllows(stop, now, cohortId) {
  var scope = stop && stop.releaseScope;
  if (scope === undefined || scope === null) return true;
  var at = typeof now === 'number' ? now : Date.parse(now);
  var from = Date.parse(scope.startsAt), to = Date.parse(scope.expiresAt);
  if (!Number.isFinite(at) || !Number.isFinite(from) || !Number.isFinite(to) || !(at >= from && at < to)) return false;
  return cohortId === undefined || scope.cohortId === cohortId;
}

// Open only when explicitly released and, for a bound release, inside its window.
function stopOpen(stop, now, cohortId) {
  return !!stop && stop.enabled === true && stop.stopped === false && scopeAllows(stop, now, cohortId);
}

module.exports = { stopOpen: stopOpen, scopeAllows: scopeAllows };
