'use strict';

// Experimental attribution on explicitly classified synthetic set evidence.
// Counts physical sets once even when a set contributes to several muscles.
const WEIGHTS = Object.freeze({ fractional: 0.5, directOnly: 0, total: 1 });
const EXCLUDED = new Set(['warmup', 'drop', 'rest-pause-segment', 'myo-reps-segment']);

function compareVolume(rows) {
  const unique = new Map();
  const conflicts = new Set();
  for (const row of rows) {
    if (!row || typeof row.setKey !== 'string' || !row.setKey ||
        !['working', 'warmup', 'drop', 'rest-pause-segment', 'myo-reps-segment'].includes(row.kind) ||
        !['PRESCRIBED', 'EXECUTED'].includes(row.state) ||
        !['primary', 'secondary', 'stabilizers'].every(key =>
          Array.isArray(row[key]) && row[key].every(muscle => typeof muscle === 'string' && muscle.length))) {
      throw new TypeError('VOLUME_INPUT');
    }
    const normalized = {
      state: row.state, setKey: row.setKey, kind: row.kind, primary: [...new Set(row.primary)].sort(),
      secondary: [...new Set(row.secondary)].sort(), stabilizers: [...new Set(row.stabilizers)].sort(),
    };
    const key = JSON.stringify([row.state, row.setKey]), prior = unique.get(key);
    if (prior && JSON.stringify(prior) !== JSON.stringify(normalized)) conflicts.add(key);
    unique.set(key, normalized);
  }
  const report = { schema: 'vdsen-volume-comparison-v1', conflicts: conflicts.size, ignoredSegments: 0,
    physicalSets: { PRESCRIBED: 0, EXECUTED: 0 }, attribution: {} };
  for (const [key, row] of unique) {
    if (conflicts.has(key)) continue;
    if (EXCLUDED.has(row.kind)) { report.ignoredSegments++; continue; }
    report.physicalSets[row.state]++;
    for (const muscle of new Set([...row.primary, ...row.secondary, ...row.stabilizers])) {
      const basis = row.primary.includes(muscle) ? 'direct'
        : row.stabilizers.includes(muscle) ? 'stabilizer' : 'indirect';
      const counter = (report.attribution[row.state] ||= Object.create(null))[muscle] ||=
        { direct: 0, indirect: 0, stabilizer: 0, estimates: {} };
      counter[basis]++;
    }
  }
  for (const state of Object.values(report.attribution)) {
    for (const counter of Object.values(state)) {
      for (const [method, weight] of Object.entries(WEIGHTS)) {
        counter.estimates[method] = counter.direct + counter.indirect * weight;
      }
    }
  }
  return report;
}

module.exports = { compareVolume };
