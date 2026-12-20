'use strict';
const policy = require('../../assets/progression-magnitude-policy.js');
const equipment = require('../../assets/progression-equipment-resolver.js');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const { fixture, exposure, appendExposure } = require('./synthetic.cjs');

const PROFILES = Object.freeze({
  beginner: { gain: 1.4 }, intermediate: { gain: 0.9 }, advanced: { gain: 0.4 },
  highVolume: { gain: 0.7, fatigue: 0.2, initialSets: 5 }, lowRecovery: { gain: 0.5, fatigue: 0.4 },
  irregular: { gain: 0.7, missing: 0.35 }, specialization: { gain: 0.9, fatigue: 0.12, priority: 'PRIORITARIO' },
  strength: { gain: 0.8, step: 5, range: { min: 4, max: 8 } },
  hypertrophy: { gain: 0.8, priority: 'NO_PRIORITARIO' },
  substitutions: { gain: 0.7, substitutions: 0.35 },
});
const HORIZONS = [4, 6, 8, 12, 16];

function randomFor(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function signedNudge(value, bound) {
  return Math.max(-bound, Math.min(bound, value));
}

function replayRecommendation(plan, pid, planId, clientId, week, dayIndex, load, reps, setCount) {
  const at = '2026-12-17T12:00:00Z', entries = {};
  appendExposure(entries, { pid, week, dayIndex, load, reps, setCount });
  entries['progrec_' + week + '_' + dayIndex] = { calculatedAt: at, recommendations: [
    { prescriptionExerciseId: pid, action: 'increase_load', newLoad: load + 2.5 },
  ] };
  const input = { plan, clientId, planId, activePlanId: planId, entries, at };
  const first = shadow.materializeRecords(input);
  const replay = shadow.materializeRecords({ ...input, records: first.records });
  return { created: first.created.length, duplicateRecords: replay.created.length };
}

function simulate(profileName, weeks, seed, experiment) {
  const profile = PROFILES[profileName], random = randomFor(seed);
  const days = experiment?.days || [0, 2], observe = experiment?.observe;
  if (!profile || !(HORIZONS.includes(weeks) || experiment && (weeks === 24 || weeks === 52)) || !Number.isSafeInteger(seed) ||
    !Array.isArray(days) || !days.length || days.some((d, i) => !Number.isInteger(d) || d < 0 || d > 6 ||
      i > 0 && d <= days[i - 1])) throw new TypeError('SIMULATION_INPUT');
  const { pid, plan, prescription, planId, clientId } = fixture(days, weeks);
  prescription.muscleGroup = 'dorsal_ancho';
  if (profile.priority) plan.musclePriorities = { [profile.priority]: [prescription.muscleGroup] };
  if (profile.range) prescription.repsRange = profile.range;
  const history = [], structuralEntries = {};
  const counts = { loadUp: 0, loadDown: 0, repsUp: 0, repsDown: 0, setsUp: 0, setsDown: 0,
    rest: 0, hold: 0, deload: 0, rejected: 0, missing: 0, unresolved: 0, oscillations: 0,
    contradictory: 0, longestIncreaseStreak: 0, blockedByMissing: 0, noPrior: 0, duplicateReplays: 0, duplicateRecords: 0 };
  const decisions = [];
  let load = 100, repTarget = profile.range ? profile.range.max - 2 : 10, sets = profile.initialSets || 3;
  let rest = 90, streak = 0, previousDirection, capacity = repTarget, fatigue = 0;
  const slots = days.length * weeks;
  for (let i = 0; i < slots; i++) {
    const week = Math.floor(i / days.length) + 1, dayIndex = days[i % days.length];
    capacity += profile.gain / 4;
    if (experiment?.shock === true && i === Math.floor(slots / 2)) capacity -= 3;
    const tired = random() < (profile.fatigue || 0.08);
    fatigue = fatigue * 0.62 + (tired ? 1.4 : 0);
    const absent = random() < (profile.missing || 0.04);
    const substituted = !absent && random() < (profile.substitutions || 0);
    if (absent || substituted) {
      counts.missing++;
      counts.blockedByMissing++;
      observe?.({ i, kind: substituted ? 'SUBSTITUTION_UNOBSERVED' : 'MISSING' });
      streak = 0;
      continue;
    }
    const setCount = sets;
    const reps = Math.max(1, Math.round(capacity - (load - 100) / 4 - fatigue + signedNudge((random() - 0.5) * 3, 1.5)));
    if (!counts.duplicateReplays && i < slots - 1) {
      const replay = replayRecommendation(plan, pid, planId, clientId, week, dayIndex, load, reps, setCount);
      counts.duplicateReplays = replay.created;
      counts.duplicateRecords = replay.duplicateRecords;
    }
    const executed = exposure({ pid, week, dayIndex, load, reps, rir: Math.max(0, Math.min(4, Math.round(1 + capacity - reps - fatigue))), setCount });
    const disruptedTechnique = random() < 0.05;
    for (const set of executed.sets) { set.rirPrescribed = 1; set.ics = disruptedTechnique ? 6 : tired ? 7 : 8; }
    history.push(executed);
    if (tired) structuralEntries[`postsession_${week}_${dayIndex}`] = { sleepHours: 5, rpeAverage: 10 };
    else if (random() < 0.05) structuralEntries[`postsession_${week}_${dayIndex}`] = { eimd: 3 };
    const rx = { ...prescription, sets: Array.from({ length: sets }, (_, setIndex) => ({ setIndex, repsTarget: repTarget, rirTarget: 1, restSeconds: rest })) };
    const result = policy.evaluate({ prescriptionExerciseId: pid, plan, prescription: rx, exposures: history,
      context: { structural: { entries: structuralEntries, targetWeek: week } } });
    const candidate = result.candidates[0];
    const event = observe || experiment?.admit ? { i, week, dayIndex, tired, fatigue, reps, setCount,
      unit: result.evidence?.unit, comparable: result.comparableExposureCount, rule: result.ruleId,
      direction: result.direction, dimension: result.dimension, magnitude: candidate?.rawCandidate,
      previous: candidate?.previousValue, reasons: result.reasonCodes, eligible: result.eligible,
      oneExposure: result.eligible && !result.previousExposure && result.comparableExposureCount === 1,
      safety: result.structural?.safety === true, strength: reps - repTarget, fatigueSignal: result.structural?.evidence?.fatigueTriggers || [] } : null;
    if (result.candidates.length > 1) counts.contradictory++;
    if (result.eligible && !result.previousExposure && result.comparableExposureCount === 1) counts.noPrior++;
    if (!result.eligible || !candidate) {
      counts[result.ruleId === 'MAINTAIN' || result.direction === 'HOLD' ? 'hold' : 'rejected']++;
      observe?.({ ...event, kind: result.direction === 'HOLD' ? 'HOLD' : 'REJECTED' });
      streak = 0;
      continue;
    }
    if (i === slots - 1) {
      counts.unresolved++;
      observe?.({ ...event, kind: 'UNRESOLVED', primary: 'NO_NEXT_SLOT' });
      continue;
    }
    if (experiment?.admit && !experiment.admit(event)) {
      counts.hold++;
      streak = 0;
      observe?.({ ...event, kind: 'EXPERIMENTAL_HOLD' });
      continue;
    }
    let moved = false, unresolvedReason = null;
    // Synthetic feedback only. This assumes a configurable grid and never calls an executor.
    if (candidate.dimension === 'LOAD') {
      const resolution = equipment.resolveForCandidate({ magnitude: result, equipment: { loadIncrement: {
        source: 'COACH_CONFIGURED', unit: 'KG', kind: 'STEP', step: profile.step || 2.5, min: 2.5, max: 160,
      } } });
      if (resolution?.resolutionState !== 'RESOLVED') {
        counts.unresolved++;
        observe?.({ ...event, kind: 'UNRESOLVED', primary: resolution?.resolutionState || 'UNRESOLVED_GRID' });
        streak = 0;
        continue;
      }
      counts[resolution.realizableLoad > load ? 'loadUp' : 'loadDown']++;
      if (event) event.appliedDelta = resolution.realizableLoad - load;
      load = resolution.realizableLoad;
      moved = true;
    } else if (candidate.dimension === 'REPS' && Number.isInteger(candidate.finalCandidate)) {
      counts[candidate.finalCandidate > repTarget ? 'repsUp' : 'repsDown']++;
      if (event) event.appliedDelta = candidate.finalCandidate - repTarget;
      repTarget = candidate.finalCandidate;
      moved = true;
    } else if (candidate.dimension === 'SETS' && Number.isInteger(candidate.finalCandidate)) {
      counts[candidate.finalCandidate > sets ? 'setsUp' : 'setsDown']++;
      if (event) event.appliedDelta = candidate.finalCandidate - sets;
      sets = candidate.finalCandidate;
      moved = true;
    } else if (candidate.dimension === 'REST' && Number.isFinite(candidate.finalCandidate)) {
      counts.rest++;
      if (event) event.appliedDelta = candidate.finalCandidate - rest;
      rest = candidate.finalCandidate;
      moved = true;
    } else if (candidate.dimension === 'DELOAD') {
      counts.deload++;
      if (event) event.appliedDelta = candidate.components.SETS - sets;
      sets = candidate.components.SETS;
      // Track the structural composite without assuming a verified LOAD increment.
      moved = true;
    } else if (result.direction === 'HOLD') {
      counts.hold++;
    } else {
      counts.unresolved++;
      unresolvedReason = candidate.blockers[0] || 'UNSUPPORTED_MAGNITUDE';
    }
    if (moved && ['UP', 'DOWN'].includes(result.direction)) {
      if (previousDirection && previousDirection !== result.direction) counts.oscillations++;
      previousDirection = result.direction;
      streak = result.direction === 'UP' ? streak + 1 : 0;
      counts.longestIncreaseStreak = Math.max(counts.longestIncreaseStreak, streak);
    } else {
      streak = 0;
    }
    decisions.push({ week, dayIndex, rule: result.ruleId, dimension: result.dimension, moved });
    observe?.({ ...event, ...(unresolvedReason ? { kind: 'UNRESOLVED', primary: unresolvedReason } :
      { kind: moved ? 'ADJUSTED' : 'HOLD' }) });
  }
  return { profile: profileName, weeks, seed, counts, final: { load, repTarget, sets, rest }, decisions };
}

function batch(repetitions = 20, seed = 956) {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 1000 ||
      !Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new TypeError('SIMULATION_BATCH_INPUT');
  const summaries = [], totals = {}, perProfile = {};
  for (const profile of Object.keys(PROFILES)) {
    for (const weeks of HORIZONS) {
      for (let run = 0; run < repetitions; run++) {
        const result = simulate(profile, weeks, (seed + run) >>> 0);
        summaries.push(result.final);
        perProfile[profile] ||= { runs: 0, changeSets: 0, minFinalLoad: Infinity, maxFinalLoad: -Infinity };
        const aggregate = perProfile[profile];
        aggregate.runs++;
        aggregate.changeSets += result.final.sets - (PROFILES[profile].initialSets || 3);
        aggregate.minFinalLoad = Math.min(aggregate.minFinalLoad, result.final.load);
        aggregate.maxFinalLoad = Math.max(aggregate.maxFinalLoad, result.final.load);
        for (const [name, n] of Object.entries(result.counts)) {
          totals[name] = name === 'longestIncreaseStreak' ? Math.max(totals[name] || 0, n) : (totals[name] || 0) + n;
        }
      }
    }
  }
  return { schema: 'vdsen-engine-simulation-v1', seed, repetitions, horizons: HORIZONS, scenarios: summaries.length,
    totals, perProfile, highestLoad: Math.max(...summaries.map(x => x.load)),
    highestSetCount: Math.max(...summaries.map(x => x.sets)) };
}

if (require.main === module) {
  console.log(JSON.stringify(batch(Number(process.argv[2] ?? 20), Number(process.argv[3] ?? 956)), null, 2));
}
module.exports = { simulate, batch, profiles: Object.freeze(Object.keys(PROFILES)), horizons: Object.freeze([...HORIZONS]) };
