'use strict';
// T1223-T1225 (SIMULATOR ONLY, no production effect): experimental policies for load progression of exercises
// prescribed to failure (RIR 0), where the production rule A is undefined (RULE_A_TARGET_RIR_UNDEFINED) and the
// decision is a Coach review. Nothing here is a methodological rule; it measures what each candidate policy could
// and could not distinguish, GIVEN ONLY the variables the application really records.
//
// Recorded by the app (observable): load, reps per set, declared RIR (unreliable at 0), ICS 1-10 (self rating),
// pump 1-3, post-session EIMD/articular/sleep/RPE. NOT known by the app: true technique quality, true proximity
// to failure, true accumulated fatigue, true recovery. The lab therefore draws those as HIDDEN variables and
// scores each policy against them; it never lets a policy read them.
//
// Model (explicit assumptions, heuristic, own): capacity c (kg); reps to failure at load L: 30*(c/L-1) (Epley
// inverted, valid roughly 3-15 reps); set k performs reps_1*(1-d*k) with drop d (fatigue); hidden fatigue F
// lowers c by up to 8%; hidden technique q in [0,1] degrades when F is high; ICS observed = 10*q + noise.
const SEED = Number(process.env.RIR0_SEED || 1234);
function prng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
const gauss = r => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

const RANGE = { min: 8, max: 12 };
function exposure(state, load, r, noise) {
  const cEff = state.c * (1 - 0.08 * state.F);
  const rmax = Math.max(0, 30 * (cEff / load - 1));
  const drop = 0.07 + 0.08 * state.F;
  const reps = [0, 1, 2].map(k => Math.max(0, Math.round(rmax * (1 - drop * k) + gauss(r) * noise.reps)));
  const q = Math.max(0, Math.min(1, 0.95 - 0.35 * state.F + gauss(r) * 0.04));
  const ics = Math.max(1, Math.min(10, 10 * q + gauss(r) * noise.ics));
  return { load, reps, ics: Math.round(ics * 2) / 2, declaredRir: 0, hidden: { q, F: state.F, rmax } };
}
// Ground truth readiness: top of the range on every set AND technique really sound AND not fatigue-compromised.
// (the first working set is the one taken closest to failure with fresh capacity; later sets are bounded by the drop-off)
const dropOf = e => (e.reps[0] - e.reps[2]) / Math.max(1, e.reps[0]);
const trulyReady = e => e.reps[0] >= RANGE.max && dropOf(e) <= 0.30 && e.hidden.q >= 0.8 && e.hidden.F < 0.5;

// ---- candidate policies: functions of the OBSERVABLE history only -> PROGRESS | MAINTAIN | MISSING_INFO | REVIEW
const P = {
  P0_current_review: () => 'REVIEW',
  P1_top_first_set(h) { const e = h[h.length - 1]; if (!e) return 'MISSING_INFO';
    return e.reps[0] >= RANGE.max && e.ics >= 7 ? 'PROGRESS' : 'MAINTAIN'; },
  P2_top_and_dropoff(h) { const e = h[h.length - 1]; if (!e) return 'MISSING_INFO';
    return e.reps[0] >= RANGE.max && e.ics >= 7.5 && dropOf(e) <= 0.30 ? 'PROGRESS' : 'MAINTAIN'; },
  P3_two_consecutive(h) { if (h.length < 2) return 'MISSING_INFO';
    const ok = e => e.reps[0] >= RANGE.max && e.ics >= 7.5 && dropOf(e) <= 0.30;
    return ok(h[h.length - 1]) && ok(h[h.length - 2]) ? 'PROGRESS' : 'MAINTAIN'; },
  P4_conservative(h) { if (h.length < 3) return 'MISSING_INFO';
    const ok = e => e.reps[0] >= RANGE.max && e.ics >= 8 && dropOf(e) <= 0.30;
    const a = h[h.length - 1], b = h[h.length - 2], c = h[h.length - 3];
    if (!(ok(a) && ok(b))) return 'MAINTAIN';
    // stability of the observable performance; a declining ICS trend is a reason to hand over to the Coach
    if (a.ics < c.ics - 1) return 'REVIEW';
    return 'PROGRESS'; },
};

function run(seed, scenario) {
  const r = prng(seed), res = {};
  for (const name of Object.keys(P)) res[name] = { n: 0, progress: 0, falseProgress: 0, missed: 0, review: 0, missing: 0, maintain: 0, readyTruth: 0 };
  for (let athlete = 0; athlete < 400; athlete++) {
    const base = prng(seed * 7919 + athlete);
    const state = { c: 60 + base() * 60, F: scenario.fatigue ? Math.min(1, Math.max(0, 0.5 + gauss(base) * 0.3)) : Math.max(0, gauss(base) * 0.15) };
    // start so that the athlete is inside the range
    const startReps = 6 + base() * 5; // 6-11 reps to failure at the start
    let load = Math.round(state.c / (1 + startReps / 30) / 2.5) * 2.5;
    const hist = [];
    for (let k = 0; k < 6; k++) {
      const e = exposure(state, load, r, scenario.noise); hist.push(e);
      const truth = trulyReady(e);
      for (const [name, fn] of Object.entries(P)) {
        const d = fn(hist), s = res[name]; s.n++; if (truth) s.readyTruth++;
        if (d === 'PROGRESS') { s.progress++; if (!truth) s.falseProgress++; }
        else if (d === 'REVIEW') s.review++; else if (d === 'MISSING_INFO') s.missing++; else s.maintain++;
        if (truth && d !== 'PROGRESS' && d !== 'REVIEW') s.missed++;
      }
      // the athlete gets stronger slowly; fatigue decays when it is low
      state.c *= 1.025; state.F = Math.max(0, state.F * 0.9 + (scenario.fatigue ? 0.04 : 0));
    }
  }
  const out = {};
  for (const [name, s] of Object.entries(res)) out[name] = {
    decisions: s.n, progressPct: +(100 * s.progress / s.n).toFixed(1), falseProgressPctOfProgress: s.progress ? +(100 * s.falseProgress / s.progress).toFixed(1) : null,
    missedReadyPctOfReady: s.readyTruth ? +(100 * s.missed / s.readyTruth).toFixed(1) : null,
    reviewPct: +(100 * s.review / s.n).toFixed(1), missingInfoPct: +(100 * s.missing / s.n).toFixed(1), maintainPct: +(100 * s.maintain / s.n).toFixed(1),
  };
  return out;
}
const SCENARIOS = {
  clean_low_noise: { fatigue: false, noise: { reps: 0.5, ics: 0.5 } },
  noisy_self_rating: { fatigue: false, noise: { reps: 1.0, ics: 1.5 } },
  hidden_fatigue: { fatigue: true, noise: { reps: 0.7, ics: 1.0 } },
};
if (require.main === module) {
  const all = {};
  for (const [k, sc] of Object.entries(SCENARIOS)) all[k] = run(SEED, sc);
  console.log(JSON.stringify(all, null, 1));
}
module.exports = { run, SCENARIOS, P, trulyReady, exposure, prng };
