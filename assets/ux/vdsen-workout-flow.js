/* VDSEN Client Workout Flow, Keyboard Save Bar, Focus Mode, History Compare, Check-in Clarity, Onboarding & Nutrition Clarifier
 * Covers T1006, T1007, T1008, T1012, T1013, T1014, T1020, T1021 without altering scientific progression logic or T593F static .set-actions flow.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_WORKOUT_FLOW = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var ONB_PREFIX = 'vdsen_ux_onb_seen_v1_';
  var FOCUS_KEY = 'vdsen_ux_focus_mode_v1';
  var SESSION_CTX_PREFIX = 'vdsen_ux_session_ctx_v2_';
  var SESSION_MAX_AGE_MS = 72 * 3600 * 1000;

  function getSessionContinuityKey(uid) {
    return uid ? (SESSION_CTX_PREFIX + String(uid)) : null;
  }

  function buildSessionContinuityRecord(ctx, activeTab, lastConfirmedKey, pendingDraftKeys, nowMs) {
    if (!ctx || !ctx.USER_UID || !ctx.ACTIVE_PLAN_ID) return null;
    var di = Number.isFinite(Number(ctx.DIA_ACTIVO)) ? Number(ctx.DIA_ACTIVO) : 0;
    var ei = Number.isFinite(Number(ctx.EJ_ACTIVO)) ? Number(ctx.EJ_ACTIVO) : 0;
    var ej = (ctx.EJERCICIOS_DIA || [])[ei] || null;
    return {
      version: 2,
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
    if (
      record.planRevision && ctx.PLAN_REVISION &&
      String(record.planRevision) !== String(ctx.PLAN_REVISION)
    ) {
      return false;
    }
    var curWeek = Number(ctx.CURRENT_WEEK) || 1;
    if (Number(record.week) !== curWeek) return false;
    if (ctx.LOGS && ctx.LOGS['done_' + record.week + '_' + record.dayIndex]) return false;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!Number.isFinite(Number(record.updatedAt)) || (now - Number(record.updatedAt)) > SESSION_MAX_AGE_MS) {
      return false;
    }
    return true;
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function findReusablePreviousSet(ctx, di, ei, si) {
    var c = ctx || {};
    var logs = c.LOGS || {};
    var week = Number(c.CURRENT_WEEK) || 1;
    var unit = c.unit || 'KG';
    var siNum = Number(si) || 0;

    for (var s = siNum - 1; s >= 0; s--) {
      var prev = logs['log_' + week + '_' + di + '_' + ei + '_s' + s];
      if (prev && prev.done && prev.reps) {
        return {
          source: 'today_set',
          setIndex: s,
          carga: prev.carga != null && String(prev.carga) !== '' ? String(prev.carga) : '0',
          reps: String(prev.reps),
          unit: String(prev.unit || unit).toUpperCase(),
          label: 'Repetir S' + (s + 1),
        };
      }
    }

    if (typeof c.prevWeekReuseFn === 'function' && typeof c.exNoteCtxFn === 'function') {
      try {
        var r = c.prevWeekReuseFn(logs, c.exNoteCtxFn(di, ei), siNum);
        if (r && r.reps !== null && r.reps !== undefined) {
          var prevUnit = String(r.unit || unit).toUpperCase();
          if (prevUnit === String(unit).toUpperCase()) {
            return {
              source: 'prev_week',
              setIndex: siNum,
              carga: r.load !== null && r.load !== undefined ? String(r.load) : '0',
              reps: String(r.reps),
              unit: prevUnit,
              label: 'Usar sem. ant.',
            };
          }
        }
      } catch (_) {}
    }
    return null;
  }

  function buildComparableHistorySummary(ctx, di, ei) {
    var c = ctx || {};
    var ej = (c.EJERCICIOS_DIA || [])[ei] || null;
    if (!ej) return { compatible: false, reason: 'Ejercicio no disponible' };

    var logs = c.LOGS || {};
    var week = Number(c.CURRENT_WEEK) || 1;
    var subKey = 'exsub_' + week + '_' + di + '_' + ei;
    var sub = logs[subKey];
    var unit = String(c.unit || ej.loadUnit || 'KG').toUpperCase();

    if (sub && sub.nombre && (!sub.prescriptionExerciseId || sub.prescriptionExerciseId !== ej.prescriptionExerciseId)) {
      return {
        compatible: false,
        unit: unit,
        reason: 'Sin comparación directa automática: ejercicio sustituido respecto a la prescripción original.',
      };
    }

    if (typeof c.getExposuresFn !== 'function') {
      return { compatible: false, unit: unit, reason: 'Sin exposiciones comparables en este mesociclo.' };
    }

    var nombre = ej.nombre || ej.exerciseName || '';
    var exposures = [];
    try {
      exposures = c.getExposuresFn(ej.prescriptionExerciseId || null, di, ei, nombre, 5) || [];
    } catch (_) {
      exposures = [];
    }
    if (!exposures.length) {
      return { compatible: false, unit: unit, reason: 'Aún no hay una sesión previa comparable para este ejercicio.' };
    }

    var latest = exposures[0];
    if (latest.confidence && latest.confidence !== 'HIGH') {
      return {
        compatible: false,
        unit: unit,
        reason: 'Sin comparación directa: distinto patrón, equipo o posición respecto al historial.',
      };
    }

    var sets = Array.isArray(latest.sets) ? latest.sets : [];
    var unitMismatch = sets.some(function (s) {
      return s && s.unit && String(s.unit).toUpperCase() !== unit;
    });
    if (unitMismatch) {
      return {
        compatible: false,
        unit: unit,
        reason: 'Sin comparación automática: la unidad registrada anteriormente (' + unit + ') no coincide.',
      };
    }

    var topSet = sets[0] || null;
    for (var i = 1; i < sets.length; i++) {
      if ((Number(sets[i].carga) || 0) > (Number(topSet.carga) || 0)) topSet = sets[i];
    }
    return {
      compatible: !!topSet,
      week: latest.week,
      dateLabel: latest.ts ? new Date(latest.ts).toLocaleDateString('es-ES', { day: '2-digit', month: 'short' }) : ('Semana ' + latest.week),
      unit: unit,
      topLoad: topSet ? topSet.carga : null,
      topReps: topSet ? topSet.reps : null,
      topRir: topSet && topSet.rir_real !== undefined && topSet.rir_real !== null ? topSet.rir_real : null,
      sets: sets,
    };
  }

  function formatSubstitutionBanner(originalText, customObj, fallbackOptions) {
    if (!customObj || !originalText) return null;
    var rawOrig = typeof originalText === 'object' ? (originalText.nombre || originalText.label || '') : originalText;
    var origClean = String(rawOrig || '').replace(/\[SUST:[^\]]*\]/gi, '').trim();
    var chosenName = String(customObj.nombre || '').trim();
    if (!chosenName && Array.isArray(fallbackOptions) && customObj.gramos) {
      var gNeedle = String(customObj.gramos);
      for (var i = 0; i < fallbackOptions.length; i++) {
        if (String(fallbackOptions[i] || '').indexOf(gNeedle) !== -1) {
          chosenName = String(fallbackOptions[i]).trim();
          break;
        }
      }
    }
    if (!chosenName && customObj.gramos) {
      chosenName = customObj.gramos + (customObj.u || 'g');
    }
    if (!origClean || !chosenName) return null;
    var hasQtyInName = customObj.gramos && chosenName.indexOf(String(customObj.gramos)) !== -1;
    var chosen = (customObj.gramos && !hasQtyInName) ? (chosenName + ' (' + customObj.gramos + (customObj.u || 'g') + ')') : chosenName;
    if (origClean.toLowerCase() === chosenName.toLowerCase() && !customObj.gramos) return null;
    return {
      original: origClean,
      chosen: chosen,
      text: 'Reemplaza a: ' + origClean + ' -> Elegido: ' + chosen,
    };
  }

  function summarizeCheckinFieldState(val, savedSnapshotVal, online) {
    var hasVal = val !== undefined && val !== null && String(val).trim() !== '';
    if (!hasVal) return { code: 'omitted', label: 'Omitida (opcional)' };
    if (online === false) return { code: 'pending', label: 'Pendiente de sincronizar' };
    if (savedSnapshotVal !== undefined && String(savedSnapshotVal) === String(val)) {
      return { code: 'saved', label: 'Guardada' };
    }
    return { code: 'entered', label: 'Introducida' };
  }

  function installRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenWorkoutFlowInstalled) return;
    window.__vdsenWorkoutFlowInstalled = true;

    var _simKbHeight = null;
    var _kbFocusTimer = null;
    var _lastSavePressAt = 0;
    window._uxPerfMarks = window._uxPerfMarks || {};

    function getCtx() {
      var fn = typeof window._uxClientCtx === 'function' ? window._uxClientCtx : null;
      var base = fn ? fn() : {
        PLAN: typeof window.PLAN === 'object' ? window.PLAN : null,
        LOGS: typeof window.LOGS === 'object' ? window.LOGS : {},
        CURRENT_WEEK: typeof window.CURRENT_WEEK === 'number' ? window.CURRENT_WEEK : 1,
        DIA_ACTIVO: typeof window.DIA_ACTIVO === 'number' ? window.DIA_ACTIVO : 0,
        EJ_ACTIVO: typeof window.EJ_ACTIVO === 'number' ? window.EJ_ACTIVO : 0,
        EJERCICIOS_DIA: Array.isArray(window._EJERCICIOS_DIA) ? window._EJERCICIOS_DIA : [],
      };
      var di = Number(base.DIA_ACTIVO) || 0;
      var ei = Number(base.EJ_ACTIVO) || 0;
      if (typeof window.getExUnit === 'function') {
        try { base.unit = window.getExUnit(di, ei); } catch (_) {}
      }
      base.unit = base.unit || 'KG';
      base.getExposuresFn = base.getExposuresFn || (typeof window._getExposures === 'function' ? window._getExposures : null);
      base.prevWeekReuseFn = base.prevWeekReuseFn || (typeof window._prevWeekReuse === 'function' ? window._prevWeekReuse : null);
      base.exNoteCtxFn = base.exNoteCtxFn || (typeof window._exNoteCtx === 'function' ? window._exNoteCtx : null);
      return base;
    }

    // ── T1008 Focus Mode & Gym Strip ──
    function renderWorkoutFocusBar() {
      var tabEntr = document.getElementById('tabEntr');
      var exPanel = document.getElementById('exPanel');
      if (!tabEntr || !exPanel) return;
      var ctx = getCtx();
      if (!ctx.PLAN) return;

      var isFocus = false;
      try { isFocus = sessionStorage.getItem(FOCUS_KEY) === '1'; } catch (_) {}
      tabEntr.classList.toggle('ux-focus-mode', isFocus);

      var bar = document.getElementById('uxWorkoutFocusBar');
      if (!bar) {
        bar = document.createElement('section');
        bar.id = 'uxWorkoutFocusBar';
        bar.className = 'ux-focus-bar';
        bar.setAttribute('aria-label', 'Controles de modo entrenamiento');
        tabEntr.insertBefore(bar, exPanel);
      }

      var exercises = ctx.EJERCICIOS_DIA || [];
      var ei = Math.max(0, Math.min(exercises.length - 1, Number(ctx.EJ_ACTIVO) || 0));
      var di = Number(ctx.DIA_ACTIVO) || 0;
      var ej = exercises[ei] || null;
      var nextEj = exercises[ei + 1] || null;
      var numSets = ej ? (Number(ej.numSeries) || (Array.isArray(ej.sets) ? ej.sets.length : 3)) : 0;
      var doneSets = 0;
      for (var s = 0; s < numSets; s++) {
        var st = ctx.LOGS['log_' + ctx.CURRENT_WEEK + '_' + di + '_' + ei + '_s' + s];
        if (st && st.done) doneSets++;
      }
      var remSets = Math.max(0, numSets - doneSets);
      var nextName = nextEj ? (nextEj.nombre || nextEj.exerciseName || ('Ejercicio ' + (ei + 2))) : 'Último ejercicio del día';
      var jumpOptions = exercises.map(function (ex, idx) {
        var exName = ex.nombre || ex.exerciseName || ('Ejercicio ' + (idx + 1));
        return '<option value="' + idx + '"' + (idx === ei ? ' selected' : '') + '>' + (idx + 1) + '. ' + escapeHtml(exName) + '</option>';
      }).join('');

      bar.innerHTML =
        '<div class="ux-focus-row">' +
          '<button type="button" class="ux-focus-toggle" data-ux-focus-toggle aria-pressed="' + (isFocus ? 'true' : 'false') + '">' +
            (isFocus ? 'Modo enfoque activo' : 'Modo enfoque') +
          '</button>' +
          '<div class="ux-focus-stats">' +
            '<span><strong>' + doneSets + '/' + numSets + '</strong> hechas · <strong>' + remSets + '</strong> rest.</span>' +
            '<span class="ux-focus-next">Sig: ' + escapeHtml(nextName) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="ux-focus-actions">' +
          '<label class="ux-sr-label" for="uxQuickExJump">Cambiar ejercicio libremente</label>' +
          '<select id="uxQuickExJump" class="ux-focus-select" aria-label="Cambiar ejercicio libremente">' + jumpOptions + '</select>' +
          '<button type="button" class="ux-focus-link" data-ux-go-home>Salir</button>' +
          '<button type="button" class="ux-focus-link" data-ux-open-guide aria-label="Ayuda rápida de registro">?</button>' +
        '</div>';

      var togBtn = bar.querySelector('[data-ux-focus-toggle]');
      if (togBtn) {
        togBtn.onclick = function () {
          var next = !tabEntr.classList.contains('ux-focus-mode');
          tabEntr.classList.toggle('ux-focus-mode', next);
          try { sessionStorage.setItem(FOCUS_KEY, next ? '1' : '0'); } catch (_) {}
          togBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
          togBtn.textContent = next ? 'Modo enfoque activo' : 'Modo enfoque';
        };
      }
      var sel = bar.querySelector('#uxQuickExJump');
      if (sel) {
        sel.onchange = function () {
          var idx = parseInt(sel.value, 10);
          if (!isNaN(idx) && typeof window.setEjActivo === 'function') {
            var t0 = performance.now();
            window.setEjActivo(idx);
            window._uxPerfMarks.exerciseSwitchMs = Math.round(performance.now() - t0);
          }
        };
      }
      var homeBtn = bar.querySelector('[data-ux-go-home]');
      if (homeBtn) {
        homeBtn.onclick = function () {
          if (typeof window.goTab === 'function') window.goTab(0);
        };
      }
      var guideBtn = bar.querySelector('[data-ux-open-guide]');
      if (guideBtn) {
        guideBtn.onclick = function () { openFirstUseGuide(true); };
      }
    }

    // ── T1012 Compact ANTERIOR vs ACTUAL Card ──
    function renderCompactCompareCard() {
      var exPanel = document.getElementById('exPanel');
      if (!exPanel) return;
      var activeCard = exPanel.querySelector('.workout-set-current');
      if (!activeCard) return;

      var ctx = getCtx();
      var di = Number(ctx.DIA_ACTIVO) || 0;
      var ei = Number(ctx.EJ_ACTIVO) || 0;
      var comp = buildComparableHistorySummary(ctx, di, ei);
      var keyMatch = (activeCard.id || '').replace('setrow_', '');

      var cargaEl = keyMatch ? document.getElementById('carga_' + keyMatch) : null;
      var repsEl = keyMatch ? document.getElementById('reps_' + keyMatch) : null;
      var rirEl = keyMatch ? document.getElementById('rir_' + keyMatch) : null;

      var host = exPanel.querySelector('#uxPrevVsCurrCard');
      if (!host) {
        host = document.createElement('section');
        host.id = 'uxPrevVsCurrCard';
        host.className = 'ux-compare-card';
        host.setAttribute('aria-label', 'Comparativa Anterior contra Actual');
        activeCard.parentElement.insertBefore(host, activeCard);
      }

      var curCarga = cargaEl && cargaEl.value ? (cargaEl.value + ' ' + ctx.unit) : 'Sin carga';
      var curReps = repsEl && repsEl.value ? (repsEl.value + ' reps') : 'Sin reps';
      var curRir = rirEl && rirEl.value !== '' ? ('RIR ' + rirEl.value) : 'RIR pendiente';

      var antHtml = comp.compatible
        ? ('<div class="ux-cmp-val">' + escapeHtml(String(comp.topLoad)) + ' ' + escapeHtml(comp.unit) + ' × ' + escapeHtml(String(comp.topReps)) +
            (comp.topRir !== null ? (' · RIR ' + comp.topRir) : '') + '</div>' +
           '<div class="ux-cmp-sub">' + escapeHtml(comp.dateLabel) + ' · ' + (comp.sets ? comp.sets.length : 1) + ' serie(s)</div>')
        : ('<div class="ux-cmp-muted">' + escapeHtml(comp.reason) + '</div>');

      host.innerHTML =
        '<div class="ux-cmp-col">' +
          '<div class="ux-cmp-k">ANTERIOR</div>' +
          antHtml +
        '</div>' +
        '<div class="ux-cmp-col">' +
          '<div class="ux-cmp-k">ACTUAL (' + escapeHtml(ctx.unit) + ')</div>' +
          '<div class="ux-cmp-val" data-ux-cmp-actual>' + escapeHtml(curCarga + ' × ' + curReps + ' · ' + curRir) + '</div>' +
          '<div class="ux-cmp-sub" data-ux-cmp-status>Borrador hasta pulsar Guardar</div>' +
        '</div>';
    }

    // ── T1006 2-3 Tap Explicit Set Reuse & Role Distinction ──
    function enhanceActiveSetFlow() {
      var activeCard = document.querySelector('#exPanel .workout-set-current');
      if (!activeCard) return;
      var key = String(activeCard.id || '').replace(/^setrow_/, '');
      var km = /^log_(\d+)_(\d+)_(\d+)_s(\d+)$/.exec(key);
      if (!km) return;
      var week = parseInt(km[1], 10);
      var di = parseInt(km[2], 10);
      var ei = parseInt(km[3], 10);
      var si = parseInt(km[4], 10);

      var ctx = getCtx();
      ctx.CURRENT_WEEK = week;
      var ej = (ctx.EJERCICIOS_DIA || [])[ei] || {};
      var repsTarget = ej.repsTarget || ej.reps || '8';
      var baseRIR = ej.rir !== undefined ? ej.rir : 2;
      var reusable = findReusablePreviousSet(ctx, di, ei, si);

      var bar = activeCard.querySelector('.ux-set-flow-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'ux-set-flow-bar';
        bar.setAttribute('data-ux-set-flow', key);
        var fields = activeCard.querySelector('.sp-fields');
        if (fields && fields.parentElement) fields.parentElement.insertBefore(bar, fields);
        else activeCard.insertBefore(bar, activeCard.firstChild);
      }

      var cargaEl = document.getElementById('carga_' + key);
      var repsEl = document.getElementById('reps_' + key);
      var rirEl = document.getElementById('rir_' + key);
      var hasInput = !!((cargaEl && cargaEl.value) || (repsEl && repsEl.value));
      var roleLabel = hasInput
        ? (cargaEl && cargaEl.dataset.uxDraft === 'reused' ? 'Borrador (anterior · sin confirmar)' : 'Valor introducido (sin guardar)')
        : 'Sin ingresar';

      var reuseBtnHtml = reusable
        ? ('<button type="button" class="ux-reuse-btn" data-ux-reuse="' + escapeHtml(key) + '">' +
            escapeHtml(reusable.label) + ': <strong>' + escapeHtml(reusable.carga + ' ' + reusable.unit + ' × ' + reusable.reps) + '</strong>' +
            '<span class="ux-reuse-hint">Borrador · requiere RIR + Guardar</span>' +
          '</button>')
        : '';

      bar.innerHTML =
        '<div class="ux-role-pills">' +
          '<span class="ux-role-pill ux-role-presc">Prescripción: ' + escapeHtml(String(repsTarget)) + ' × RIR ' + escapeHtml(String(baseRIR)) + '</span>' +
          (reusable ? ('<span class="ux-role-pill ux-role-prev">Anterior: ' + escapeHtml(reusable.carga + ' ' + reusable.unit + ' × ' + reusable.reps) + '</span>') : '') +
          '<span class="ux-role-pill ux-role-draft" data-ux-role-state>' + escapeHtml(roleLabel) + '</span>' +
        '</div>' +
        reuseBtnHtml;

      var reuseBtn = bar.querySelector('[data-ux-reuse]');
      if (reuseBtn && reusable) {
        reuseBtn.onclick = function () {
          var cIn = document.getElementById('carga_' + key);
          var rIn = document.getElementById('reps_' + key);
          if (cIn) {
            cIn.value = reusable.carga;
            cIn.dataset.uxDraft = 'reused';
            cIn.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (rIn) {
            rIn.value = reusable.reps;
            rIn.dataset.uxDraft = 'reused';
            rIn.dispatchEvent(new Event('input', { bubbles: true }));
          }
          var stEl = bar.querySelector('[data-ux-role-state]');
          if (stEl) stEl.textContent = 'Borrador cargado · elige RIR y guarda';
          var rirBtns = activeCard.querySelectorAll('.rirb');
          var rirWrap = activeCard.querySelector('.rir-row');
          if (rirWrap) rirWrap.setAttribute('data-ux-highlight', '1');
          if (rirBtns && rirBtns.length) {
            try { rirBtns[0].focus(); } catch (_) {}
          }
          updateKeyboardBar();
          renderCompactCompareCard();
        };
      }

      if (!activeCard.dataset.uxFlowWired) {
        activeCard.dataset.uxFlowWired = '1';
        activeCard.addEventListener('input', function () {
          var stEl = bar.querySelector('[data-ux-role-state]');
          if (stEl) stEl.textContent = 'Introducido (sin guardar)';
          updateKeyboardBar();
          var cmpEl = document.querySelector('[data-ux-cmp-actual]');
          if (cmpEl) {
            var cV = cargaEl ? (cargaEl.value || '0') : '0';
            var rV = repsEl ? (repsEl.value || '—') : '—';
            var riV = rirEl && rirEl.value !== '' ? ('RIR ' + rirEl.value) : 'RIR pendiente';
            cmpEl.textContent = cV + ' ' + ctx.unit + ' × ' + rV + ' reps · ' + riV;
          }
        });
        activeCard.addEventListener('click', function (ev) {
          if (ev.target && ev.target.closest('.rirb')) {
            var rirWrap = activeCard.querySelector('.rir-row');
            if (rirWrap) rirWrap.removeAttribute('data-ux-highlight');
            setTimeout(updateKeyboardBar, 10);
          }
        });
      }
    }

    // ── T1007 Keyboard-Open Action Bar (strictly outside .set-actions) ──
    function ensureKeyboardActionBar() {
      var bar = document.getElementById('uxKbActionBar');
      if (!bar) {
        bar = document.createElement('aside');
        bar.id = 'uxKbActionBar';
        bar.className = 'ux-kb-bar';
        bar.hidden = true;
        bar.setAttribute('role', 'region');
        bar.setAttribute('aria-label', 'Confirmar serie con teclado abierto');
        bar.innerHTML =
          '<div class="ux-kb-summary" data-ux-kb-summary>Listo para confirmar</div>' +
          '<div class="ux-kb-btns">' +
            '<button type="button" class="ux-kb-next" data-ux-kb-next>Siguiente</button>' +
            '<button type="button" class="ux-kb-save" data-ux-kb-save>Confirmar serie</button>' +
          '</div>';
        document.body.appendChild(bar);

        bar.querySelector('[data-ux-kb-next]').onclick = function () {
          var active = document.activeElement;
          var card = active && active.closest ? active.closest('.workout-set-current, section.pf[data-extype="cardio"], #cardioPanel') : document.querySelector('#exPanel .workout-set-current, #exPanel section.pf');
          if (!card) return;
          var focusables = Array.from(card.querySelectorAll('input:not([type="hidden"]), button.rirb, button.set-save-primary, button[onclick*="completeCardio"]'));
          var idx = focusables.indexOf(active);
          if (idx >= 0 && idx < focusables.length - 1) focusables[idx + 1].focus();
          else if (focusables.length) focusables[0].focus();
        };

        bar.querySelector('[data-ux-kb-save]').onclick = function () {
          var primary = getActiveSaveButton();
          if (primary) {
            _lastSavePressAt = performance.now();
            bar.setAttribute('data-ux-sending', '1');
            primary.click();
            setTimeout(function () { bar.removeAttribute('data-ux-sending'); }, 450);
          }
        };
      }
      return bar;
    }

    function getActiveSaveButton() {
      return document.querySelector('#exPanel .workout-set-current .set-save-primary') ||
        document.querySelector('#exPanel .workout-set-current button[onclick*="completeSet"]') ||
        document.querySelector('#exPanel button[onclick*="completeCardio"]') ||
        document.querySelector('#cardioPanel button[onclick*="completeCardio"]') ||
        document.querySelector('#exPanel button[onclick*="saveEditSet"]');
    }

    function updateKeyboardBar() {
      var tabEntr = document.getElementById('tabEntr');
      if (!tabEntr || getComputedStyle(tabEntr).display === 'none') {
        document.body.classList.remove('ux-kb-open');
        var existing = document.getElementById('uxKbActionBar');
        if (existing) existing.hidden = true;
        return;
      }

      var vv = window.visualViewport;
      var effectiveVh = _simKbHeight !== null
        ? _simKbHeight
        : (vv ? Math.round(vv.height) : window.innerHeight);
      var focused = document.activeElement;
      var isFieldFocused = !!(focused && focused.closest && focused.closest('#exPanel, #cardioPanel') && /^(INPUT|TEXTAREA|SELECT)$/i.test(focused.tagName));
      var vvCollapsed = (vv && vv.height < window.innerHeight * 0.85) || effectiveVh <= 540;
      var isKbOpen = isFieldFocused && (vvCollapsed || _simKbHeight !== null);

      document.body.classList.toggle('ux-kb-open', isKbOpen);
      var bar = ensureKeyboardActionBar();
      var saveBtn = getActiveSaveButton();

      if (!isKbOpen || !saveBtn) {
        bar.hidden = true;
        return;
      }

      var r = saveBtn.getBoundingClientRect();
      var needsDock = r.bottom > effectiveVh - 8 || r.top > effectiveVh - 44;
      bar.hidden = !needsDock;

      if (needsDock) {
        var offsetTop = vv ? (vv.offsetTop || 0) : 0;
        var dockBottom = Math.max(0, window.innerHeight - (offsetTop + effectiveVh));
        bar.style.bottom = dockBottom + 'px';
        var isCardio = /completeCardio/i.test(saveBtn.getAttribute('onclick') || '');
        var sumEl = bar.querySelector('[data-ux-kb-summary]');
        if (isCardio) {
          var durEl = document.querySelector('#exPanel input[id^="card_dur_"]');
          var effEl = document.querySelector('#exPanel input[id^="card_eff_"]');
          var dV = durEl && durEl.value ? (durEl.value + ' min') : '';
          var eV = effEl && effEl.value ? ('Esf. ' + effEl.value) : '';
          if (sumEl) sumEl.textContent = (dV || eV) ? [dV, eV].filter(Boolean).join(' · ') : 'Cardio listo para confirmar';
        } else {
          var key = saveBtn.closest('.workout-set-current') ? saveBtn.closest('.workout-set-current').id.replace('setrow_', '') : '';
          var cVal = key && document.getElementById('carga_' + key) ? document.getElementById('carga_' + key).value : '';
          var rVal = key && document.getElementById('reps_' + key) ? document.getElementById('reps_' + key).value : '';
          var riVal = key && document.getElementById('rir_' + key) ? document.getElementById('rir_' + key).value : '';
          if (sumEl) {
            sumEl.textContent = (cVal || rVal)
              ? ((cVal || '0') + ' × ' + (rVal || '—') + (riVal !== '' ? (' · RIR ' + riVal) : ''))
              : 'Completa y confirma';
          }
        }
        var sb = bar.querySelector('[data-ux-kb-save]');
        if (sb) sb.textContent = /cardio/i.test(saveBtn.textContent || '') ? 'Confirmar cardio' : 'Confirmar serie';
        try {
          var barRect = bar.getBoundingClientRect();
          var fr = focused.getBoundingClientRect();
          var er = tabEntr.getBoundingClientRect();
          var ceiling = barRect.height ? barRect.top : (effectiveVh - 64);
          if (fr.bottom > ceiling - 8 || fr.top < er.top + 8) {
            tabEntr.scrollTop = Math.max(0, tabEntr.scrollTop + (fr.top - er.top - 16));
          }
        } catch (_) {}
      }
    }

    // ── T1013 Check-In & Post-Session Per-Field State Clarity ──
    function enhanceCheckinClarity() {
      var cont = document.getElementById('tabCheckin');
      if (!cont) return;
      var ctx = getCtx();
      if (!ctx.PLAN) return;
      var k = 'ci_sem_' + (ctx.CURRENT_WEEK || 1);
      var logSnap = ctx.LOGS[k] || {};

      var strip = document.getElementById('uxCheckinStateStrip');
      if (!strip) {
        strip = document.createElement('div');
        strip.id = 'uxCheckinStateStrip';
        strip.className = 'ux-checkin-strip';
        strip.setAttribute('role', 'status');
        cont.insertBefore(strip, cont.firstChild);
      }

      var online = typeof navigator === 'undefined' || navigator.onLine !== false;
      var inputs = cont.querySelectorAll('input:not([type="hidden"]), textarea');
      var filled = 0;
      for (var i = 0; i < inputs.length; i++) {
        var inp = inputs[i];
        var fieldKey = String(inp.id || '').replace(/^(ci_|seg_)/, '');
        var st = summarizeCheckinFieldState(inp.value, logSnap[fieldKey], online);
        if (st.code !== 'omitted') filled++;
        var badge = inp.parentElement && inp.parentElement.querySelector('[data-ux-ci-badge]');
        if (!badge && inp.parentElement) {
          badge = document.createElement('div');
          badge.className = 'ux-ci-badge';
          badge.setAttribute('data-ux-ci-badge', '1');
          inp.parentElement.appendChild(badge);
        }
        if (badge) {
          badge.setAttribute('data-ci-state', st.code);
          badge.textContent = st.label;
        }
      }
      strip.innerHTML = '<span>Estado del formulario: <strong>' + (online ? (filled ? 'Listo / con datos (' + filled + ')' : 'Opcional · sin cambios pendientes') : 'Sin conexión · guardado local') + '</strong></span>';
      if (!cont.dataset.uxCiWired) {
        cont.dataset.uxCiWired = '1';
        cont.addEventListener('input', function () {
          setTimeout(enhanceCheckinClarity, 20);
        });
      }
    }

    function enhancePostSessionModal() {
      var modal = document.getElementById('postSessionModal');
      if (!modal) return;
      var sub = modal.querySelector('.nu-sub');
      if (sub && /algoritmo de progresi/i.test(sub.textContent || '')) {
        sub.textContent = 'Tus respuestas quedan guardadas para el seguimiento con tu coach';
      }
    }

    // ── T1021 Nutrition Replacement Banner ──
    function enhanceNutritionSubstitutions() {
      var tabNutr = document.getElementById('tabNutr');
      if (!tabNutr) return;
      var ctx = getCtx();
      var sustData = window._sustData || {};
      var customMap = (ctx && ctx.MENU_CUSTOM) || window.MENU_CUSTOM || {};
      var subRows = tabNutr.querySelectorAll('.fr.sub[id^="alim_"]');
      for (var i = 0; i < subRows.length; i++) {
        var row = subRows[i];
        var key = row.id.replace('alim_', '');
        var info = sustData[key];
        var custom = customMap[key];
        if (!info || !custom) continue;
        var bannerData = formatSubstitutionBanner(info.base, custom, info.list);
        if (!bannerData) continue;

        var box = row.querySelector('.ux-nutr-replace');
        if (!box) {
          box = document.createElement('div');
          box.className = 'ux-nutr-replace';
          var body = row.querySelector('.fr-b') || row;
          var det = body.querySelector('details.nu-sust');
          if (det) body.insertBefore(box, det);
          else body.appendChild(box);
        }
        box.innerHTML =
          '<span><strong>Reemplaza a:</strong> ' + escapeHtml(bannerData.original) + ' → <strong>Elegido:</strong> ' + escapeHtml(bannerData.chosen) + '</span>' +
          '<button type="button" class="ux-nutr-restore" onclick="aplicarSustInlineIdx(\'' + escapeHtml(key) + '\',-1)">Restaurar</button>';
      }
    }

    // ── T1020 Optional First-Use Spanish Intro ──
    function openFirstUseGuide(forceShow) {
      var uid = (window.USER && window.USER.uid) || 'anon';
      var storeKey = ONB_PREFIX + uid;
      if (!forceShow) {
        try { if (localStorage.getItem(storeKey) === '1') return; } catch (_) {}
      }
      var existing = document.getElementById('uxFirstUseModal');
      if (existing) existing.remove();
      var prevFocus = document.activeElement;

      var dlg = document.createElement('div');
      dlg.id = 'uxFirstUseModal';
      dlg.className = 'ux-photo-lightbox';
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-labelledby', 'uxGuideTitle');
      dlg.innerHTML =
        '<div class="ux-guide-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">' +
            '<h2 id="uxGuideTitle" style="margin:0;font-family:var(--ux-font-display);font-size:22px;letter-spacing:0.05em">CÓMO USAR TU ENTRENAMIENTO</h2>' +
            '<button type="button" class="ux-focus-link" data-ux-guide-close aria-label="Cerrar guía">Cerrar</button>' +
          '</div>' +
          '<ol class="ux-guide-list">' +
            '<li><strong>Tu sesión del día:</strong> Desde Inicio toca <em>Empezar entrenamiento</em> o elige otro ejercicio si el equipo está ocupado.</li>' +
            '<li><strong>Peso, reps y RIR:</strong> Ingresa la carga (admite coma o punto), las repeticiones realizadas y cuántas te quedaban en recámara (<strong>RIR</strong>).</li>' +
            '<li><strong>Series repetidas:</strong> Usa <em>Repetir anterior</em> para precargar un borrador, elige tu RIR y confirma con <em>Guardar</em>.</li>' +
            '<li><strong>Descanso y cierre:</strong> El temporizador se puede pausar o cancelar sin perder la serie; al terminar completa tu cierre de sesión.</li>' +
          '</ol>' +
          '<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">' +
            '<button type="button" class="ux-reuse-btn" style="flex:0 0 auto;background:var(--ux-accent-fill);color:var(--ux-on-accent);border-color:transparent;font-weight:800" data-ux-guide-close>Entendido, entrenar</button>' +
          '</div>' +
        '</div>';

      function closeGuide() {
        try { localStorage.setItem(storeKey, '1'); } catch (_) {}
        document.removeEventListener('keydown', onKey);
        dlg.remove();
        try { if (prevFocus && prevFocus.focus && prevFocus.isConnected) prevFocus.focus(); } catch (_) {}
      }
      function onKey(ev) {
        if (ev.key === 'Escape') { ev.preventDefault(); closeGuide(); }
      }
      dlg.querySelectorAll('[data-ux-guide-close]').forEach(function (b) { b.addEventListener('click', closeGuide); });
      dlg.addEventListener('click', function (ev) { if (ev.target === dlg) closeGuide(); });
      document.addEventListener('keydown', onKey);
      document.body.appendChild(dlg);
      try { dlg.querySelector('[data-ux-guide-close]').focus(); } catch (_) {}
    }

    var _lastConfirmedKey = null;
    var _continuityAppliedForUidPlan = null;
    var _userActiveInWorkout = false;
    var _userInteractedInApp = false;
    var _planLoadSettled = false;

    function getActiveTabNum() {
      try {
        var v = parseInt(localStorage.getItem('vdsen_last_tab') || '0', 10);
        return Number.isFinite(v) ? v : 0;
      } catch (_) { return 0; }
    }

    function readSessionContinuity(ctx) {
      var c = ctx || getCtx();
      var k = getSessionContinuityKey(c.USER_UID);
      if (!k) return null;
      try {
        var raw = localStorage.getItem(k);
        if (!raw) return null;
        var parsed = JSON.parse(raw);
        if (!validateSessionContinuityRecord(parsed, c)) {
          if (_planLoadSettled || (parsed && c.USER_UID && String(parsed.uid) !== String(c.USER_UID))) {
            localStorage.removeItem(k);
          }
          return null;
        }
        return parsed;
      } catch (_) {
        return null;
      }
    }

    function clearSessionContinuity(uidOpt) {
      var c = getCtx();
      var k = getSessionContinuityKey(uidOpt || c.USER_UID);
      if (k) { try { localStorage.removeItem(k); } catch (_) {} }
      var banner = document.getElementById('uxSessionResumeBanner');
      if (banner) banner.remove();
    }

    function collectPendingDraftKeys() {
      var list = [];
      var cards = document.querySelectorAll('#exPanel .workout-set-current [data-ux-draft="reused"]');
      for (var i = 0; i < cards.length; i++) {
        var card = cards[i].closest ? cards[i].closest('.workout-set-current') : null;
        if (card && card.id) list.push(card.id.replace(/^setrow_/, ''));
      }
      return list;
    }

    function persistSessionContinuity() {
      if (!_userActiveInWorkout || !_userInteractedInApp) return;
      var ctx = getCtx();
      var k = getSessionContinuityKey(ctx.USER_UID);
      if (!k || !ctx.ACTIVE_PLAN_ID || !ctx.PLAN) return;
      var curWeek = Number(ctx.CURRENT_WEEK) || 1;
      var di = Number(ctx.DIA_ACTIVO) || 0;
      if (ctx.LOGS && ctx.LOGS['done_' + curWeek + '_' + di]) {
        clearSessionContinuity(ctx.USER_UID);
        return;
      }
      var rec = buildSessionContinuityRecord(ctx, getActiveTabNum(), _lastConfirmedKey, collectPendingDraftKeys());
      if (!rec) return;
      try { localStorage.setItem(k, JSON.stringify(rec)); } catch (_) {}
    }

    function renderSessionResumeBanner() {
      var existing = document.getElementById('uxSessionResumeBanner');
      var ctx = getCtx();
      if (!ctx.PLAN || !ctx.USER_UID) {
        if (existing) existing.remove();
        return;
      }
      var rec = readSessionContinuity(ctx);
      if (!rec) {
        if (existing) existing.remove();
        return;
      }
      var tabRes = document.getElementById('tabRes') || document.getElementById('tabResumen');
      if (!tabRes) return;
      if (!existing) {
        existing = document.createElement('section');
        existing.id = 'uxSessionResumeBanner';
        existing.className = 'ux-resume-banner';
        existing.setAttribute('aria-label', 'Continuidad de sesión local');
        var homeStrip = document.getElementById('uxHomeClarityStrip');
        if (homeStrip && homeStrip.parentElement === tabRes) {
          tabRes.insertBefore(existing, homeStrip.nextSibling);
        } else {
          tabRes.insertBefore(existing, tabRes.firstChild);
        }
      }
      var exLabel = rec.exerciseName ? (' · ' + rec.exerciseName) : '';
      var draftTxt = rec.pendingDraftKeys && rec.pendingDraftKeys.length
        ? ' · borrador sin guardar'
        : (rec.lastConfirmedSetKey ? ' · serie registrada' : '');
      existing.innerHTML =
        '<div class="ux-resume-copy">' +
          '<strong>Continúa tu sesión</strong>' +
          '<span>Día ' + (rec.dayIndex + 1) + escapeHtml(exLabel + draftTxt) + '</span>' +
        '</div>' +
        '<div class="ux-resume-btns">' +
          '<button type="button" class="ux-resume-go" data-ux-resume-go>Reanudar</button>' +
          '<button type="button" class="ux-resume-dismiss" data-ux-resume-dismiss aria-label="Descartar aviso de sesión">×</button>' +
        '</div>';
      existing.querySelector('[data-ux-resume-go]').onclick = function () {
        try { if (typeof window.goTab === 'function') window.goTab(1); } catch (_) {}
        try { if (typeof window.selDia === 'function') window.selDia(rec.dayIndex); } catch (_) {}
        try { if (typeof window.setEjActivo === 'function') window.setEjActivo(rec.exerciseIndex); } catch (_) {}
      };
      existing.querySelector('[data-ux-resume-dismiss]').onclick = function () {
        clearSessionContinuity(ctx.USER_UID);
      };
    }

    function applySessionContinuityOnBoot() {
      var ctx = getCtx();
      if (!ctx.USER_UID || !ctx.ACTIVE_PLAN_ID || !ctx.PLAN || !_planLoadSettled) return;
      var sig = ctx.USER_UID + ':' + ctx.ACTIVE_PLAN_ID + ':' + (ctx.PLAN_REVISION || '');
      if (_continuityAppliedForUidPlan === sig) return;
      _continuityAppliedForUidPlan = sig;
      var rec = readSessionContinuity(ctx);
      if (!rec) return;
      try {
        if (typeof window.selDia === 'function' && Number(ctx.DIA_ACTIVO) !== rec.dayIndex) {
          window.selDia(rec.dayIndex);
        }
        if (typeof window.setEjActivo === 'function' && Number(getCtx().EJ_ACTIVO) !== rec.exerciseIndex) {
          window.setEjActivo(rec.exerciseIndex);
        }
      } catch (_) {}
    }

    function wireVisualViewportAndHooks() {
      if (window.visualViewport && !window.visualViewport.__uxWired) {
        window.visualViewport.__uxWired = true;
        window.visualViewport.addEventListener('resize', updateKeyboardBar);
        window.visualViewport.addEventListener('scroll', updateKeyboardBar);
      }
      document.addEventListener('focusin', function () {
        clearTimeout(_kbFocusTimer);
        _kbFocusTimer = setTimeout(updateKeyboardBar, 40);
      });
      document.addEventListener('focusout', function () {
        clearTimeout(_kbFocusTimer);
        _kbFocusTimer = setTimeout(updateKeyboardBar, 120);
      });

      // Wrap relevant render hooks safely without interfering with science or storage contracts
      var wrap = function (name, afterFn) {
        if (typeof window[name] === 'function' && !window[name].__uxWfWrapped) {
          var orig = window[name];
          window[name] = function () {
            var t0 = performance.now();
            var res = orig.apply(this, arguments);
            afterFn(res, t0);
            return res;
          };
          window[name].__uxWfWrapped = true;
        }
      };

      if (!window.__vdsenAppInteractWired) {
        window.__vdsenAppInteractWired = true;
        var markUserInApp = function (ev) {
          var t = ev && ev.target;
          if (t && t.closest && t.closest('#scrApp')) _userInteractedInApp = true;
        };
        document.addEventListener('pointerdown', markUserInApp, true);
        document.addEventListener('keydown', markUserInApp, true);
      }

      wrap('renderEntrenamiento', function () {
        renderWorkoutFocusBar();
        enhanceActiveSetFlow();
        renderCompactCompareCard();
        updateKeyboardBar();
      });
      wrap('selDia', function () {
        var te = document.getElementById('tabEntr');
        if (te && getComputedStyle(te).display !== 'none' && _userInteractedInApp) _userActiveInWorkout = true;
        persistSessionContinuity();
        renderSessionResumeBanner();
      });
      wrap('setEjActivo', function () {
        var te = document.getElementById('tabEntr');
        if (te && getComputedStyle(te).display !== 'none' && _userInteractedInApp) _userActiveInWorkout = true;
        renderWorkoutFocusBar();
        enhanceActiveSetFlow();
        renderCompactCompareCard();
        updateKeyboardBar();
        persistSessionContinuity();
        renderSessionResumeBanner();
      });
      wrap('_refreshExPanelOnly', function () {
        renderWorkoutFocusBar();
        enhanceActiveSetFlow();
        renderCompactCompareCard();
        updateKeyboardBar();
      });
      wrap('renderNutricion', function () {
        enhanceNutritionSubstitutions();
      });
      wrap('renderCheckin', function () {
        enhanceCheckinClarity();
      });
      wrap('renderAll', function () {
        _planLoadSettled = true;
        applySessionContinuityOnBoot();
        renderWorkoutFocusBar();
        enhanceActiveSetFlow();
        renderCompactCompareCard();
        enhanceNutritionSubstitutions();
        enhanceCheckinClarity();
        renderSessionResumeBanner();
      });
      wrap('renderResumen', function () {
        renderSessionResumeBanner();
      });
      wrap('showExHistory', function (_, t0) {
        window._uxPerfMarks.historyOpenMs = Math.round(performance.now() - t0);
      });
      wrap('startRestTimer', function (_, t0) {
        window._uxPerfMarks.timerOpenMs = Math.round(performance.now() - t0);
      });
      wrap('goTab', function (_, t0) {
        window._uxPerfMarks.tabSwitchMs = Math.round(performance.now() - t0);
        if (_userInteractedInApp && getActiveTabNum() === 1) _userActiveInWorkout = true;
        persistSessionContinuity();
        setTimeout(function () {
          enhanceCheckinClarity();
          enhanceNutritionSubstitutions();
          updateKeyboardBar();
          renderSessionResumeBanner();
        }, 16);
      });
      wrap('submitPostSession', function () {
        var c = getCtx();
        clearSessionContinuity(c.USER_UID);
      });
      wrap('completeCardio', function () {
        _userInteractedInApp = true;
        _userActiveInWorkout = true;
        persistSessionContinuity();
        renderSessionResumeBanner();
      });

      if (typeof window.doLogout === 'function' && !window.doLogout.__uxContinuityWrapped) {
        var origDoLogout = window.doLogout;
        window.doLogout = function () {
          var c = getCtx();
          clearSessionContinuity(c.USER_UID);
          _continuityAppliedForUidPlan = null;
          _lastConfirmedKey = null;
          _userActiveInWorkout = false;
          _userInteractedInApp = false;
          _planLoadSettled = false;
          try { localStorage.removeItem('vdsen_last_tab'); } catch (_) {}
          return origDoLogout.apply(this, arguments);
        };
        window.doLogout.__uxContinuityWrapped = true;
      }

      if (typeof window.completeSet === 'function' && !window.completeSet.__uxPerfWrapped) {
        var origComplete = window.completeSet;
        window.completeSet = function (setKey) {
          var start = performance.now();
          _userInteractedInApp = true;
          _userActiveInWorkout = true;
          if (setKey) _lastConfirmedKey = setKey;
          if (_lastSavePressAt) {
            window._uxPerfMarks.setSaveFeedbackMs = Math.max(1, Math.round(performance.now() - _lastSavePressAt));
            _lastSavePressAt = 0;
          } else {
            window._uxPerfMarks.setSaveFeedbackMs = 1;
          }
          var p = origComplete.apply(this, arguments);
          Promise.resolve(p).finally(function () {
            window._uxPerfMarks.setSaveRoundtripMs = Math.round(performance.now() - start);
            persistSessionContinuity();
            renderSessionResumeBanner();
          });
          return p;
        };
        window.completeSet.__uxPerfWrapped = true;
      }

      if (!window.__vdsenContinuityStorageWired) {
        window.__vdsenContinuityStorageWired = true;
        window.addEventListener('storage', function (ev) {
          if (ev && ev.key && ev.key.indexOf(SESSION_CTX_PREFIX) === 0) {
            renderSessionResumeBanner();
          }
        });
      }

      enhancePostSessionModal();
    }

    function boot() {
      wireVisualViewportAndHooks();
      var ctx0 = getCtx();
      var te0 = document.getElementById('tabEntr');
      if (!_planLoadSettled && ctx0.PLAN && ctx0.ACTIVE_PLAN_ID && te0 && te0.children.length > 0) {
        _planLoadSettled = true;
      }
      applySessionContinuityOnBoot();
      renderWorkoutFocusBar();
      enhanceActiveSetFlow();
      renderCompactCompareCard();
      enhanceNutritionSubstitutions();
      enhanceCheckinClarity();
      enhancePostSessionModal();
      renderSessionResumeBanner();
    }

    window.addEventListener('fbReady', function () { setTimeout(boot, 160); });
    if (document.readyState !== 'loading') setTimeout(boot, 160);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 160); });

    window.VDSEN_WORKOUT_FLOW_RUNTIME = {
      refresh: boot,
      openGuide: openFirstUseGuide,
      persistSessionContinuity: persistSessionContinuity,
      clearSessionContinuity: clearSessionContinuity,
      setSimulatedKeyboardHeight: function (px) {
        _simKbHeight = (px === null || px === undefined) ? null : Number(px);
        updateKeyboardBar();
      },
      updateKeyboardBar: updateKeyboardBar,
    };
  }

  installRuntime();

  return {
    SESSION_CTX_PREFIX: SESSION_CTX_PREFIX,
    SESSION_MAX_AGE_MS: SESSION_MAX_AGE_MS,
    getSessionContinuityKey: getSessionContinuityKey,
    buildSessionContinuityRecord: buildSessionContinuityRecord,
    validateSessionContinuityRecord: validateSessionContinuityRecord,
    findReusablePreviousSet: findReusablePreviousSet,
    buildComparableHistorySummary: buildComparableHistorySummary,
    formatSubstitutionBanner: formatSubstitutionBanner,
    summarizeCheckinFieldState: summarizeCheckinFieldState,
  };
});
