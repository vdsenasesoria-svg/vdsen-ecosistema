import { pathToFileURL } from 'node:url';
import policy from '../../assets/progression-magnitude-policy.js';
import equipment from '../../assets/progression-equipment-resolver.js';
import { exposure } from './synthetic.cjs';
import { random, progressionInput } from './overnight-fixtures.cjs';

export const SEED = 0x170c2026;
const PROFILES = ['rápido', 'estándar', 'lento', 'meseta', 'ausencias', 'fatiga'];
const DAYS = [0, 1, 2, 3, 4];
const LOAD_JUMP_LIMIT = 15;
const quantile = (ordered, q) => ordered.length ? ordered[Math.max(0, Math.ceil(ordered.length * q) - 1)] : 0;
export function percentiles(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return { p50: quantile(sorted, 0.50), p95: quantile(sorted, 0.95), p99: quantile(sorted, 0.99), max: sorted.at(-1) ?? 0 };
}

function stimuli(index, seed) {
  const profile = Math.floor(index / 2) % PROFILES.length;
  const next = random((seed + Math.imul(index + 1, 0x9e3779b9)) >>> 0);
  const sessions = [];
  for (let week = 1; week <= 24; week++) {
    for (const dayIndex of DAYS) {
      const plateau = profile === 3 && ((week - 1) % 8 === 2 || (week - 1) % 8 === 3);
      const sustainedFatigue = profile === 5 && (week % 8 === 6 || week % 8 === 7);
      const absent = (profile === 4 && week % 7 === 0) || next(100) < (profile === 4 ? 10 : 3);
      const strengthNoise = next(5) - 2;
      const fast = profile === 0 || (profile === 1 && next(2) === 1);
      sessions.push({ week, dayIndex, plateau, sustainedFatigue, absent, strengthNoise, fast,
        spurious: next(100) === 0, weak: next(100) < 3, noRir: next(100) < 3 });
    }
  }
  return { profile, sessions };
}

function numericProposal(result, load, unit) {
  const c = result.candidates[0];
  if (!c || !result.eligible) return null;
  if (c.dimension === 'DELOAD') return c.components.LOAD ?? null;
  if (c.dimension !== 'LOAD') return null;
  // Use the existing physical grid and choose the directional mode that stays
  // within the rule's proposed change. A coarse grid may leave no valid move.
  const r = equipment.resolveLoad({ currentLoad: load, desiredLoad: c.rawCandidate, direction: result.direction, unit,
    roundingMode: result.direction === 'UP' ? 'FLOOR' : 'CEIL',
    equipment: { loadIncrement: { source: 'COACH_CONFIGURED', kind: 'STEP', unit, step: 0.5, min: 0.5, max: 200 } } });
  return r.resolutionState === 'RESOLVED' ? r.realizableLoad : null;
}

