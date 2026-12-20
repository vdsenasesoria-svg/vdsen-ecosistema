'use strict';
// T1227 (SIMULATOR ONLY, no production effect). Compares how a 10 % load deload lands on REAL equipment increments,
// which the production deload (generic 0.5 kg / 1 lb display grid, informational) does not consult. The production
// policy is not changed. Increments below are typical catalogue values used as an explicit assumption, not facts
// about any real gym; the real inventory is the equipment config the resolver already reads.
const round = x => Math.round(x * 1000) / 1000;
const EQUIPMENT = [
  { id: 'mancuernas_kg', unit: 'KG', g: 2.5, loads: [5, 7.5, 10, 12.5, 15, 20, 30, 40] },
  { id: 'mancuernas_lb', unit: 'LB', g: 5, loads: [10, 15, 20, 30, 40, 60, 80, 100] },
  { id: 'polea_kg', unit: 'KG', g: 2.5, loads: [5, 10, 17.5, 25, 40, 60] },
  { id: 'polea_microcarga_kg', unit: 'KG', g: 1, loads: [4, 9, 14, 21, 33, 52] },
  { id: 'maquina_pin_kg', unit: 'KG', g: 5, loads: [10, 20, 35, 50, 80, 120, 200] },
  { id: 'barra_kg', unit: 'KG', g: 2.5, loads: [20, 30, 45, 60, 100, 140, 200] },
  { id: 'barra_lb', unit: 'LB', g: 5, loads: [45, 65, 95, 135, 225, 315] },
  { id: 'lastre_kg', unit: 'KG', g: 1.25, loads: [2.5, 5, 10, 20, 30] },
  { id: 'peso_corporal_sin_lastre', unit: 'KG', g: null, loads: [0] },
];
const STRATEGIES = {
  towardCurrent: (t, g) => Math.ceil(t / g - 1e-9) * g,   // production direction: never deeper than the target
  nearest: (t, g) => Math.round(t / g) * g,
  lower: (t, g) => Math.floor(t / g + 1e-9) * g,
};
// Explicit "no representable adjustment" outcome (T1227): when the strategy cannot produce a load strictly below
// the current one that is also > 0, the result is NO_REPRESENTABLE_ADJUSTMENT and the deload reduces volume only.
function deload(load, g, strategy, pct = 0.10) {
  if (g == null || load <= 0) return { outcome: 'NO_LOAD_COMPONENT', value: load };
  const target = load * (1 - pct), v = round(STRATEGIES[strategy](target, g));
  if (!(v < load) || v <= 0) return { outcome: 'NO_REPRESENTABLE_ADJUSTMENT', value: load, target: round(target) };
  const drop = (load - v) / load * 100;
  return { outcome: 'ADJUSTED', value: v, target: round(target), dropPct: round(drop), overshootPct: round(Math.max(0, drop - pct * 100)), shortfallPct: round(Math.max(0, pct * 100 - drop)) };
}
function summarize() {
  const rows = [];
  for (const eq of EQUIPMENT) for (const strategy of Object.keys(STRATEGIES)) {
    const rs = eq.loads.map(l => deload(l, eq.g, strategy));
    const adj = rs.filter(r => r.outcome === 'ADJUSTED');
    rows.push({ equipment: eq.id, unit: eq.unit, increment: eq.g, strategy, loads: eq.loads.length, adjusted: adj.length,
      noRepresentable: rs.filter(r => r.outcome === 'NO_REPRESENTABLE_ADJUSTMENT').length,
      noLoadComponent: rs.filter(r => r.outcome === 'NO_LOAD_COMPONENT').length,
      maxOvershootPct: adj.length ? Math.max(...adj.map(r => r.overshootPct)) : null,
      maxShortfallPct: adj.length ? Math.max(...adj.map(r => r.shortfallPct)) : null,
      exceedsLimit: adj.some(r => r.overshootPct > 0) });
  }
  return rows;
}
if (require.main === module) console.log(JSON.stringify(summarize()));
module.exports = { EQUIPMENT, STRATEGIES, deload, summarize };
