'use strict';
// T1423-T1426 lab (read-only, synthetic): how does the PRODUCTION engine text treat RIR-0 targets and partial sessions?
// It only runs the pure evaluator on synthetic logs derived from the committed fixture; it writes nothing and touches no service.
const core = require('../../assets/progression-engine-core.js');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const sc = FX.scenarios.A;
const base = Object.fromEntries(Object.entries(sc.entriesThroughW2).filter(([k]) => /^(log|done|postsession|ci_sem)_1(_|$)/.test(k)));
function plan(rirTarget, weeks) { const p = JSON.parse(JSON.stringify(sc.plan)); p.rirByWeek = {}; for (let w = 1; w <= (p.weeks || 6); w++) p.rirByWeek[w] = rirTarget; p.days.forEach((d) => d.exercises.forEach((e) => (e.sets || []).forEach((s) => { s.rirTarget = rirTarget; }))); return p; }
function logsWith(mut) { const l = JSON.parse(JSON.stringify(base)); l.postsession_1_0 = Object.assign({}, sc.entriesThroughW2.postsession_2_0); mut(l); const t0 = Date.now() - 60000; let i = 0; Object.keys(l).forEach((k) => { if (l[k] && typeof l[k] === 'object') l[k].ts = t0 + (i += 50); }); return l; }
function run(name, rirTarget, mut) {
  const p = plan(rirTarget); const logs = logsWith(mut);
  let r; try { r = core.evaluateSession({ planData: p, planId: 'lab', uid: 'lab', week: 1, dayIndex: 0, logs, exerciseUnits: {}, coachExercises: [], now: new Date().toISOString() }); } catch (e) { return { name, error: String(e.message).slice(0, 80) }; }
  const recs = ((r.progrec || {}).recommendations || []).map((x) => ({ ex: x.exerciseName || x.name || x.ei, action: x.action, reason: (x.reasons || []).slice(0, 1).join('|').slice(0, 90) }));
  return { name, status: r.status, reason: r.reason || null, first: recs[0] || null, n: recs.length };
}
const setRir = (k, v) => (l) => { Object.keys(l).filter((x) => new RegExp('^log_1_0_0_s').test(x)).forEach((x) => { l[x].rir_real = v; l[x].reps = '10'; }); };
const out = [];
out.push(run('target RIR2, real 4, 3/3 sets (too easy)', 2, setRir('x', 4)));
out.push(run('target RIR0, real 0, 3/3 sets (prescription match)', 0, setRir('x', 0)));
out.push(run('target RIR0, real 1, 3/3 sets', 0, setRir('x', 1)));
out.push(run('target RIR0, real 3, 3/3 sets (far from failure)', 0, setRir('x', 3)));
out.push(run('target RIR0, one set 0 others 2 (mixed)', 0, (l) => { setRir('x', 2)(l); l.log_1_0_0_s0.rir_real = 0; }));
out.push(run('target RIR1, only 1 of 3 sets logged at real 3 (partial)', 1, (l) => { setRir('x', 3)(l); delete l.log_1_0_0_s1; delete l.log_1_0_0_s2; }));
out.push(run('target RIR1, exercise 0 omitted (no sets)', 1, (l) => { Object.keys(l).filter((x) => /^log_1_0_0_/.test(x)).forEach((x) => delete l[x]); }));
out.push(run('target RIR1, session NOT closed (no done_)', 1, (l) => { delete l.done_1_0; setRir('x', 3)(l); }));
out.forEach((o) => console.log(JSON.stringify(o)));
