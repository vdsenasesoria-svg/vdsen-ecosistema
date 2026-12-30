// VDSEN engine diagnosis: pure, read-only description of why a plan is or is not integrated with the engine.
// It reports state; it never grants eligibility or authority.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VDSENEngineDiagnostics = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PID_RE = /^[A-Za-z0-9_-]{1,128}$/;
  var VERIFIED = { AUTHORIZED_VERIFIED: 1, RENEWED_VERIFIED: 1 };

  var REASONS = {
    PLAN_NOT_FOUND: 'No se encontró el plan.',
    PLAN_UPDATED_AT_MISSING_OR_INVALID: 'El plan no tiene una fecha de revisión válida.',
    PLAN_DAYS_EMPTY: 'El plan no tiene días.',
    MISSING_PRESCRIPTION_EXERCISE_ID: 'Hay ejercicios de fuerza sin identificador estable.',
    DUPLICATE_PRESCRIPTION_EXERCISE_ID: 'Hay ejercicios con el identificador repetido.',
    NO_STRENGTH_PIDS: 'El plan no tiene ejercicios de fuerza que el motor pueda seguir.',
    NOT_COMMERCIALLY_AUTHORIZED: 'El cliente no está en el padrón comercial.',
    RENEWAL_STOPPED: 'La integración está detenida (STOP).',
    AUTHORIZATION_PENDING: 'Falta autorización del motor.',
    PLAN_NOT_ACTIVE: 'El plan consultado ya no es el activo.',
    LOG_EVIDENCE_MISMATCH: 'La bitácora no coincide con el plan activo.',
    COHORT_CAPACITY_EXHAUSTED: 'No queda cupo en las cohortes.',
    ACTIVE_PLAN_MISMATCH: 'El plan consultado ya no es el activo.',
    AUTHORIZATION_BINDING_MISMATCH: 'La autorización guardada no coincide con el plan.',
  };

  // Same integrity rules as the activation endpoint (api/_planActivationSync.js, validateNewPlanForEngine);
  // tests/t898-engine-diagnostics.test.js keeps the two in step.
  function isCardio(ex) { return String(ex.exerciseType || ex.tipo || '').toLowerCase().trim() === 'cardio'; }
  function planReadiness(plan) {
    var reasons = [];
    if (!plan || typeof plan !== 'object') return { ok: false, reasons: ['PLAN_NOT_FOUND'], pidCount: 0 };
    if (typeof plan.updatedAt !== 'string' || !isFinite(Date.parse(plan.updatedAt))) reasons.push('PLAN_UPDATED_AT_MISSING_OR_INVALID');
    var seen = Object.create(null), cardioPids = Object.create(null), missing = 0, duplicate = 0;
    var days = Array.isArray(plan.days) ? plan.days : [];
    if (!days.length) reasons.push('PLAN_DAYS_EMPTY');
    days.forEach(function (day) {
      var inDay = Object.create(null);
      (day && Array.isArray(day.exercises) ? day.exercises : []).forEach(function (ex) {
        if (!ex) return;
        var raw = ex.prescriptionExerciseId;
        if (raw != null && typeof raw !== 'string') { missing++; return; }
        var pid = raw || '';
        if (pid && !PID_RE.test(pid)) { missing++; return; }
        if (pid && inDay[pid]) duplicate++;
        if (pid) inDay[pid] = 1;
        if (isCardio(ex)) { if (pid) cardioPids[pid] = 1; return; }
        if (!pid) missing++; else seen[pid] = 1;
      });
    });
    Object.keys(cardioPids).forEach(function (pid) { if (seen[pid]) duplicate++; });
    if (missing) reasons.push('MISSING_PRESCRIPTION_EXERCISE_ID');
    if (duplicate) reasons.push('DUPLICATE_PRESCRIPTION_EXERCISE_ID');
    var count = Object.keys(seen).length;
    if (!count) reasons.push('NO_STRENGTH_PIDS');
    return { ok: reasons.length === 0, reasons: reasons, pidCount: count };
  }

  function explain(code) {
    return Object.prototype.hasOwnProperty.call(REASONS, code) ? REASONS[code] : (code ? 'Motivo técnico: ' + String(code).slice(0, 60) : '');
  }

  var ENGINE = {
    AUTHORIZATION_PENDING: 'En espera de autorización.', AUTHORIZATION_PREPARING: 'Preparando la autorización.',
    BLOCKED_COMMERCIAL: 'Detenido: fuera del padrón comercial.', BLOCKED_INCOMPATIBLE: 'Detenido: el plan o la bitácora no cumplen el contrato.',
  };

  function when(value) {
    var at = value && typeof value.toMillis === 'function' ? value.toMillis() : typeof value === 'number' ? value : Date.parse(value);
    return isFinite(at) && at > 0 ? new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '';
  }

  // Commercial record kept by the coach (VDSENCoachRenewals.summary): shown, never used to decide anything here.
  function commercialRows(add, record) {
    if (!record) return;
    var commercial = record.commercial || {}, validity = record.validity || {}, process = record.process || {};
    add('commercial', 'Estado comercial', commercial.code === 'ACTIVO' ? 'ok' : 'pending', commercial.label || 'Pendiente de clasificación');
    add('validity', 'Vigencia', { VIGENTE: 'ok', PROXIMO: 'pending', VENCIDO: 'blocked' }[validity.code] || 'unknown', validity.label || 'Sin fecha de vigencia');
    add('renewal', 'Renovación', !process.code || process.code === 'SIN_PROCESO' || process.code === 'COMPLETADA' ? 'ok' : 'pending', process.label || 'Sin renovación en curso');
  }

  var STATE_TEXT = { PENDING: 'Recomendación pendiente, sin aplicar', APPLIED: 'Aplicada', REJECTED: 'Rechazada',
    STALE: 'Descartada por desactualizada', CONSUMED: 'Ya usada en un entrenamiento', OVERRIDDEN: 'Sustituida por el Coach', REVERTED: 'Revertida' };
  var STANDING_TEXT = { CONFIRMED: 'confirmada por el servidor dentro de su ventana', UNBOUND: 'sin confirmación temporal (anterior o sin ventana)',
    LATE: 'confirmada fuera de su ventana: no se puede aplicar', UNPROVEN: 'sin prueba de confirmación: no se puede aplicar' };

  function lastClosed(entries) {
    var best = null;
    Object.keys(entries || {}).forEach(function (k) {
      var m = /^done_(\d+)_(\d+)$/.exec(k);
      if (!m || !entries[k]) return;
      var week = Number(m[1]), day = Number(m[2]);
      if (!best || week > best.week || (week === best.week && day > best.day)) best = { week: week, day: day };
    });
    return best;
  }

  // T1091: the terminal outcome of an engine record, from what is persisted on it (never from the client or the clock). null while it is still pending.
  var OUTCOMES = {
    MATERIALIZED: 'Aplicada al plan', NO_CHANGE: 'Sin cambio necesario', REJECTED: 'Rechazada', STALE: 'Descartada por desactualizada',
    DUPLICATE: 'Duplicada: ya existía una decisión', BLOCKED_BY_STOP: 'Detenida por STOP', WINDOW_EXPIRED: 'Fuera de su ventana',
    ERROR_RECOVERABLE: 'Error recuperable: se reintenta', ERROR_UNEXPECTED: 'Error inesperado: requiere revisión',
  };
  var RECOVERABLE_CODES = { unavailable: 1, 'deadline-exceeded': 1, aborted: 1, DEFERRED: 1, FENCED: 1 };
  function classifyOutcome(record, context) {
    var r = record && typeof record === 'object' ? record : null, c = context && typeof context === 'object' ? context : {};
    if (!r) return null;
    var reasons = [].concat(r.reasonCodes || [], r.reasonCode || [], r.reason || []).map(String);
    var has = function (re) { return reasons.some(function (x) { return re.test(x); }); };
    var errorCode = r.errorCode || (r.error && (r.error.code || r.error)) || null;
    var out = null;
    if (errorCode) out = RECOVERABLE_CODES[String(errorCode)] ? 'ERROR_RECOVERABLE' : 'ERROR_UNEXPECTED';
    else if (has(/^DUPLICATE|ALREADY_(RECORDED|PRESENT)|ORIGINAL_PRESENT/)) out = 'DUPLICATE';
    else if (r.state === 'APPLIED') out = 'MATERIALIZED';
    else if (r.state === 'REJECTED') out = 'REJECTED';
    else if (r.state === 'STALE') out = c.standing === 'LATE' ? 'WINDOW_EXPIRED' : 'STALE';
    else if (r.state === 'PENDING' && c.standing === 'LATE') out = 'WINDOW_EXPIRED';
    else if (r.state === 'PENDING' && c.stopped === true) out = 'BLOCKED_BY_STOP';
    else if (has(/NO_ADJUSTMENT_NEEDED|^NO_CHANGE$/) || r.state === 'NO_CHANGE') out = 'NO_CHANGE';
    return out ? { code: out, label: OUTCOMES[out] } : null;
  }

  // T1091: what the engine still needs before it can evaluate the newest trained session, read from the persisted logbook only. It never infers a set,
  // a closure or a recommendation, and never reports a person: week/day coordinates and counts only.
  function evaluationGap(meso, plan) {
    var entries = meso && meso.entries && typeof meso.entries === 'object' ? meso.entries : {}, best = null;
    Object.keys(entries).forEach(function (k) {
      var m = /^log_(\d+)_(\d+)_(\d+)_s(\d+)$/.exec(k);
      if (!m || !entries[k]) return;
      var w = Number(m[1]), d = Number(m[2]);
      if (!best || w > best.week || (w === best.week && d > best.day)) best = { week: w, day: d };
    });
    if (!best) return { stage: 'NO_SETS', state: 'pending', detail: 'Aún no hay series registradas en este plan: el motor no tiene nada que evaluar.', recoverable: false };
    var tag = best.week + '_' + best.day, where = 'Semana ' + best.week + ' · día ' + (best.day + 1) + ': ';
    var logged = 0; Object.keys(entries).forEach(function (k) { if (k.indexOf('log_' + tag + '_') === 0 && entries[k] && entries[k].done === true) logged++; });
    var lib = typeof globalThis !== 'undefined' ? globalThis.VDSEN_EFFECTIVE_PRESCRIPTION : null;
    var day = plan && Array.isArray(plan.days) ? (lib && lib.sessionDays ? lib.sessionDays(plan) : plan.days).filter(function (x) { return x && x.dayIndex === best.day; })[0] : null;
    var planned = day && Array.isArray(day.exercises) ? day.exercises.reduce(function (n, ex) { return n + (ex && Array.isArray(ex.sets) ? ex.sets.length : 0); }, 0) : null;
    var done = !!entries['done_' + tag], post = !!entries['postsession_' + tag], rec = !!entries['progrec_' + tag];
    if (rec) return { stage: 'EVALUATED', state: 'ok', detail: where + 'el motor ya generó su recomendación.', recoverable: false, week: best.week, day: best.day };
    if (!done) {
      var partial = planned !== null && logged < planned;
      return { stage: partial ? 'SETS_PARTIAL' : 'SESSION_OPEN', state: 'pending', recoverable: false, week: best.week, day: best.day,
        detail: where + logged + (planned !== null ? ' de ' + planned : '') + ' series registradas y la sesión no está cerrada: el motor evalúa al cerrar la sesión.' };
    }
    if (!post) return { stage: 'AWAITING_POSTSESSION', state: 'pending', recoverable: false, week: best.week, day: best.day,
      detail: where + 'sesión cerrada sin check-in post-sesión: sin él la evaluación queda en revisión.' };
    return { stage: 'AWAITING_RECOMMENDATION', state: 'pending', recoverable: true, week: best.week, day: best.day,
      detail: where + 'sesión cerrada y con check-in, pero la recomendación no se guardó (por ejemplo, la app se cerró antes). El servidor puede recuperarla desde esta bitácora; no se inventa ningún dato.' };
  }

  // The newest engine record of this plan, with whether the server's commit instant backs it. Read only.
  function engineRows(add, meso, planId, standingOf, plan, stopped) {
    var closed = lastClosed(meso.entries);
    add('session', 'Última sesión cerrada', closed ? 'ok' : 'unknown', closed ? 'Semana ' + closed.week + ' · día ' + (closed.day + 1) + '.' : 'Ninguna registrada en este plan.');
    var gap = evaluationGap(meso, plan);
    add('evaluation', 'Qué le falta al motor para evaluar', gap.state, gap.detail);
    var records = Object.keys(meso.progressionApplications || {}).map(function (k) { return meso.progressionApplications[k]; })
      .filter(function (r) { return r && r.planId === planId; });
    if (!records.length) { add('decision', 'Última decisión del motor', 'unknown', 'Sin recomendaciones registradas para este plan.'); return; }
    records.sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var r = records[0], standing = typeof standingOf === 'function' ? standingOf(r) : (r.confirmation ? 'UNPROVEN' : 'UNBOUND');
    var unusable = standing === 'LATE' || standing === 'UNPROVEN';
    var outcome = classifyOutcome(r, { standing: standing, stopped: stopped === true });
    var text = [outcome ? outcome.label : (STATE_TEXT[r.state] || String(r.state || 'Sin estado').slice(0, 30)),
      String(r.exerciseNameSnapshot || '').slice(0, 60), when(r.updatedAt), STANDING_TEXT[standing] || ''].filter(Boolean).join(' · ');
    add('decision', 'Última decisión del motor', unusable && (r.state === 'PENDING' || r.state === 'STALE') ? 'blocked' : r.state === 'PENDING' ? 'pending' : 'ok', text + '.');
  }

  var NEXT = {
    plan: 'Asignar el plan correcto a este expediente.',
    contract: 'Corregir los identificadores del plan y guardarlo.',
    log: 'Usar «Recuperar integración» para revisar la bitácora.',
    eligibility: 'El propietario decide si entra al padrón comercial.',
    integration: 'Revisar el motivo de integración; «Recuperar integración» lo reintenta sin conceder autoridad.',
  };

  function nextSteps(add, rows) {
    var steps = rows.filter(function (r) { return NEXT[r.key] && (r.state === 'blocked' || (r.key === 'log' && r.state === 'pending')); })
      .map(function (r) { return NEXT[r.key]; });
    add('next', 'Qué falta', steps.length ? 'pending' : 'ok', steps.join(' ') || 'Nada que recuperar desde aquí.');
  }

  // input: { clientId, activePlanId, plan, meso (object, null = absent, undefined = not readable), status (server reply or null), record (commercial summary) }
  // Returns rows { key, label, state: 'ok' | 'pending' | 'blocked' | 'unknown', detail }.
  function diagnose(input) {
    var i = input || {}, rows = [];
    var add = function (key, label, state, detail) { rows.push({ key: key, label: label, state: state, detail: detail }); };
    commercialRows(add, i.record);
    if (!i.activePlanId) {
      add('plan', 'Plan activo', 'pending', 'Sin plan activo.');
      return rows;
    }
    var plan = i.plan || null;
    var own = !!plan && (!plan.clientId || plan.clientId === i.clientId);
    add('plan', 'Plan activo', own ? 'ok' : 'blocked', own ? 'Asignado.' : (plan ? 'El plan pertenece a otro expediente.' : explain('PLAN_NOT_FOUND')));
    var readiness = planReadiness(plan);
    add('contract', 'Preparación técnica', readiness.ok ? 'ok' : 'blocked',
      readiness.ok ? readiness.pidCount + ' ejercicios con identificador estable.' : readiness.reasons.map(explain).join(' '));
    if (i.meso === undefined) add('log', 'Bitácora del mesociclo', 'unknown', 'No se pudo leer.');
    else if (!i.meso) add('log', 'Bitácora del mesociclo', 'pending', 'Aún no está inicializada.');
    else if (i.meso.planId && i.meso.planId !== i.activePlanId) add('log', 'Bitácora del mesociclo', 'blocked', explain('LOG_EVIDENCE_MISMATCH'));
    else {
      var entries = i.meso.entries || {};
      var done = Object.keys(entries).filter(function (k) { return k.indexOf('done_') === 0 && entries[k]; }).length;
      add('log', 'Bitácora del mesociclo', 'ok', 'Inicializada · semana ' + (i.meso.currentWeek || 1) + ' · ' + done + ' sesiones completadas.');
    }
    if (i.meso === undefined) add('sync', 'Último guardado en la nube', 'unknown', 'No se pudo leer.');
    else {
      var saved = i.meso && when(i.meso.updatedAt);
      add('sync', 'Último guardado en la nube', saved ? 'ok' : 'unknown', saved || 'Sin fecha registrada.');
    }
    if (i.meso && (!i.meso.planId || i.meso.planId === i.activePlanId)) engineRows(add, i.meso, i.activePlanId, i.standing, plan, i.stopped);
    var s = i.status && typeof i.status === 'object' ? i.status : null;
    var code = s ? (s.errorCode || s.status || '') : '';
    var verified = !!(s && s.numericApplyAuthorized === true && VERIFIED[s.status]);
    if (!s) add('integration', 'Integración', 'unknown', 'El servidor no informó un estado.');
    else if (verified) add('integration', 'Integración', 'ok', 'Integrado.');
    else if (s.engineState === 'AUTHORIZATION_PENDING' || s.engineState === 'AUTHORIZATION_PREPARING') add('integration', 'Integración', 'pending', explain(code) || 'Pendiente.');
    else add('integration', 'Integración', 'blocked', explain(code) || 'No disponible.');
    if (!s || typeof s.commercialAuthorized !== 'boolean') add('eligibility', 'Elegibilidad comercial', 'unknown', 'No informada.');
    else add('eligibility', 'Elegibilidad comercial', s.commercialAuthorized ? 'ok' : 'blocked', s.commercialAuthorized ? 'En el padrón.' : explain('NOT_COMMERCIALLY_AUTHORIZED'));
    var engineText = s && Object.prototype.hasOwnProperty.call(ENGINE, s.engineState) ? ENGINE[s.engineState] : '';
    add('engine', 'Estado del motor', verified ? 'ok' : s ? 'pending' : 'unknown', verified ? 'Integrado y verificado.' : engineText || (s && s.engineState ? explain(s.engineState) : 'No informado.'));
    add('authority', 'Autoridad numérica', verified ? 'ok' : 'pending', verified ? 'Concedida.' : 'No concedida: el motor no cambia cargas ni repeticiones.');
    nextSteps(add, rows);
    // T1157: ONE headline for the Coach, from facts only. What this screen cannot read (STOP / window / activation) stays unknown and is never shown as running.
    var recs = i.meso ? Object.keys(i.meso.progressionApplications || {}).map(function (k) { return i.meso.progressionApplications[k]; }).filter(function (r) { return r && r.planId === i.activePlanId; }) : [];
    if (recs.length) {
      var tally = {};
      recs.forEach(function (r) { var o = magnitudeOutcome(r); tally[o.code] = (tally[o.code] || 0) + 1; });
      var parts = [['NUMERIC_CANDIDATE', 'con propuesta numérica'], ['HOLD', 'para mantener'], ['NO_ADJUSTMENT', 'sin ajuste necesario'], ['COACH_REVIEW', 'requieren tu revisión'], ['RULE_UNRESOLVED', 'con regla sin resolver'],
        ['INSUFFICIENT_EVIDENCE', 'con evidencia insuficiente'], ['REJECTED', 'rechazadas'], ['NO_MAGNITUDE', 'sin cálculo']].filter(function (x) { return tally[x[0]]; }).map(function (x) { return tally[x[0]] + ' ' + x[1]; });
      var needs = (tally.COACH_REVIEW || 0) + (tally.RULE_UNRESOLVED || 0);
      add('magnitude', 'Magnitud de las decisiones', needs ? 'pending' : 'ok', recs.length + ' decisiones: ' + parts.join(', ') + '. Ninguna se ha aplicado: la aplicación numérica está desactivada.');
    }
    var gapNow = i.meso ? evaluationGap(i.meso, plan) : null;
    var progrecCount = i.meso ? Object.keys((i.meso.entries) || {}).filter(function (k) { return /^progrec_\d+_\d+$/.test(k); }).length : 0;
    var stage = engineStage({ planActive: true, logbookReady: i.meso === undefined ? undefined : !!i.meso && (!i.meso.planId || i.meso.planId === i.activePlanId),
      integration: !s ? undefined : verified ? 'VALID' : (s.engineState === 'AUTHORIZATION_PENDING' || s.engineState === 'AUTHORIZATION_PREPARING') ? 'PENDING' : 'BLOCKED',
      stopActive: i.stopActive, windowOpen: i.windowOpen, windowScheduled: i.windowScheduled, activationEffective: i.activationEffective,
      recommendations: progrecCount, evaluation: recs.length ? 'DONE' : (gapNow && gapNow.state === 'pending' && progrecCount > 0 ? 'PENDING' : 'NONE'), numericApplyEnabled: false });
    rows.unshift({ key: 'stage', label: 'Estado del motor ahora', state: stage.severity === 'ok' ? 'ok' : stage.severity === 'high' || stage.severity === 'error' ? 'blocked' : 'pending',
      detail: stage.label + '. ' + stage.action + ' ' + stage.numericApply + '.' });
    return rows;
  }

  // T1124: ONE plain-language stage for the Coach, from facts only. A released STOP is never "active": the engine counts as running only
  // when the integration is effectively active AND authority is open. `facts` is built by the caller from server-held state.
  //   planActive, logbookReady, integration ('NONE'|'PENDING'|'VALID'|'BLOCKED'|'RETRYABLE_ERROR'), stopActive, windowScheduled, windowOpen,
  //   activationEffective, sessionObserved, recommendations (n), evaluation ('NONE'|'PENDING'|'DONE'), numericApplyEnabled
  var STAGES = {
    NO_PLAN: ['Sin plan activo', 'Activa un plan para que el motor pueda seguirlo.', 'high'],
    LOGBOOK_PENDING: ['Bitácora sin preparar', 'Abre la ficha del cliente para revisar la bitácora; no se modificó ningún registro.', 'high'],
    REVIEW_NEEDED: ['Revisión necesaria', 'El motor no puede integrarse con este plan tal como está. Revisa el plan o consulta el detalle.', 'high'],
    RECOVERABLE_ERROR: ['Error recuperable', 'Pulsa «Recuperar integración». No cambia el plan ni los registros.', 'warn'],
    INTEGRATION_PENDING: ['Integración pendiente', 'Falta completar la integración del plan con el motor. Mientras tanto el motor no registra decisiones.', 'warn'],
    ENGINE_STOPPED: ['Integración válida · motor detenido', 'No hay nada que hacer: el motor sigue detenido (STOP) y no registra decisiones hasta que se abra una ventana autorizada.', 'info'],
    OBSERVATION_AVAILABLE: ['Observación temporal disponible', 'Hay una ventana autorizada programada. Si el motor está detenido, no estará activo hasta que arranque la ventana y la integración quede verificada.', 'info'],
    WINDOW_WITHOUT_INTEGRATION: ['Ventana abierta · integración sin activar', 'La ventana está abierta, pero el motor NO está activo para este cliente: sin integración verificada no se registrará nada. Completa la integración antes del plazo o la ventana se cerrará.', 'high'],
    OBSERVING: ['Observación activa', 'El motor está observando. No hay nada que hacer.', 'ok'],
    AUTHORITY_UNKNOWN: ['Estado de autorización no confirmado', 'La integración está lista, pero esta pantalla no puede confirmar si el motor está habilitado ahora. No lo des por activo hasta verlo confirmado.', 'info'],
    WAITING_TRAINING: ['Esperando entrenamiento', 'Todo está preparado. El motor evaluará la próxima sesión que el cliente guarde.', 'ok'],
    RECOMMENDATIONS_AVAILABLE: ['Recomendaciones disponibles', 'Hay recomendaciones guardadas; aún no hay evaluación del motor.', 'info'],
    EVALUATION_PENDING: ['Evaluación pendiente', 'El motor aún no ha evaluado la última sesión guardada.', 'info'],
    EVALUATION_DONE: ['Evaluación completada', 'El motor evaluó la sesión y dejó sus decisiones registradas y explicadas.', 'ok']
  };
  function engineStage(f) {
    f = f || {};
    var code;
    if (!f.planActive) code = 'NO_PLAN';
    else if (f.logbookReady === false) code = 'LOGBOOK_PENDING';
    else if (f.integration === 'BLOCKED') code = 'REVIEW_NEEDED';
    else if (f.integration === 'RETRYABLE_ERROR') code = 'RECOVERABLE_ERROR';
    else if (f.integration !== 'VALID') code = f.windowOpen ? 'WINDOW_WITHOUT_INTEGRATION' : 'INTEGRATION_PENDING';
    else if (f.windowOpen && f.activationEffective !== true) code = 'WINDOW_WITHOUT_INTEGRATION';
    else if (f.stopActive && !f.windowOpen) code = f.windowScheduled ? 'OBSERVATION_AVAILABLE' : 'ENGINE_STOPPED';
    else if (f.stopActive === undefined && f.windowOpen === undefined && f.evaluation !== 'DONE' && f.evaluation !== 'PENDING' && !(f.recommendations > 0)) code = 'AUTHORITY_UNKNOWN';
    else if (f.evaluation === 'DONE') code = 'EVALUATION_DONE';
    else if (f.evaluation === 'PENDING') code = 'EVALUATION_PENDING';
    else if (f.recommendations > 0) code = 'RECOMMENDATIONS_AVAILABLE';
    else if (f.windowOpen) code = f.sessionObserved ? 'OBSERVING' : 'WAITING_TRAINING';
    else code = 'WAITING_TRAINING';
    var t = STAGES[code];
    return { code: code, label: t[0], action: t[1], severity: t[2], running: code === 'OBSERVING' || code === 'WAITING_TRAINING' || code === 'EVALUATION_DONE' || code === 'EVALUATION_PENDING' || code === 'RECOMMENDATIONS_AVAILABLE' ? f.windowOpen === true && f.activationEffective === true : false,
      numericApply: f.numericApplyEnabled === true ? 'Aplicación numérica activada' : 'Aplicación numérica desactivada: el motor evalúa y registra, no cambia cargas' };
  }

  // T1146–T1149: what a stored decision REALLY says about magnitude. Every PENDING record carries the constant reasonCode MAGNITUDE_POLICY_MISSING (a Phase-1 label); the
  // magnitude itself is computed separately (SHADOW) and attached as record.magnitude. This reads the attached result; it never computes or applies anything.
  var MAG_TEXT = {
    REJECTED: ['Rechazada', 'La recomendación no se evalúa numéricamente.'],
    COACH_REVIEW: ['Requiere tu revisión', 'El esfuerzo o las repeticiones no coinciden con lo prescrito: la regla VDSEN manda la decisión al Coach, no calcula un cambio.'],
    RULE_UNRESOLVED: ['Regla sin resolver', 'La regla A (progresar si el esfuerzo fue más fácil) no está definida cuando el RIR objetivo es 0. Necesita una decisión metodológica del propietario; el motor no inventa el umbral.'],
    NUMERIC_CANDIDATE: ['Propuesta numérica calculada', 'Hay un cambio calculado con la evidencia. No se aplica mientras la aplicación numérica esté desactivada.'],
    HOLD: ['Mantener', 'La regla indica mantener la carga o el volumen actual.'],
    NO_ADJUSTMENT: ['Sin ajuste necesario', 'Lo ejecutado coincide con lo prescrito: no corresponde cambiar carga ni repeticiones.'],
    INSUFFICIENT_EVIDENCE: ['Evidencia insuficiente', 'Faltan datos comparables para decidir una magnitud.'],
    NO_MAGNITUDE: ['Sin cálculo de magnitud', 'El registro no trae el resultado de la política de magnitud.']
  };
  var REJECTED_REASON = { UNAUTHORIZED_ALTERNATIVE: 'Se ejecutó un ejercicio distinto al prescrito y el plan no lo autoriza como alternativa.', NO_NEXT_EXPOSURE: 'No hay próxima exposición en el plan.', IDENTITY_CONFLICT: 'La identidad del ejercicio es ambigua.', COACH_KEEP_ORIGINAL: 'El Coach decidió conservar la prescripción original.' };
  var INSUFFICIENT_CODES = ['INSUFFICIENT_COMPARABLE_EXPOSURES', 'RIR_EVIDENCE_MISSING', 'NO_WORKING_SET', 'TARGET_NOT_NUMERIC', 'NO_LOAD_BASE', 'NO_REST_BASE'];
  var NUMERIC_ACTIONS = { increase_load: 'LOAD', reduce_load: 'LOAD', increase_reps: 'REPS', reduce_reps: 'REPS' };
  function magnitudeOutcome(rec) {
    rec = rec || {};
    var m = rec.magnitude || null, code, extra = '';
    var codes = (m && Array.isArray(m.reasonCodes)) ? m.reasonCodes : [];
    if (rec.state === 'REJECTED') { code = 'REJECTED'; extra = REJECTED_REASON[rec.reasonCode] || ''; }
    else if (!m) code = 'NO_MAGNITUDE';
    else if (m.coachReviewRequired) code = 'COACH_REVIEW';
    else if (m.unresolved) code = 'RULE_UNRESOLVED';
    else if (m.eligible === true && m.dimension === 'FREEZE') code = 'HOLD';
    else if (m.eligible === true && m.dimension) code = 'NUMERIC_CANDIDATE';
    else if (codes.some(function(c) { return INSUFFICIENT_CODES.indexOf(c) >= 0; })) code = 'INSUFFICIENT_EVIDENCE';
    else if (m.ruleId === 'MAINTAIN' || codes.indexOf('NO_ADJUSTMENT_NEEDED') >= 0) code = 'NO_ADJUSTMENT';
    else code = 'NO_MAGNITUDE';
    var t = MAG_TEXT[code];
    var legacy = NUMERIC_ACTIONS[rec.action] || null;
    // The Client's trigger recommendation and the server policy are different authorities (the server decides). Flag when they point at a numeric change the policy did not produce.
    var disagree = !!legacy && code !== 'NUMERIC_CANDIDATE' && code !== 'REJECTED';
    var blocked = !!(m && Array.isArray(m.activationBlockers) && m.activationBlockers.indexOf('NUMERIC_ACTIVATION_DISABLED') >= 0);
    return { code: code, label: t[0], detail: (extra ? extra + ' ' : '') + t[1], dimension: m && m.dimension || null, ruleId: m && m.ruleId || null,
      hasNumericCandidate: code === 'NUMERIC_CANDIDATE', needsOwnerDecision: code === 'RULE_UNRESOLVED' || code === 'COACH_REVIEW',
      clientAdvisoryDisagrees: disagree, numericApplicationBlocked: blocked || !m || m.eligible !== true,
      applied: false };
  }

  return { diagnose: diagnose, planReadiness: planReadiness, explain: explain, evaluationGap: evaluationGap, classifyOutcome: classifyOutcome, engineStage: engineStage, magnitudeOutcome: magnitudeOutcome, OUTCOMES: OUTCOMES };
});
