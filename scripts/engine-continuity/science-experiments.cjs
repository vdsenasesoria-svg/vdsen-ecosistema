'use strict';
const policy = require('../../assets/progression-magnitude-policy.js');
const { compareVolume } = require('../engine-validation/volume.cjs');

const optionalNumber = value => typeof value === 'number' && Number.isFinite(value);
function compareSeries(sets, prescription) {
  const working = policy.selectRepresentativeSet({ sets: sets.filter(s => s.done === true && !s.autoFilled && !s.pending) }, prescription)?.workingSets;
  if (!working?.length) return { status: 'NO_WORKING_EVIDENCE' };
  if (new Set(working.map(s => s.unit)).size !== 1 || !['KG', 'LB'].includes(working[0].unit)) return { status: 'UNIT_UNPROVEN' };
  const rows = working.map(s => {
    const rx = prescription.sets[s.setIndex];
    if (!rx || !optionalNumber(s.load) || !optionalNumber(s.reps) || !optionalNumber(rx.repsTarget) || rx.repsTarget <= 0 ||
        !optionalNumber(s.rirReal) || !optionalNumber(rx.rirTarget)) return null;
    return { ratio: s.reps / rx.repsTarget, effort: s.rirReal - rx.rirTarget,
      load: s.load, index: s.setIndex, rest: optionalNumber(s.restSeconds) ? s.restSeconds : null };
  });
  if (rows.some(r => !r)) return { status: 'INCOMPLETE_COMPARISON' };
  const ratios = rows.map(r => r.ratio).sort((a, b) => a - b), middle = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[middle] : (ratios[middle] + ratios[middle - 1]) / 2;
  return { status: 'COMPARED', last: rows.at(-1).ratio, best: ratios.at(-1), median,
    allWithin: rows.every(r => r.ratio >= 1 && r.effort >= 0),
    weightedRatio: rows.reduce((s, r, i) => s + r.ratio * (i + 1), 0) / ((rows.length * (rows.length + 1)) / 2),
    loss: rows[0].ratio - rows.at(-1).ratio, homogeneousLoad: new Set(rows.map(r => r.load)).size === 1,
    incompleteRest: rows.some(r => r.rest === null), rows };
}

function arbitrate(signals) {
  // Experimental rules for reviewing competing proposals. No policy or grants are changed.
  for (const [field, state, rationale] of [
    ['authorityInvalid', 'BLOCKED', 'AUTHORITY_CHANGED'],
    ['pain', 'REVIEW', 'SAFETY_REVIEW'],
    ['invalidEvidence', 'REVIEW', 'EVIDENCE_UNPROVEN'],
    ['deloadDeclared', 'HOLD', 'PRESCRIPTION_PHASE'],
    ['fatigueConflict', 'REVIEW', 'RECOVERY_CONFLICT'],
    ['incompatibleProposals', 'REVIEW', 'RULE_CONFLICT'],
  ]) if (signals[field] === true) return { state, rationale };
  return { state: 'OBSERVE', rationale: 'CANONICAL_PROPOSAL' };
}

function volumeByExposure(rows) {
  const dimensions = rows.map(r => {
    if (!Number.isSafeInteger(r.exposure) || r.exposure < 1) throw new TypeError('VOLUME_EXPOSURE');
    return { ...r, setKey: JSON.stringify([r.exposure, r.setKey]) };
  });
  const report = compareVolume(dimensions);
  const frequencies = {};
  for (const exposure of new Set(rows.map(r => r.exposure))) {
    const summary = compareVolume(rows.filter(r => r.exposure === exposure));
    for (const [state, attribution] of Object.entries(summary.attribution)) {
      const count = frequencies[state] ||= Object.create(null);
      for (const [muscle, entry] of Object.entries(attribution)) {
        if (entry.direct > 0 || entry.indirect > 0) count[muscle] = (count[muscle] || 0) + 1;
      }
    }
  }
  return { ...report, frequencies };
}
module.exports = { compareSeries, arbitrate, volumeByExposure };
