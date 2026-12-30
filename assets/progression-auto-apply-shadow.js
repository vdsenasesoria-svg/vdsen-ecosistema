/* Phase 1 auto-apply contract. Recommendations come from the existing Progression Engine. */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_AUTO_APPLY_SHADOW = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  var NUMERIC_APPLY_ENABLED = false;
  var STATES = Object.freeze({ PENDING: 'PENDING', REJECTED: 'REJECTED', STALE: 'STALE',
    APPLIED: 'APPLIED', CONSUMED: 'CONSUMED', OVERRIDDEN: 'OVERRIDDEN', REVERTED: 'REVERTED' });
  // T529: THE lifecycle firewall. The progression application record is the single canonical lifecycle record. Terminal states have no
  // outgoing edge: a new candidate needs a new record identity (idempotency key), never a resurrection. REJECTED->PENDING exists only
  // through the Coach REVERT_DECISION action (transition()), never through lifecycleTransition(). REJECTED->STALE is the pre-existing
  // plan-change sweep (markStale).
  var ALLOWED_TRANSITIONS = Object.freeze({
    PENDING: Object.freeze(['APPLIED', 'REJECTED', 'STALE']),
    APPLIED: Object.freeze(['CONSUMED', 'OVERRIDDEN', 'REVERTED', 'STALE']),
    REJECTED: Object.freeze(['PENDING', 'STALE']), STALE: Object.freeze([]), CONSUMED: Object.freeze([]), OVERRIDDEN: Object.freeze([]), REVERTED: Object.freeze([])
  });
  var REASONS = Object.freeze({
    MAGNITUDE_POLICY_MISSING: 'MAGNITUDE_POLICY_MISSING',
    IDENTITY_MISSING: 'IDENTITY_MISSING', IDENTITY_CONFLICT: 'IDENTITY_CONFLICT',
    SOURCE_MISMATCH: 'SOURCE_MISMATCH', CALCULATED_AT_MISSING: 'CALCULATED_AT_MISSING',
    PLAN_TIMESTAMP_MISSING: 'PLAN_TIMESTAMP_MISSING',
    PLAN_CHANGED: 'PLAN_CHANGED', COACH_OVERRIDE: 'COACH_OVERRIDE',
    NO_NEXT_EXPOSURE: 'NO_NEXT_EXPOSURE', EXPOSURE_PASSED: 'EXPOSURE_PASSED',
    UNSUPPORTED_ACTION: 'UNSUPPORTED_ACTION', NO_NUMERIC_DELTA: 'NO_NUMERIC_DELTA',
    NON_COMPARABLE_VALUE: 'NON_COMPARABLE_VALUE',
    COACH_KEEP_ORIGINAL: 'COACH_KEEP_ORIGINAL', REVISION_CONFLICT: 'REVISION_CONFLICT', LATE_CONFIRMATION: 'LATE_CONFIRMATION',
    INVALID_TRANSITION: 'INVALID_TRANSITION', NOT_APPLIED: 'NOT_APPLIED', NUMERIC_APPLY_DISABLED: 'NUMERIC_APPLY_DISABLED',
    APPLIED_BY_POLICY: 'APPLIED_BY_POLICY', TARGET_STARTED: 'TARGET_STARTED', REVERTED_BY_COACH: 'REVERTED_BY_COACH', TARGET_INVALIDATED: 'TARGET_INVALIDATED'
  });

  function _validTime(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
  function _positiveNumber(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
    var n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  // T1490: the plan's days as sessions are addressed (by position); the definition lives with the effective prescription.
  function _sessionDays(plan) {
    var eff = _effective();
    return eff && eff.sessionDays ? eff.sessionDays(plan) : (Array.isArray(plan && plan.days) ? plan.days : []);
  }
  function _daysForPid(plan, pid) {
    return _sessionDays(plan).filter(function(day) {
      return day && Array.isArray(day.exercises) && day.exercises.some(function(ex) { return ex && ex.prescriptionExerciseId === pid; });
    }).map(function(day) { return day.dayIndex; }).filter(function(d) { return Number.isSafeInteger(d) && d >= 0; }).sort(function(a, b) { return a - b; });
  }
  function resolveNextExposure(plan, pid, week, dayIndex) {
    var lastWeek = _positiveNumber(plan && plan.weeks);
    if (!pid || !Number.isSafeInteger(week) || week < 1 || !Number.isSafeInteger(dayIndex) || dayIndex < 0 ||
        !Number.isSafeInteger(lastWeek) || week > lastWeek) return null;
    var days = _daysForPid(plan, pid);
    var next = days.find(function(d) { return d > dayIndex; });
    if (next !== undefined) return { week: week, dayIndex: next };
    if (days.length && week < lastWeek) return { week: week + 1, dayIndex: days[0] };
    return null;
  }
  function _fingerprint(parts) {
    var raw = JSON.stringify(parts), a = 2166136261, b = 5381;
    for (var i = 0; i < raw.length; i++) {
      a = Math.imul(a ^ raw.charCodeAt(i), 16777619);
      b = Math.imul(b, 33) ^ raw.charCodeAt(i);
    }
    return 'v1_' + (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
  }
  function idempotencyKey(input) {
    var rec = input.recommendation || {};
    return _fingerprint([input.clientId, input.planId, input.week, input.dayIndex,
      input.calculatedAt || null, rec.prescriptionExerciseId || null,
      rec.executionExerciseId || rec.exerciseName || null, rec.action || null, rec.newLoad, rec.newReps]);
  }
  function _latestIntervention(interventions, planId, pid, calculatedAt) {
    var relevant = (Array.isArray(interventions) ? interventions : []).filter(function(iv) {
      return iv && iv.targetType === 'EXERCISE' && iv.targetId === pid &&
        (!iv.planId || iv.planId === planId) && _validTime(iv.decidedAt) &&
        Date.parse(iv.decidedAt) >= Date.parse(calculatedAt);
    });
    relevant.sort(function(a, b) { return Date.parse(b.decidedAt) - Date.parse(a.decidedAt); });
    return relevant.length > 0 && relevant[0].action !== 'NO_CHANGE';
  }
  function assess(input) {
    var rec = input.recommendation || {}, plan = input.plan || {};
    var pid = rec.prescriptionExerciseId;
    if (!input.clientId || !input.planId || !Number.isInteger(input.week) || !Number.isInteger(input.dayIndex))
      return { state: STATES.REJECTED, reasonCode: REASONS.IDENTITY_MISSING, nextExposure: null };
    if (!pid) return { state: STATES.REJECTED, reasonCode: REASONS.IDENTITY_MISSING, nextExposure: null };
    if (!_validTime(input.calculatedAt)) return { state: STATES.REJECTED, reasonCode: REASONS.CALCULATED_AT_MISSING, nextExposure: null };
    if (input.activePlanId !== input.planId || (plan.clientId && plan.clientId !== input.clientId))
      return { state: STATES.STALE, reasonCode: REASONS.PLAN_CHANGED, nextExposure: null };
    if (input.sourceMatches === false)
      return { state: STATES.STALE, reasonCode: REASONS.SOURCE_MISMATCH, nextExposure: null };
    if (!_validTime(plan.updatedAt))
      return { state: STATES.REJECTED, reasonCode: REASONS.PLAN_TIMESTAMP_MISSING, nextExposure: null };
    if (Date.parse(plan.updatedAt) > Date.parse(input.calculatedAt))
      return { state: STATES.STALE, reasonCode: REASONS.PLAN_CHANGED, nextExposure: null };
    if (_latestIntervention(input.interventions, input.planId, pid, input.calculatedAt))
      return { state: STATES.STALE, reasonCode: REASONS.COACH_OVERRIDE, nextExposure: null };
    var days = _sessionDays(plan);
    var sourceDay = days.find(function(day) { return day && day.dayIndex === input.dayIndex; });
    var sourceMatches = (sourceDay && Array.isArray(sourceDay.exercises) ? sourceDay.exercises : [])
      .filter(function(ex) { return ex && ex.prescriptionExerciseId === pid; });
    if (sourceMatches.length !== 1 || input.sourcePidCount > 1)
      return { state: STATES.REJECTED, reasonCode: REASONS.IDENTITY_CONFLICT, nextExposure: null };
    if (rec.exerciseId && sourceMatches[0].exerciseId && rec.exerciseId !== sourceMatches[0].exerciseId)
      return { state: STATES.REJECTED, reasonCode: REASONS.IDENTITY_CONFLICT, nextExposure: null };
    var dimension = null;
    var vi = _variantIdentity();
    var targetExec = input.executionExerciseId || rec.executionExerciseId || pid;
    if (vi && plan && pid && targetExec && targetExec !== pid) {
      var auth = vi.validateExecutionAuthorization(plan, pid, targetExec);
      if (!auth.ok)
        return { state: STATES.REJECTED, reasonCode: 'UNAUTHORIZED_ALTERNATIVE', nextExposure: null };
    }
    if (rec.action === 'increase_load' || rec.action === 'reduce_load') {
      if (_positiveNumber(rec.newLoad) === null)
        return { state: STATES.REJECTED, reasonCode: REASONS.NON_COMPARABLE_VALUE, nextExposure: null };
      dimension = 'LOAD';
    } else if (rec.action === 'increase_reps' || rec.action === 'reduce_reps' || rec.action === 'maintain') {
      if (!Number.isSafeInteger(_positiveNumber(rec.newReps)))
        return { state: STATES.REJECTED, reasonCode: REASONS.NON_COMPARABLE_VALUE, nextExposure: null };
      var prescribed = sourceMatches[0].sets;
      var targets = Array.isArray(prescribed) ? prescribed.map(function(s) { return _positiveNumber(s && s.repsTarget); }) : [];
      if (!targets.length || targets.some(function(t) { return !Number.isSafeInteger(t) || t !== targets[0]; }))
        return { state: STATES.REJECTED, reasonCode: REASONS.NON_COMPARABLE_VALUE, nextExposure: null };
      if (rec.action === 'maintain' && Number(rec.newReps) === targets[0])
        return { state: STATES.REJECTED, reasonCode: REASONS.NO_NUMERIC_DELTA, nextExposure: null };
      dimension = 'REPS';
    } else if (rec.action === 'add_sets' || rec.action === 'reduce_sets' || rec.action === 'deload' || rec.action === 'freeze_load') {
      // T584: a VOLUME recommendation (the Client's volume-first rule at ICS >= 8) stays a Coach decision and is never applied automatically, but it must NOT hide an
      // independent LOAD / REPS progression. The numeric dimension is decided by the magnitude policy from the executed evidence (same rules, no new thresholds); with no
      // valid candidate the record simply stays PENDING and not eligible.
      // T586 (owner directive): the SERVER is the single authority. The structural / fatigue actions (add_sets, reduce_sets, deload, freeze_load) are no longer unsupported: the
      // Client recommendation is only the trigger; WHAT is applied is decided by the structural policy from the logbook (VDSEN v3.1 rules), so Client and server can never contradict.
      dimension = null;
    } else return { state: STATES.REJECTED, reasonCode: REASONS.UNSUPPORTED_ACTION, nextExposure: null };
    var next = resolveNextExposure(plan, pid, input.week, input.dayIndex);
    if (!next) return { state: STATES.REJECTED, reasonCode: REASONS.NO_NEXT_EXPOSURE, nextExposure: null };
    return { state: STATES.PENDING, reasonCode: REASONS.MAGNITUDE_POLICY_MISSING, nextExposure: next, dimension: dimension };
  }
  function _variantIdentity() {
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      try { return require('./progression-variant-identity.js'); } catch (e) { return null; }
    }
    return typeof globalThis !== 'undefined' ? globalThis.VDSEN_VARIANT_IDENTITY || null : null;
  }
  function _policy() {
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
      try { return require('./progression-magnitude-policy.js'); } catch (e) { return null; }
    }
    return typeof globalThis !== 'undefined' ? globalThis.VDSEN_MAGNITUDE_POLICY || null : null;
  }
  function _effective() {
    if (typeof module === 'object' && module.exports && typeof require === 'function') { try { return require('./progression-effective-prescription.js'); } catch (e) { return null; } }
    return typeof globalThis !== 'undefined' ? globalThis.VDSEN_EFFECTIVE_PRESCRIPTION || null : null;
  }
  // Phase 2A: shadow magnitude decision. Never applied; only computed behind the Phase 1 guards.
  function _magnitude(input, decision) {
    var policy = _policy(), rec = input.recommendation || {}, pid = rec.prescriptionExerciseId;
    if (!policy) return null;
    if (decision.state !== STATES.PENDING) return policy.reject(pid, decision.reasonCode);
    var plan = Object.assign({}, input.plan || {}, { days: _sessionDays(input.plan) }), day = plan.days.find(function(d) { return d.dayIndex === input.dayIndex; });
    var ex = ((day && day.exercises) || []).filter(function(e) { return e.prescriptionExerciseId === pid; })[0];
    var targetExec = rec.executionExerciseId || pid;
    // A delayed recommendation still describes its original session. A newer
    // logged session must not decide that session's magnitude or weekly volume.
    var sourceEntries = {};
    Object.keys(input.entries || {}).forEach(function(k) {
      var coordinates = /^log_(\d+)_(\d+)_/.exec(k);
      if (!coordinates || Number(coordinates[1]) < input.week ||
          (Number(coordinates[1]) === input.week && Number(coordinates[2]) <= input.dayIndex)) {
        sourceEntries[k] = input.entries[k];
      }
    });
    // T586: structural context (trusted callers only): the logbook (post-session / weekly check-in live in the same entries), the target week and the carried set counts of
    // every exercise (so the weekly muscle volume reflects what is really in force, not the original plan).
    var eff = _effective(), carriedSets = {};
    if (eff && eff.carriedBaseline && (input.overlays || input.structural === true)) {
      (Array.isArray(plan.days) ? plan.days : []).forEach(function(d) { (d.exercises || []).forEach(function(e) {
        if (!e.prescriptionExerciseId) return;
        var c = eff.carriedBaseline({ clientId: input.clientId, planId: input.planId, activePlanId: input.activePlanId, pid: e.prescriptionExerciseId, week: input.week, dayIndex: input.dayIndex + 1,
          overlays: input.overlays || {}, records: input.records || {}, interventions: input.interventions, plan: plan, entries: input.entries });
        if (c.SETS) carriedSets[e.prescriptionExerciseId] = c.SETS.value;
      }); });
    }
    return policy.evaluate({ clientId: input.clientId, planId: input.planId, prescriptionExerciseId: pid, plan: plan,
      prescription: ex ? { prescriptionExerciseId: pid, sets: ex.sets, repsRange: ex.repsRange, muscleGroup: ex.muscleGroup, fatigueCost: ex.fatigueCost } : null,
      exposures: policy.extractExposures(sourceEntries, targetExec, { planId: input.planId, clientId: input.clientId }),
      context: { readinessVeto: input.readinessVeto === true,
        structural: input.structural === true ? { entries: sourceEntries, targetWeek: decision.nextExposure ? decision.nextExposure.week : undefined, carriedSets: carriedSets } : undefined } });
  }
  function buildRecord(input, at) {
    var decision = assess(input), rec = input.recommendation || {};
    var key = idempotencyKey(input);
    var magnitude = null;
    // T599-R (D-01): the legacy Client recommendation is only the TRIGGER. A `maintain` with no numeric delta used to end here as REJECTED / NO_NUMERIC_DELTA, so the canonical
    // policy never saw evidence that rules C (REST +30 s) and E (Coach review) are about. The policy now evaluates it; the record leaves REJECTED only when the policy itself
    // produces an eligible candidate or a Coach-review requirement. With nothing to adjust the original rejection stands (no invented increment, no noise record).
    if (decision.state === STATES.REJECTED && decision.reasonCode === REASONS.NO_NUMERIC_DELTA && rec.action === 'maintain') {
      var next = resolveNextExposure(input.plan, rec.prescriptionExerciseId, input.week, input.dayIndex);
      if (next) {
        var deferred = { state: STATES.PENDING, reasonCode: REASONS.MAGNITUDE_POLICY_MISSING, nextExposure: next, dimension: null }, mag = _magnitude(input, deferred);
        // Scope of the deferral (deliberately narrow): the two outcomes the policy defines FOR the "no change recommended" situation: rule C's REST +30 s and a Coach-review requirement
        // (rules D / E ...). A numeric LOAD / REPS / SETS increase is still never created from a Client `maintain` (the Client keeps its veto over increases).
        var restC = mag && mag.eligible === true && mag.dimension === 'REST' && mag.ruleId === 'C';
        if (mag && (restC || mag.coachReviewRequired)) { decision = deferred; magnitude = mag; }
      }
    }
    if (!magnitude) magnitude = _magnitude(input, decision);
    return Object.assign({
      key: key, clientId: input.clientId, planId: input.planId,
      prescriptionExerciseId: rec.prescriptionExerciseId || null,
      executionExerciseId: rec.executionExerciseId || rec.prescriptionExerciseId || null,
      exerciseNameSnapshot: rec.exerciseName || '', action: rec.action || null,
      // T599-R (D-07): `dimension` is the CANONICAL decision's dimension (what the overlay will change); the dimension implied by the legacy action is kept in `legacyDimension`.
      dimension: (magnitude && magnitude.dimension) || decision.dimension || null, legacyDimension: decision.dimension || null,
      source: { week: input.week, dayIndex: input.dayIndex, calculatedAt: input.calculatedAt || null },
      nextExposure: decision.nextExposure, state: decision.state, reasonCode: decision.reasonCode,
      revision: 1, createdAt: at, updatedAt: at,
      events: [{ state: decision.state, reasonCode: decision.reasonCode, at: at, operationKey: key }]
    }, magnitude ? { magnitude: magnitude } : {});
  }
  function transition(record, action, expectedRevision, operationKey, at, actorId) {
    if (!record || !operationKey) return { ok: false, reasonCode: REASONS.INVALID_TRANSITION };
    if ((record.events || []).some(function(e) { return e.operationKey === operationKey; })) return { ok: true, idempotent: true, record: record };
    if (record.revision !== expectedRevision) return { ok: false, reasonCode: REASONS.REVISION_CONFLICT };
    var nextState, reasonCode;
    if (action === 'KEEP_ORIGINAL' && record.state === STATES.PENDING) {
      nextState = STATES.REJECTED; reasonCode = REASONS.COACH_KEEP_ORIGINAL;
    } else if (action === 'REVERT_DECISION' && record.state === STATES.REJECTED && record.reasonCode === REASONS.COACH_KEEP_ORIGINAL) {
      nextState = STATES.PENDING; reasonCode = REASONS.MAGNITUDE_POLICY_MISSING;
    } else return { ok: false, reasonCode: REASONS.INVALID_TRANSITION };
    return { ok: true, idempotent: false, record: Object.assign({}, record, {
      state: nextState, reasonCode: reasonCode, revision: record.revision + 1, updatedAt: at,
      events: (record.events || []).concat([{ state: nextState, reasonCode: reasonCode, at: at,
        operationKey: operationKey, actorId: actorId || null }])
    }) };
  }
  // Generic lifecycle edge on the canonical record. p = { expectedRevision, operationKey, at, actorId, reasonCode, patch }.
  // Idempotent by operationKey; revision-checked; APPLIED can only be created while the activation flag is on.
  function lifecycleTransition(record, to, p) {
    p = p || {};
    if (!record || !p.operationKey || !Object.prototype.hasOwnProperty.call(STATES, to) ||
        !Object.prototype.hasOwnProperty.call(ALLOWED_TRANSITIONS, record.state) || to === STATES.PENDING)
      return { ok: false, reasonCode: REASONS.INVALID_TRANSITION };
    if ((record.events || []).some(function(e) { return e.operationKey === p.operationKey; })) return { ok: true, idempotent: true, record: record };
    // Browser clients never receive this capability: the sole override is for
    // the authenticated trusted executor, after it has re-read every guard in
    // its own transaction.  The public/runtime flag remains false.
    if (to === STATES.APPLIED && !NUMERIC_APPLY_ENABLED && p.trustedServer !== true) return { ok: false, reasonCode: REASONS.NUMERIC_APPLY_DISABLED };
    if (record.revision !== p.expectedRevision) return { ok: false, reasonCode: REASONS.REVISION_CONFLICT };
    if (!(ALLOWED_TRANSITIONS[record.state] || []).some(function(t) { return t === to; })) return { ok: false, reasonCode: REASONS.INVALID_TRANSITION };
    var reason = p.reasonCode || record.reasonCode;
    return { ok: true, idempotent: false, record: Object.assign({}, record, {
      state: to, reasonCode: reason, revision: record.revision + 1, updatedAt: p.at,
      lifecycle: Object.assign({}, record.lifecycle || {}, p.patch || {}),
      events: (record.events || []).concat([{ state: to, reasonCode: reason, at: p.at, operationKey: p.operationKey, actorId: p.actorId || null }])
    }) };
  }
  // T926: a decision stands on the instant the DATABASE assigned to the commit that wrote it (a server timestamp stored
  // beside it), judged against the end of the authority it was written under. A clock read before the commit proves
  // nothing, and a value typed by a writer (a string, a number) is not a database instant.
  var CONFIRMATION_SCHEMA = 'vdsen-decision-confirmation-v1';
  function _serverMillis(v) {
    if (!v || typeof v !== 'object') return NaN;
    if (typeof v.toMillis === 'function') return v.toMillis();
    var s = typeof v.seconds === 'number' ? v.seconds : v._seconds, n = typeof v.nanoseconds === 'number' ? v.nanoseconds : v._nanoseconds;
    return typeof s === 'number' ? s * 1000 + (n || 0) / 1e6 : NaN;
  }
  // 'UNBOUND' (written before this contract, or by the Coach browser) | 'CONFIRMED' | 'LATE' | 'UNPROVEN'.
  function decisionStanding(record) {
    var c = record && record.confirmation;
    if (c === undefined || c === null) return 'UNBOUND';
    var at = _serverMillis(c.committedAt), from = Date.parse(c.windowStartsAt), to = Date.parse(c.windowEndsAt);
    if (c.schema !== CONFIRMATION_SCHEMA || !Number.isFinite(at) || !Number.isFinite(to)) return 'UNPROVEN';
    if (Number.isFinite(from) && at < from) return 'UNPROVEN';
    return at < to ? 'CONFIRMED' : 'LATE';
  }
  function markStale(record, reasonCode, at) {
    if (!record || (record.state !== STATES.PENDING && record.state !== STATES.APPLIED && record.state !== STATES.REJECTED)) return record;
    return Object.assign({}, record, { state: STATES.STALE, reasonCode: reasonCode,
      revision: record.revision + 1, updatedAt: at,
      events: (record.events || []).concat([{ state: STATES.STALE, reasonCode: reasonCode, at: at,
        operationKey: record.key + ':stale:' + record.revision }]) });
  }
  function summarize(records, planId) {
    var all = Object.keys(records || {}).map(function(k) { return records[k]; }).filter(function(r) { return r && r.planId === planId; });
    var counts = {}; Object.keys(STATES).forEach(function(k) { counts[k] = 0; });
    // A recommendation known to have committed after its authority ended is never counted as pending.
    all.forEach(function(r) {
      if (Object.prototype.hasOwnProperty.call(counts, r.state) && !(r.state === STATES.PENDING && decisionStanding(r) === 'LATE')) counts[r.state]++;
    });
    all.sort(function(a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    return { planId: planId, autoCount: counts.PENDING, counts: counts, items: all.slice(0, 8).map(function(r) {
      return { key: r.key, revision: r.revision, state: r.state, reasonCode: r.reasonCode,
        exerciseNameSnapshot: r.exerciseNameSnapshot, prescriptionExerciseId: r.prescriptionExerciseId,
        action: r.action, dimension: r.dimension || null, lifecycle: r.lifecycle || null,
        source: r.source, nextExposure: r.nextExposure, updatedAt: r.updatedAt,
        magnitude: (r.magnitude && _policy()) ? _policy().compact(r.magnitude) : null };
    }) };
  }
  // T537: which of the two log documents is the authoritative evidence source (same rule the athlete app uses to load its LOGS).
  // T553: LEGACY_UNBOUND_EVIDENCE (identical to the athlete app): a root log with execution evidence and no usable planId is never the active plan's log.
  function isLegacyUnboundLog(d) {
    return !!d && !(typeof d.planId === 'string' && d.planId !== '') &&
      Object.keys(d.entries || {}).some(function(k) { return k.indexOf('log_') === 0 || k.indexOf('done_') === 0; });
  }
  function selectLogAuthority(mesoData, rootData, planId) {
    if (isLegacyUnboundLog(rootData)) rootData = null;
    if (rootData && rootData.planId && planId && rootData.planId !== planId) rootData = null;
    if (mesoData && mesoData.planId && planId && mesoData.planId !== planId) mesoData = null;
    if (!mesoData) return rootData || null;
    if (!rootData) return mesoData;
    function clock(d) { var n = Number(d.updatedAt); return Number.isFinite(n) && n > 0 ? n : 0; }
    function evidence(d) { return Object.keys(d.entries || {}).filter(function(k) { return k.indexOf('done_') === 0 || k.indexOf('log_') === 0; }); }
    function dominates(a, b) {
      var ka = evidence(a), kb = evidence(b);
      return ka.length > kb.length && kb.every(function(k) { return Object.prototype.hasOwnProperty.call(a.entries, k); });
    }
    if (dominates(rootData, mesoData)) return rootData;
    if (dominates(mesoData, rootData)) return mesoData;
    return clock(rootData) > clock(mesoData) ? rootData : mesoData;
  }

  // T537: PENDING records are created ONLY by the owner Coach (the database security rules deny the athlete every canonical write). The athlete's
  // persisted progrec_* entries are just EVIDENCE INPUT; the record and its magnitude are (re)computed here from persisted LOGS.
  // input = { clientId, planId, activePlanId, plan, interventions, entries, records, at, isStarted(entries, week, dayIndex) }
  // -> { records, changed, created: [key], staled: [key] }   (pure; never mutates its inputs)
  // T589: a recommendation whose prescribed exercise the Coach declared cardio never becomes a progression candidate (minutes are not reps; cardio is not a set).
  function _isCardioRec(plan, rec) {
    var pid = rec && rec.prescriptionExerciseId; if (typeof pid !== 'string' || !pid || !plan || !Array.isArray(plan.days)) return false;
    for (var i = 0; i < plan.days.length; i++) { var exs = (plan.days[i] && plan.days[i].exercises) || [];
      for (var j = 0; j < exs.length; j++) { if (exs[j] && exs[j].prescriptionExerciseId === pid && /^\s*cardio\s*$/i.test(String(exs[j].exerciseType || exs[j].tipo || ''))) return true; } }
    return false;
  }
  function materializeRecords(input) {
    var records = Object.assign({}, input.records || {}), entries = input.entries || {}, created = [], staled = [];
    if (!input.clientId || !input.planId || input.activePlanId !== input.planId) return { records: records, changed: false, created: created, staled: staled };
    var at = input.at;
    function stale(key, reason) { var before = records[key]; records[key] = markStale(records[key], reason, at); if (records[key] !== before) staled.push(key); }
    // T926: retire what committed too late before anything else looks at it; the record stays as evidence.
    Object.keys(records).forEach(function(key) {
      var r = records[key];
      if (r && r.planId === input.planId && r.state === STATES.PENDING && decisionStanding(r) === 'LATE') stale(key, REASONS.LATE_CONFIRMATION);
    });
    Object.keys(entries).sort().forEach(function(entryKey) {
      var m = /^progrec_(\d+)_(\d+)$/.exec(entryKey), parent = entries[entryKey];
      if (!m || !parent || !_validTime(parent.calculatedAt) || !Array.isArray(parent.recommendations) || !parent.recommendations.length) return;
      var week = Number(m[1]), dayIndex = Number(m[2]);
      parent.recommendations.forEach(function(rec) {
        if (!rec || _isCardioRec(input.plan, rec)) return;
        var base = { clientId: input.clientId, planId: input.planId, activePlanId: input.activePlanId, plan: input.plan, interventions: input.interventions, entries: entries,
          overlays: input.overlays, records: records, structural: input.structural === true,
          week: week, dayIndex: dayIndex, calculatedAt: parent.calculatedAt, recommendation: rec, sourceMatches: true,
          sourcePidCount: rec.prescriptionExerciseId ? parent.recommendations.filter(function(r) { return r && r.prescriptionExerciseId === rec.prescriptionExerciseId; }).length : 0 };
        var candidate = buildRecord(base, at);
        if (candidate.state === STATES.PENDING && candidate.nextExposure && typeof input.isStarted === 'function' &&
            input.isStarted(entries, candidate.nextExposure.week, candidate.nextExposure.dayIndex))
          candidate = markStale(candidate, REASONS.EXPOSURE_PASSED, at);
        var prior = records[candidate.key];
        if (prior) {
          if (prior.planId !== input.planId || prior.clientId !== input.clientId || prior.prescriptionExerciseId !== candidate.prescriptionExerciseId ||
              prior.source.calculatedAt !== candidate.source.calculatedAt) throw new Error('SHADOW_KEY_COLLISION');
          if (prior.state === STATES.PENDING && candidate.state === STATES.STALE) stale(candidate.key, candidate.reasonCode);
          return;
        }
        // T1283: a session the SERVER already decided (the evidence recovered without a browser recommendation) is decided once. A later recommendation for the same
        // session, from the browser or from a corrected set, never opens a second decision after the first left PENDING (applied, consumed, reverted, rejected, overridden).
        var candExec0 = candidate.executionExerciseId || candidate.prescriptionExerciseId;
        if (Object.keys(records).some(function(key) {
          var o = records[key];
          return o && o.evidenceSource === 'SERVER_EVALUATOR' && o.planId === input.planId && o.state !== STATES.PENDING && o.state !== STATES.STALE &&
            (o.executionExerciseId || o.prescriptionExerciseId) === candExec0 && o.source && o.source.week === week && o.source.dayIndex === dayIndex;
        })) return;
        Object.keys(records).forEach(function(key) {
          var old = records[key];
          var oldExec = old && (old.executionExerciseId || old.prescriptionExerciseId);
          var candExec = candidate.executionExerciseId || candidate.prescriptionExerciseId;
          if (old && old.state === STATES.PENDING && oldExec && oldExec === candExec &&
              old.source.week === week && old.source.dayIndex === dayIndex) stale(key, REASONS.SOURCE_MISMATCH);
        });
        records[candidate.key] = candidate; created.push(candidate.key);
      });
    });
    return { records: records, changed: created.length > 0 || staled.length > 0, created: created, staled: staled };
  }

  function attemptNumericApply() {
    return { ok: false, reasonCode: REASONS.MAGNITUDE_POLICY_MISSING, applied: false };
  }
  return { NUMERIC_APPLY_ENABLED: NUMERIC_APPLY_ENABLED, STATES: STATES, REASONS: REASONS, ALLOWED_TRANSITIONS: ALLOWED_TRANSITIONS, lifecycleTransition: lifecycleTransition,
    resolveNextExposure: resolveNextExposure, idempotencyKey: idempotencyKey, assess: assess,
    buildRecord: buildRecord, transition: transition, markStale: markStale,
    CONFIRMATION_SCHEMA: CONFIRMATION_SCHEMA, decisionStanding: decisionStanding,
    summarize: summarize, selectLogAuthority: selectLogAuthority, isLegacyUnboundLog: isLegacyUnboundLog, materializeRecords: materializeRecords, attemptNumericApply: attemptNumericApply };
});
