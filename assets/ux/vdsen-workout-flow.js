/* VDSEN T1169-T1178 Gym Workout Flow, Safe Draft Capture, Comparable History & Session Close Summary
 * Zero Firestore/IndexedDB writes, zero persistence contract changes, T1057 uid/planId/revision isolated.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_WORKOUT_FLOW = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var SESSION_CTX_PREFIX = 'vdsen_ux_session_ctx_v3_';
  var SESSION_MAX_AGE_MS = 72 * 3600 * 1000;

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normalizeDecimal(raw) {
    var s = String(raw == null ? '' : raw).trim().replace(/,/g, '.');
    var out = '';
    var seenDot = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch >= '0' && ch <= '9') out += ch;
      else if (ch === '.' && !seenDot) { out += '.'; seenDot = true; }
    }
    return out;
  }

  function normalizeSetDraftInput(cargaRaw, repsRaw, rirRaw, unit) {
    var carga = normalizeDecimal(cargaRaw);
    var reps = String(repsRaw == null ? '' : repsRaw).replace(/[^\d]/g, '').slice(0, 3);
    var rirStr = rirRaw === 0 || rirRaw === '0' ? '0' : String(rirRaw == null ? '' : rirRaw).replace(/[^\d]/g, '').slice(0, 2);
    var u = String(unit || 'KG').toUpperCase() === 'LB' ? 'LB' : 'KG';
    return {
      carga: carga,
      reps: reps,
      rir: rirStr,
      unit: u,
      hasRirZero: rirStr === '0',
      valid: Boolean(reps && rirStr !== '' && (carga !== '' || u === 'KG')),
      isDraft: true,
    };
  }

  function getSessionContinuityKey(uid) {
    return uid ? (SESSION_CTX_PREFIX + String(uid)) : null;
  }

  function buildSessionContinuityRecord(ctx, activeTab, lastConfirmedKey, pendingDraftKeys, nowMs) {
    if (!ctx || !ctx.USER_UID || !ctx.ACTIVE_PLAN_ID) return null;
    var di = Number.isFinite(Number(ctx.DIA_ACTIVO)) ? Number(ctx.DIA_ACTIVO) : 0;
    var ei = Number.isFinite(Number(ctx.EJ_ACTIVO)) ? Number(ctx.EJ_ACTIVO) : 0;
    var ej = (ctx.EJERCICIOS_DIA || [])[ei] || null;
    return {
      version: 3,
      uid: String(ctx.USER_UID),
      planId: String(ctx.ACTIVE_PLAN_ID),
      planRevision: String(ctx.PLAN_REVISION || ''),
      week: Number(ctx.CURRENT_WEEK) || 1,
      dayIndex: di,
      exerciseIndex: ei,
      exerciseName: ej ? String(ej.nombre || ej.exerciseName || '') : '',
      lastConfirmedSetKey: lastConfirmedKey || null,
      pendingDraftKeys: Array.isArray(pendingDraftKeys) ? pendingDraftKeys.slice(0, 20) : [],
      activeTab: Number.isFinite(Number(activeTab)) ? Number(activeTab) : 0,
      updatedAt: typeof nowMs === 'number' ? nowMs : Date.now(),
    };
  }

  function validateSessionContinuityRecord(record, ctx, nowMs) {
    if (!record || typeof record !== 'object' || !ctx || !ctx.USER_UID || !ctx.ACTIVE_PLAN_ID) return false;
    if (String(record.uid || '') !== String(ctx.USER_UID)) return false;
    if (String(record.planId || '') !== String(ctx.ACTIVE_PLAN_ID)) return false;
    if (record.planRevision && ctx.PLAN_REVISION && String(record.planRevision) !== String(ctx.PLAN_REVISION)) return false;
    if (Number(record.week) !== (Number(ctx.CURRENT_WEEK) || 1)) return false;
    if (ctx.LOGS && ctx.LOGS['done_' + record.week + '_' + record.dayIndex]) return false;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!Number.isFinite(Number(record.updatedAt)) || (now - Number(record.updatedAt)) > SESSION_MAX_AGE_MS) return false;
    return true;
  }

  function findReusablePreviousSet(ctx, di, ei, si) {
    var c = ctx || {};
    var logs = c.LOGS || {};
    var week = Number(c.CURRENT_WEEK) || 1;
    var unit = String(c.unit || 'KG').toUpperCase() === 'LB' ? 'LB' : 'KG';
    var siNum = Number(si) || 0;
    for (var s = siNum - 1; s >= 0; s--) {
      var prev = logs['log_' + week + '_' + di + '_' + ei + '_s' + s];
      if (prev && prev.done && prev.reps) {
        var prevUnit = String(prev.unit || unit).toUpperCase() === 'LB' ? 'LB' : 'KG';
        if (prevUnit !== unit) continue;
        return {
          source: 'today_set',
          isDraft: true,
          requiresRirConfirm: true,
          carga: prev.carga != null ? String(prev.carga) : '',
          reps: String(prev.reps),
          unit: unit,
          label: 'Borrador desde serie ' + (s + 1) + ' (' + (prev.carga || '0') + ' ' + unit + ' × ' + prev.reps + ' — confirma RIR y Guardar)',
        };
      }
    }
    return null;
  }

  function buildPrescribedVsExecuted(ex, logEntry, unit) {
    var e = ex || {};
    var u = String(e.loadUnit || unit || 'KG').toUpperCase() === 'LB' ? 'LB' : 'KG';
    var rx = (e.series || '—') + '×' + (e.reps || '—') + ' · RIR ' + (e.rir !== undefined && e.rir !== '' ? e.rir : '—');
    var exec = logEntry && logEntry.done
      ? ((logEntry.carga != null ? logEntry.carga : '0') + ' ' + (logEntry.unit || u) + ' × ' + (logEntry.reps || '—') + ' · RIR ' + (logEntry.rir !== undefined && logEntry.rir !== '' ? logEntry.rir : '—'))
      : 'Pendiente de confirmar';
    return {
      prescribed: rx,
      executed: exec,
      confirmed: Boolean(logEntry && logEntry.done),
      technique: String(e.technique || 'Estándar'),
      restSec: Number(e.descansoSeg || e.restSec || 0),
      unit: u,
    };
  }

  function findComparableExposure(currentEx, historyList) {
    var cur = currentEx || {};
    var list = Array.isArray(historyList) ? historyList : [];
    var curUnit = String(cur.loadUnit || cur.unit || 'KG').toUpperCase() === 'LB' ? 'LB' : 'KG';
    var curEq = String(cur.equipmentType || '').toLowerCase();
    var curUni = Boolean(cur.unilateral);
    var curBw = String(cur.equipmentType || '').toLowerCase() === 'bodyweight' && !cur.weightedBodyweight;
    var curKey = String(cur.canonicalId || cur.exerciseId || cur.nombre || '').toLowerCase().trim();

    for (var i = 0; i < list.length; i++) {
      var h = list[i] || {};
      var hUnit = String(h.unit || h.loadUnit || 'KG').toUpperCase() === 'LB' ? 'LB' : 'KG';
      var hEq = String(h.equipmentType || '').toLowerCase();
      var hUni = Boolean(h.unilateral);
      var hBw = String(h.equipmentType || '').toLowerCase() === 'bodyweight' && !h.weightedBodyweight;
      var hKey = String(h.canonicalId || h.exerciseId || h.nombre || '').toLowerCase().trim();
      if (curKey && hKey && curKey !== hKey) continue;
      if (hUnit !== curUnit) continue;
      if (hUni !== curUni) continue;
      if (hBw !== curBw) continue;
      if (curEq && hEq && curEq !== hEq) continue;
      return {
        comparable: true,
        carga: h.carga != null ? String(h.carga) : '0',
        reps: String(h.reps || '—'),
        rir: h.rir !== undefined && h.rir !== '' ? String(h.rir) : '—',
        unit: hUnit,
        dateLabel: String(h.dateLabel || h.fecha || 'Sesión previa'),
        variantLabel: String(h.variantLabel || cur.nombre || 'Mismo patrón'),
      };
    }
    return {
      comparable: false,
      reason: 'Sin historial comparable (mismo equipo, unidad ' + curUnit + ' y lateralidad).',
    };
  }

  function describeSubstitutionState(prescribedEx, subData, alternativesCount) {
    var rxName = String((prescribedEx && (prescribedEx.nombre || prescribedEx.exerciseName)) || 'Ejercicio prescrito');
    var hasSub = Boolean(subData && (subData.altNombre || subData.nombre));
    var altName = hasSub ? String(subData.altNombre || subData.nombre) : '';
    return {
      prescribedName: rxName,
      availableAlternativesCount: Number(alternativesCount) || 0,
      isSubstituted: hasSub,
      selectedAlternativeName: altName,
      executedName: hasSub ? altName : rxName,
      policyNote: hasSub
        ? 'Alternativa autorizada: registra tu ejecución con su propio historial sin activar progresión automática sobre el ejercicio prescrito.'
        : 'Ejercicio prescrito activo.',
    };
  }

  function buildSessionCloseSummary(input) {
    var s = input || {};
    var loggedSets = Number(s.loggedSets || 0);
    var totalSets = Number(s.totalSets || 0);
    var completedExercises = Number(s.completedExercises || 0);
    var totalExercises = Number(s.totalExercises || 0);
    var skippedExercises = Number(s.skippedExercises || 0);
    var substitutions = Number(s.substitutions || 0);
    var pendingSets = Math.max(0, totalSets - loggedSets);
    return {
      loggedSets: loggedSets,
      totalSets: totalSets,
      pendingSets: pendingSets,
      completedExercises: completedExercises,
      totalExercises: totalExercises,
      skippedExercises: skippedExercises,
      substitutions: substitutions,
      syncStateLabel: String(s.syncStateLabel || 'Guardado confirmado'),
      questionnaireCompleted: s.questionnaireCompleted === true,
      allowsPartialClose: true,
    };
  }

  function buildHomeNextAction(ctx) {
    var c = ctx || {};
    if (!c.hasPlan) {
      return { state: 'NO_PLAN', title: 'Sin plan activo asignado', cta: 'Consultar perfil', detail: 'Tu coach aún no activa tu siguiente bloque.' };
    }
    if (c.isRestDay) {
      return { state: 'REST_DAY', title: 'Día de descanso programado', cta: 'Revisar nutrición', detail: 'Microciclo en recuperación; no requiere registro de entrenamiento.' };
    }
    var week = Number(c.week) || 1;
    var day = Number(c.day) || 1;
    if (c.sessionCompleted) {
      return { state: 'COMPLETED', title: 'Sesión completada · Semana ' + week + ' Día ' + day, cta: c.checkinPending ? 'Completar check-in' : 'Ver resumen', detail: c.syncStateLabel || 'Guardado confirmado' };
    }
    if (Number(c.loggedSets || 0) > 0) {
      return { state: 'IN_PROGRESS', title: 'Continuar sesión · Semana ' + week + ' Día ' + day, cta: 'Continuar entrenamiento', detail: c.loggedSets + ' serie(s) confirmada(s)' };
    }
    return { state: 'PENDING', title: 'Entrenamiento pendiente · Semana ' + week + ' Día ' + day, cta: 'Iniciar entrenamiento', detail: c.checkinPending ? 'Check-in semanal pendiente' : 'Listo para registrar' };
  }

  return {
    escapeHtml: escapeHtml,
    normalizeDecimal: normalizeDecimal,
    normalizeSetDraftInput: normalizeSetDraftInput,
    getSessionContinuityKey: getSessionContinuityKey,
    buildSessionContinuityRecord: buildSessionContinuityRecord,
    validateSessionContinuityRecord: validateSessionContinuityRecord,
    findReusablePreviousSet: findReusablePreviousSet,
    buildPrescribedVsExecuted: buildPrescribedVsExecuted,
    findComparableExposure: findComparableExposure,
    describeSubstitutionState: describeSubstitutionState,
    buildSessionCloseSummary: buildSessionCloseSummary,
    buildHomeNextAction: buildHomeNextAction,
  };
});
