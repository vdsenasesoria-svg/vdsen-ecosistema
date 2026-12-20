'use strict';
// Shared by the T1283 / T1337 parity tests: renderer-shape plan builder, closed-session builder and the CLIENT engine executed from vdsen-cliente.html's own text.
const path = require('node:path'), vm = require('node:vm');
const root = path.join(__dirname, '..', '..');
const L = require(path.join(root, 'scripts/engine/extract-lib.cjs'));
function plan(nEx = 2, { reps = 10, rir = 2, sets = 3, weeks = 6, rirByWeek } = {}) {
  return { weeks, rirByWeek, days: [{ dayIndex: 0, label: 'D1', exercises: Array.from({ length: nEx }, (_, i) => ({ exerciseName: 'Ejercicio ' + i, prescriptionExerciseId: 'pid-' + i, exerciseId: 'ex-' + i,
    sets: Array.from({ length: sets }, (_, s) => ({ setIndex: s, repsTarget: reps, rirTarget: rir, restSeconds: 90 })) })) }] };
}
function closed(p, { week = 1, di = 0, carga = '60', reps, rir = '2', ics = '9', pump = '1', unit = 'KG', post = {} } = {}) {
  const logs = {};
  p.days[di].exercises.forEach((e, ei) => e.sets.forEach((s, si) => { logs['log_' + week + '_' + di + '_' + ei + '_s' + si] = { carga, reps: String(reps || s.repsTarget), rir_real: rir, ics, pump, unit, done: true, ts: 1 }; }));
  logs['done_' + week + '_' + di] = { ts: 2 };
  logs['postsession_' + week + '_' + di] = Object.assign({ eimd: 1, articularPain: { present: false, pattern: '' }, sleepHours: 8, rpeAverage: 7, ts: 3 }, post);
  return logs;
}
function clientReference(p, logs, { week = 1, di = 0, coach = [], units = {} } = {}) {
  const decls = (clientReference.decls = clientReference.decls || L.load(path.join(root, 'vdsen-cliente.html')));
  const names = L.closure(decls, ['calculateProgression', 'getExUnit']).filter((n) => !/^(ciKey|_exNote\w*|toggleExNoteHistory|_escHTml)$/.test(n));
  const src = names.map((n) => decls.get(n).text.replace(/^(?:var|let|const)\s/, 'var ')).join('\n\n');
  const sandbox = { window: { VDSEN_VARIANT_IDENTITY: require(path.join(root, 'assets/progression-variant-identity.js')) }, console, Date, JSON, Math };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(src, ctx, { filename: 'client-engine.vm' });
  const sesiones = p.days.map((d, i) => ({ dia: d.label, nombre: d.label, exercises: d.exercises.map((e) => {
    const rts = e.sets.map((s) => s.repsTarget), homog = rts.every((x) => x === rts[0]);
    return { nombre: e.exerciseName, exerciseName: e.exerciseName, numSeries: e.sets.length, repsRange: homog ? String(rts[0]) : Math.min(...rts) + '-' + Math.max(...rts), rir: String(e.sets[0].rirTarget), sets: e.sets.map((s, si) => Object.assign({ setIndex: si, load: s.load || 0, restSeconds: s.restSeconds ?? 90 }, s)),
      technique: 'straight', alternatives: [], prescriptionExerciseId: e.prescriptionExerciseId, exerciseId: e.exerciseId }; }) }));
  const cat = {}; const byId = {};
  coach.forEach((x) => { const e = Object.assign({ exerciseId: x.exerciseId, aliases: [] }, x); cat[String(x.name).toLowerCase().trim().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')] = e; byId[String(x.exerciseId)] = e; });
  vm.runInContext('LOGS = ' + JSON.stringify(logs) + '; CURRENT_WEEK = ' + week + '; ACTIVE_PLAN_ID = "plan-1"; USER = { uid: "u" }; EXERCISE_UNITS = ' + JSON.stringify(units) + ';', ctx);
  ctx.PLAN = { id: 'plan-1', entrenamiento: { sesiones }, rirByWeek: p.rirByWeek || null, totalWeeks: parseInt(p.weeks) || 6 };
  ctx.EXERCISE_CATALOG = cat; ctx.EXERCISE_CATALOG_BY_ID = byId;
  const idx = { log: {}, progrec: {} }; Object.keys(logs).forEach((k) => { const m = /^(log|progrec)_(\d+)_/.exec(k); if (m) (idx[m[1]][m[2]] = idx[m[1]][m[2]] || []).push(k); }); ctx.LOGS_BY_WEEK = idx;   // the client rebuilds this index on load
  const rec = vm.runInContext('calculateProgression(' + di + ', LOGS["postsession_' + week + '_' + di + '"])', ctx);
  return JSON.parse(JSON.stringify(rec));
}
function strip(rec) { const r = JSON.parse(JSON.stringify(rec)); delete r.calculatedAt; if (r.engineState) { delete r.engineState.generatedAt; delete r.engineState.updatedAt; } return r; }
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

module.exports = { plan, closed, clientReference, strip, rng };
