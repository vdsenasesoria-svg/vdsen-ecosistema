'use strict';
const { batch, simulate, profiles, horizons } = require('../engine-validation/simulate.cjs');

const modes = Object.freeze(['A2', 'HYSTERESIS', 'SUCCESSIVE', 'MEAN', 'MEDIAN', 'QUALITY', 'COMBINED']);
const increment = (counts, key, n = 1) => { counts[key] = (counts[key] || 0) + n; };

function auditA2(includeEvents = false) {
  const base = batch(20, 956);
  const totals = { classified: {}, secondary: {}, signDirections: {}, amplitudes: {}, noPrior: {}, sources: {},
    decisions: 0, opportunities: 0, signedAdjustments: 0, switches: 0, adjacent: 0, withoutNewSlot: 0,
    crossDimension: 0, deloadInvolved: 0, missedIntervening: 0, directionToHold: {}, holdToDirection: {} };
  const cases = { unresolved: [], reversals: [], oneExposure: [] };
  for (const profile of profiles) for (const weeks of horizons) for (let seed = 956; seed < 976; seed++) {
    let lastSigned = null, previous = null, missingSinceSigned = false;
    simulate(profile, weeks, seed, { observe(e) {
      totals.opportunities++;
      if (e.kind === 'MISSING' || e.kind === 'SUBSTITUTION_UNOBSERVED') {
        missingSinceSigned = true; increment(totals.sources, e.kind); previous = null; return;
      }
      totals.decisions++;
      const id = [profile, weeks, seed, e.i], signed = e.kind === 'ADJUSTED' && ['UP', 'DOWN'].includes(e.direction);
      if (e.kind === 'UNRESOLVED') {
        increment(totals.classified, e.primary);
        increment(totals.secondary, e.rule || 'NO_RULE');
        cases.unresolved.push({ id, primary: e.primary, rule: e.rule, dimension: e.dimension, reasons: e.reasons });
      }
      if (e.oneExposure) {
        increment(totals.noPrior, e.rule + '/' + e.direction);
        cases.oneExposure.push({ id, rule: e.rule, direction: e.direction, sets: e.setCount,
          dimension: e.dimension, magnitude: e.magnitude, fatigue: e.fatigueSignal, result: e.kind });
      }
      if (previous?.signed && e.kind === 'HOLD') increment(totals.directionToHold, previous.direction);
      if (previous?.kind === 'HOLD' && signed) increment(totals.holdToDirection, e.direction);
      previous = { ...e, signed };
      if (!signed) return;
      totals.signedAdjustments++;
      if (lastSigned && lastSigned.direction !== e.direction) {
        const gap = e.i - lastSigned.i, cross = lastSigned.dimension !== e.dimension;
        const deload = e.dimension === 'DELOAD' || lastSigned.dimension === 'DELOAD';
        totals.switches++;
        if (gap === 1) totals.adjacent++;
        if (gap <= 0) totals.withoutNewSlot++;
        if (cross) totals.crossDimension++;
        if (deload) totals.deloadInvolved++;
        if (missingSinceSigned) totals.missedIntervening++;
        increment(totals.signDirections, lastSigned.direction + '_TO_' + e.direction);
        if (!cross && Number.isFinite(lastSigned.appliedDelta) && Number.isFinite(e.appliedDelta)) {
          const record = totals.amplitudes[e.dimension] ||= { n: 0, absoluteCombined: 0, maxGap: 0 };
          record.n++; record.absoluteCombined += Math.abs(lastSigned.appliedDelta) + Math.abs(e.appliedDelta);
          record.maxGap = Math.max(record.maxGap, gap);
        }
        cases.reversals.push({ id, from: lastSigned.direction, to: e.direction, fromDimension: lastSigned.dimension,
          toDimension: e.dimension, gap, cross, deload, observedShock: e.tired, interveningMissing: missingSinceSigned });
      }
      lastSigned = e; missingSinceSigned = false;
    } });
  }
  if (cases.unresolved.length !== base.totals.unresolved || cases.oneExposure.length !== base.totals.noPrior ||
    totals.switches !== base.totals.oscillations) throw new Error('A2_COUNTERS_DIVERGED');
  return { schema: 'vdsen-a2-audit-v1', base, totals, ...(includeEvents && { cases }) };
}

