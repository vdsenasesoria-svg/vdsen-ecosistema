'use strict';
// T1131: pre-flight lint of a temporary window contract. It reproduces the format rules the protected lane enforces so an incompatibility is found
// BEFORE a window starts (W3 lost a first release attempt to a reason that broke the STOP_REASON format). Pure, read-only, no I/O.
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const STOP_REASON = /^[A-Z0-9_]{8,80}$/;
const COHORT = /^cohort-(0[1-9]|10)$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MAX_WINDOW_MS = 120 * 60 * 1000;

function lintWindowContract(c = {}) {
  const problems = [];
  const bad = (code, detail) => problems.push(detail ? code + ':' + detail : code);
  if (!COHORT.test(c.cohortId || '')) bad('COHORT_INVALID');
  if (!ID.test(c.windowOperationId || '')) bad('WINDOW_OPERATION_ID_INVALID', 'letters, digits, _ and - only, max 80');
  if (!STOP_REASON.test(c.releaseReason || '')) bad('RELEASE_REASON_INVALID', 'uppercase letters, digits and _ only, 8-80 (no lowercase, no hyphen)');
  if (c.stopReason !== undefined && !STOP_REASON.test(c.stopReason)) bad('STOP_REASON_INVALID', 'uppercase letters, digits and _ only, 8-80');
  const s = ISO_UTC.test(c.startsAt || '') ? Date.parse(c.startsAt) : NaN, e = ISO_UTC.test(c.expiresAt || '') ? Date.parse(c.expiresAt) : NaN;
  if (!Number.isFinite(s)) bad('STARTS_AT_INVALID');
  if (!Number.isFinite(e)) bad('EXPIRES_AT_INVALID');
  if (Number.isFinite(s) && Number.isFinite(e)) {
    if (e <= s) bad('WINDOW_EMPTY');
    else if (e - s > MAX_WINDOW_MS) bad('WINDOW_TOO_LONG', 'max 120 minutes');
    if (c.activationDeadline !== undefined) {
      const d = ISO_UTC.test(c.activationDeadline) ? Date.parse(c.activationDeadline) : NaN;
      if (!Number.isFinite(d)) bad('ACTIVATION_DEADLINE_INVALID');
      else if (d <= s || d >= e) bad('ACTIVATION_DEADLINE_OUTSIDE_WINDOW');
    }
    if (c.releaseAt !== undefined && Date.parse(c.releaseAt) < s) bad('RELEASE_BEFORE_START');
  }
  if (c.expectedStopEpoch !== undefined && !(Number.isSafeInteger(c.expectedStopEpoch) && c.expectedStopEpoch >= 0)) bad('STOP_EPOCH_INVALID');
  return { ok: problems.length === 0, problems };
}

module.exports = { lintWindowContract, MAX_WINDOW_MS, STOP_REASON, ID };
