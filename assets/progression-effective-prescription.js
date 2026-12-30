/* T530: THE authority for the EFFECTIVE athlete prescription of one exact exposure (client + plan + PID + week + day).
 *   effective = base plan + eligible canonical overlay
 *   precedence: SAFETY > exact Coach target-exposure override > eligible canonical overlay > base plan
 * Pure. Never mutates its inputs, never reads legacy progrec, never uses names as identity, never touches LOGS values (it only asks
 * whether the exact PID exposure has started). NUMERIC_APPLY_ENABLED stays false; canonicalOverlayRead reads existing trusted-server
 * authority without granting application or write authority to the browser. */
(function(root, factory) {
  var api = factory(typeof require === 'function' ? require : null, root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_EFFECTIVE_PRESCRIPTION = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(req, root) {
  'use strict';

  var NUMERIC_APPLY_ENABLED = false;
  var OVERLAY_SCHEMA = 'vdsen-next-exposure-overlay-v1';
  var PROVENANCE = Object.freeze({ BASE_PLAN: 'BASE_PLAN', CANONICAL_OVERLAY: 'CANONICAL_OVERLAY', CARRIED_OVERLAY: 'CARRIED_OVERLAY', COACH_OVERRIDE: 'COACH_OVERRIDE', SAFETY_FALLBACK: 'SAFETY_FALLBACK' });
  var LABEL = 'Autoajuste VDSEN';

  function _policy() {
    if (req) { try { return req('./progression-magnitude-policy.js'); } catch (e) { /* fall through */ } }
    return root && root.VDSEN_MAGNITUDE_POLICY || null;
  }
  // T758: variant identity resolution for autonomous progression of original and authorized substitutions.
  function _variantIdentity() {
    if (req) { try { return req('./progression-variant-identity.js'); } catch (e) { /* fall through */ } }
    return root && root.VDSEN_VARIANT_IDENTITY || null;
  }
  function _time(v) {
    if (typeof v === 'string') { var t = Date.parse(v); return Number.isFinite(t) ? t : null; }
    return _ms(v);
  }
  function _num(v) { var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN); return Number.isFinite(n) ? n : null; }
  function _kind(x) { var p = _policy(); return p && p.explicitSetKind ? p.explicitSetKind(x) : null; }

  // TARGET EXPOSURE START (single definition): the first legitimate PERSISTED working-set execution of the exact PID (or variant) in the exact
  // week/day = a done log entry for that target that is not autofilled, not express / expressFinal and not an explicitly tagged warm-up / drop /
  // intensification set. Rendering or opening the page never counts.
  function pidExposureStarted(entries, pid, week, dayIndex, executionExerciseId) {
    if (!pid || !entries) return false;
    var targetId = executionExerciseId || pid;
    var vi = _variantIdentity();
    var re = new RegExp('^log_' + week + '_' + dayIndex + '_\\d+_s\\d+$');
    return Object.keys(entries).some(function(k) {
      var e = entries[k];
      if (!(re.test(k) && e && typeof e === 'object' && e.done === true &&
        e.autoFilled !== true && e.express !== true && e.expressFinal !== true && !_kind(e))) return false;
      if (vi && typeof vi.entryMatchesTarget === 'function') return vi.entryMatchesTarget(e, targetId);
      return e.prescriptionExerciseId === pid;
    });
  }

  // T602 (temporal authority): WHEN the exposure started, from persisted evidence the SERVER confirmed. The Client stamps every working-set write with a Firestore
  // serverTimestamp (`sts`, assigned by the database when the write is committed: an offline write is stamped when it finally syncs, never with the athlete's clock). The device
  // clock (`ts`) is display data only and is NEVER used to authorize anything. `at` = earliest `sts` of the qualifying working sets; null when any qualifying set carries no
  // confirmed timestamp (historical data, pre-T602 Clients): unknown order -> callers fail CLOSED for authorization (the training record itself is untouched).
  function _ms(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (v && typeof v.toMillis === 'function') { var m = v.toMillis(); return Number.isFinite(m) ? m : null; }
    if (v && typeof v === 'object') {
      var sec = v.seconds !== undefined ? v.seconds : v._seconds, ns = v.nanoseconds !== undefined ? v.nanoseconds : (v._nanoseconds !== undefined ? v._nanoseconds : 0);
      if (typeof sec === 'number' && Number.isFinite(sec)) return sec * 1000 + Math.floor((Number(ns) || 0) / 1e6);
    }
    return null;
  }
  // T603: `trust` = { markers: [{ at }] } is supplied by SERVER callers. Then ONLY the exposure start markers (immutable documents whose `at` the Firestore Rules force to be request.time)
  // decide WHEN the exposure started; `entries.<key>.sts` is a free-form map value an athlete could write with the SDK and is ignored. No marker for a started exposure = unknown order.
  function exposureStart(entries, pid, week, dayIndex, trust, executionExerciseId) {
    if (!pid || !entries) return { started: false, at: null };
    var targetId = executionExerciseId || pid;
    var vi = _variantIdentity();
    var re = new RegExp('^log_' + week + '_' + dayIndex + '_\\d+_s\\d+$'), at = null, started = false, unknown = false;
    Object.keys(entries).forEach(function(k) {
      var e = entries[k];
      if (!(re.test(k) && e && typeof e === 'object' && e.done === true && e.autoFilled !== true && e.express !== true && e.expressFinal !== true && !_kind(e))) return;
      var matches = vi && typeof vi.entryMatchesTarget === 'function' ? vi.entryMatchesTarget(e, targetId) : (e.prescriptionExerciseId === pid);
      if (!matches) return;
      started = true;
      var t = _ms(e.sts);
      if (t === null) unknown = true; else if (at === null || t < at) at = t;
    });
    if (trust) { var mk = null; (Array.isArray(trust.markers) ? trust.markers : []).forEach(function(m) { var t = m ? _ms(m.at) : null; if (t !== null && (mk === null || t < mk)) mk = t; }); return { started: started, at: started ? mk : null }; }
    return { started: started, at: unknown ? null : at };
  }
  // T603: replaces the Coach-device decidedAt of every intervention that has a database-stamped decision record (clients/{id}/decisions/{interventionId}.at) with that instant.
  function withServerDecisionTimes(interventions, times) {
    return (Array.isArray(interventions) ? interventions : []).map(function(iv) {
      var t = iv && times && iv.id !== undefined && iv.id !== null ? _ms(times[iv.id]) : null;
      return t === null ? iv : Object.assign({}, iv, { decidedAt: new Date(t).toISOString(), decidedAtServerVerified: true });
    });
  }

  // SAFETY signal readable at any time from LOGS: an articular-pain report in a session strictly AFTER the source exposure and strictly
  // BEFORE the target exposure (same definition of pain as the magnitude policy evidence: postsession articular 'si' / articularPain.present).
  function painReportedBetween(entries, source, target) {
    if (!entries || !source || !target) return false;
    function after(w, d, a) { return w > a.week || (w === a.week && d > a.dayIndex); }
    return Object.keys(entries).some(function(k) {
      var m = /^postsession_(\d+)_(\d+)$/.exec(k), ps = entries[k];
      if (!m || !ps || typeof ps !== 'object') return false;
      var w = Number(m[1]), d = Number(m[2]);
      var pain = !!((ps.articularPain && ps.articularPain.present) || ps.articular === 'si');
      return pain && after(w, d, source) && after(target.week, target.dayIndex, { week: w, dayIndex: d });
    });
  }

  function _values(map) { return map && typeof map === 'object' ? Object.keys(map).map(function(k) { return map[k]; }) : []; }
  // Validate an entire received prescription before rendering any component. No partial deloads.
  function validOverlayValues(o) {
    if (!o || _num(o.appliedValue) === null) return false;
    var d = o.dimension, v = o.appliedValue, c = o.components;
    var loadUnit = String(o.loadUnit || o.unit || '').toUpperCase();
    if (d === 'LOAD' || d === 'FREEZE') return v > 0 && /^(KG|LB)$/.test(loadUnit);
    if (d === 'REPS' || d === 'SETS') return Number.isInteger(v) && v >= 1;
    if (d === 'REST') return v >= 0 && o.unit === 'SECONDS';
    if (d !== 'DELOAD' || !c || !Number.isInteger(c.SETS) || c.SETS < 1 || c.SETS !== v) return false;
    if (Object.keys(c).some(function(k) { return ['SETS', 'LOAD', 'RIR'].indexOf(k) < 0; })) return false;
    if ('LOAD' in c && (!(_num(c.LOAD) > 0) || !/^(KG|LB)$/.test(loadUnit))) return false;
    if ('RIR' in c && (_num(c.RIR) === null || c.RIR < 0 || c.RIR > 5)) return false;
    return true;
  }
  // T1490: a session is addressed by the POSITION of its day in the plan (the athlete app writes log_W_D_* by position). Some plans number `dayIndex` from 1,
  // so every lookup missed by one day and nothing applied. Exactly that shape (1..n in order, three days or more: fewer cannot be told apart from an extract of a longer plan)
  // is re-read by position, in memory only; any other plan is untouched.
  function sessionDays(plan) {
    var days = Array.isArray(plan && plan.days) ? plan.days : [];
    if (days.length < 3 || !days.every(function(d, i) { return d && d.dayIndex === i + 1; })) return days;
    return days.map(function(d, i) { return Object.assign({}, d, { dayIndex: i }); });
  }
  function _daysWithPid(plan, pid) {
    return sessionDays(plan).filter(function(d) { return (d.exercises || []).some(function(e) { return e.prescriptionExerciseId === pid; }); })
      .map(function(d) { return d.dayIndex; }).filter(Number.isInteger).sort(function(a, b) { return a - b; });
  }
  function _nextExposure(plan, pid, week, day) {
    var days = _daysWithPid(plan, pid), last = Number(plan && plan.weeks);
    if (!Number.isInteger(week) || !Number.isInteger(day) || !Number.isInteger(last)) return null;
    for (var w = week; w <= last; w++) for (var i = 0; i < days.length; i++) if (w > week || days[i] > day) return { week: w, dayIndex: days[i] };
    return null;
  }

  // -> { usable, reason, provenance, overlay, record, state }   (pure decision; no flag: the flag is applied by resolveEffective)
  function evaluateOverlay(input) {
    input = input || {};
    var pid = input.pid, week = input.week, day = input.dayIndex;
    var targetExec = input.executionExerciseId || pid;
    function no(reason, prov, extra) { return Object.assign({ usable: false, reason: reason, provenance: prov || PROVENANCE.BASE_PLAN, overlay: null, record: null, state: null }, extra || {}); }
    if (!input.clientId || !input.planId || !pid || !Number.isInteger(week) || !Number.isInteger(day)) return no('IDENTITY_MISSING');
    var found = _values(input.overlays).filter(function(o) {
      var matchPid = o && o.prescriptionExerciseId === pid;
      var matchExec = (o.executionExerciseId || o.prescriptionExerciseId) === targetExec;
      return o && o.schema === OVERLAY_SCHEMA && o.clientId === input.clientId && o.planId === input.planId &&
        matchPid && matchExec && o.target && o.target.week === week && o.target.dayIndex === day;
    });
    if (!found.length) return no('NO_OVERLAY');
    if (found.length > 1) return no('AMBIGUOUS_OVERLAYS');
    var o = found[0], r = input.records && input.records[o.sourceRecordKey];
    if (!r) return no('RECORD_MISSING');
    if (r.key !== o.sourceRecordKey || r.clientId !== o.clientId || r.planId !== o.planId || r.prescriptionExerciseId !== o.prescriptionExerciseId ||
        o.key !== 'ovl_' + r.key || !r.lifecycle || r.lifecycle.overlayKey !== o.key) return no('RECORD_OVERLAY_INCONSISTENT');
    if (r.state !== 'APPLIED' && r.state !== 'CONSUMED') return no('OVERLAY_' + r.state, PROVENANCE.BASE_PLAN, { state: r.state });
    if (o.status !== r.state) return no('RECORD_OVERLAY_INCONSISTENT');
    if (!validOverlayValues(o)) return no('OVERLAY_VALUES_INVALID');
    if (input.planId !== input.activePlanId) return no('PLAN_MISMATCH');
    var ok = { usable: true, reason: null, provenance: PROVENANCE.CANONICAL_OVERLAY, overlay: o, record: r, state: r.state };
    if (input.safetyConflict === true || painReportedBetween(input.entries, r.source, o.target)) return no('SAFETY_CONFLICT', PROVENANCE.SAFETY_FALLBACK, { state: r.state });
    // CONSUMED: the trusted server only consumes an application that was still valid when the exposure started (consumeOverlayTransaction re-runs this evaluation), so it keeps
    // governing the exposure it was consumed in.
    if (r.state === 'CONSUMED') return ok;
    // T599-R (D-02): a started exposure keeps the prescription it STARTED with — but an invalidation (Coach decision, plan revision) that happened BEFORE the first persisted
    // working set already ended the overlay's authority, and executing the exposure afterwards must not revive it. Order of persisted events decides; a tie or an unknown
    // order (no timestamp) fails closed. An invalidation AFTER the first set is not retroactive.
    var start = exposureStart(input.entries, pid, week, day, input.trustedStarts === true ? { markers: input.startMarkers } : null, targetExec);
    function beforeStart(at) { return !start.started || start.at === null || at === null || at <= start.at; }
    // Any exact Coach decision since the source calculation counts: the apply gate refused every decision it could SEE at commit, so a
    // decision visible now was necessarily written after the commit (independent of clock skew between devices).
    // T602: the reference instant is when the SERVER materialized the record (record.createdAt); `source.calculatedAt` comes from the athlete device and is only a fallback.
    var calcAt = _time(r.createdAt); if (calcAt === null) calcAt = _time(r.source && r.source.calculatedAt);
    var from = calcAt, overrideAt = null, overridden = false;
    (Array.isArray(input.interventions) ? input.interventions : []).forEach(function(iv) {
      if (!(iv && iv.targetType === 'EXERCISE' && iv.targetId === pid && (!iv.planId || iv.planId === input.planId) && _time(iv.decidedAt) !== null &&
        from !== null && _time(iv.decidedAt) >= from && iv.action !== 'NO_CHANGE')) return;
      overridden = true; var t = _time(iv.decidedAt); if (overrideAt === null || t < overrideAt) overrideAt = t;
    });
    if (overridden && beforeStart(overrideAt)) return no('COACH_OVERRIDE', PROVENANCE.COACH_OVERRIDE, { state: r.state });
    // T602: a trusted caller (the server executor) supplies the plan document's own commit time (`serverPlanUpdatedAt`, Firestore updateTime): it is >= the real revision time whatever
    // clock the Coach app had, so it can only make the decision stricter. Display callers (the Client) have no such metadata and use plan.updatedAt.
    var plan = input.plan || {}, planAt = _ms(input.serverPlanUpdatedAt); if (planAt === null) planAt = _time(plan.updatedAt);
    var t = _nextExposure(plan, pid, r.source && r.source.week, r.source && r.source.dayIndex);
    var targetDay = sessionDays(plan).filter(function(d) { return d.dayIndex === day; })[0];
    var inTarget = ((targetDay && targetDay.exercises) || []).filter(function(e) { return e.prescriptionExerciseId === pid; });
    if (planAt === null || calcAt === null || planAt > calcAt || inTarget.length !== 1 || !t || t.week !== week || t.dayIndex !== day) {
      var revisedAfterCalc = planAt !== null && calcAt !== null && planAt > calcAt;
      if (!(start.started && revisedAfterCalc && !beforeStart(planAt))) return no('TARGET_INVALIDATED', PROVENANCE.BASE_PLAN, { state: r.state });
    }
    return ok;
  }

  function _fmt(n) { return String(Number(n)); }
  var LOAD_UNIT = function(u) { return String(u).toUpperCase() === 'LB' ? 'lb' : 'kg'; };
  function _presentation(o) {
    var c = o.components || null;
    if (o.dimension === 'SETS') return { label: LABEL, text: _fmt(o.previousValue) + ' → ' + _fmt(o.appliedValue) + ' series' };
    if (o.dimension === 'FREEZE') return { label: LABEL, text: 'Carga congelada' + (_num(o.appliedValue) !== null ? ' · ' + _fmt(o.appliedValue) + ' ' + LOAD_UNIT(o.unit) : '') };
    if (o.dimension === 'DELOAD') {
      var bits = ['Descarga: ' + _fmt(o.previousValue) + ' → ' + _fmt(o.appliedValue) + ' series'];
      if (c && _num(c.LOAD) !== null) bits.push("carga " + _fmt(c.LOAD) + " " + LOAD_UNIT(o.loadUnit || o.unit));
      return { label: LABEL, text: bits.join(' · ') };
    }
    var unit = o.dimension === 'LOAD' ? LOAD_UNIT(o.unit) : o.dimension === 'REPS' ? 'reps' : 's';
    return { label: LABEL, text: _fmt(o.previousValue) + ' → ' + _fmt(o.appliedValue) + ' ' + unit };
  }
  function _copy(s) { return Object.assign({}, s); }
  // Sets that are NOT explicitly tagged warm-up / drop / intensification (an overlay adjusts the STANDARD working sets).
  function _isStd(s) { return !_kind(s); }
  // Standard-set COUNT change: remove trailing standard sets, or clone the last standard set right after it. Tagged sets keep their values; setIndex is renumbered by position.
  function _withSetCount(sets, n) {
    var out = sets.map(_copy), std = [];
    out.forEach(function(s, i) { if (_isStd(s)) std.push(i); });
    if (!std.length || !Number.isInteger(n) || n < 1 || n === std.length) return out;
    if (n < std.length) {
      var drop = std.slice(n); out = out.filter(function(s, i) { return drop.indexOf(i) < 0; });
    } else {
      var at = std[std.length - 1], clone = out[at], extra = [];
      for (var k = std.length; k < n; k++) extra.push(_copy(clone));
      out = out.slice(0, at + 1).concat(extra).concat(out.slice(at + 1));
    }
    return out.map(function(s, i) { return Object.assign(s, { setIndex: i }); });
  }
  function _applyValue(sets, dim, value) {
    return sets.map(function(bs) {
      var eff = _copy(bs); if (!_isStd(bs)) return eff;
      if (dim === 'LOAD') eff.load = value; else if (dim === 'REST') eff.restSeconds = value; else if (dim === 'REPS' && _num(bs.repsTarget) !== null) eff.repsTarget = value;
      return eff;
    });
  }
  function _effectiveSets(baseSets, o, carriedVals) {
    var base = (Array.isArray(baseSets) ? baseSets : []).map(_copy), eff = base.map(_copy);
    // 1) continuity: what an earlier CONSUMED application established stays in force (never silently back to the plan)
    carriedVals = carriedVals || {};
    ['LOAD', 'REPS', 'REST'].forEach(function(d) { if (carriedVals[d]) eff = _applyValue(eff, d, carriedVals[d].value); });
    if (carriedVals.SETS) eff = _withSetCount(eff, carriedVals.SETS.value);
    // 2) the overlay of THIS exposure
    if (o) {
      if (o.dimension === 'LOAD' || o.dimension === 'FREEZE' || o.dimension === 'REPS' || o.dimension === 'REST') eff = _applyValue(eff, o.dimension === 'FREEZE' ? 'LOAD' : o.dimension, o.appliedValue);
      else if (o.dimension === 'SETS') eff = _withSetCount(eff, o.appliedValue);
      else if (o.dimension === 'DELOAD' && o.components) {
        if (_num(o.components.LOAD) !== null) eff = _applyValue(eff, 'LOAD', o.components.LOAD);
        if (_num(o.components.SETS) !== null) eff = _withSetCount(eff, o.components.SETS);
        if (_num(o.components.RIR) !== null) eff = eff.map(function(x) { var y = _copy(x); if (_isStd(x)) y.rirTarget = o.components.RIR; return y; });
      }
      // FREEZE holds the executed load authorized by the server, never a legacy numerical Coach load.
    }
    return eff.map(function(e, i) { var b = base[i] || null; return { base: b ? _copy(b) : null, effective: e, adjusted: !b || JSON.stringify(b) !== JSON.stringify(e) }; });
  }

  // CONTINUITY (T586). An application that was CONSUMED (the athlete executed the exposure it targeted) keeps governing the next exposures of the SAME exercise until a later
  // application replaces it: LOAD / REPS / REST / SETS are carried; DELOAD and FREEZE are scoped to their own exposure (a deload week is not the new baseline). The carry is
  // dropped (back to the plan) on: a plan revision after the source calculation, an exact Coach decision on the PID since then, an articular-pain report after the source, a unit change.
  function _before(a, b) { return a.week < b.week || (a.week === b.week && a.dayIndex < b.dayIndex); }
  var CARRIED_DIMS = ['LOAD', 'REPS', 'REST', 'SETS'];
  function carriedBaseline(input) {
    input = input || {}; var out = {}, pid = input.pid, here = { week: input.week, dayIndex: input.dayIndex };
    var targetExec = input.executionExerciseId || pid;
    if (!input.clientId || !input.planId || !pid || !Number.isInteger(here.week) || !Number.isInteger(here.dayIndex) || input.planId !== input.activePlanId) return out;
    var plan = input.plan || {}, planAt = _time(plan.updatedAt), best = {};
    _values(input.overlays).forEach(function(o) {
      if (!o || o.schema !== OVERLAY_SCHEMA || o.clientId !== input.clientId || o.planId !== input.planId || o.prescriptionExerciseId !== pid || !o.target || !validOverlayValues(o)) return;
      var oExec = o.executionExerciseId || o.prescriptionExerciseId;
      if (oExec !== targetExec) return;
      if (CARRIED_DIMS.indexOf(o.dimension) < 0 || !_before(o.target, here) || o.status !== 'CONSUMED') return;
      var r = input.records && input.records[o.sourceRecordKey];
      if (!r || r.state !== 'CONSUMED' || r.key !== o.sourceRecordKey || r.clientId !== o.clientId || r.planId !== o.planId || r.prescriptionExerciseId !== pid || o.key !== 'ovl_' + r.key) return;
      var rExec = r.executionExerciseId || r.prescriptionExerciseId;
      if (rExec !== targetExec) return;
      var cur = best[o.dimension]; if (!cur || _before(cur.target, o.target)) best[o.dimension] = o;
    });
    Object.keys(best).forEach(function(d) {
      var o = best[d], calcAt = _time(o.source && o.source.calculatedAt);
      if (calcAt === null || planAt === null || planAt > calcAt) return;
      var overridden = (Array.isArray(input.interventions) ? input.interventions : []).some(function(iv) {
        return iv && iv.targetType === 'EXERCISE' && iv.targetId === pid && (!iv.planId || iv.planId === input.planId) && _time(iv.decidedAt) !== null && _time(iv.decidedAt) >= calcAt && iv.action !== 'NO_CHANGE'; });
      if (overridden || painReportedBetween(input.entries, o.source, here)) return;
      if (d === 'LOAD' && input.unit && String(input.unit).toUpperCase() !== String(o.unit).toUpperCase()) return;
      if (_num(o.appliedValue) === null) return;
      out[d] = { value: o.appliedValue, unit: o.unit || null, overlayKey: o.key, target: o.target, executionExerciseId: targetExec };
    });
    return out;
  }

  // Effective prescription for one exposure. input = evaluateOverlay input + { baseSets, unit (current display unit, for LOAD) }.
  function resolveEffective(input) {
    input = input || {};
    var baseSets = Array.isArray(input.baseSets) ? input.baseSets : [];
    var pid = input.pid, targetExec = input.executionExerciseId || pid;
    var isVariant = !!(targetExec && targetExec !== pid);
    function base(reason, prov, extra) {
      return Object.assign({ provenance: prov || PROVENANCE.BASE_PLAN, reason: reason, overlayKey: null, dimension: null, previousValue: null, appliedValue: null, unit: null, presentation: null,
        sets: baseSets.map(function(s) {
          var b = _copy(s), eff = _copy(s);
          if (isVariant) eff.load = null; // No automatic load adoption from original exercise without own baseline
          return { base: b, effective: eff, adjusted: isVariant && b.load !== null };
        }) }, extra || {});
    }
    // T570-R: READING a canonical overlay is not applying one. Overlays are writable only by the trusted server executor (Firestore rules
    // reject every athlete/Coach write), so a reader that passes canonicalOverlayRead may display what exists; with none it is the base plan.
    if (!NUMERIC_APPLY_ENABLED && input.canonicalOverlayRead !== true) return base('NUMERIC_APPLY_DISABLED');
    var carried = carriedBaseline(input), hasCarry = Object.keys(carried).length > 0;
    function carriedOnly(reason, prov) {
      if (!hasCarry) return base(reason, prov);
      var pres = Object.keys(carried).map(function(d) { return d === 'LOAD' ? _fmt(carried[d].value) + ' ' + LOAD_UNIT(carried[d].unit) : d === 'REPS' ? _fmt(carried[d].value) + ' reps' : d === 'SETS' ? _fmt(carried[d].value) + ' series' : _fmt(carried[d].value) + ' s'; });
      var effSets = _effectiveSets(baseSets, null, carried);
      if (isVariant && !carried.LOAD) {
        effSets = effSets.map(function(x) { var y = _copy(x); y.effective = _copy(y.effective); y.effective.load = null; return y; });
      }
      return { provenance: PROVENANCE.CARRIED_OVERLAY, reason: reason, overlayKey: null, dimension: null, previousValue: null, appliedValue: null, unit: null, carried: carried,
        presentation: { label: LABEL, text: 'Vigente: ' + pres.join(' · ') }, sets: effSets };
    }
    var ev = evaluateOverlay(input);
    if (!ev.usable) {
      // a Coach override, a safety fallback or an invalidated target is a deliberate return to the plan: never carry past it
      if (ev.reason === 'SAFETY_CONFLICT' || ev.reason === 'COACH_OVERRIDE' || ev.reason === 'TARGET_INVALIDATED' || ev.reason === 'OVERLAY_VALUES_INVALID') return base(ev.reason, ev.provenance);
      return carriedOnly(ev.reason, ev.provenance);
    }
    var o = ev.overlay;
    var changesLoad = o.dimension === 'LOAD' || o.dimension === 'FREEZE' || (o.dimension === 'DELOAD' && o.components && 'LOAD' in o.components);
    if (changesLoad && input.unit && String(input.unit).toUpperCase() !== String(o.loadUnit || o.unit).toUpperCase()) return base('UNIT_MISMATCH');
    return { provenance: PROVENANCE.CANONICAL_OVERLAY, reason: null, overlayKey: o.key, state: ev.state, dimension: o.dimension, previousValue: o.previousValue, appliedValue: o.appliedValue,
      unit: o.unit, loadUnit: o.loadUnit || o.unit, components: o.components || null, provenanceDetail: o.provenance || null, equipmentSnapshot: o.equipmentSnapshot || null,
      roundingReason: o.roundingReason || null, carried: hasCarry ? carried : null, presentation: _presentation(o), sets: _effectiveSets(baseSets, o, carried) };
  }

  // Presentation of existing authority only: never calculates a candidate, enables a gate or writes.
  function describeProgression(input) {
    input = input || {};
    var result = resolveEffective(input), applied = result.provenance === PROVENANCE.CANONICAL_OVERLAY || result.provenance === PROVENANCE.CARRIED_OVERLAY;
    var targetExecId = input.executionExerciseId || input.pid;
    var records = _values(input.records).filter(function(r) { var t = r && r.nextExposure;
      var recExecId = (r && r.executionExerciseId) || (r && r.prescriptionExerciseId);
      return r && r.clientId === input.clientId && r.planId === input.planId && r.prescriptionExerciseId === input.pid &&
        recExecId === targetExecId && t && t.week === input.week && t.dayIndex === input.dayIndex;
    }).sort(function(a, b) { return (_time(b.source && b.source.calculatedAt) || 0) - (_time(a.source && a.source.calculatedAt) || 0); });
    var rec = records[0] || null, m = rec && rec.magnitude, state = applied ? (result.state || 'CONSUMED') : 'NO_AUTHORIZED_ADJUSTMENT';
    var reasons = [];
    if (!applied) {
      if (result.reason && ['NO_OVERLAY', 'NUMERIC_APPLY_DISABLED'].indexOf(result.reason) < 0) { reasons.push(result.reason); state = result.reason === 'COACH_OVERRIDE' ? 'COACH_REVIEW' : 'BLOCKED'; }
      else if (rec) {
        reasons = (m && m.reasonCodes || []).slice();
        if (m && m.coachReviewRequired) state = 'COACH_REVIEW';
        else if (rec.state === 'PENDING' && m && m.eligible) state = 'PENDING';
        else if (rec.state !== 'PENDING' || reasons.length) state = 'BLOCKED';
        if (!reasons.length && rec.reasonCode) reasons.push(rec.reasonCode);
      }
    }
    return { state: state, applied: applied, result: result, reasons: reasons, recordKey: rec && rec.key || null,
      ruleId: applied && result.provenanceDetail ? result.provenanceDetail.ruleId : (m && m.ruleId || null),
      previousLoad: rec && m && m.candidates && m.candidates[0] ? m.candidates[0].previousLoad : null,
      target: { week: input.week, dayIndex: input.dayIndex },
      hasAppliedLoad: applied && (['LOAD', 'FREEZE'].indexOf(result.dimension) >= 0 || !!(result.components && 'LOAD' in result.components) || !!(result.carried && result.carried.LOAD)) };
  }

  return { NUMERIC_APPLY_ENABLED: NUMERIC_APPLY_ENABLED, OVERLAY_SCHEMA: OVERLAY_SCHEMA, PROVENANCE: PROVENANCE, LABEL: LABEL,
    pidExposureStarted: pidExposureStarted, exposureStart: exposureStart, serverMillis: _ms, withServerDecisionTimes: withServerDecisionTimes, painReportedBetween: painReportedBetween, evaluateOverlay: evaluateOverlay, carriedBaseline: carriedBaseline, resolveEffective: resolveEffective,
    validOverlayValues: validOverlayValues, describeProgression: describeProgression, sessionDays: sessionDays };
});
