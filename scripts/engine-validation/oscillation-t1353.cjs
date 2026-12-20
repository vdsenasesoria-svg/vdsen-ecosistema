'use strict';
// T1353-T1356: what is an oscillation, where do the ~22 per 52 weeks come from, and what would reduce them. LAB ONLY: the variants below are admission gates
// handed to the simulator (experiment.admit); nothing here is a production policy and nothing is changed in production.
//
// Formal definitions used (per exercise, over the stream of ADJUSTED events, REST excluded):
//   direction of an adjustment = sign of its applied delta (UP / DOWN). DELOAD is a DOWN adjustment of volume.
//   DIRECTION CHANGE        two consecutive adjustments with different sign.
//     CROSS_DIMENSION       the two adjustments are on different dimensions (LOAD vs REPS vs SETS): not a reversal of anything, it is a trade (e.g. reps down when load goes up).
//     REVERSAL              same dimension, opposite sign.
//       LEGITIMATE_DELOAD    the DOWN is a deload, or the UP follows a deload (recovery)
//       LEGITIMATE_SAFETY    the new adjustment carries a safety/fatigue trigger
//       NOISE                neither: the exercise was reversed with no cause in the evidence. Hidden capacity in the simulator only ever grows, so these cannot be real adaptation.
// The simulator's own counter ("oscillations") counts every direction change including CROSS_DIMENSION ones.
const { simulate, profiles } = require('./simulate.cjs');
const SEEDS = Number(process.argv[2] || 60), BASE = 1353, HORIZONS = (process.argv[3] || '12,24,52').split(',').map(Number);

const sign = (e) => (e.appliedDelta > 0 ? 1 : e.appliedDelta < 0 ? -1 : 0);
function classify(events) {
  const adj = events.filter((e) => e.kind === 'ADJUSTED' && e.dimension !== 'REST' && sign(e) !== 0);
  const c = { adjustments: adj.length, changes: 0, cross: 0, reversals: 0, legitDeload: 0, legitSafety: 0, noise: 0, noiseWithin3: 0 };
  for (let k = 1; k < adj.length; k++) {
    const a = adj[k - 1], b = adj[k];
    if (sign(a) === sign(b)) continue;
    c.changes++;
    if (a.dimension !== b.dimension && !(a.dimension === 'DELOAD' || b.dimension === 'DELOAD')) { c.cross++; continue; }
    c.reversals++;
    if (a.dimension === 'DELOAD' || b.dimension === 'DELOAD' || a.rule === 'DELOAD' || b.rule === 'DELOAD') { c.legitDeload++; continue; }
    if (b.safety || (b.fatigueSignal && b.fatigueSignal.length)) { c.legitSafety++; continue; }
    c.noise++; if (b.i - a.i <= 3) c.noiseWithin3++;
  }
  return c;
}

// Variants. Each returns a fresh gate for one simulated run; `state.adj` holds the ADJUSTED events seen so far (filled by the observer).
const VARIANTS = {
  current: () => null,
  // wait for the same signal twice in a row before acting
  confirm2: () => { let last = null; return (e, st) => { const key = e.dimension + ':' + e.direction; const ok = last === key; last = key; return ok || e.safety; }; },
  // after an adjustment, do not reverse the SAME dimension for N exposures unless a safety/fatigue trigger exists
  hysteresis3: () => (e, st) => { const p = st.adj[st.adj.length - 1]; if (!p || e.safety || (e.fatigueSignal || []).length) return true;
    return !(p.dimension === e.dimension && sign(p) !== (e.direction === 'UP' ? 1 : -1) && e.i - p.i <= 3); },
  // at least one exposure at the new level before the next adjustment of the exercise
  stabilize1: () => (e, st) => { const p = st.adj[st.adj.length - 1]; return !p || e.safety || e.i - p.i >= 2; },
  // act only if the last three comparable exposures agree on the direction of the performance signal (reps minus target)
  trend3: () => { const h = []; return (e, st) => { h.push(e.strength); if (e.safety) return true; if (h.length < 3) return false; const t = h.slice(-3); return e.direction === 'UP' ? t.every((x) => x >= 0) : t.every((x) => x <= 0); }; },
  // combined: stabilization + hysteresis
  stabilize_hyst: () => (e, st) => { const p = st.adj[st.adj.length - 1]; if (!p || e.safety || (e.fatigueSignal || []).length) return true;
    if (e.i - p.i < 2) return false; return !(p.dimension === e.dimension && sign(p) !== (e.direction === 'UP' ? 1 : -1) && e.i - p.i <= 4); },
};

