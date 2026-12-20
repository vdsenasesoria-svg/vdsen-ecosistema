/* T1345-T1352: equipment inventory contract + magnitude analysis.
 * Pure. Composes assets/progression-equipment-resolver.js (not modified) and never writes, applies or invents data.
 *
 * Contract of an inventory ENTRY (what the Coach/athlete confirms for ONE machine/implement; nothing is defaulted from a brand,
 * a gym or an equipment type):
 *   { entryId, label, equipmentType, loadBasis, unit, loadIncrement: {kind, step|barWeight+smallestPlate|loads, min, max},
 *     machineVariant?, updatedAt }
 * A PROFILE is a named, reusable set of entries ({profileId, name, entries:{entryId: entry}, updatedAt}).
 * loadBasis says WHAT NUMBER the athlete types, so a grid is only ever compared with loads of the same meaning:
 *   TOTAL | PER_SIDE | PER_DUMBBELL | PER_LIMB | ADDED_TO_BODYWEIGHT | ASSISTANCE | BALLAST
 * ASSISTANCE: less assistance is the progression, i.e. the progressing direction is DOWN.
 */
(function(root, factory) {
  var api = factory(typeof require === 'function' && typeof module === 'object' ? require('./progression-equipment-resolver.js') : root.VDSEN_EQUIPMENT_RESOLVER);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_MAGNITUDE_ANALYSIS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(resolver) {
  'use strict';

  var BASES = Object.freeze(['TOTAL', 'PER_SIDE', 'PER_DUMBBELL', 'PER_LIMB', 'ADDED_TO_BODYWEIGHT', 'ASSISTANCE', 'BALLAST']);
  var VERDICT = Object.freeze({
    APPLY: 'APPLY', NOT_REPRESENTABLE: 'NOT_REPRESENTABLE', EXCEEDS_POLICY: 'EXCEEDS_POLICY', NO_INVENTORY: 'NO_INVENTORY',
    INVENTORY_INVALID: 'INVENTORY_INVALID', BASIS_MISMATCH: 'BASIS_MISMATCH', UNIT_MISMATCH: 'UNIT_MISMATCH', NO_MOVE: 'NO_MOVE', INVALID_INPUT: 'INVALID_INPUT'
  });
  var ALTERNATIVE = Object.freeze({ KEEP_LOAD: 'KEEP_LOAD', PROGRESS_REPS: 'PROGRESS_REPS', WAIT_EVIDENCE: 'WAIT_EVIDENCE', REQUEST_REVIEW: 'REQUEST_REVIEW' });

  function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null); }
  function clean(n) { return Math.round(n * 1e6) / 1e6; }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  // ---- inventory contract --------------------------------------------------------------------------------------------
  function validateEntry(entry) {
    var problems = [];
    if (!entry || typeof entry !== 'object') return ['ENTRY_NOT_OBJECT'];
    if (typeof entry.entryId !== 'string' || !entry.entryId) problems.push('ENTRY_ID_MISSING');
    if (BASES.indexOf(entry.loadBasis) < 0) problems.push('LOAD_BASIS_INVALID');
    var unit = String(entry.unit || '').toUpperCase();
    if (unit !== 'KG' && unit !== 'LB') problems.push('UNIT_INVALID');
    if (typeof entry.updatedAt !== 'string' || !Number.isFinite(Date.parse(entry.updatedAt))) problems.push('UPDATED_AT_MISSING');
    var inc = entry.loadIncrement;
    if (!inc || typeof inc !== 'object') problems.push('LOAD_INCREMENT_MISSING');
    else {
      var meta = Object.assign({ source: 'COACH_CONFIGURED' }, inc, { unit: unit });
      var grid = resolver.describeGrid(meta, unit);
      if (!grid.ok) problems.push('LOAD_INCREMENT_' + grid.reason);
    }
    return problems;
  }
  function validateProfile(profile) {
    var problems = [];
    if (!profile || typeof profile !== 'object') return ['PROFILE_NOT_OBJECT'];
    if (typeof profile.profileId !== 'string' || !profile.profileId) problems.push('PROFILE_ID_MISSING');
    if (!profile.entries || typeof profile.entries !== 'object' || Array.isArray(profile.entries)) { problems.push('ENTRIES_MISSING'); return problems; }
    Object.keys(profile.entries).forEach(function(k) {
      var e = profile.entries[k];
      if (e && e.entryId !== k) problems.push('ENTRY_KEY_MISMATCH:' + k);
      validateEntry(e).forEach(function(p) { problems.push(k + ':' + p); });
    });
    return problems;
  }

  // ---- basis conversion (explicit, never guessed) ----------------------------------------------------------------------
  // total -> what the athlete types, for implements where the two differ and the conversion is arithmetic.
  function convertLoad(value, from, to, ctx) {
    ctx = ctx || {};
    var v = num(value);
    if (v === null) return null;
    if (from === to) return v;
    var bar = num(ctx.barWeight);
    if (from === 'TOTAL' && to === 'PER_SIDE') return bar === null || v < bar ? null : clean((v - bar) / 2);
    if (from === 'PER_SIDE' && to === 'TOTAL') return bar === null ? null : clean(bar + 2 * v);
    if (from === 'TOTAL' && to === 'PER_DUMBBELL') return clean(v / 2);
    if (from === 'PER_DUMBBELL' && to === 'TOTAL') return clean(v * 2);
    return null;
  }

  // ---- magnitude analysis ----------------------------------------------------------------------------------------------
  // input: { currentLoad, requestedLoad (the rule's mathematical candidate), direction 'UP'|'DOWN', unit, loggedBasis,
  //          entry (inventory entry or null), policy:{maxLoadPct, maxLoadAbs}, permitted:{keepLoad, progressReps, waitEvidence, review}, roundingMode }
  // The four magnitudes are kept apart:
  //   requested     what the rule asked for (mathematical candidate, unrounded)
  //   representable the nearest load the declared equipment can physically show in the direction asked
  //   applied       representable if (and only if) it respects the policy limit and moves the load the right way, else null
  function analyze(input) {
    input = input || {};
    var cur = num(input.currentLoad), req = num(input.requestedLoad), dir = input.direction;
    var out = { requested: req, mathematical: req, representable: null, applied: null, absoluteError: null, relativeError: null, appliedDelta: null,
      roundingReason: null, minimumIncrement: null, policyLimit: null, verdict: VERDICT.INVALID_INPUT, alternative: null, reasons: [], unit: input.unit || null };
    if (cur === null || cur < 0 || req === null || req <= 0 || (dir !== 'UP' && dir !== 'DOWN')) { out.reasons.push('INVALID_INPUT'); return out; }
    var entry = input.entry;
    if (!entry) { out.verdict = VERDICT.NO_INVENTORY; out.reasons.push('NO_INVENTORY_FOR_THIS_EXERCISE'); return chooseAlternative(out, input); }
    var bad = validateEntry(entry);
    if (bad.length) { out.verdict = VERDICT.INVENTORY_INVALID; out.reasons = bad; return chooseAlternative(out, input); }
    if (String(entry.unit).toUpperCase() !== String(input.unit || '').toUpperCase()) { out.verdict = VERDICT.UNIT_MISMATCH; out.reasons.push('UNIT_MISMATCH'); return chooseAlternative(out, input); }
    if (input.loggedBasis && input.loggedBasis !== entry.loadBasis) { out.verdict = VERDICT.BASIS_MISMATCH; out.reasons.push('LOGGED_BASIS_' + input.loggedBasis + '_VS_INVENTORY_' + entry.loadBasis); return chooseAlternative(out, input); }
    var meta = Object.assign({ source: 'COACH_CONFIGURED' }, entry.loadIncrement, { unit: String(entry.unit).toUpperCase() });
    var res = resolver.resolveLoad({ currentLoad: cur, desiredLoad: req, direction: dir, unit: input.unit, equipment: { equipmentId: entry.entryId, loadIncrement: meta }, roundingMode: input.roundingMode });
    out.roundingReason = res.roundingReason;
    // smallest physically possible move in the asked direction, whatever the rule asked for
    var step = resolver.resolveLoad({ currentLoad: cur, desiredLoad: dir === 'UP' ? cur + 1e-6 : Math.max(cur - 1e-6, 1e-6), direction: dir, unit: input.unit, equipment: { equipmentId: entry.entryId, loadIncrement: meta }, roundingMode: dir === 'UP' ? 'CEIL' : 'FLOOR' });
    if (step.resolutionState === 'RESOLVED') out.minimumIncrement = clean(Math.abs(step.delta));
    var limit = null, pct = num(input.policy && input.policy.maxLoadPct), abs = num(input.policy && input.policy.maxLoadAbs);
    if (pct !== null) limit = clean(cur * pct / 100);
    if (abs !== null) limit = limit === null ? abs : Math.min(limit, abs);
    out.policyLimit = limit;
    if (res.resolutionState !== 'RESOLVED') {
      out.verdict = res.resolutionState === 'DIRECTION_NOT_REALIZABLE' ? VERDICT.NO_MOVE : VERDICT.NOT_REPRESENTABLE;
      out.reasons = res.reasons.slice();
      if (res.resolutionState === 'DIRECTION_NOT_REALIZABLE' && res.delta === 0) out.reasons.push('REQUESTED_CHANGE_BELOW_HALF_GRID_STEP');
      return chooseAlternative(out, input);
    }
    out.representable = res.realizableLoad;
    out.absoluteError = clean(Math.abs(res.realizableLoad - req));
    out.relativeError = req > 0 ? clean(out.absoluteError / req) : null;
    var move = clean(Math.abs(res.realizableLoad - cur));
    if (limit !== null && move > limit + 1e-9) {
      // the nearest representable load overshoots the policy. Only the other side of the grid could still fit; never exceed the limit.
      var alt = resolver.resolveLoad({ currentLoad: cur, desiredLoad: dir === 'UP' ? cur + limit : Math.max(cur - limit, 1e-6), direction: dir, unit: input.unit, equipment: { equipmentId: entry.entryId, loadIncrement: meta }, roundingMode: dir === 'UP' ? 'FLOOR' : 'CEIL' });
      if (alt.resolutionState === 'RESOLVED' && Math.abs(alt.realizableLoad - cur) > 0 && Math.abs(alt.realizableLoad - cur) <= limit + 1e-9) {
        out.applied = alt.realizableLoad; out.appliedDelta = clean(alt.realizableLoad - cur); out.verdict = VERDICT.APPLY; out.roundingReason = 'LIMITED_BY_POLICY_' + alt.roundingReason;
        out.absoluteError = clean(Math.abs(alt.realizableLoad - req)); out.relativeError = clean(out.absoluteError / req);
        return out;
      }
      out.verdict = VERDICT.EXCEEDS_POLICY; out.reasons.push('SMALLEST_MOVE_EXCEEDS_POLICY_LIMIT');
      return chooseAlternative(out, input);
    }
    out.applied = res.realizableLoad; out.appliedDelta = clean(res.realizableLoad - cur); out.verdict = VERDICT.APPLY;
    return out;
  }

  // Alternatives exist only where the caller says they are allowed; the order is the least intrusive first. Nothing is applied.
  function chooseAlternative(out, input) {
    var p = input.permitted || {};
    if (p.waitEvidence && (out.verdict === VERDICT.NO_INVENTORY || out.verdict === VERDICT.INVENTORY_INVALID)) out.alternative = ALTERNATIVE.WAIT_EVIDENCE;
    else if (p.progressReps) out.alternative = ALTERNATIVE.PROGRESS_REPS;
    else if (p.keepLoad) out.alternative = ALTERNATIVE.KEEP_LOAD;
    else if (p.review) out.alternative = ALTERNATIVE.REQUEST_REVIEW;
    return out;
  }

  return { BASES: BASES, VERDICT: VERDICT, ALTERNATIVE: ALTERNATIVE, validateEntry: validateEntry, validateProfile: validateProfile, convertLoad: convertLoad, analyze: analyze };
});
