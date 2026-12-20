// ── explicit-input API (hand-written; everything above is the client's own text) ──
function __cloneJson(v) { return JSON.parse(JSON.stringify(v, function(k, x) { return (typeof x === 'number' && !isFinite(x)) ? null : x; })); }
function __buildCoachCatalog(docs) {
  var byName = {}, byId = {};
  (docs || []).forEach(function(d) {
    var ex = d && d.data ? d.data : d; if (!ex || ex.visualScope === 'prescription') return;
    var entry = { exerciseId: ex.exerciseId || d.id, name: ex.name || ex.exerciseName || '', exerciseName: ex.exerciseName || ex.name || '', aliases: Array.isArray(ex.aliases) ? ex.aliases : [],
      equipment: ex.equipment || '', variant: ex.variant || '', fatigueCost: ex.fatigueCost || 3, resistanceCurve: ex.resistanceCurve || 'mid', muscleType: ex.muscleType || 'typeIIx', motorPattern: ex.motorPattern || '' };
    var nm = _normalizeExerciseCatalogKey(entry.name); if (nm) byName[nm] = entry;
    if (entry.exerciseId) byId[String(entry.exerciseId)] = entry;
    entry.aliases.forEach(function(al) { var k = _normalizeExerciseCatalogKey(al); if (k && !byName[k]) byName[k] = entry; });
  });
  return { byName: byName, byId: byId };
}
// MISSING EVIDENCE STAYS MISSING: the evaluator never invents sets, closure, post-session answers or recovery data.
function __evidence(logs, week, di) {
  var done = logs['done_' + week + '_' + di], post = logs['postsession_' + week + '_' + di], sets = 0;
  Object.keys(logs).forEach(function(k) { var m = /^log_(\d+)_(\d+)_(\d+)_s(\d+)$/.exec(k); if (m && +m[1] === week && +m[2] === di && logs[k] && logs[k].done === true && !logs[k].autoFilled) sets++; });
  return { done: !!done, donePartial: !!(done && done.partial), post: !!post, postPartial: !!(post && post.partial), confirmedSets: sets };
}
function evaluateSession(input) {
  input = input || {};
  var week = input.week, di = input.dayIndex, logs = input.logs || {}, planData = input.planData;
  if (!planData || !Array.isArray(planData.days) || !Number.isInteger(week) || week < 1 || !Number.isInteger(di) || di < 0) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'INPUT_INVALID' };
  var ev = __evidence(logs, week, di);
  if (!ev.done) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'SESSION_NOT_CLOSED', evidence: ev };
  if (!ev.post) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'POSTSESSION_MISSING', evidence: ev };
  if (!ev.confirmedSets) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'NO_CONFIRMED_SETS', evidence: ev };
  __nowIso = typeof input.now === 'string' && isFinite(__RealDate.parse(input.now)) ? input.now : null;
  try {
    var cat = __buildCoachCatalog(input.coachExercises);
    LOGS = logs; CURRENT_WEEK = week; ACTIVE_PLAN_ID = input.planId || null; USER = { uid: input.uid || null };
    LIFECYCLE_STATE = input.lifecycle || { uid: null, planId: null, planDoc: null, records: {}, overlays: {} };
    EXERCISE_CATALOG = cat.byName; EXERCISE_CATALOG_BY_ID = cat.byId; EXERCISE_UNITS = input.exerciseUnits || {};
    LOGS_BY_WEEK = { log: {}, progrec: {} }; _exCatIdx = { src: null, at: 0, map: {} }; _effSesCache = { src: null, ov: null, rec: null, week: null, out: null };
    PLAN = { id: input.planId || null, entrenamiento: { sesiones: __adaptPlanDays(planData) }, rirByWeek: planData.rirByWeek || null, totalWeeks: parseInt(planData.weeks) || 6, unidad: input.unit || undefined };
    Object.keys(LOGS).forEach(function(k) { var m = /^(log|progrec)_(\d+)_/.exec(k); if (m) (LOGS_BY_WEEK[m[1]][m[2]] = LOGS_BY_WEEK[m[1]][m[2]] || []).push(k); });
    var rec = calculateProgression(di, logs['postsession_' + week + '_' + di]);
    if (!rec) return { status: 'INSUFFICIENT_EVIDENCE', reason: 'NO_SESSION_IN_PLAN', evidence: ev };
    return { status: 'EVALUATED', progrec: __cloneJson(rec), evidence: ev, engineVersion: rec.engineState && rec.engineState.engineVersion };
  } finally { __nowIso = null; LOGS = {}; PLAN = null; USER = null; }
}
return { evaluateSession: evaluateSession, adaptPlanDays: function(p) { return __cloneJson(__adaptPlanDays(p)); }, version: 'engine-core-1' };
