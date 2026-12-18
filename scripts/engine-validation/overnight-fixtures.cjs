'use strict';
const { fixture, exposure } = require('./synthetic.cjs');

function random(seed) {
  let state = seed >>> 0;
  return limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return Math.floor((state >>> 0) / 0x100000000 * limit);
  };
}

function freeze(input) {
  if (input && typeof input === 'object' && !Object.isFrozen(input)) {
    Object.values(input).forEach(freeze);
    Object.freeze(input);
  }
  return input;
}

function athleteId(index) {
  return 'synth-ath-' + String(index % 120 + 1).padStart(3, '0');
}

function progressionInput(index, options = {}) {
  const { pid, planId, plan, prescription } = fixture(options.days || [0, 2], options.weeks || 24);
  const clientId = athleteId(index);
  plan.clientId = clientId;
  const reps = options.strength ? [3, 6] : [8, 12];
  const targetRir = options.targetRir ?? 1;
  prescription.repsRange = { min: reps[0], max: reps[1] };
  prescription.sets = prescription.sets.map(s => ({ ...s, repsTarget: reps[1], rirTarget: targetRir }));
  return { clientId, planId, plan, prescription, prescriptionExerciseId: pid, exposures: [] };
}

function fuzzCase(index, next) {
  const profile = ['consistent', 'acute', 'sustained', 'irregular', 'noisy', 'plateau'][index % 6];
  const level = ['beginner', 'intermediate', 'advanced'][Math.floor(index / 6) % 3];
  const strength = Math.floor(index / 18) % 2 === 1;
  const lift = ['external', 'unilateral', 'bodyweight', 'assisted'][Math.floor(index / 36) % 4];
  const unit = next(2) ? 'KG' : 'LB';
  const load = lift === 'bodyweight' ? 0 : lift === 'assisted' ? -(5 + next(30)) : 15 + next(175) / 2;
  const targetRir = 1 + next(2), input = progressionInput(index, { strength, targetRir });
  const { min, max } = input.prescription.repsRange;
  const history = 2 + next(5), entries = {};
  for (let week = 1; week <= history; week++) {
    if (profile === 'irregular' && week < history && next(3) === 0) continue;
    const fatigued = profile === 'sustained' || (profile === 'acute' && week === history);
    const noisy = profile === 'noisy';
    const reps = profile === 'plateau' ? min : fatigued ? min + next(2) : noisy ? min + next(max - min + 2) : max;
    const rir = fatigued ? 0 : noisy ? [null, NaN, Infinity, -2, 7, 1, 2, 3][next(8)] : targetRir;
    const setCount = level === 'beginner' ? 2 : 3 + next(2);
    const session = exposure({ week, load, unit, reps, rir, setCount,
      sets: noisy && next(3) === 0 ? { 0: { unit: unit === 'KG' ? 'LB' : 'KG' } } : {} });
    for (const set of session.sets) {
      set.rirPrescribed = targetRir;
      set.ics = fatigued ? 5 + next(2) : profile === 'consistent' ? 8 : 7 + next(3);
    }
    if (fatigued) entries[`postsession_${week}_0`] = { sleepHours: 5, rpeAverage: 10 };
    input.exposures.push(session);
  }
  input.context = { structural: { entries, targetWeek: history + 1 } };
  if (next(2)) input.exposures.reverse();
  return { input, profile, level, lift, unit };
}

module.exports = { random, freeze, athleteId, progressionInput, fuzzCase };
