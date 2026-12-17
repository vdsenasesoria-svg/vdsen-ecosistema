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

  // The newest engine record of this plan, with whether the server's commit instant backs it. Read only.
  function engineRows(add, meso, planId, standingOf) {
    var closed = lastClosed(meso.entries);
    add('session', 'Última sesión cerrada', closed ? 'ok' : 'unknown', closed ? 'Semana ' + closed.week + ' · día ' + (closed.day + 1) + '.' : 'Ninguna registrada en este plan.');
    var records = Object.keys(meso.progressionApplications || {}).map(function (k) { return meso.progressionApplications[k]; })
      .filter(function (r) { return r && r.planId === planId; });
    if (!records.length) { add('decision', 'Última decisión del motor', 'unknown', 'Sin recomendaciones registradas para este plan.'); return; }
    records.sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
    var r = records[0], standing = typeof standingOf === 'function' ? standingOf(r) : (r.confirmation ? 'UNPROVEN' : 'UNBOUND');
    var unusable = standing === 'LATE' || standing === 'UNPROVEN';
    var text = [STATE_TEXT[r.state] || String(r.state || 'Sin estado').slice(0, 30),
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
    if (i.meso && (!i.meso.planId || i.meso.planId === i.activePlanId)) engineRows(add, i.meso, i.activePlanId, i.standing);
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
    return rows;
  }

  return { diagnose: diagnose, planReadiness: planReadiness, explain: explain };
});
