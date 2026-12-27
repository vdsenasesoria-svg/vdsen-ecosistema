/* VDSEN Coach Priorities Queue (T1186)
 * Decoupled, read-only view-model builder & renderer from existing client/renewal/sync state.
 * Never marks a client inactive automatically, never alters commercial status, never emits clinical alerts.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_COACH_PRIORITIES = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var SEVERITY_ORDER = { high: 0, medium: 1, info: 2 };
  var CATEGORY_META = {
    renovacion_vencida: { label: 'Renovación vencida', severity: 'high', action: 'Renovar' },
    sync_pendiente: { label: 'Sincronización pendiente', severity: 'high', action: 'Revisar sync' },
    revision_pendiente: { label: 'Revisión pendiente', severity: 'medium', action: 'Abrir ficha' },
    renovacion_proxima: { label: 'Renovación próxima', severity: 'medium', action: 'Preparar envío' },
    plan_pendiente: { label: 'Sin plan activo', severity: 'medium', action: 'Asignar plan' },
    sin_actividad_reciente: { label: 'Sin registro reciente', severity: 'info', action: 'Ver expediente' },
    estancado: { label: 'Estancado', severity: 'medium', action: 'Ver entrenamientos' },
    adherencia_baja: { label: 'Adherencia baja', severity: 'medium', action: 'Ver entrenamientos' },
  };

  // T1472 — training signals. Read-only over the plan and log already loaded by the Coach home: `t` = { plan, entries, currentWeek, mesoDone, isY3T }.
  var DAY_MS = 86400000;
  var ADHERENCE_WINDOW_DAYS = 14;
  var ADHERENCE_MIN_RATIO = 0.7;
  var STALL_MIN_WEEKS = 2;
  var SAME_LOAD_KG = 0.45; // absorbs lb<->kg rounding (220 lb = 99.79 kg) while a real 0.5 kg step still counts

  function toMs(v) {
    if (v && typeof v.toMillis === 'function') return v.toMillis();
    if (v && typeof v.seconds === 'number') return v.seconds * 1000;
    var t = typeof v === 'string' ? Date.parse(v) : Number(v);
    return isFinite(t) && t > 0 ? t : 0;
  }

  function sameName(a, b) {
    return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  }

  // Main exercise = the first STRENGTH exercise of each plan day (cardio, calisthenics, station and circuit entries carry no comparable load).
  // A Y3T main exercise is left out: its load and reps rotate by phase, so week against week says nothing.
  function mainExercises(plan, isY3T) {
    var out = [];
    ((plan && plan.days) || []).forEach(function (day, di) {
      var list = (day && day.exercises) || [];
      for (var ei = 0; ei < list.length; ei++) {
        var ex = list[ei];
        if (!ex) continue;
        var type = String(ex.exerciseType || ex.tipo || '').trim().toLowerCase();
        if (type ? /^(cardio|calistenia|estacion|circuito)$/.test(type) : sameName(ex.motorPattern, 'cardio')) continue;
        if (!(typeof isY3T === 'function' && isY3T(ex))) out.push({ di: di, ei: ei, ex: ex, name: ex.exerciseName || ex.nombre || ('Ejercicio ' + (ei + 1)) });
        break;
      }
    });
    return out;
  }

  // The plan's last week is its deload/closing week; a week after a reactive deload signal for that day is a deload too.
  function isDeloadWeek(plan, entries, week, di) {
    if (week >= (Number(plan.weeks) || 6)) return true;
    var prev = entries['progrec_' + (week - 1) + '_' + di];
    if (!prev) return false;
    return (prev.deloadTriggers || []).length >= 2 || (prev.recommendations || []).some(function (r) { return r && r.action === 'deload'; });
  }

  // week -> real working sets of one plan position, in kg. The week in progress only counts once that session is closed.
  function setsByWeek(entries, main, currentWeek) {
    var out = {};
    var pid = main.ex.prescriptionExerciseId;
    Object.keys(entries).forEach(function (k) {
      var m = /^log_(\d+)_(\d+)_(\d+)_s\d+$/.exec(k);
      if (!m || Number(m[2]) !== main.di || Number(m[3]) !== main.ei) return;
      var week = Number(m[1]);
      var e = entries[k];
      if (!e || !e.done || e.autoFilled || e.warmup === true || e.express === true || e.exType || e.substitutedFrom) return;
      if (entries['exsub_' + week + '_' + main.di + '_' + main.ei]) return;
      // The same position may have held another exercise before a plan edit: never compare the two.
      if (pid && e.prescriptionExerciseId) { if (e.prescriptionExerciseId !== pid) return; }
      else if (e.exerciseNameSnapshot && !sameName(e.exerciseNameSnapshot, main.name)) return;
      if (!(week < currentWeek || entries['done_' + week + '_' + main.di])) return;
      var reps = parseInt(e.reps, 10);
      if (!(reps > 0)) return;
      var kg = parseFloat(e.carga) || 0;
      if (String(e.unit || 'kg').toLowerCase() === 'lb') kg = kg / 2.2046;
      (out[week] = out[week] || []).push({ kg: kg, reps: reps });
    });
    return out;
  }

  function repsAtLoad(sets, kg) {
    return sets.reduce(function (max, s) { return s.kg >= kg - SAME_LOAD_KG && s.reps > max ? s.reps : max; }, 0);
  }

  // Trailing consecutive weeks in which no set beat the best mark so far (more load, or more reps at that load).
  function stalledWeeks(t, main) {
    var currentWeek = Number(t.currentWeek) || 1;
    var byWeek = setsByWeek(t.entries, main, currentWeek);
    var onlyDeloadBetween = function (a, b) {
      for (var w = a + 1; w < b; w++) if (!isDeloadWeek(t.plan, t.entries, w, main.di)) return false;
      return true;
    };
    var best = null, streak = 0, last = 0;
    Object.keys(byWeek).map(Number).sort(function (a, b) { return a - b; }).forEach(function (week) {
      if (isDeloadWeek(t.plan, t.entries, week, main.di)) return;
      var sets = byWeek[week];
      var top = sets.reduce(function (max, s) { return s.kg > max ? s.kg : max; }, 0);
      if (!best) best = { kg: top, reps: repsAtLoad(sets, top) };
      else {
        if (!onlyDeloadBetween(last, week)) streak = 0; // a week without data is not a week without progress
        if (top > best.kg + SAME_LOAD_KG) { best = { kg: top, reps: repsAtLoad(sets, top) }; streak = 0; }
        else if (repsAtLoad(sets, best.kg) > best.reps) { best = { kg: Math.max(best.kg, top), reps: repsAtLoad(sets, best.kg) }; streak = 0; }
        else streak++;
      }
      last = week;
    });
    return last && onlyDeloadBetween(last, currentWeek) ? streak : 0;
  }

  function stallDetail(t) {
    var found = [];
    mainExercises(t.plan, t.isY3T).forEach(function (main) {
      var weeks = stalledWeeks(t, main);
      if (weeks < STALL_MIN_WEEKS) return;
      var same = found.filter(function (f) { return sameName(f.name, main.name); })[0];
      if (same) same.weeks = Math.max(same.weeks, weeks);
      else found.push({ name: main.name, weeks: weeks });
    });
    if (!found.length) return null;
    found.sort(function (a, b) { return b.weeks - a.weeks; });
    return found.slice(0, 2).map(function (f) { return f.name + ' (' + f.weeks + ' sem)'; }).join(', ') +
      (found.length > 2 ? ' y ' + (found.length - 2) + ' más' : '') + ' sin subir carga ni reps';
  }

  // Sessions logged in the last 14 days against 2 weeks of the plan's days. Skipped / closed-without-data sessions never count.
  function adherenceDetail(t, now) {
    if (t.mesoDone) return null;
    var days = (t.plan.days || []).length;
    var declared = Number(t.plan.daysPerWeek) || 0;
    var perWeek = declared > 0 && days > 0 ? Math.min(declared, days) : (declared || days);
    if (!(perWeek > 0)) return null;
    var since = now - ADHERENCE_WINDOW_DAYS * DAY_MS;
    var first = Infinity, sessions = {};
    Object.keys(t.entries).forEach(function (k) {
      var log = /^log_(\d+_\d+)_\d+(?:_s\d+)?$/.exec(k);
      var done = /^done_(\d+_\d+)$/.exec(k);
      var e = t.entries[k];
      if (!(log || done) || !e) return;
      var ts = toMs(e.ts);
      if (ts && ts < first) first = ts;
      if (log && e.done && !e.autoFilled) sessions[log[1]] = Math.max(sessions[log[1]] || 0, ts);
      else if (done && !(done[1] in sessions)) sessions[done[1]] = 0;
    });
    var planStart = toMs(t.plan.activatedAt) || toMs(t.plan.createdAt);
    // Too new to judge (plan or first record younger than the window), or no way to know its age.
    if (planStart > since || (first !== Infinity && first > since) || (!planStart && first === Infinity)) return null;
    var count = Object.keys(sessions).filter(function (s) {
      var closed = t.entries['done_' + s];
      if (closed && closed.skipped) return false;
      return (sessions[s] || toMs(closed && closed.ts)) > since;
    }).length;
    var expected = perWeek * (ADHERENCE_WINDOW_DAYS / 7);
    if (count / expected >= ADHERENCE_MIN_RATIO) return null;
    return count + ' de ' + expected + ' sesiones registradas en los últimos ' + ADHERENCE_WINDOW_DAYS + ' días';
  }

  function trainingFlags(t, now) {
    var flags = [];
    if (!t || !t.plan || !t.entries || t.plan.status === 'draft') return flags;
    try {
      var stall = stallDetail(t);
      if (stall) flags.push({ kind: 'estancado', detail: stall });
      var low = adherenceDetail(t, now);
      if (low) flags.push({ kind: 'adherencia_baja', detail: low });
    } catch (e) { /* one odd record must not take the whole queue down */ }
    return flags;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function buildPriorityQueue(clients, nowMs) {
    var list = Array.isArray(clients) ? clients : [];
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i] || {};
      if (c.archived === true) continue;
      var cid = String(c.id || c.uid || ('c_' + i));
      var name = String(c.displayName || c.name || c.email || 'Cliente');
      var flags = [];

      if (c.renewalOverdue === true || c.validityCode === 'VENCIDA') {
        flags.push({ kind: 'renovacion_vencida', detail: c.validUntil ? ('Venció ' + c.validUntil) : 'Vigencia vencida' });
      } else if (c.renewalDueSoon === true || c.validityCode === 'PROXIMA') {
        flags.push({ kind: 'renovacion_proxima', detail: c.validUntil ? ('Vence ' + c.validUntil) : 'Próxima a vencer' });
      }
      if (c.hasSyncIssue === true || Number(c.pendingWrites || 0) > 0) {
        flags.push({ kind: 'sync_pendiente', detail: (Number(c.pendingWrites || 0) || 1) + ' cambio(s) sin confirmar' });
      }
      if (c.hasPendingReview === true || c.renewalResponseReceived === true) {
        flags.push({ kind: 'revision_pendiente', detail: 'Respuesta o seguimiento listo para revisar' });
      }
      if (c.hasPlan === false || (!c.activePlanId && c.planState === 'NO_PLAN')) {
        flags.push({ kind: 'plan_pendiente', detail: 'Expediente sin plan asignado' });
      }
      var lastMs = Number(c.lastLogAtMs || 0);
      if (lastMs > 0 && (now - lastMs) > 7 * 86400000 && c.hasPlan !== false) {
        var days = Math.floor((now - lastMs) / 86400000);
        flags.push({ kind: 'sin_actividad_reciente', detail: 'Último registro hace ' + days + ' días (solo informativo)' });
      }

      if (c.hasPlan !== false) flags.push.apply(flags, trainingFlags(c.training, now));

      for (var j = 0; j < flags.length; j++) {
        var meta = CATEGORY_META[flags[j].kind] || CATEGORY_META.sin_actividad_reciente;
        items.push({
          clientId: cid,
          clientName: name,
          kind: flags[j].kind,
          label: meta.label,
          severity: meta.severity,
          actionLabel: meta.action,
          detail: flags[j].detail,
        });
      }
    }

    items.sort(function (a, b) {
      var sa = SEVERITY_ORDER[a.severity] ?? 9;
      var sb = SEVERITY_ORDER[b.severity] ?? 9;
      if (sa !== sb) return sa - sb;
      return a.clientName.localeCompare(b.clientName);
    });
    return items;
  }

  function renderPriorityQueueHtml(items, filterKind) {
    var list = (Array.isArray(items) ? items : []).filter(function (it) {
      return !filterKind || filterKind === 'all' || it.kind === filterKind;
    });
    if (!list.length) {
      return '<div class="ux-prio-item" data-severity="info"><div><strong>Sin asuntos pendientes</strong><div class="ux-gym-dock-sub">Todos los expedientes visibles están al día.</div></div></div>';
    }
    return '<div class="ux-prio-list" role="region" aria-label="Prioridades accionables del Coach">' +
      list.map(function (it) {
        return '<div class="ux-prio-item" data-severity="' + escapeHtml(it.severity) + '" data-cid="' + escapeHtml(it.clientId) + '" data-kind="' + escapeHtml(it.kind) + '">' +
          '<div>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
              '<span class="ux-prio-tag">' + escapeHtml(it.label) + '</span>' +
              '<strong>' + escapeHtml(it.clientName) + '</strong>' +
            '</div>' +
            '<div class="ux-gym-dock-sub" style="margin-top:4px">' + escapeHtml(it.detail) + '</div>' +
          '</div>' +
          '<button type="button" class="ux-gym-btn vdsen-touch-44" data-prio-open="' + escapeHtml(it.clientId) + '" data-prio-kind="' + escapeHtml(it.kind) + '">' +
            escapeHtml(it.actionLabel) +
          '</button>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  return {
    CATEGORY_META: CATEGORY_META,
    buildPriorityQueue: buildPriorityQueue,
    renderPriorityQueueHtml: renderPriorityQueueHtml,
  };
});
