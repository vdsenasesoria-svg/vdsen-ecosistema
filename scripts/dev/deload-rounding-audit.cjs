'use strict';
// T1123 (read-only analysis, no production effect): four ways to round a 10 % load deload to the equipment increment.
const modes = {
  nearest: (t, g) => Math.round(t / g) * g,
  towardCurrent: (t, g) => Math.ceil(t / g - 1e-9) * g,   // the vigente rule: never deeper than the target
  lower: (t, g) => Math.floor(t / g + 1e-9) * g,          // deeper or equal
};
const round = (x) => Math.round(x * 1000) / 1000;
function row(load, g) {
  const target = load * 0.9, out = { load, g, target: round(target) };
  for (const [name, fn] of Object.entries(modes)) {
    const v = round(fn(target, g)), applied = v < load;
    out[name] = { value: v, applied: applied, absErr: round(Math.abs(v - target)), relDrop: round((load - v) / load * 100) };
  }
  out.representable = out.towardCurrent.applied;
  return out;
}
function summary(g) {
  const s = { g, noStepUpTo: 0, nearestMaxOver: 0, towardMaxShort: 0, lowerMaxOver: 0, lowerZeroLoad: 0, nearestEliminated: 0 };
  for (let n = 1; n * g <= 300; n++) {
    const r = row(round(n * g), g);
    if (!r.towardCurrent.applied) s.noStepUpTo = r.load;
    if (!r.nearest.applied) s.nearestEliminated++;
    s.nearestMaxOver = Math.max(s.nearestMaxOver, r.nearest.relDrop - 10);
    if (r.lower.value > 0) s.lowerMaxOver = Math.max(s.lowerMaxOver, r.lower.relDrop - 10); else s.lowerZeroLoad++;
    if (r.towardCurrent.applied) s.towardMaxShort = Math.max(s.towardMaxShort, 10 - r.towardCurrent.relDrop);
  }
  for (const k of ['nearestMaxOver', 'towardMaxShort', 'lowerMaxOver']) s[k] = round(s[k]);
  return s;
}
if (require.main === module) {
  console.log(JSON.stringify([0.5, 1, 2, 2.5, 5].map(summary)));
  const sc = [[5, 0.5], [5.7, 0.1], [10, 1], [20, 2.5], [23.8, 0.1], [60, 2.5], [100, 5], [140, 5]];
  console.log(JSON.stringify(sc.map(([l, g]) => row(l, g))));
}
module.exports = { row, summary, modes };