function stabilizer(mode) {
  if (!modes.includes(mode)) throw new TypeError('UNKNOWN_MODEL');
  let previous = null, history = [];
  return e => {
    if (mode === 'A2') return true;
    // Never suppress the engine's safety branch. Missing slots reset persistence.
    if (previous && e.i - previous.i !== 1) history = [];
    history.push({ ...e }); history = history.slice(-3);
    const prior = previous; previous = e;
    if (e.safety || e.direction !== 'UP') return true;
    const previousUp = prior?.i === e.i - 1 && prior.direction === 'UP';
    const signals = history.map(h => h.strength).sort((a, b) => a - b);
    const mean = signals.reduce((n, v) => n + v, 0) / signals.length;
    const median = signals[Math.floor((signals.length - 1) / 2)];
    const quality = history.map(h => ({ signal: h.strength, weight: h.setCount * (h.tired ? 0.25 : 1) }));
    const weighted = quality.reduce((n, q) => n + q.signal * q.weight, 0) / quality.reduce((n, q) => n + q.weight, 0);
    if (mode === 'HYSTERESIS') return e.strength >= 2 || prior?.direction === 'UP';
    if (mode === 'SUCCESSIVE') return previousUp;
    if (mode === 'MEAN') return mean >= 1;
    if (mode === 'MEDIAN') return median >= 1;
    if (mode === 'QUALITY') return weighted >= 1 && !e.tired;
    return previousUp && weighted >= 1 && !e.tired;
  };
}

function experiment({ repetitions = 56, seed = 986, comparisons = 10 } = {}) {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 100 ||
    !Number.isSafeInteger(seed) || seed < 0 || !Number.isSafeInteger(comparisons) || comparisons < 1 || comparisons > repetitions) {
    throw new TypeError('EXPERIMENT_INPUT');
  }
  const outputs = {};
  const schedules = [[0], [0, 2], [0, 2, 4]];
  for (const mode of modes) for (const [group, start, count] of [
    ['development', seed, mode === 'A2' ? repetitions : comparisons],
    ['holdout', seed + 100_000, comparisons],
  ]) {
    const summary = (outputs[mode] ||= {})[group] = { scenarios: 0, evaluations: 0, held: 0, unresolved: 0,
      incomplete: 0, changesUp: 0, changesDown: 0, reversals: 0, authorizations: 0, duplicates: 0, unexplained: 0,
      absoluteLoadChange: 0, afterShockFirstDown: {}, finalLoadSum: 0, finalSetSum: 0, engineReview: 0, replayed: 0, safetyAdjusted: 0 };
    for (const profile of profiles) for (const weeks of [...horizons, 24]) for (const days of schedules) {
      for (let n = 0; n < count; n++) {
        const shockAt = Math.floor(weeks * days.length / 2);
        let first = null;
        const result = simulate(profile, weeks, start + n, { days, shock: true, admit: stabilizer(mode), observe(e) {
          if (['MISSING', 'SUBSTITUTION_UNOBSERVED'].includes(e.kind)) { summary.incomplete++; return; }
          summary.evaluations++;
          if (e.kind === 'HOLD' || e.kind === 'EXPERIMENTAL_HOLD') summary.held++;
          if (e.kind === 'REJECTED') summary.engineReview++;
          if (e.kind !== 'ADJUSTED') return;
          if (!e.rule) summary.unexplained++;
          if (e.direction === 'UP') summary.changesUp++;
          if (e.direction === 'DOWN') {
            summary.changesDown++;
            if (e.i >= shockAt && first === null) first = e.i - shockAt;
          }
          if (e.safety) summary.safetyAdjusted++;
          if (e.dimension === 'LOAD') summary.absoluteLoadChange += Math.abs(e.appliedDelta);
        } });
        summary.scenarios++;
        summary.reversals += result.counts.oscillations;
        summary.unresolved += result.counts.unresolved;
        summary.duplicates += result.counts.duplicateRecords;
        summary.replayed += result.counts.duplicateReplays;
        summary.finalLoadSum += result.final.load; summary.finalSetSum += result.final.sets;
        increment(summary.afterShockFirstDown, first === null ? 'UNOBSERVED' : first);
      }
    }
  }
  return { schema: 'vdsen-longitudinal-v2', seed, repetitions, holdoutSeed: seed + 100_000, comparisons, outputs };
}

if (require.main === module) {
  const arg = process.argv[2];
  if (!arg || arg === 'audit' || arg === 'events') console.log(JSON.stringify(auditA2(arg === 'events'), null, 2));
  else if (arg === 'experiment') console.log(JSON.stringify(experiment(), null, 2));
  else throw new Error('Use audit, events or experiment');
}
module.exports = { auditA2, experiment, stabilizer, modes };
