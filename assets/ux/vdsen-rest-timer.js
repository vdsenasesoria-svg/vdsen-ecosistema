/* VDSEN Rest Timer UX Enhancer (T972 / T1010)
 * Timestamp-anchored pause/resume, monotonic performance.now() clock-skew protection,
 * uid/planId/planRevision/session scoping, cross-tab floating mini-bar,
 * optional gentle non-musical WebAudio chime & explicit cancel.
 * Preserves scientific rest durations and avoids requesting Notification permissions.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_REST_TIMER_UX = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var CTX_KEY = 'vdsen_rest_ctx_v1';
  var CTX_V2_KEY = 'vdsen_rest_ctx_v2';
  var SOUND_KEY = 'vdsen_ux_timer_sound_v1';
  var PAGE_SESSION_ID = 's_' + Math.random().toString(36).slice(2) + '_' + Date.now();

  function getPerfNow() {
    return (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : null;
  }

  function isContextMatchingScope(ctx, curScope) {
    if (!ctx || typeof ctx !== 'object') return false;
    var cur = curScope || {};
    if (ctx.uid && cur.uid && String(ctx.uid) !== String(cur.uid)) return false;
    if (ctx.planId && cur.planId && String(ctx.planId) !== String(cur.planId)) return false;
    if (
      ctx.planRevision !== undefined && ctx.planRevision !== null && String(ctx.planRevision) !== '' &&
      cur.planRevision !== undefined && cur.planRevision !== null && String(cur.planRevision) !== '' &&
      String(ctx.planRevision) !== String(cur.planRevision)
    ) {
      return false;
    }
    return true;
  }

  function computeRemainingSeconds(endAtMs, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!Number.isFinite(endAtMs)) return 0;
    return Math.max(0, Math.ceil((endAtMs - now) / 1000));
  }

  function computeClampedRemainingSeconds(state, nowWallMs, perfNowMs, sessionId) {
    if (!state || typeof state !== 'object') return 0;
    var rawTotal = Number(state.total);
    var hasTotal = Number.isFinite(rawTotal) && rawTotal > 0;
    var totalSec = hasTotal ? Math.max(1, Math.round(rawTotal)) : 90;
    var maxMs = totalSec * 1000;

    if (state.paused) {
      var pausedMs = Math.max(0, Number(state.pausedRemainingMs) || 0);
      var clampedPaused = hasTotal ? Math.min(maxMs, pausedMs) : pausedMs;
      return Math.max(0, Math.ceil(clampedPaused / 1000));
    }

    var remMs = 0;
    if (
      state.sessionId && sessionId && state.sessionId === sessionId &&
      Number.isFinite(Number(state.monoEndAt)) && Number.isFinite(Number(perfNowMs))
    ) {
      remMs = Number(state.monoEndAt) - Number(perfNowMs);
    } else if (Number.isFinite(Number(state.endAt))) {
      var now = typeof nowWallMs === 'number' ? nowWallMs : Date.now();
      remMs = Number(state.endAt) - now;
    } else {
      return 0;
    }

    if (hasTotal) remMs = Math.min(maxMs, remMs);
    return Math.max(0, Math.ceil(remMs / 1000));
  }

  function pauseState(state, nowMs, perfNowMs, sessionId) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    if (s.paused) return s;

    var remMs = 0;
    if (
      s.sessionId && sessionId && s.sessionId === sessionId &&
      Number.isFinite(Number(s.monoEndAt)) && Number.isFinite(Number(perfNowMs))
    ) {
      remMs = Math.max(0, Number(s.monoEndAt) - Number(perfNowMs));
    } else if (s.endAt) {
      remMs = Math.max(0, s.endAt - now);
    } else {
      remMs = Math.max(0, Number(s.pausedRemainingMs) || 0);
    }

    if (Number.isFinite(Number(s.total)) && Number(s.total) > 0) {
      remMs = Math.min(Number(s.total) * 1000, remMs);
    }

    s.paused = true;
    s.pausedAt = now;
    s.pausedRemainingMs = remMs;
    s.endAt = null;
    s.monoEndAt = null;
    return s;
  }

  function resumeState(state, nowMs, perfNowMs, sessionId) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    var remMs = Math.max(0, Number(s.pausedRemainingMs) || 0);
    if (Number.isFinite(Number(s.total)) && Number(s.total) > 0) {
      remMs = Math.min(Number(s.total) * 1000, remMs);
    }
    s.paused = false;
    s.pausedAt = null;
    s.pausedRemainingMs = 0;
    s.endAt = now + remMs;
    if (typeof perfNowMs === 'number' && Number.isFinite(perfNowMs)) {
      s.monoEndAt = perfNowMs + remMs;
      if (sessionId) s.sessionId = sessionId;
    }
    return s;
  }

  function adjustState(state, deltaSeconds, nowMs, perfNowMs, sessionId) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    var delta = Number(deltaSeconds) || 0;
    var deltaMs = delta * 1000;
    if (s.paused) {
      s.pausedRemainingMs = Math.max(0, (Number(s.pausedRemainingMs) || 0) + deltaMs);
    } else {
      var curRemMs;
      if (
        s.sessionId && sessionId && s.sessionId === sessionId &&
        Number.isFinite(Number(s.monoEndAt)) && Number.isFinite(Number(perfNowMs))
      ) {
        curRemMs = Math.max(0, Number(s.monoEndAt) - Number(perfNowMs));
      } else {
        var baseEnd = Number.isFinite(Number(s.endAt)) ? Number(s.endAt) : now;
        curRemMs = Math.max(0, baseEnd - now);
      }
      var nextRemMs = Math.max(0, curRemMs + deltaMs);
      s.endAt = now + nextRemMs;
      if (typeof perfNowMs === 'number' && Number.isFinite(perfNowMs)) {
        s.monoEndAt = perfNowMs + nextRemMs;
        if (sessionId) s.sessionId = sessionId;
      }
    }
    if (Number.isFinite(Number(s.total))) {
      s.total = Math.max(1, Number(s.total) + delta);
    }
    return s;
  }

  function saveContext(ctx) {
    try {
      if (!ctx) {
        localStorage.removeItem(CTX_V2_KEY);
        localStorage.removeItem(CTX_KEY);
      } else {
        var json = JSON.stringify(ctx);
        localStorage.setItem(CTX_V2_KEY, json);
        localStorage.setItem(CTX_KEY, json);
      }
    } catch (_) {}
  }

  function loadContext() {
    try {
      var raw = localStorage.getItem(CTX_V2_KEY) || localStorage.getItem(CTX_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function formatCountdown(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function isSoundEnabled() {
    try { return localStorage.getItem(SOUND_KEY) === 'on'; } catch (_) { return false; }
  }

  function setSoundEnabled(on) {
    try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch (_) {}
  }

  function playGentleTone() {
    if (!isSoundEnabled() || typeof window === 'undefined') return false;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      var ac = new AC();
      var osc = ac.createOscillator();
      var gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.06, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.14);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.15);
      setTimeout(function () { try { ac.close(); } catch (_) {} }, 220);
      return true;
    } catch (_) {
      return false;
    }
  }

  function installRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenRestTimerUxInstalled) return;
    window.__vdsenRestTimerUxInstalled = true;

    var _syncTicker = null;
    var _toneFiredForEnd = null;

    function getCurrentScope() {
      var c = typeof window._uxClientCtx === 'function' ? window._uxClientCtx() : {};
      return {
        uid: c.USER_UID || null,
        planId: c.ACTIVE_PLAN_ID || (typeof window.ACTIVE_PLAN_ID !== 'undefined' ? window.ACTIVE_PLAN_ID : null),
        planRevision: c.PLAN_REVISION || '',
        week: c.CURRENT_WEEK || 1,
        dayIndex: typeof c.DIA_ACTIVO === 'number' ? c.DIA_ACTIVO : 0,
        exerciseIndex: typeof c.EJ_ACTIVO === 'number' ? c.EJ_ACTIVO : 0,
      };
    }

    function escapeHtml(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function getActiveTabIndex() {
      var raw = null;
      try { raw = localStorage.getItem('vdsen_last_tab'); } catch (_) {}
      var tabEntr = document.getElementById('tabEntr');
      if (tabEntr && getComputedStyle(tabEntr).display !== 'none') return 1;
      var parsed = parseInt(raw || '0', 10);
      return Number.isFinite(parsed) ? parsed : 0;
    }

    function ensureMiniBar() {
      var bar = document.getElementById('uxRestMiniBar');
      if (!bar && document.body) {
        bar = document.createElement('aside');
        bar.id = 'uxRestMiniBar';
        bar.className = 'ux-rest-minibar';
        bar.hidden = true;
        bar.setAttribute('aria-label', 'Temporizador de descanso activo');
        bar.innerHTML =
          '<div class="ux-rest-mini-info">' +
            '<span class="ux-rest-mini-label">Descanso</span>' +
            '<span class="ux-rest-mini-time" data-ux-mini-time>0:00</span>' +
            '<span class="ux-rest-mini-ex" data-ux-mini-ex></span>' +
          '</div>' +
          '<div class="ux-rest-mini-actions">' +
            '<button type="button" class="ux-rest-mini-btn" data-ux-mini-pause aria-pressed="false">Pausar</button>' +
            '<button type="button" class="ux-rest-mini-btn" data-ux-mini-open>Abrir</button>' +
            '<button type="button" class="ux-rest-mini-btn ux-rest-mini-cancel" data-ux-mini-cancel aria-label="Cancelar descanso">×</button>' +
          '</div>';
        document.body.appendChild(bar);

        bar.querySelector('[data-ux-mini-pause]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          togglePause();
        });
        bar.querySelector('[data-ux-mini-open]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          try { if (typeof window.goTab === 'function') window.goTab(1); } catch (_) {}
          try {
            if (typeof window.maximizeTimer === 'function') window.maximizeTimer();
            var ov = document.getElementById('restTimerOverlay');
            if (ov) ov.style.display = 'flex';
          } catch (_) {}
          updateMiniBar();
        });
        bar.querySelector('[data-ux-mini-cancel]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          cancelExplicitly();
        });
      }
      return bar;
    }

    function hideMiniBar() {
      var bar = document.getElementById('uxRestMiniBar');
      if (bar) bar.hidden = true;
      if (document.body) document.body.classList.remove('ux-rest-mini-open');
    }

    function updateMiniBar(ctxOpt) {
      var bar = ensureMiniBar();
      if (!bar) return;
      var ctx = ctxOpt !== undefined ? ctxOpt : loadContext();
      var scrApp = document.getElementById('scrApp');
      if (!ctx || (scrApp && !scrApp.classList.contains('on'))) {
        hideMiniBar();
        return;
      }
      if (!isContextMatchingScope(ctx, getCurrentScope())) {
        clearScopedTimer();
        hideMiniBar();
        return;
      }
      var rem = computeClampedRemainingSeconds(ctx, Date.now(), getPerfNow(), PAGE_SESSION_ID);
      if (!ctx.paused && rem <= 0) {
        hideMiniBar();
        return;
      }
      var ov = document.getElementById('restTimerOverlay');
      var ovOpen = !!(ov && getComputedStyle(ov).display !== 'none');
      var inEntreno = getActiveTabIndex() === 1;
      // Show floating mini-bar when outside Entreno tab OR when overlay is minimized while active
      if (ovOpen && inEntreno) {
        hideMiniBar();
        return;
      }
      bar.hidden = false;
      if (document.body) document.body.classList.add('ux-rest-mini-open');
      var tEl = bar.querySelector('[data-ux-mini-time]');
      var exEl = bar.querySelector('[data-ux-mini-ex]');
      var pBtn = bar.querySelector('[data-ux-mini-pause]');
      if (tEl) tEl.textContent = (ctx.paused ? 'Pausado · ' : '') + formatCountdown(rem);
      if (exEl) exEl.textContent = ctx.exerciseName || '';
      if (pBtn) {
        pBtn.setAttribute('aria-pressed', ctx.paused ? 'true' : 'false');
        pBtn.textContent = ctx.paused ? 'Reanudar' : 'Pausar';
      }
    }

    function clearScopedTimer() {
      saveContext(null);
      try {
        localStorage.removeItem('vdsen_restEnd');
        localStorage.removeItem('vdsen_restTotal');
      } catch (_) {}
      hideMiniBar();
    }

    function ensureOverlayControls() {
      var ov = document.getElementById('restTimerOverlay');
      if (!ov) return null;

      var sheet = ov.querySelector('.rt-card, .rt-sheet, .rt > div') || ov;
      var staleCtx = ov.querySelector('[data-ux-timer-ctx]');
      if (staleCtx) staleCtx.remove();
      var bar = ov.querySelector('[data-ux-timer-controls]');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'ux-timer-controls';
        bar.setAttribute('data-ux-timer-controls', '1');
        var soundOn = isSoundEnabled();
        bar.innerHTML =
          '<button type="button" class="ux-timer-btn" data-ux-timer-pause aria-pressed="false">PAUSAR</button>' +
          '<button type="button" class="ux-timer-btn" data-ux-timer-min>MINIMIZAR</button>' +
          '<button type="button" class="ux-timer-btn" data-ux-timer-sound aria-pressed="' + (soundOn ? 'true' : 'false') + '">' +
            (soundOn ? 'AVISO: TONO' : 'AVISO: SILENCIO') +
          '</button>' +
          '<button type="button" class="ux-timer-btn ux-timer-btn-cancel" data-ux-timer-cancel>CANCELAR</button>';

        var contBtn = ov.querySelector('button[onclick*="stopRestTimer"], .rt-go');
        if (contBtn && contBtn.parentElement) {
          contBtn.parentElement.insertBefore(bar, contBtn);
        } else {
          sheet.appendChild(bar);
        }

        bar.querySelector('[data-ux-timer-pause]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          togglePause();
        });
        bar.querySelector('[data-ux-timer-min]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          ov.style.display = 'none';
          updateMiniBar();
        });
        bar.querySelector('[data-ux-timer-sound]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          var next = !isSoundEnabled();
          setSoundEnabled(next);
          var btn = bar.querySelector('[data-ux-timer-sound]');
          if (btn) {
            btn.setAttribute('aria-pressed', next ? 'true' : 'false');
            btn.textContent = next ? 'AVISO: TONO' : 'AVISO: SILENCIO';
          }
          if (next) playGentleTone();
        });
        bar.querySelector('[data-ux-timer-cancel]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          cancelExplicitly();
        });
      }

      return { ov: ov, bar: bar };
    }

    function paintContextAndControls(ctx) {
      var ui = ensureOverlayControls();
      if (!ui) {
        updateMiniBar(ctx);
        return;
      }
      if (ctx) {
        var exEl = document.getElementById('restCurrentEx');
        var lastEl = document.getElementById('restLastSet');
        var nextEl = document.getElementById('nextActionHint');
        if (exEl && !exEl.textContent.trim() && ctx.exerciseName) {
          exEl.textContent = (ctx.setLabel ? (ctx.setLabel + ' · ') : '') + ctx.exerciseName;
        }
        if (lastEl && !lastEl.textContent.trim() && ctx.lastSetText) {
          lastEl.textContent = ctx.lastSetText;
        }
        if (nextEl && !nextEl.textContent.trim() && ctx.nextActionText) {
          nextEl.textContent = ctx.nextActionText;
        }
      }
      var pauseBtn = ui.bar.querySelector('[data-ux-timer-pause]');
      if (pauseBtn) {
        var isPaused = !!(ctx && ctx.paused);
        pauseBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
        pauseBtn.textContent = isPaused ? 'REANUDAR' : 'PAUSAR';
      }
      if (ctx) {
        var remSec = computeClampedRemainingSeconds(ctx, Date.now(), getPerfNow(), PAGE_SESSION_ID);
        var disp = ui.ov.querySelector('#restTimerNum, #restTimerDisp, #restDisplay, .rt-num');
        if (disp && (ctx.paused || Number(ctx.total) > 0)) {
          disp.textContent = formatCountdown(remSec);
        }
      }
      updateMiniBar(ctx);
    }

    function captureUiContext(extra) {
      var exEl = document.getElementById('restCurrentEx');
      var lastEl = document.getElementById('restLastSet');
      var nextEl = document.getElementById('nextActionHint');
      var activeCardTitle = document.querySelector('.active-set-ex-title');
      var endMs = Number(localStorage.getItem('vdsen_restEnd') || 0);
      var totalSec = Number(localStorage.getItem('vdsen_restTotal') || 0) || 90;
      var scope = getCurrentScope();
      var perf = getPerfNow();
      var now = Date.now();
      var remMs = endMs ? Math.max(0, Math.min(totalSec * 1000, endMs - now)) : (totalSec * 1000);
      return Object.assign({
        version: 2,
        uid: scope.uid,
        planId: scope.planId,
        planRevision: scope.planRevision,
        week: scope.week,
        dayIndex: scope.dayIndex,
        exerciseIndex: scope.exerciseIndex,
        setIndex: null,
        sessionId: PAGE_SESSION_ID,
        endAt: endMs ? Math.min(endMs, now + totalSec * 1000) : null,
        monoEndAt: perf !== null && endMs ? (perf + remMs) : null,
        total: totalSec,
        paused: false,
        pausedRemainingMs: 0,
        exerciseName: ((exEl && exEl.querySelector && exEl.querySelector('.rt-cur-t') && exEl.querySelector('.rt-cur-t').textContent.trim()) || (activeCardTitle && activeCardTitle.textContent.trim()) || (exEl && exEl.textContent.trim()) || ''),
        lastSetText: (lastEl && lastEl.textContent.trim()) || '',
        nextActionText: (nextEl && nextEl.textContent.trim()) || '',
        updatedAt: now,
      }, extra || {});
    }

    function togglePause() {
      var ctx = loadContext() || captureUiContext();
      if (!ctx) return;
      var now = Date.now();
      var perf = getPerfNow();
      if (ctx.paused) {
        ctx = resumeState(ctx, now, perf, PAGE_SESSION_ID);
        saveContext(ctx);
        try {
          if (ctx.endAt) localStorage.setItem('vdsen_restEnd', String(ctx.endAt));
          if (ctx.total) localStorage.setItem('vdsen_restTotal', String(ctx.total));
        } catch (_) {}
        var remSec = computeClampedRemainingSeconds(ctx, now, perf, PAGE_SESSION_ID);
        if ((typeof window._restTimer === 'undefined' || !window._restTimer) && remSec > 0 && typeof window.resetRestTimer === 'function') {
          window.resetRestTimer(remSec);
        }
      } else {
        ctx = pauseState(ctx, now, perf, PAGE_SESSION_ID);
        saveContext(ctx);
        try { localStorage.removeItem('vdsen_restEnd'); } catch (_) {}
        try {
          if (window._restTimer) { clearInterval(window._restTimer); window._restTimer = null; }
        } catch (_) {}
      }
      paintContextAndControls(ctx);
    }

    function cancelExplicitly() {
      clearScopedTimer();
      if (typeof window.stopRestTimer === 'function') window.stopRestTimer();
    }

    function runClockSkewAndMiniSync() {
      var ctx = loadContext();
      if (!ctx) {
        hideMiniBar();
        return;
      }
      if (!isContextMatchingScope(ctx, getCurrentScope())) {
        clearScopedTimer();
        if (typeof window.stopRestTimer === 'function') window.stopRestTimer();
        return;
      }
      var now = Date.now();
      var perf = getPerfNow();
      var clampedSec = computeClampedRemainingSeconds(ctx, now, perf, PAGE_SESSION_ID);
      if (!ctx.paused && clampedSec > 0 && Number.isFinite(Number(ctx.endAt))) {
        var wallRemSec = Math.ceil((Number(ctx.endAt) - now) / 1000);
        // Re-anchor native timer if device clock jumped forward/backward (>2s skew vs monotonic/max)
        if (Math.abs(wallRemSec - clampedSec) > 2) {
          var repairedEnd = now + (clampedSec * 1000);
          ctx.endAt = repairedEnd;
          ctx.updatedAt = now;
          saveContext(ctx);
          try { localStorage.setItem('vdsen_restEnd', String(repairedEnd)); } catch (_) {}
          var disp = document.getElementById('restTimerNum');
          if (disp) disp.textContent = formatCountdown(clampedSec);
        }
      }
      if (!ctx.paused && clampedSec === 0 && ctx.endAt && _toneFiredForEnd !== ctx.endAt) {
        _toneFiredForEnd = ctx.endAt;
        playGentleTone();
      }
      updateMiniBar(ctx);
    }

    function wrapGlobals() {
      if (typeof window.startRestTimer === 'function' && !window.startRestTimer.__uxWrapped) {
        var origStart = window.startRestTimer;
        window.startRestTimer = function (seconds, lastSetKey) {
          var res = origStart.apply(this, arguments);
          var km = lastSetKey ? /^log_(\d+)_(\d+)_(\d+)_s(\d+)$/.exec(lastSetKey) : null;
          var totalSec = Number(seconds) || Number(localStorage.getItem('vdsen_restTotal')) || 90;
          var perf = getPerfNow();
          var ctx = captureUiContext({
            total: totalSec,
            monoEndAt: perf !== null ? (perf + totalSec * 1000) : null,
            week: km ? parseInt(km[1], 10) : getCurrentScope().week,
            dayIndex: km ? parseInt(km[2], 10) : getCurrentScope().dayIndex,
            exerciseIndex: km ? parseInt(km[3], 10) : getCurrentScope().exerciseIndex,
            setIndex: km ? parseInt(km[4], 10) : null,
          });
          saveContext(ctx);
          paintContextAndControls(ctx);
          return res;
        };
        window.startRestTimer.__uxWrapped = true;
      }

      if (typeof window.stopRestTimer === 'function' && !window.stopRestTimer.__uxWrapped) {
        var origStop = window.stopRestTimer;
        window.stopRestTimer = function () {
          clearScopedTimer();
          return origStop.apply(this, arguments);
        };
        window.stopRestTimer.__uxWrapped = true;
      }

      if (typeof window.adjustRestTimer === 'function' && !window.adjustRestTimer.__uxWrapped) {
        var origAdj = window.adjustRestTimer;
        window.adjustRestTimer = function (delta) {
          var ctx = loadContext();
          var now = Date.now();
          var perf = getPerfNow();
          if (ctx && ctx.paused) {
            ctx = adjustState(ctx, delta, now, perf, PAGE_SESSION_ID);
            saveContext(ctx);
            paintContextAndControls(ctx);
            return;
          }
          var res = origAdj.apply(this, arguments);
          var next = loadContext();
          if (next) {
            next = adjustState(next, delta, now, perf, PAGE_SESSION_ID);
            next.endAt = Number(localStorage.getItem('vdsen_restEnd') || next.endAt);
            if (perf !== null && Number.isFinite(next.endAt)) {
              next.monoEndAt = perf + Math.max(0, next.endAt - now);
            }
            localStorage.setItem('vdsen_restTotal', String(next.total || 90));
            saveContext(next);
            paintContextAndControls(next);
          }
          return res;
        };
        window.adjustRestTimer.__uxWrapped = true;
      }

      if (typeof window.resetRestTimer === 'function' && !window.resetRestTimer.__uxWrapped) {
        var origReset = window.resetRestTimer;
        window.resetRestTimer = function (seconds) {
          var res = origReset.apply(this, arguments);
          var prev = loadContext() || {};
          var totalSec = Number(seconds) || Number(localStorage.getItem('vdsen_restTotal')) || 90;
          var perf = getPerfNow();
          var ctx = captureUiContext({
            exerciseName: prev.exerciseName || '',
            setLabel: prev.setLabel || '',
            paused: false,
            pausedRemainingMs: 0,
            total: totalSec,
            monoEndAt: perf !== null ? (perf + totalSec * 1000) : null,
          });
          saveContext(ctx);
          paintContextAndControls(ctx);
          return res;
        };
        window.resetRestTimer.__uxWrapped = true;
      }

      if (typeof window.goTab === 'function' && !window.goTab.__uxTimerTabWrapped) {
        var origGoTab = window.goTab;
        window.goTab = function (i) {
          var res = origGoTab.apply(this, arguments);
          // When switching away from Entreno while timer runs, switch full overlay into compact floating mini-bar
          var ctx = loadContext();
          if (ctx && Number(i) !== 1) {
            var ov = document.getElementById('restTimerOverlay');
            if (ov && getComputedStyle(ov).display !== 'none') ov.style.display = 'none';
          }
          setTimeout(function () { updateMiniBar(); }, 16);
          return res;
        };
        window.goTab.__uxTimerTabWrapped = true;
      }

      if (typeof window.doLogout === 'function' && !window.doLogout.__uxTimerLogoutWrapped) {
        var origLogout = window.doLogout;
        window.doLogout = function () {
          clearScopedTimer();
          return origLogout.apply(this, arguments);
        };
        window.doLogout.__uxTimerLogoutWrapped = true;
      }
    }

    function restoreContextIfActive() {
      wrapGlobals();
      ensureMiniBar();
      var ctx = loadContext();
      var ov = document.getElementById('restTimerOverlay');
      if (!ctx) {
        hideMiniBar();
        return;
      }
      if (!isContextMatchingScope(ctx, getCurrentScope())) {
        clearScopedTimer();
        if (typeof window.stopRestTimer === 'function') {
          try { window.stopRestTimer(); } catch (_) {}
        }
        return;
      }
      if (ctx.paused && ctx.pausedRemainingMs > 0) {
        if (ov && getActiveTabIndex() === 1) ov.style.display = 'flex';
        paintContextAndControls(ctx);
        return;
      }
      var rem = computeClampedRemainingSeconds(ctx, Date.now(), getPerfNow(), PAGE_SESSION_ID);
      if (rem > 0 && localStorage.getItem('vdsen_restEnd')) {
        var exEl = document.getElementById('restCurrentEx');
        var lastEl = document.getElementById('restLastSet');
        if (exEl && !exEl.textContent.trim() && ctx.exerciseName) exEl.textContent = ctx.exerciseName;
        if (lastEl && !lastEl.textContent.trim() && ctx.lastSetText) lastEl.textContent = ctx.lastSetText;
        paintContextAndControls(ctx);
      } else {
        clearScopedTimer();
      }
    }

    if (!_syncTicker) {
      _syncTicker = setInterval(runClockSkewAndMiniSync, 500);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') restoreContextIfActive();
    });
    window.addEventListener('pageshow', restoreContextIfActive);
    window.addEventListener('storage', function (ev) {
      if (ev && (ev.key === CTX_V2_KEY || ev.key === CTX_KEY)) restoreContextIfActive();
    });
    window.addEventListener('fbReady', function () { setTimeout(restoreContextIfActive, 220); });
    window.addEventListener('DOMContentLoaded', function () {
      wrapGlobals();
      setTimeout(restoreContextIfActive, 250);
    });
    if (document.readyState !== 'loading') {
      wrapGlobals();
      setTimeout(restoreContextIfActive, 250);
    }

    window.VDSEN_REST_TIMER_UX_RUNTIME = {
      togglePause: togglePause,
      cancelExplicitly: cancelExplicitly,
      restoreContextIfActive: restoreContextIfActive,
      runClockSkewAndMiniSync: runClockSkewAndMiniSync,
      updateMiniBar: updateMiniBar,
      isSoundEnabled: isSoundEnabled,
    };
  }

  installRuntime();

  return {
    CTX_KEY: CTX_KEY,
    CTX_V2_KEY: CTX_V2_KEY,
    SOUND_KEY: SOUND_KEY,
    isContextMatchingScope: isContextMatchingScope,
    computeRemainingSeconds: computeRemainingSeconds,
    computeClampedRemainingSeconds: computeClampedRemainingSeconds,
    pauseState: pauseState,
    resumeState: resumeState,
    adjustState: adjustState,
    formatCountdown: formatCountdown,
  };
});