const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const out = { schema: 'vdsen-oscillation-lab-t1353-v1', seeds: SEEDS, horizons: HORIZONS, note: 'synthetic lab; not proof of real adaptation', variants: {} };
for (const [vname, mk] of Object.entries(VARIANTS)) {
  out.variants[vname] = {};
  for (const weeks of HORIZONS) {
    const agg = { runs: 0, adjustments: 0, changes: 0, cross: 0, reversals: 0, legitDeload: 0, legitSafety: 0, noise: 0, noiseWithin3: 0, simulatorOscillations: 0, loadUp: 0, loadDown: 0, repsUp: 0, setsUp: 0, deload: 0, finalLoads: [], finalSets: [], neverMoved: 0, firstMove: [], longestHold: 0 };
    const perProfile = {};
    for (const profile of profiles) {
      for (let k = 0; k < SEEDS; k++) {
        const st = { adj: [] }, events = [], gate = mk();
        let hold = 0, longest = 0, first = null;
        const r = simulate(profile, weeks, (BASE + k) >>> 0, {
          admit: gate ? (e) => gate(e, st) : undefined,
          observe(e) { if (e.kind === undefined) return; events.push(e); if (e.kind === 'ADJUSTED') { st.adj.push(e); hold = 0; if (first === null) first = e.i; } else { hold++; longest = Math.max(longest, hold); } },
        });
        const c = classify(events);
        for (const key of Object.keys(c)) agg[key] += c[key];
        agg.runs++; agg.simulatorOscillations += r.counts.oscillations; agg.loadUp += r.counts.loadUp; agg.loadDown += r.counts.loadDown; agg.repsUp += r.counts.repsUp; agg.setsUp += r.counts.setsUp; agg.deload += r.counts.deload;
        agg.finalLoads.push(r.final.load); agg.finalSets.push(r.final.sets); if (!st.adj.length) agg.neverMoved++; if (first !== null) agg.firstMove.push(first); agg.longestHold = Math.max(agg.longestHold, longest);
        const pp = perProfile[profile] || (perProfile[profile] = { runs: 0, noise: 0, simulatorOscillations: 0, adjustments: 0, cross: 0 });
        pp.runs++; pp.noise += c.noise; pp.simulatorOscillations += r.counts.oscillations; pp.adjustments += c.adjustments; pp.cross += c.cross;
      }
    }
    const per = (n) => Number((n / agg.runs).toFixed(2));
    out.variants[vname][weeks] = {
      runs: agg.runs, adjustmentsPerRun: per(agg.adjustments), simulatorOscillationsPerRun: per(agg.simulatorOscillations), directionChangesPerRun: per(agg.changes),
      crossDimensionPerRun: per(agg.cross), reversalsPerRun: per(agg.reversals), legitDeloadPerRun: per(agg.legitDeload), legitSafetyPerRun: per(agg.legitSafety), noisePerRun: per(agg.noise),
      noiseWithin3PerRun: per(agg.noiseWithin3), loadUpPerRun: per(agg.loadUp), loadDownPerRun: per(agg.loadDown), repsUpPerRun: per(agg.repsUp), deloadPerRun: per(agg.deload),
      finalLoadMedian: med(agg.finalLoads), finalSetsMedian: med(agg.finalSets), neverMovedShare: Number((agg.neverMoved / agg.runs).toFixed(3)), firstMoveMedianSlot: med(agg.firstMove), longestHold: agg.longestHold,
      noiseShareOfSimulatorOscillations: agg.simulatorOscillations ? Number((agg.noise / agg.simulatorOscillations).toFixed(3)) : 0,
      byProfileNoisePerRun: Object.fromEntries(Object.entries(perProfile).map(([p, v]) => [p, { noise: Number((v.noise / v.runs).toFixed(2)), simulatorOscillations: Number((v.simulatorOscillations / v.runs).toFixed(2)), cross: Number((v.cross / v.runs).toFixed(2)) }])),
    };
  }
}
if (require.main === module) console.log(JSON.stringify(out));
module.exports = { run: () => out, classify };