function trajectory(index, stimuliForAthlete, totals, jumps, experimental) {
  const { profile, sessions } = stimuliForAthlete;
  const input = progressionInput(index, { days: DAYS, weeks: 8, strength: index % 4 === 0, targetRir: 2 });
  const unit = index % 2 ? 'KG' : 'LB', ceiling = input.prescription.repsRange.max;
  const initialLoad = 40 + index % 8;
  let load = initialLoad, block = 0, plateauWeek = null;
  let advanced = false, pingPong = 0, lastDirection = 0, lastReductionWeek = null;
  const weekly = new Map();
  for (const signal of sessions) {
    const { week, dayIndex, plateau, sustainedFatigue, absent, strengthNoise, fast, spurious, weak, noRir } = signal;
    const mesocycle = Math.floor((week - 1) / 8);
    if (mesocycle !== block) {
      totals.blockTransitions++;
      block = mesocycle;
      plateauWeek = null;
      input.exposures = [];
      lastDirection = 0;
      lastReductionWeek = null;
    }
    totals.scheduled++;
    if (absent) { totals.missed++; continue; }
    totals.executed++;
    const slot = (week - 1) % 8 + 1;
    const capacity = initialLoad + 8 + week * [2.8, 2, 1.25, 1.65, 1.75, 1.4][profile];
    const excess = Math.max(0, Math.ceil((load - capacity - strengthNoise) / 4));
    const reps = plateau || sustainedFatigue || weak ? Math.max(1, ceiling - 2 + Math.min(0, strengthNoise) - excess)
      : Math.max(1, ceiling - excess);
    const rir = sustainedFatigue ? 0 : noRir ? null : fast && !plateau && !excess ? 3 : 2;
    const current = exposure({ week: slot, dayIndex, load, reps, rir, unit });
    for (const set of current.sets) { set.rirPrescribed = 2; set.ics = sustainedFatigue ? 6 : weak ? 6.5 : 7; }
    input.exposures.push(current);
    const result = policy.evaluate({ ...input, context: { structural: { targetWeek: slot,
      entries: sustainedFatigue || spurious ? { [`postsession_${slot}_${dayIndex}`]: { rpeAverage: 10, sleepHours: 5 } } : {} } } });
    if (!result.reasonCodes.length || result.applied || result.numericApplyAllowed) totals.invalid++;
    if (result.ruleId === 'S-DELOAD') totals[sustainedFatigue ? 'trueDeload' : 'falseDeload']++;
    if (sustainedFatigue) totals.fatigueSessions++;
    else totals.nonFatigueSessions++;
    if (plateau && plateauWeek === null) { plateauWeek = week; totals.plateauEpisodes++; }
    const proposed = numericProposal(result, load, unit);
    const direction = proposed === null ? 0 : Math.sign(proposed - load);
    const reversing = direction !== 0 && lastDirection !== 0 && direction !== lastDirection;
    // Isolated sensitivity analysis: wait through the next training week after
    // a safety reduction. Intervening no-change exposures do not reset it.
    if (experimental && direction > 0 && lastReductionWeek !== null && week - lastReductionWeek < 2) {
      totals.deferredRecoveryIncreases++;
      continue;
    }
    if (!direction) {
      totals.noLoadChange++;
      continue;
    }
    const change = Math.abs((proposed - load) / load * 100);
    if (!Number.isFinite(proposed) || proposed <= 0 || change > LOAD_JUMP_LIMIT + 1e-8) totals.invalid++;
    jumps.push(change);
    totals[direction > 0 ? 'increases' : 'decreases']++;
    if (reversing) totals.reversals++;
    lastDirection = direction;
    if (direction < 0) lastReductionWeek = week;
    weekly.set(week, (weekly.get(week) || 0) + proposed - load);
    load = proposed;
    if (direction > 0) {
      advanced = true;
      if (!plateau && plateauWeek !== null && week - plateauWeek <= 4) {
        totals.resolvedPlateaus++;
        plateauWeek = null;
      }
    }
  }
  for (const [week, delta] of weekly) {
    const preceding = weekly.get(week - 1);
    const before = weekly.get(week - 2);
    if (delta && preceding && Math.sign(delta) !== Math.sign(preceding)) totals.adjacentWeekInversions++;
    if (delta && preceding && before && Math.sign(delta) === Math.sign(before) && Math.sign(delta) !== Math.sign(preceding)) {
      pingPong++;
    }
  }
  totals.pingPongTriples += pingPong;
  if (pingPong) totals.athletesWithPingPong++;
  if (advanced) totals.athletesWithIncrease++;
  return { profile: PROFILES[profile], advanced, pingPong };
}

function aggregate(athletes, seed, experimental) {
  const totals = { scheduled: 0, executed: 0, missed: 0, invalid: 0, blockTransitions: 0, noLoadChange: 0,
    trueDeload: 0, falseDeload: 0, fatigueSessions: 0, nonFatigueSessions: 0, plateauEpisodes: 0, resolvedPlateaus: 0,
    deferredRecoveryIncreases: 0, increases: 0, decreases: 0, reversals: 0, adjacentWeekInversions: 0, pingPongTriples: 0,
    athletesWithPingPong: 0, athletesWithIncrease: 0 };
  const profiles = {}, jumps = [];
  for (let index = 0; index < athletes; index++) {
    const result = trajectory(index, stimuli(index, seed), totals, jumps, experimental);
    const p = profiles[result.profile] ||= { athletes: 0, withIncrease: 0, pingPongTriples: 0 };
    p.athletes++;
    p.withIncrease += Number(result.advanced);
    p.pingPongTriples += result.pingPong;
  }
  return { ...totals, profiles, jumpPercent: percentiles(jumps),
    deloadFalsePositiveRate: totals.falseDeload / Math.max(1, totals.nonFatigueSessions),
    plateauResolutionRate: totals.resolvedPlateaus / Math.max(1, totals.plateauEpisodes) };
}

export function simulate({ athletes = 120, seed = SEED } = {}) {
  if (!Number.isSafeInteger(athletes) || athletes < 1 || athletes > 120 ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new TypeError('SIMULATION_INPUT');
  const baseline = aggregate(athletes, seed, false), experimental = aggregate(athletes, seed, true);
  const gates = {
    sample: baseline.scheduled === athletes * 24 * DAYS.length && baseline.executed >= athletes * 100,
    accounted: [baseline, experimental].every(x => x.scheduled === x.executed + x.missed &&
      x.executed === x.noLoadChange + x.increases + x.decreases + x.deferredRecoveryIncreases),
    stable: baseline.athletesWithIncrease >= athletes * 0.8 && baseline.plateauResolutionRate >= 0.6,
    fatigue: baseline.trueDeload === baseline.fatigueSessions && baseline.deloadFalsePositiveRate <= 0.025,
    bounded: [baseline, experimental].every(x => x.invalid === 0 && x.jumpPercent.max <= LOAD_JUMP_LIMIT + 1e-8),
    pingPong: baseline.pingPongTriples / athletes <= 2.5 && experimental.pingPongTriples <= baseline.pingPongTriples,
  };
  return { status: Object.values(gates).every(Boolean) ? 'PASS' : 'FAIL',
    seed, athletes, weeks: 24, mesocycles: 3, gates, baseline, experimental };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = simulate();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}
