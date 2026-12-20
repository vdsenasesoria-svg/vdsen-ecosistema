'use strict';
// T1310–T1312: longitudinal behaviour of the production decision policy (magnitude + structural) over synthetic profiles at 6, 12, 24 and 52 weeks.
// Reuses the Codex simulator (same policy modules the hosted pipeline runs). SYNTHETIC ONLY: it shows how the rules behave, it is NOT proof of real adaptation.
// The server evaluator is the client's own engine text, so "current vs candidate engine" is identical by construction (see T1283 parity); what varies here is the POLICY outcome.
// Metrics are descriptive; nothing here optimises the number of progressions.
const { simulate, profiles } = require('./simulate.cjs');
const HORIZONS = [6, 12, 24, 52], SEEDS = Number(process.argv[2] || 40), BASE = 1310;
const out = { schema: 'vdsen-longitudinal-t1310-v1', seeds: SEEDS, horizons: HORIZONS, profiles: {} };
for (const profile of profiles) {
  out.profiles[profile] = {};
  for (const weeks of HORIZONS) {
    const agg = { runs: 0, slots: 0, moves: 0, holds: 0, rejected: 0, unresolved: 0, missing: 0, oscillations: 0, contradictory: 0, duplicateRecords: 0, duplicateReplays: 0, maxStreak: 0,
      loadUp: 0, loadDown: 0, repsUp: 0, setsUp: 0, setsDown: 0, deload: 0, rest: 0, finalLoadMin: Infinity, finalLoadMax: -Infinity, finalSetsMax: 0, neverMoved: 0, longestHold: 0, firstMoveSlot: [] };
    for (let k = 0; k < SEEDS; k++) {
      let first = null, hold = 0, longest = 0, moved = 0, slot = 0;
      const r = simulate(profile, weeks, (BASE + k) >>> 0, { observe(e) {
        slot++;
        if (e.kind === 'ADJUSTED') { moved++; if (first === null) first = e.i; hold = 0; } else { hold++; longest = Math.max(longest, hold); }
      } });
      agg.runs++; agg.slots += slot; agg.moves += moved; if (!moved) agg.neverMoved++; if (first !== null) agg.firstMoveSlot.push(first); agg.longestHold = Math.max(agg.longestHold, longest);
      const c = r.counts;
      for (const key of ['holds', 'rejected', 'unresolved', 'missing', 'oscillations', 'contradictory', 'duplicateRecords', 'duplicateReplays', 'loadUp', 'loadDown', 'repsUp', 'setsUp', 'setsDown', 'deload', 'rest']) agg[key === 'holds' ? 'holds' : key] += c[key === 'holds' ? 'hold' : key] || 0;
      agg.maxStreak = Math.max(agg.maxStreak, c.longestIncreaseStreak); agg.finalLoadMin = Math.min(agg.finalLoadMin, r.final.load); agg.finalLoadMax = Math.max(agg.finalLoadMax, r.final.load); agg.finalSetsMax = Math.max(agg.finalSetsMax, r.final.sets);
    }
    agg.firstMoveMedianSlot = agg.firstMoveSlot.length ? agg.firstMoveSlot.sort((a, b) => a - b)[Math.floor(agg.firstMoveSlot.length / 2)] : null; delete agg.firstMoveSlot;
    agg.movesPerSession = Number((agg.moves / Math.max(1, agg.slots)).toFixed(3));
    out.profiles[profile][weeks] = agg;
  }
}
if (require.main === module) console.log(JSON.stringify(out));
module.exports = { run: () => out };
