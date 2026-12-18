/* VDSEN Client Training Ergonomics, Progressive Disclosure, Home Clarity, History Guard & Unified Sync State
 * Covers T971, T973, T974, T975, T981 without modifying scientific logic, persistence contracts, or sw.js.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_UX_ERGONOMICS = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function normalizeDecimalInput(raw) {
    var s = String(raw == null ? '' : raw).trim().replace(/,/g, '.');
    var out = '';
    var seenDot = false;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch >= '0' && ch <= '9') {
        out += ch;
      } else if (ch === '.' && !seenDot) {
        out += '.';
        seenDot = true;
      }
    }
    return out;
  }

  function classifyExerciseBadges(ex) {
    if (!ex || typeof ex !== 'object') return [];
    var badges = [];
    if (ex.exerciseType === 'cardio') badges.push({ label: 'Cardio', kind: 'tech' });
    if (ex.unilateral) badges.push({ label: 'Unilateral', kind: 'tech' });
    if (ex.weightedBodyweight) badges.push({ label: 'Con lastre', kind: 'tech' });

    var eq = String(ex.equipmentType || '').toLowerCase();
    if (eq === 'machine' || eq === 'maquina') badges.push({ label: 'Máquina', kind: 'meta' });
    else if (eq === 'bodyweight') badges.push({ label: 'Peso corporal', kind: 'meta' });
    else if (eq === 'cable') badges.push({ label: 'Polea', kind: 'meta' });
    else if (eq === 'barbell') badges.push({ label: 'Barra', kind: 'meta' });
    else if (eq === 'dumbbell') badges.push({ label: 'Mancuernas', kind: 'meta' });

    var tech = String(ex.technique || '').toLowerCase();
    if (tech === 'biserie') badges.push({ label: 'Biserie', kind: 'tech' });
    else if (tech === 'superset') badges.push({ label: 'Superserie', kind: 'tech' });
    else if (tech === 'dropset') badges.push({ label: 'Dropset', kind: 'tech' });
    else if (tech === 'rest-pause' || tech === 'rest_pause') badges.push({ label: 'Rest-Pause', kind: 'tech' });

    if (ex.loadUnit) badges.push({ label: String(ex.loadUnit).toUpperCase(), kind: 'meta' });
    return badges;
  }

  var SYNC_LABELS = {
    confirmed: 'Guardado confirmado',
    pending: 'Guardado pendiente',
    local: 'Datos locales',
    offline: 'Sin conexión',
    syncing: 'Sincronizando',
    retryable: 'Error recuperable',
    intervention: 'Requiere intervención',
  };

  function classifySyncState(input) {
    var st = input || {};
    var code = 'confirmed';
    if (st.requiresIntervention) code = 'intervention';
    else if (st.online === false) code = 'offline';
    else if (st.lastSaveError) code = 'retryable';
    else if ((Number(st.inFlight) || 0) > 0) code = 'syncing';
    else if (st.hasPendingWrites || (Number(st.syncPending) || 0) > 0) code = 'pending';
    else if (st.hasLocalDrafts || st.fromCache) code = 'local';
    return { code: code, label: SYNC_LABELS[code] };
  }

  function formatNetworkBannerState(isOnline, wasOffline) {
    if (isOnline === false) {
      return { visible: true, state: 'offline', text: 'Sin conexión · modo solo lectura local' };
    }
    if (wasOffline) {
      return { visible: true, state: 'online', text: 'Conexión restablecida' };
    }
    return { visible: false, state: 'online', text: '' };
  }

  function installRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenUxErgonomicsInstalled) return;
    window.__vdsenUxErgonomicsInstalled = true;

    var _saveLocks = Object.create(null);
    var _lastSaveErr = false;
    var _lastRequiresIntervention = false;

    // ── T971 Standard Set Input Ergonomics ──
    function enhanceSetInputs(rootEl) {
      var scope = rootEl || document.getElementById('exPanel');
      if (!scope) return;

      var cargas = scope.querySelectorAll('input[id^="carga_log_"]');
      for (var i = 0; i < cargas.length; i++) {
        var cEl = cargas[i];
        // Allow decimal comma ',' directly on mobile keyboards (native number inputs discard ',' before JS fires).
        if (cEl.type === 'number') {
          cEl.setAttribute('data-orig-type', 'number');
          cEl.type = 'text';
        }
        cEl.setAttribute('inputmode', 'decimal');
        cEl.setAttribute('enterkeyhint', 'next');
        if (!cEl.dataset.uxWired) {
          cEl.dataset.uxWired = '1';
          cEl.addEventListener('input', function (ev) {
            var el = ev.target;
            if (el.value.indexOf(',') >= 0) {
              var norm = normalizeDecimalInput(el.value);
              if (norm !== el.value) el.value = norm;
            }
            el.classList.remove('ux-field-invalid');
          });
          cEl.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              var key = ev.target.id.slice('carga_'.length);
              var repsEl = document.getElementById('reps_' + key);
              if (repsEl) {
                repsEl.focus();
                try { repsEl.select(); } catch (_) {}
              }
            }
          });
        }
      }

      var repsList = scope.querySelectorAll('input[id^="reps_log_"]');
      for (var j = 0; j < repsList.length; j++) {
        var rEl = repsList[j];
        rEl.setAttribute('inputmode', 'numeric');
        rEl.setAttribute('enterkeyhint', 'done');
        if (!rEl.dataset.uxWired) {
          rEl.dataset.uxWired = '1';
          rEl.addEventListener('input', function (ev) {
            ev.target.classList.remove('ux-field-invalid');
          });
          rEl.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              var key = ev.target.id.slice('reps_'.length);
              var card = document.getElementById('setrow_' + key) || ev.target.closest('.workout-set-current');
              var targetRir = card && card.querySelector('.rirb:not([aria-pressed="true"])');
              var targetSave = (card && card.querySelector('.set-save-primary')) || document.querySelector('.set-save-primary');
              if (targetRir) targetRir.focus();
              else if (targetSave) targetSave.focus();
            }
          });
        }
      }

      // Keyboard-open viewport visibility safeguard (T970 / T971 / T986)
      if (!scope.dataset.uxFocusScroll) {
        scope.dataset.uxFocusScroll = '1';
        var FOCUS_SEL = 'input[id^="carga_log_"], input[id^="reps_log_"], input[id^="ics_log_"], input[id^="card_"], input.num-in';
        scope.addEventListener('focusin', function (ev) {
          var target = ev.target;
          if (!target || !target.matches || !target.matches(FOCUS_SEL)) return;
          if (document.body) document.body.classList.add('ux-kb-focus');
          var reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          try {
            target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
          } catch (_) {}
          ensureSaveVisibleUnderKeyboard(target);
        });
        scope.addEventListener('focusout', function () {
          setTimeout(function () {
            var active = document.activeElement;
            if (!active || !active.matches || !active.matches(FOCUS_SEL)) {
              if (document.body) document.body.classList.remove('ux-kb-focus');
            }
          }, 80);
        });
      }
    }

    function ensureSaveVisibleUnderKeyboard(inputEl) {
      var card = inputEl.closest('.workout-set-current') || inputEl.closest('[id^="setrow_"]');
      var saveBtn = (card && card.querySelector('.set-save-primary')) || document.querySelector('.set-save-primary');
      if (!saveBtn) return;
      var vvH = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
      if (vvH < 560) {
        document.documentElement.classList.add('ux-kb-short');
        try {
          inputEl.scrollIntoView({ block: 'start', behavior: 'instant' });
          window.scrollBy(0, -64);
        } catch (_) {}
        var ir = inputEl.getBoundingClientRect();
        var sr = saveBtn.getBoundingClientRect();
        if (sr.bottom > vvH - 6 && sr.bottom - ir.top < vvH - 58) {
          window.scrollBy(0, sr.bottom - vvH + 10);
        }
      }
    }

    if (window.visualViewport && !window.__vdsenVvListener) {
      window.__vdsenVvListener = true;
      window.visualViewport.addEventListener('resize', function () {
        var ae = document.activeElement;
        if (ae && ae.matches && ae.matches('#exPanel input.num-in')) {
          ensureSaveVisibleUnderKeyboard(ae);
        }
      });
    }

    // Wrap completeSet for comma normalization, field error recovery, and double-tap protection
    function wrapCompleteSet() {
      if (typeof window.completeSet !== 'function' || window.completeSet.__uxWrapped) return;
      var orig = window.completeSet;
      window.completeSet = function (key, di, ei, si, unit) {
        var now = Date.now();
        if (_saveLocks[key] && now - _saveLocks[key] < 500) return;
        _saveLocks[key] = now;

        var cEl = document.getElementById('carga_' + key);
        var rEl = document.getElementById('reps_' + key);
        if (cEl && cEl.value) cEl.value = normalizeDecimalInput(cEl.value);
        if (rEl && rEl.value) rEl.value = String(rEl.value).replace(/[^\d]/g, '');

        var missing = (!cEl || !String(cEl.value || '').trim()) ? cEl : ((!rEl || !String(rEl.value || '').trim()) ? rEl : null);
        if (missing) {
          missing.classList.add('ux-field-invalid');
          var card = missing.closest('.workout-set-current') || missing.parentElement;
          if (card && !card.querySelector('.ux-inline-err')) {
            var errBox = document.createElement('div');
            errBox.className = 'ux-inline-err';
            errBox.setAttribute('role', 'alert');
            errBox.textContent = missing.id.indexOf('carga_') === 0
              ? 'Ingresa el peso trabajado antes de confirmar la serie.'
              : 'Ingresa las repeticiones completadas antes de confirmar la serie.';
            card.appendChild(errBox);
          }
          try {
            missing.focus();
            missing.scrollIntoView({ block: 'center', behavior: 'smooth' });
          } catch (_) {}
          _saveLocks[key] = 0;
          return;
        }

        return orig.apply(this, arguments);
      };
      window.completeSet.__uxWrapped = true;
    }

    // ── T973 Progressive Disclosure & Fact-Based Technique Badges ──
    function enhanceExerciseCard() {
      var scope = document.getElementById('exPanel');
      if (!scope) return;

      var cCtx = typeof window._uxClientCtx === 'function' ? window._uxClientCtx() : null;
      var activePlan = (cCtx && cCtx.PLAN) || (typeof window.PLAN === 'object' ? window.PLAN : null);
      var dayIdx = cCtx && typeof cCtx.DIA_ACTIVO === 'number' ? cCtx.DIA_ACTIVO : 0;
      var exIdx = cCtx && typeof cCtx.EJ_ACTIVO === 'number' ? cCtx.EJ_ACTIVO : 0;
      var rawPlanDays = activePlan && (Array.isArray(activePlan.days) ? activePlan.days : (Array.isArray(activePlan.sesiones) ? activePlan.sesiones : null));
      var rawPlanEx = rawPlanDays && rawPlanDays[dayIdx] && rawPlanDays[dayIdx].exercises && rawPlanDays[dayIdx].exercises[exIdx];
      var normEx = cCtx && Array.isArray(cCtx.EJERCICIOS_DIA) && cCtx.EJERCICIOS_DIA[exIdx];
      var mergedEx = (rawPlanEx || normEx) ? Object.assign({}, rawPlanEx || {}, normEx || {}) : null;
      if (mergedEx && !mergedEx.loadUnit) {
        mergedEx.loadUnit = typeof window.getExUnit === 'function' ? window.getExUnit(dayIdx, exIdx) : (activePlan && activePlan.unidad) || 'KG';
      }

      // Collapse verbose inline instructions (>110 chars) while keeping preview + full details
      var noteEls = scope.querySelectorAll('.ex-note, .xh-note, .xh-subnote, [data-ex-note]');
      for (var i = 0; i < noteEls.length; i++) {
        var nEl = noteEls[i];
        if (nEl.dataset.uxDisclosed) continue;
        var text = (nEl.textContent || '').trim();
        if (text.length > 110 && !nEl.closest('details')) {
          nEl.dataset.uxDisclosed = '1';
          var d = document.createElement('details');
          d.className = 'ux-disclosure';
          var preview = text.slice(0, 72).trim() + '…';
          d.innerHTML = '<summary>Nota técnica: ' + escapeHtml(preview) + '</summary><div class="ux-disclosure-body">' + escapeHtml(text) + '</div>';
          nEl.replaceWith(d);
        }
      }
      if (!scope.querySelector('details.ux-disclosure') && mergedEx) {
        var fullNote = String(mergedEx.coachNote || mergedEx.techniqueNote || mergedEx.nota || '').trim();
        if (fullNote.length > 110) {
          var dNote = document.createElement('details');
          dNote.className = 'ux-disclosure';
          dNote.innerHTML = '<summary>Indicaciones técnicas: ' + escapeHtml(fullNote.slice(0, 68).trim() + '…') + '</summary><div class="ux-disclosure-body">' + escapeHtml(fullNote) + '</div>';
          var targetAnchor = scope.querySelector('.active-set-context, .xh, .xh-h');
          if (targetAnchor && targetAnchor.parentElement) targetAnchor.parentElement.insertBefore(dNote, targetAnchor.nextSibling);
          else scope.insertBefore(dNote, scope.firstChild);
        }
      }

      // Inject factual technique/equipment badges strictly from real exercise metadata
      if (!scope.querySelector('[data-ux-badges]') && mergedEx) {
        var badges = classifyExerciseBadges(mergedEx);
        var hdr = scope.querySelector('.active-set-context, .xh, .ex-hdr') || scope;
        if (badges.length && hdr) {
          var row = document.createElement('div');
          row.className = 'ux-badge-row';
          row.setAttribute('data-ux-badges', '1');
          row.innerHTML = badges.map(function (b) {
            return '<span class="ux-badge ux-badge-' + b.kind + '">' + escapeHtml(b.label) + '</span>';
          }).join('');
          if (hdr === scope) scope.insertBefore(row, scope.firstChild);
          else hdr.appendChild(row);
        }
      }

      // Clarify suggested values never self-confirm
      var reuse = scope.querySelector('[onclick*="_prevWeekUse"]');
      if (reuse && !reuse.querySelector('.ux-suggest-note')) {
        var note = document.createElement('div');
        note.className = 'ux-suggest-note';
        note.textContent = 'Referencia previa · requiere tu confirmación manual';
        reuse.appendChild(note);
      }
    }

    // ── T974 Home 7-Question Clarity Strip & Observation Notice ──
    function enhanceHomeSummary() {
      var tabRes = document.getElementById('tabResumen') || document.getElementById('tabRes');
      var cCtx = typeof window._uxClientCtx === 'function' ? window._uxClientCtx() : null;
      var activePlan = (cCtx && cCtx.PLAN) || (typeof window.PLAN === 'object' ? window.PLAN : null);
      if (!tabRes || !activePlan) return;
      var strip = document.getElementById('uxHomeClarityStrip');
      if (!strip) {
        strip = document.createElement('section');
        strip.id = 'uxHomeClarityStrip';
        strip.className = 'ux-home-strip';
        strip.setAttribute('aria-label', 'Resumen diario del entrenamiento');
        tabRes.insertBefore(strip, tabRes.firstChild);
      }

      var week = cCtx && typeof cCtx.CURRENT_WEEK === 'number' ? cCtx.CURRENT_WEEK : (typeof window.CURRENT_WEEK === 'number' ? window.CURRENT_WEEK : 1);
      var totalWeeks = Number(activePlan.totalWeeks || activePlan.weeks || activePlan.semanas) || 4;
      var days = (typeof window.getSesiones === 'function' ? window.getSesiones() : (activePlan.days || activePlan.sesiones)) || [];
      var logs = (cCtx && cCtx.LOGS) || (typeof window.LOGS === 'object' && window.LOGS) || {};
      var nextDay = null;
      var doneCount = 0;
      for (var d = 0; d < days.length; d++) {
        if (logs['done_' + week + '_' + d]) doneCount++;
        else if (!nextDay) nextDay = days[d];
      }
      var estadoHoy = !days.length
        ? 'Sin sesiones cargadas'
        : !nextDay
          ? 'Semana ' + week + ' completada (' + doneCount + '/' + days.length + ')'
          : 'Pendiente · ' + (nextDay.label || nextDay.nombre || 'Día ' + (d + 1));

      var life = (cCtx && cCtx.LIFECYCLE_STATE) || (typeof window.LIFECYCLE_STATE === 'object' ? window.LIFECYCLE_STATE : null);
      var pendingOverlays = (life && life.overlays) ? Object.keys(life.overlays).length : 0;
      var nuObj = activePlan.nutricion || null;
      var nuText = (document.getElementById('tabNutr') && document.getElementById('tabNutr').innerText.match(/(\d+\s*kcal)/i)) || null;
      var nuTxt = nuText
        ? (nuText[1] + ' objetivo')
        : (nuObj && nuObj.calorias ? (nuObj.calorias + ' kcal' + (nuObj.proteina ? (' · ' + nuObj.proteina + 'g P') : '')) : 'Ver pauta en Nutrición');
      var syncInfo = computeCurrentSyncState();

      strip.innerHTML =
        '<div class="ux-home-strip-head">' +
          '<span class="ux-home-kicker">Resumen operativo · Semana ' + week + ' de ' + totalWeeks + '</span>' +
          '<span class="ux-sync-pill" data-sync-state="' + syncInfo.code + '"><span class="ux-sync-dot" aria-hidden="true"></span>' + escapeHtml(syncInfo.label) + '</span>' +
        '</div>' +
        '<div class="ux-home-grid">' +
          '<div class="ux-home-kv"><div class="ux-home-k">Qué toca hoy</div><div class="ux-home-v">' + escapeHtml(estadoHoy) + '</div></div>' +
          '<div class="ux-home-kv"><div class="ux-home-k">Nutrición diaria</div><div class="ux-home-v">' + escapeHtml(nuTxt) + '</div></div>' +
          '<div class="ux-home-kv"><div class="ux-home-k">Motor científico</div><div class="ux-home-v">' + (pendingOverlays > 0 ? 'En observación · ' + pendingOverlays + ' por revisar' : 'Solo observación (Apply OFF)') + '</div></div>' +
        '</div>' +
        '<div class="ux-truth-banner">Los ajustes automáticos permanecen desactivados (solo observación); tus marcas confirmadas conservan exactamente el objetivo vigente hasta revisión del coach.</div>';
    }

    // ── T975 History Compatibility Scope Tag ──
    function enhanceHistoryGuard() {
      var histModal = document.getElementById('exHistModal');
      if (!histModal || histModal.querySelector('[data-ux-history-scope]')) return;
      var body = histModal.querySelector('.modal-body, #exHistBody') || histModal;
      var div = document.createElement('div');
      div.className = 'ux-history-scope';
      div.setAttribute('data-ux-history-scope', '1');
      div.textContent = 'Comparativa aislada por ID de prescripción, unidad (KG/LB) y mesociclo actual; nunca mezcla ejercicios o planes incompatibles.';
      body.insertBefore(div, body.firstChild);
    }

    // ── T981 Unified 7-State Sync Badge ──
    function computeCurrentSyncState() {
      var inFlight = typeof window._logsWriteInFlight === 'number' ? window._logsWriteInFlight : 0;
      var pending = typeof window._syncPending === 'number' ? window._syncPending : 0;
      var hasDrafts = typeof window._SET_DRAFTS === 'object' && window._SET_DRAFTS && Object.keys(window._SET_DRAFTS).length > 0;
      return classifySyncState({
        online: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
        inFlight: inFlight,
        syncPending: pending,
        hasLocalDrafts: hasDrafts,
        lastSaveError: _lastSaveErr,
        requiresIntervention: _lastRequiresIntervention,
      });
    }

    function updateSyncPill() {
      var info = computeCurrentSyncState();
      var hdrRight = document.querySelector('.hdr-user, .hdr > div:last-child');
      var pill = document.getElementById('uxHeaderSyncPill');
      if (!pill && hdrRight) {
        pill = document.createElement('div');
        pill.id = 'uxHeaderSyncPill';
        pill.className = 'ux-sync-pill';
        pill.setAttribute('role', 'status');
        pill.setAttribute('aria-live', 'polite');
        pill.innerHTML = '<span class="ux-sync-dot" aria-hidden="true"></span><span data-ux-sync-text></span>';
        hdrRight.appendChild(pill);
      }
      if (pill) {
        pill.setAttribute('data-sync-state', info.code);
        var txt = pill.querySelector('[data-ux-sync-text]');
        if (txt) txt.textContent = info.label;
      }
    }

    function wrapSyncHooks() {
      if (typeof window._renderSyncBadge === 'function' && !window._renderSyncBadge.__uxWrapped) {
        var origSync = window._renderSyncBadge;
        window._renderSyncBadge = function () {
          var r = origSync.apply(this, arguments);
          updateSyncPill();
          return r;
        };
        window._renderSyncBadge.__uxWrapped = true;
      }
      if (typeof window._deferredWriteFailed === 'function' && !window._deferredWriteFailed.__uxWrapped) {
        var origFail = window._deferredWriteFailed;
        window._deferredWriteFailed = function () {
          _lastSaveErr = true;
          updateSyncPill();
          return origFail.apply(this, arguments);
        };
        window._deferredWriteFailed.__uxWrapped = true;
      }
      if (typeof window.renderResumen === 'function' && !window.renderResumen.__uxWrapped) {
        var origRes = window.renderResumen;
        window.renderResumen = function () {
          var r = origRes.apply(this, arguments);
          enhanceHomeSummary();
          return r;
        };
        window.renderResumen.__uxWrapped = true;
      }
      if (typeof window.renderEntrenamiento === 'function' && !window.renderEntrenamiento.__uxWrapped) {
        var origEnt = window.renderEntrenamiento;
        window.renderEntrenamiento = function () {
          var r = origEnt.apply(this, arguments);
          enhanceSetInputs();
          enhanceExerciseCard();
          return r;
        };
        window.renderEntrenamiento.__uxWrapped = true;
      }
      if (typeof window.goTab === 'function' && !window.goTab.__uxWrapped) {
        var origTab = window.goTab;
        window.goTab = function (i) {
          var r = origTab.apply(this, arguments);
          if (i === 0) enhanceHomeSummary();
          else if (i === 1) { enhanceSetInputs(); enhanceExerciseCard(); }
          return r;
        };
        window.goTab.__uxWrapped = true;
      }
      if (typeof window.setEjActivo === 'function' && !window.setEjActivo.__uxWrapped) {
        var origEx = window.setEjActivo;
        window.setEjActivo = function () {
          var r = origEx.apply(this, arguments);
          enhanceSetInputs();
          enhanceExerciseCard();
          return r;
        };
        window.setEjActivo.__uxWrapped = true;
      }
      if (typeof window._refreshExPanelOnly === 'function' && !window._refreshExPanelOnly.__uxWrapped) {
        var origRefEx = window._refreshExPanelOnly;
        window._refreshExPanelOnly = function () {
          var r = origRefEx.apply(this, arguments);
          enhanceSetInputs();
          enhanceExerciseCard();
          return r;
        };
        window._refreshExPanelOnly.__uxWrapped = true;
      }
    }

    function escapeHtml(str) {
      return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function ensureIconAriaLabels() {
      var btns = document.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.getAttribute('aria-label')) continue;
        var txt = (b.textContent || '').trim();
        if (txt === '✕' || txt === '×') b.setAttribute('aria-label', 'Cerrar');
        else if (txt === '−' || txt === '-') b.setAttribute('aria-label', 'Disminuir');
        else if (txt === '+') b.setAttribute('aria-label', 'Aumentar');
      }
    }

    var _modalTriggerMap = new WeakMap();
    var _lastFocusedTrigger = null;

    function isReallyVisible(el) {
      if (!el || el.hidden) return false;
      var cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function getVisibleActiveModal() {
      var ids = ['faqModal', 'exHistModal', 'intakeModal', 'segModal', 'wnModal', 'biModal', 'restTimerOverlay'];
      for (var i = ids.length - 1; i >= 0; i--) {
        var el = document.getElementById(ids[i]);
        if (isReallyVisible(el)) return el;
      }
      var dialogs = document.querySelectorAll('[role="dialog"]');
      for (var j = dialogs.length - 1; j >= 0; j--) {
        var d = dialogs[j];
        if (isReallyVisible(d)) return d;
      }
      return null;
    }

    function getModalFocusables(modal) {
      var list = modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (el.offsetParent !== null || getComputedStyle(el).position === 'fixed') out.push(el);
      }
      return out;
    }

    function closeActiveModal(modal) {
      if (!modal) return;
      var trig = _modalTriggerMap.get(modal) || _lastFocusedTrigger;
      if (modal.id === 'restTimerOverlay' && typeof window.stopRestTimer === 'function') {
        window.stopRestTimer();
      } else {
        var closeBtn = modal.querySelector('[data-ux-close], button[aria-label*="Cerrar" i], button[onclick*="close" i], button[onclick*="Close" i], .modal-close');
        if (closeBtn) closeBtn.click();
        else modal.style.display = 'none';
      }
      if (trig && typeof trig.focus === 'function' && document.contains(trig)) {
        try { trig.focus(); } catch (_) {}
        setTimeout(function () {
          if (document.activeElement === document.body && document.contains(trig)) {
            try { trig.focus(); } catch (_) {}
          }
        }, 0);
      }
    }

    function enhanceAccessibleModals() {
      if (window.__vdsenModalA11yInstalled) return;
      window.__vdsenModalA11yInstalled = true;
      document.addEventListener('focusin', function (ev) {
        var active = getVisibleActiveModal();
        if (!active && ev.target && ev.target !== document.body && ev.target !== document.documentElement) {
          _lastFocusedTrigger = ev.target;
        }
      }, true);
      document.addEventListener('pointerdown', function (ev) {
        var active = getVisibleActiveModal();
        if (!active && ev.target && ev.target.closest) {
          var btn = ev.target.closest('button, a, [role="button"]');
          if (btn) _lastFocusedTrigger = btn;
        }
      }, true);
      document.addEventListener('keydown', function (ev) {
        var active = getVisibleActiveModal();
        if (!active && (ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.closest) {
          var kbtn = ev.target.closest('button, a, [role="button"]');
          if (kbtn) _lastFocusedTrigger = kbtn;
        }
        var modal = active;
        if (!modal) {
          if (ev.key === 'Enter' || ev.key === ' ') _lastFocusedTrigger = document.activeElement;
          return;
        }
        if (!_modalTriggerMap.has(modal) && _lastFocusedTrigger && !modal.contains(_lastFocusedTrigger)) {
          _modalTriggerMap.set(modal, _lastFocusedTrigger);
        }
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          closeActiveModal(modal);
          return;
        }
        if (ev.key === 'Tab') {
          var items = getModalFocusables(modal);
          if (!items.length) return;
          var first = items[0];
          var last = items[items.length - 1];
          if (ev.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
            ev.preventDefault();
            last.focus();
          } else if (!ev.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
            ev.preventDefault();
            first.focus();
          }
        }
      }, true);
    }

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
      });
    }

    function renderSessionProgressBar() {
      var tabEntr = document.getElementById('tabEntr');
      var exNav = document.getElementById('exNav');
      if (!tabEntr || !exNav) {
        var stale = document.getElementById('uxSessionProgressBar');
        if (stale && stale.parentElement) stale.parentElement.removeChild(stale);
        return;
      }
      var btns = exNav.querySelectorAll('button.xc');
      var items = [];
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        var ei = b.getAttribute('data-ei');
        var nameEl = b.querySelector('.xc-name');
        var name = (nameEl && nameEl.textContent ? nameEl.textContent : b.getAttribute('title') || ('Ej ' + (i + 1))).trim();
        var aria = b.getAttribute('aria-label') || '';
        var m = aria.match(/(\d+)\s+de\s+(\d+)\s+series/i);
        var doneSets = 0;
        var totalSets = 0;
        if (m) {
          doneSets = Number(m[1]) || 0;
          totalSets = Number(m[2]) || 0;
        } else {
          var dots = b.querySelectorAll('i');
          totalSets = dots.length;
          doneSets = b.querySelectorAll('i.on').length;
        }
        items.push({
          ei: ei == null ? String(i) : ei,
          name: name,
          doneSets: doneSets,
          totalSets: totalSets,
          allDone: b.classList.contains('done'),
          active: b.classList.contains('on') || b.getAttribute('aria-current') === 'true',
        });
      }
      var stats = computeSessionProgressFromItems(items);
      var sig = stats.completedExercises + '/' + stats.totalExercises + ':' + stats.completedSets + '/' + stats.totalSets + ':' + stats.activeIndex + ':' + items.map(function (x) { return x.ei + (x.active ? '*' : '') + (x.allDone ? '!' : ''); }).join(',');
      var _announcedCompleteSig = '';

      function ensureSessionCompleteLive() {
        var lr = document.getElementById('uxSessionCompleteLive');
        if (!lr && document.body) {
          lr = document.createElement('div');
          lr.id = 'uxSessionCompleteLive';
          lr.className = 'sr-only';
          lr.setAttribute('role', 'status');
          lr.setAttribute('aria-live', 'polite');
          document.body.appendChild(lr);
        }
        return lr;
      }

      var bar = document.getElementById('uxSessionProgressBar');
      if (bar && bar.dataset.uxSig === sig) return;
      if (!bar) {
        bar = document.createElement('section');
        bar.id = 'uxSessionProgressBar';
        bar.className = 'ux-session-bar';
        bar.setAttribute('role', 'region');
        bar.setAttribute('aria-label', 'Progreso de la sesión');
        exNav.parentElement.insertBefore(bar, exNav);
      }
      bar.dataset.uxSig = sig;
      var complete = isSessionComplete(stats);
      if (complete) bar.setAttribute('data-ux-complete', '1');
      else {
        bar.removeAttribute('data-ux-complete');
        _announcedCompleteSig = '';
      }
      var chipsHtml = items.map(function (it, idx) {
        var shortLabel = it.name.length > 22 ? (it.name.slice(0, 21) + '…') : it.name;
        var numTxt = it.allDone ? '✓' : String(idx + 1);
        return '<button type="button" class="ux-session-chip" data-ux-jump-ei="' + esc(it.ei) + '" aria-current="' + (it.active ? 'true' : 'false') + '" data-ux-done="' + (it.allDone ? '1' : '0') + '" title="' + esc(it.name) + '">' +
          '<span class="ux-chip-num">' + numTxt + '</span>' +
          '<span>' + esc(shortLabel) + '</span>' +
          '</button>';
      }).join('');
      bar.innerHTML =
        '<div class="ux-session-bar-head">' +
          '<span class="ux-session-bar-title">SESIÓN DE HOY</span>' +
          (complete ? '<span class="ux-session-complete-badge">SESIÓN COMPLETA · 100%</span>' : '') +
          '<span class="ux-session-bar-stats">' + stats.completedExercises + '/' + stats.totalExercises + ' ejercicios · ' + stats.completedSets + '/' + stats.totalSets + ' series (' + stats.percent + '%)</span>' +
        '</div>' +
        '<div class="ux-session-track" aria-hidden="true"><div class="ux-session-fill" style="width:' + stats.percent + '%"></div></div>' +
        '<div class="ux-session-chips" role="group" aria-label="Salto rápido de ejercicios">' + chipsHtml + '</div>';
      if (complete) {
        var cSig = stats.totalExercises + ':' + stats.totalSets;
        if (_announcedCompleteSig !== cSig) {
          _announcedCompleteSig = cSig;
          var lr = ensureSessionCompleteLive();
          if (lr) lr.textContent = 'Sesión del día completada al 100 por ciento';
        }
      }

      if (!bar.dataset.uxBound) {
        bar.dataset.uxBound = '1';
        bar.addEventListener('click', function (ev) {
          var btn = ev.target && ev.target.closest ? ev.target.closest('[data-ux-jump-ei]') : null;
          if (!btn) return;
          var targetEi = btn.getAttribute('data-ux-jump-ei');
          var navBtn = document.querySelector('#exNav button.xc[data-ei="' + targetEi + '"]');
          if (navBtn) navBtn.click();
          var panel = document.getElementById('exPanel');
          if (panel && typeof panel.scrollIntoView === 'function') {
            try { panel.scrollIntoView({ behavior: prefersReducedMotion(window) ? 'auto' : 'smooth', block: 'nearest' }); } catch (_) {}
          }
        });
      }
    }

    function enhanceNutritionAndMeasurements() {
      var tabNutr = document.getElementById('tabNutr');
      if (!tabNutr) return;
      var fb = document.getElementById('uxNutrSubFeedback');
      if (!fb) {
        fb = document.createElement('div');
        fb.id = 'uxNutrSubFeedback';
        fb.className = 'ux-nutr-feedback';
        fb.setAttribute('role', 'status');
        fb.setAttribute('aria-live', 'polite');
        fb.hidden = true;
        tabNutr.insertBefore(fb, tabNutr.firstChild);
      }
      if (!tabNutr.dataset.uxNutrBound) {
        tabNutr.dataset.uxNutrBound = '1';
        tabNutr.addEventListener('click', function (ev) {
          var opt = ev.target && ev.target.closest ? ev.target.closest('.nu-sust-opt') : null;
          if (!opt) return;
          var det = opt.closest('.nu-sust');
          var isReset = opt.classList.contains('nu-sust-opt-reset');
          if (det) {
            if (isReset) det.classList.remove('ux-sust-applied');
            else det.classList.add('ux-sust-applied');
          }
          var live = document.getElementById('uxNutrSubFeedback');
          if (!live) {
            live = document.createElement('div');
            live.id = 'uxNutrSubFeedback';
            live.className = 'ux-nutr-feedback';
            live.setAttribute('role', 'status');
            live.setAttribute('aria-live', 'polite');
            tabNutr.insertBefore(live, tabNutr.firstChild);
          }
          if (live) {
            var label = (opt.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60);
            live.textContent = isReset ? 'Alimento original restaurado' : ('Sustitución aplicada: ' + label);
            live.hidden = false;
          }
        });
      }
    }

    function enhanceCompactExerciseHistory(scope) {
      var host = scope || document.getElementById('exPanel');
      if (!host) return;
      var lists = host.querySelectorAll('.un-hlist, .ex-hist-list');
      for (var i = 0; i < lists.length; i++) {
        var list = lists[i];
        var items = list.querySelectorAll('li.un-hi, .ex-hist-item, :scope > li');
        if (items.length <= 2) continue;
        for (var j = 2; j < items.length; j++) items[j].classList.add('ux-hist-extra');
        var expanded = list.dataset.uxHistExpanded === '1';
        if (!expanded) list.classList.add('ux-hist-collapsed');
        else list.classList.remove('ux-hist-collapsed');
        var btn = list.nextElementSibling && list.nextElementSibling.classList && list.nextElementSibling.classList.contains('ux-hist-toggle')
          ? list.nextElementSibling
          : null;
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ux-hist-toggle';
          list.insertAdjacentElement('afterend', btn);
        }
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        btn.textContent = expanded ? 'Ocultar historial' : ('Ver historial completo (' + items.length + ')');
        if (!btn.dataset.uxHistBound) {
          btn.dataset.uxHistBound = '1';
          btn.addEventListener('click', (function (targetList, targetBtn, totalLen) {
            return function () {
              var nextExp = targetList.dataset.uxHistExpanded !== '1';
              targetList.dataset.uxHistExpanded = nextExp ? '1' : '0';
              if (nextExp) targetList.classList.remove('ux-hist-collapsed');
              else targetList.classList.add('ux-hist-collapsed');
              targetBtn.setAttribute('aria-expanded', nextExp ? 'true' : 'false');
              targetBtn.textContent = nextExp ? 'Ocultar historial' : ('Ver historial completo (' + totalLen + ')');
            };
          })(list, btn, items.length));
        }
      }
    }

    function bootAll() {
      wrapCompleteSet();
      wrapSyncHooks();
      enhanceSetInputs();
      enhanceExerciseCard();
      enhanceCompactExerciseHistory();
      enhanceHomeSummary();
      enhanceHistoryGuard();
      ensureIconAriaLabels();
      enhanceAccessibleModals();
      renderSessionProgressBar();
      enhanceNutritionAndMeasurements();
      updateSyncPill();

      var exPanel = document.getElementById('exPanel');
      if (exPanel && !exPanel.dataset.uxMut && typeof MutationObserver !== 'undefined') {
        exPanel.dataset.uxMut = '1';
        var t = null;
        new MutationObserver(function () {
          if (t) return;
          t = setTimeout(function () {
            t = null;
            enhanceSetInputs(exPanel);
            enhanceExerciseCard();
            enhanceCompactExerciseHistory(exPanel);
            renderSessionProgressBar();
          }, 0);
        }).observe(exPanel, { childList: true, subtree: true });
      }
      var tabEntr = document.getElementById('tabEntr');
      if (tabEntr && !tabEntr.dataset.uxBarMut && typeof MutationObserver !== 'undefined') {
        tabEntr.dataset.uxBarMut = '1';
        var bt = null;
        new MutationObserver(function (mutations) {
          var onlyBar = mutations.every(function (m) {
            var tgt = m.target;
            return tgt && tgt.closest && !!tgt.closest('#uxSessionProgressBar');
          });
          if (onlyBar || bt) return;
          bt = setTimeout(function () {
            bt = null;
            renderSessionProgressBar();
          }, 0);
        }).observe(tabEntr, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-current', 'aria-label'] });
      }
    }

    var _wasOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
    var _netRecoverTimer = null;

    function updateNetworkBanner() {
      var online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      var info = formatNetworkBannerState(online, _wasOffline);
      if (!online) _wasOffline = true;
      var el = document.getElementById('uxNetStatusBanner');
      if (!el && document.body) {
        el = document.createElement('div');
        el.id = 'uxNetStatusBanner';
        el.className = 'ux-net-banner';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('data-ux-net-banner', '1');
        el.innerHTML = '<span class="ux-net-dot" aria-hidden="true"></span><span data-ux-net-text></span>';
        document.body.appendChild(el);
      }
      if (!el) return;
      if (_netRecoverTimer) { clearTimeout(_netRecoverTimer); _netRecoverTimer = null; }
      el.setAttribute('data-net-state', info.state);
      var txt = el.querySelector('[data-ux-net-text]');
      if (txt) txt.textContent = info.text;
      el.hidden = !info.visible;
      if (online && info.visible) {
        _wasOffline = false;
        _netRecoverTimer = setTimeout(function () {
          el.hidden = true;
        }, 3500);
      }
    }

    window.addEventListener('online', function () { _lastSaveErr = false; updateSyncPill(); updateNetworkBanner(); });
    window.addEventListener('offline', function () { updateSyncPill(); updateNetworkBanner(); });
    window.addEventListener('fbReady', function () { setTimeout(bootAll, 150); });
    if (document.readyState !== 'loading') setTimeout(function () { bootAll(); updateNetworkBanner(); }, 150);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(function () { bootAll(); updateNetworkBanner(); }, 150); });

    window.VDSEN_UX_ERGONOMICS_RUNTIME = {
      setInterventionRequired: function (v) { _lastRequiresIntervention = !!v; updateSyncPill(); },
      setSaveError: function (v) { _lastSaveErr = !!v; updateSyncPill(); },
      updateNetworkBanner: updateNetworkBanner,
      refresh: bootAll,
    };
  }

  function prefersReducedMotion(winObj) {
    var w = winObj || (typeof window !== 'undefined' ? window : null);
    if (!w || typeof w.matchMedia !== 'function') return false;
    try {
      return !!w.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) {
      return false;
    }
  }

  function computeSessionProgressFromItems(items) {
    var list = Array.isArray(items) ? items : [];
    var totalExercises = list.length;
    var completedExercises = 0;
    var totalSets = 0;
    var completedSets = 0;
    var activeIndex = -1;
    var activeName = '';
    for (var i = 0; i < list.length; i++) {
      var it = list[i] || {};
      var ds = Math.max(0, Number(it.doneSets) || 0);
      var ts = Math.max(0, Number(it.totalSets) || 0);
      completedSets += ds;
      totalSets += ts;
      if (it.allDone || (ts > 0 && ds >= ts)) completedExercises++;
      if (it.active && activeIndex === -1) {
        activeIndex = i;
        activeName = String(it.name || '');
      }
    }
    var percent = totalSets > 0
      ? Math.min(100, Math.round((completedSets / totalSets) * 100))
      : (totalExercises > 0 ? Math.min(100, Math.round((completedExercises / totalExercises) * 100)) : 0);
    return {
      totalExercises: totalExercises,
      completedExercises: completedExercises,
      totalSets: totalSets,
      completedSets: completedSets,
      percent: percent,
      activeIndex: activeIndex,
      activeName: activeName,
    };
  }

  function computeHistoryCollapseState(count, isMobile, expanded) {
    var n = Math.max(0, Number(count) || 0);
    var collapsible = !!(isMobile && n > 2);
    var isCollapsed = collapsible && !expanded;
    return {
      collapsible: collapsible,
      collapsed: isCollapsed,
      visibleCount: isCollapsed ? 2 : n,
      totalCount: n,
      label: isCollapsed ? ('Ver historial completo (' + n + ')') : 'Ocultar historial',
    };
  }

  function isSessionComplete(stats) {
    return !!(stats && stats.totalExercises > 0 && stats.completedExercises >= stats.totalExercises);
  }

  function buildSkeletonMarkup(variant, count) {
    var n = Math.max(1, Math.min(8, Number(count) || 3));
    var out = '';
    for (var i = 0; i < n; i++) {
      if (variant === 'row') {
        out += '<div class="ux-skeleton-row" aria-hidden="true">' +
          '<div class="ux-skeleton-line w-40"></div>' +
          '<div class="ux-skeleton-line w-60"></div>' +
          '</div>';
      } else {
        out += '<div class="ux-skeleton-card" aria-hidden="true">' +
          '<div class="ux-skeleton-line w-60"></div>' +
          '<div class="ux-skeleton-line w-85"></div>' +
          '<div class="ux-skeleton-line w-40"></div>' +
          '</div>';
      }
    }
    return out;
  }

  installRuntime();

  return {
    normalizeDecimalInput: normalizeDecimalInput,
    classifyExerciseBadges: classifyExerciseBadges,
    classifySyncState: classifySyncState,
    formatNetworkBannerState: formatNetworkBannerState,
    buildSkeletonMarkup: buildSkeletonMarkup,
    prefersReducedMotion: prefersReducedMotion,
    computeSessionProgressFromItems: computeSessionProgressFromItems,
    computeHistoryCollapseState: computeHistoryCollapseState,
    isSessionComplete: isSessionComplete,
    SYNC_LABELS: SYNC_LABELS,
  };
});
