'use strict';
// T1468: how the standing mandate moves load on ANY equipment, and what progresses when the load cannot move.
// Pure (no I/O, no clock). It never decides WHETHER to progress nor in which direction: the magnitude / structural policies do. It only answers
// "which load can actually be asked for, inside the caps of this kind of equipment" and, when none exists, hands the same upward step to reps and then sets.
const resolver = require('../assets/progression-equipment-resolver.js');
const structural = require('../assets/progression-structural-policy.js');

const MAX_LOAD_PCT = 10;   // per exposure, every kind

// `step` is used only when the Coach has not configured the real increments of that equipment.
const KINDS = Object.freeze({
  DUMBBELL: { step: { KG: 2, LB: 5 }, maxAbs: { KG: 4, LB: 10 }, ceiling: { KG: 40, LB: 88 } },   // per hand (owner decision)
  BARBELL: { step: { KG: 2.5, LB: 5 }, maxAbs: { KG: 10, LB: 20 } },
  MACHINE: { step: { KG: 5, LB: 10 }, maxAbs: { KG: 10, LB: 20 } },
  CABLE: { step: { KG: 2.5, LB: 5 }, maxAbs: { KG: 5, LB: 10 } },
  BODYWEIGHT: { step: { KG: 2.5, LB: 5 }, maxAbs: { KG: 5, LB: 10 } },   // added ballast
  OTHER: { step: { KG: 2.5, LB: 5 }, maxAbs: { KG: 5, LB: 10 } },
  ASSISTED: null,   // the logged number is a counterweight (higher = easier): it is never raised automatically
});

const clean = (n) => Math.round(n * 1e6) / 1e6;

// The kind only chooses a step and a cap, never an identity. The name is a fallback and, for assistance, it can only REMOVE a load move.
function kindOf({ ref, name, contract }) {
  const n = String(name || '').toLowerCase();
  if (contract === 'ASSISTANCE' || /asistid|assisted/.test(n)) return 'ASSISTED';
  const type = String((ref && ref.equipmentType) || '').toLowerCase(), id = String((ref && ref.equipmentId) || '').toLowerCase();
  if (/dumbbell/.test(id) || /mancuerna|dumbbell/.test(n)) return 'DUMBBELL';
  if (type === 'cable' || /polea|cable|cruce/.test(n)) return 'CABLE';
  if (type === 'barbell' || type === 'trap_bar' || /\bbarra\b|barbell/.test(n)) return 'BARBELL';
  if (type === 'machine' || /m[aá]quina|machine|prensa|hack|smith|multipower/.test(n)) return 'MACHINE';
  if (/peso corporal|bodyweight|dominada|fondos|flexiones/.test(n)) return 'BODYWEIGHT';
  return 'OTHER';
}

// -> { ok: true, resolution } (what the overlay consumer accepts) | { ok: false, reason }
function planLoad({ ref, kind, unit, current, raw, direction }) {
  const u = String(unit || '').toUpperCase(), rules = KINDS[kind], no = (reason) => ({ ok: false, reason });
  if (kind === 'ASSISTED') return no('ASSISTED_EQUIPMENT');
  if (!rules || (u !== 'KG' && u !== 'LB')) return no('LOAD_UNIT_UNKNOWN');
  if (!(Number.isFinite(current) && current > 0 && Number.isFinite(raw) && raw > 0) || (direction !== 'UP' && direction !== 'DOWN')) return no('LOAD_BASE_INVALID');
  const up = direction === 'UP', sign = up ? 1 : -1;
  let edge = current + sign * Math.min(current * MAX_LOAD_PCT / 100, rules.maxAbs[u]);
  if (up && rules.ceiling) edge = Math.min(edge, rules.ceiling[u]);
  const target = clean(up ? Math.min(raw, edge) : Math.max(raw, edge));
  const moves = (v) => Number.isFinite(v) && (up ? v > current && v <= edge + 1e-9 : v < current && v >= edge - 1e-9);
  if (!(up ? target > current : target < current)) return no('LOAD_AT_LIMIT');

  if (ref && ref.loadIncrement) {   // the real increments of this equipment win over any default
    for (const mode of up ? ['CEIL', 'FLOOR'] : ['NEAREST', 'CEIL']) {
      const r = resolver.resolveLoad({ currentLoad: current, desiredLoad: target, direction, unit: u, equipment: ref, roundingMode: mode });
      if (r.resolutionState === 'UNIT_MISMATCH') return no('UNIT_MISMATCH');
      if (r.resolutionState === 'RESOLVED' && moves(r.realizableLoad)) {
        return { ok: true, resolution: Object.assign({}, r, { requestedLoad: raw, delta: clean(r.realizableLoad - current) }) };
      }
    }
    return no('NEXT_LOAD_ABOVE_CAP');
  }
  const step = rules.step[u];
  let k = Math.max(1, Math.round(Math.abs(target - current) / step));
  while (k > 0 && !moves(clean(current + sign * k * step))) k--;
  if (!k) return no('NEXT_LOAD_ABOVE_CAP');
  const load = clean(current + sign * k * step);
  return { ok: true, resolution: { resolutionState: 'ADVISORY', incrementSource: 'ADVISORY_GENERIC', equipmentId: null, unit: u, requestedLoad: raw, currentLoad: current,
    realizableLoad: load, delta: clean(load - current), roundingReason: 'DEFAULT_STEP_' + step, incrementKind: null, reasons: [] } };
}

// An UPWARD load that no equipment step can reach becomes one more rep (inside the range), and at the top of the range one more set.
// -> a new record (LOAD candidate replaced, `fallback` trace) or null when neither has room. The input record is not mutated.
function fallbackRecord({ record, reason, prescription, plan, entries }) {
  const m = record && record.magnitude;
  if (!m || m.direction !== 'UP' || !prescription) return null;
  const load = (m.candidates || []).find((c) => c && c.dimension === 'LOAD');
  const ev = m.evidence || {}, range = ev.repRange;
  if (!load) return null;
  const swap = (dimension, previousValue, finalCandidate, extra) => Object.assign({}, record, { dimension, magnitude: Object.assign({}, m, { dimension,
    candidates: [Object.assign({ dimension, ruleId: load.ruleId, previousValue, rawCandidate: finalCandidate, finalCandidate, boundState: null, blockers: [] }, extra)],
    fallback: { from: 'LOAD', to: dimension, reason, requestedLoad: load.rawCandidate } }) });
  const target = Number(ev.repsTarget);
  if (range && Number.isSafeInteger(target) && target + 1 <= range.max) return swap('REPS', target, target + 1, { delta: 1 });

  const sets = (prescription.sets || []).length, cost = Number(prescription.fatigueCost);
  const maxSets = !prescription.fatigueCost ? structural.DEFAULT_MAX_SETS : cost >= 5 ? 3 : cost >= 4 ? 4 : cost >= 3 ? 5 : 6;
  if (!sets || sets + 1 > maxSets) return null;
  const muscle = structural.MEV_MRV[prescription.muscleGroup] ? prescription.muscleGroup : null;
  if (muscle) {
    const weekly = structural.weeklyVolume(plan, entries, record.source && record.source.week, muscle);
    const ceiling = structural.volumeCeiling(muscle, structural.priorityOf(plan, muscle));
    if (weekly === null || (ceiling !== null && weekly + 1 > ceiling)) return null;
  }
  return swap('SETS', sets, sets + 1);
}

module.exports = { MAX_LOAD_PCT, KINDS, kindOf, planLoad, fallbackRecord };
