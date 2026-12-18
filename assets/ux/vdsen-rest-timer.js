/* VDSEN Rest Timer UX Enhancer (T972)
 * Timestamp-anchored pause/resume, explicit cancel, reload context recovery & pageshow resync.
 * Preserves scientific rest durations and avoids requesting Notification permissions.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_REST_TIMER_UX = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var CTX_KEY = 'vdsen_rest_ctx_v1';

  function computeRemainingSeconds(endAtMs, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (!Number.isFinite(endAtMs)) return 0;
    return Math.max(0, Math.ceil((endAtMs - now) / 1000));
  }

  function pauseState(state, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    if (s.paused) return s;
    var remMs = s.endAt ? Math.max(0, s.endAt - now) : (Number(s.pausedRemainingMs) || 0);
    s.paused = true;
    s.pausedAt = now;
    s.pausedRemainingMs = remMs;
    s.endAt = null;
    return s;
  }

  function resumeState(state, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    var remMs = Math.max(0, Number(s.pausedRemainingMs) || 0);
    s.paused = false;
    s.pausedAt = null;
    s.pausedRemainingMs = 0;
    s.endAt = now + remMs;
    return s;
  }

  function adjustState(state, deltaSeconds, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var s = Object.assign({}, state || {});
    var deltaMs = (Number(deltaSeconds) || 0) * 1000;
    if (s.paused) {
      s.pausedRemainingMs = Math.max(0, (Number(s.pausedRemainingMs) || 0) + deltaMs);
    } else {
      var baseEnd = Number.isFinite(s.endAt) ? s.endAt : now;
      s.endAt = Math.max(now, baseEnd + deltaMs);
    }
    if (Number.isFinite(s.total)) {
      s.total = Math.max(1, s.total + (Number(deltaSeconds) || 0));
    }
    return s;
  }

  function saveContext(ctx) {
    try {
      if (!ctx) localStorage.removeItem(CTX_KEY);
      else localStorage.setItem(CTX_KEY, JSON.stringify(ctx));
    } catch (_) {}
  }

  function loadContext() {
    try {
      var raw = localStorage.getItem(CTX_KEY);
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

  function shouldAnnounceRemaining(sec, lastAnnouncedSec) {
    var s = Math.round(Number(sec));
    if (!Number.isFinite(s)) return false;
    if (s === lastAnnouncedSec) return false;
    return s === 10 || s === 0;
  }

  function triggerSafeVibrate(pattern, navObj) {
    try {
      var nav = navObj || (typeof navigator !== 'undefined' ? navigator : null);
      if (nav && typeof nav.vibrate === 'function') {
        return !!nav.vibrate(pattern);
      }
    } catch (_) {}
    return false;
  }

  function installRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenRestTimerUxInstalled) return;
    window.__vdsenRestTimerUxInstalled = true;

    function ensureOverlayControls() {
      var ov = document.getElementById('restTimerOverlay');
      if (!ov) return null;

      // Ensure explicit Pause/Resume and Cancel buttons exist on the sheet without overlapping .rt-ring.
      var sheet = ov.querySelector('.rt-card, .rt-sheet, .rt > div') || ov;
      var staleCtx = ov.querySelector('[data-ux-timer-ctx]');
      if (staleCtx) staleCtx.remove();
      var bar = ov.querySelector('[data-ux-timer-controls]');
      if (!bar) {
        bar = document.createElement('div');
        bar.className = 'ux-timer-controls';
        bar.setAttribute('data-ux-timer-controls', '1');
        bar.innerHTML =
          '<button type="button" class="ux-timer-btn" data-ux-timer-pause aria-pressed="false">PAUSAR</button>' +
          '<button type="button" class="ux-timer-btn" data-ux-timer-min>MINIMIZAR</button>' +
          '<button type="button" class="ux-timer-btn ux-timer-btn-cancel" data-ux-timer-cancel>CANCELAR</button>' +
          '<button type="button" class="ux-timer-btn" data-ux-timer-vibe aria-pressed="true" aria-label="Alternar vibración al terminar">VIBRAR ON</button>';

        var contBtn = ov.querySelector('button[onclick*="stopRestTimer"], .rt-go');
        if (contBtn && contBtn.parentElement) {
          contBtn.parentElement.insertBefore(bar, contBtn);
        } else {
          sheet.appendChild(bar);
        }

        if (!ov.querySelector('button[onclick*="adjustRestTimer"]') && !ov.querySelector('[data-ux-timer-quick]')) {
          var qRow = document.createElement('div');
          qRow.className = 'ux-timer-controls';
          qRow.setAttribute('data-ux-timer-quick', '1');
          qRow.innerHTML =
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="-15">−15s</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="15">+15s</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="30">+30s</button>';
          bar.parentElement.insertBefore(qRow, bar);
          qRow.querySelectorAll('[data-ux-timer-adj]').forEach(function (qb) {
            qb.addEventListener('click', function (ev) {
              ev.stopPropagation();
              var delta = Number(qb.getAttribute('data-ux-timer-adj'));
              if (typeof window.adjustRestTimer === 'function') window.adjustRestTimer(delta);
            });
          });
        }

        bar.querySelector('[data-ux-timer-pause]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          togglePause();
        });
        bar.querySelector('[data-ux-timer-min]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          minimizeToBar();
        });
        bar.querySelector('[data-ux-timer-cancel]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          cancelExplicitly();
        });
        bar.querySelector('[data-ux-timer-vibe]').addEventListener('click', function (ev) {
          ev.stopPropagation();
          _vibeEnabled = !_vibeEnabled;
          var vb = ev.currentTarget;
          vb.setAttribute('aria-pressed', _vibeEnabled ? 'true' : 'false');
          vb.textContent = _vibeEnabled ? 'VIBRAR ON' : 'VIBRAR OFF';
        });
      }

      return { ov: ov, bar: bar };
    }

    var _vibeEnabled = true;
    var _minimized = false;
    var _lastAnnouncedSec = null;
    var _miniTickId = null;

    function ensureLiveRegion() {
      var lr = document.getElementById('uxRestLiveRegion');
      if (!lr && document.body) {
        lr = document.createElement('div');
        lr.id = 'uxRestLiveRegion';
        lr.className = 'sr-only';
        lr.setAttribute('role', 'status');
        lr.setAttribute('aria-live', 'polite');
        document.body.appendChild(lr);
      }
      return lr;
    }

    function announce(msg) {
      var lr = ensureLiveRegion();
      if (lr && msg) lr.textContent = msg;
    }

    function ensureMiniBar() {
      var mb = document.getElementById('uxRestMiniBar');
      if (!mb && document.body) {
        mb = document.createElement('div');
        mb.id = 'uxRestMiniBar';
        mb.className = 'ux-rest-minibar';
        mb.hidden = true;
        mb.setAttribute('role', 'region');
        mb.setAttribute('aria-label', 'Temporizador de descanso minimizado');
        mb.innerHTML =
          '<div class="ux-rest-minibar-meta">' +
            '<span class="ux-rest-minibar-time" data-ux-mini-time>0:00</span>' +
            '<span class="ux-rest-minibar-ex" data-ux-mini-ex>Descanso</span>' +
          '</div>' +
          '<div class="ux-rest-minibar-actions">' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="-15">−15s</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="15">+15s</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-adj="30">+30s</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-mini-pause>PAUSAR</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-timer-expand>EXPANDIR</button>' +
            '<button type="button" class="ux-timer-quick-btn" data-ux-mini-cancel aria-label="Cancelar descanso">✕</button>' +
          '</div>';
        document.body.appendChild(mb);

        mb.querySelectorAll('[data-ux-timer-adj]').forEach(function (qb) {
          qb.addEventListener('click', function () {
            var delta = Number(qb.getAttribute('data-ux-timer-adj'));
            if (typeof window.adjustRestTimer === 'function') window.adjustRestTimer(delta);
            updateMiniBar();
          });
        });
        mb.querySelector('[data-ux-mini-pause]').addEventListener('click', function () {
          togglePause();
          updateMiniBar();
        });
        mb.querySelector('[data-ux-timer-expand]').addEventListener('click', expandFromBar);
        mb.querySelector('[data-ux-mini-cancel]').addEventListener('click', cancelExplicitly);
      }
      return mb;
    }

    function hideMiniBar() {
      _minimized = false;
      if (_miniTickId) { clearInterval(_miniTickId); _miniTickId = null; }
      var mb = document.getElementById('uxRestMiniBar');
      if (mb) mb.hidden = true;
      if (document.body) document.body.classList.remove('ux-rest-mini-open');
    }

    function updateMiniBar() {
      var ctx = loadContext();
      if (!ctx || (!_minimized)) return;
      var mb = ensureMiniBar();
      if (!mb) return;
      var remSec = ctx.paused
        ? Math.ceil((Number(ctx.pausedRemainingMs) || 0) / 1000)
        : computeRemainingSeconds(ctx.endAt, Date.now());
      var tEl = mb.querySelector('[data-ux-mini-time]');
      var exEl = mb.querySelector('[data-ux-mini-ex]');
      var pEl = mb.querySelector('[data-ux-mini-pause]');
      if (tEl) tEl.textContent = formatCountdown(remSec);
      if (exEl) exEl.textContent = ctx.exerciseName || 'Descanso activo';
      if (pEl) pEl.textContent = ctx.paused ? 'REANUDAR' : 'PAUSAR';
      if (!ctx.paused && shouldAnnounceRemaining(remSec, _lastAnnouncedSec)) {
        _lastAnnouncedSec = remSec;
        if (remSec === 10) announce('Diez segundos restantes de descanso');
        else if (remSec === 0) {
          mb.classList.add('ux-timer-done-flash');
          if (_vibeEnabled) triggerSafeVibrate([120, 60, 120]);
          announce('Descanso completado');
        }
      }
      mb.hidden = false;
      if (document.body) document.body.classList.add('ux-rest-mini-open');
    }

    function minimizeToBar() {
      var ov = document.getElementById('restTimerOverlay');
      if (ov) ov.style.display = 'none';
      _minimized = true;
      updateMiniBar();
      if (!_miniTickId) _miniTickId = setInterval(updateMiniBar, 500);
    }

    function expandFromBar() {
      hideMiniBar();
      var ov = document.getElementById('restTimerOverlay');
      if (ov) ov.style.display = 'flex';
      paintContextAndControls(loadContext());
    }

    function paintContextAndControls(ctx) {
      var ui = ensureOverlayControls();
      if (!ui) return;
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
      if (ctx && ctx.paused) {
        var remSec = Math.ceil((Number(ctx.pausedRemainingMs) || 0) / 1000);
        var disp = ui.ov.querySelector('#restTimerDisp, #restDisplay, .rt-num');
        if (disp) disp.textContent = formatCountdown(remSec);
      }
    }

    function captureUiContext(extra) {
      var exEl = document.getElementById('restCurrentEx');
      var lastEl = document.getElementById('restLastSet');
      var nextEl = document.getElementById('nextActionHint');
      var activeCardTitle = document.querySelector('.active-set-ex-title');
      var endMs = Number(localStorage.getItem('vdsen_restEnd') || 0);
      var totalSec = Number(localStorage.getItem('vdsen_restTotal') || 0);
      var clientCtx = typeof window._uxClientCtx === 'function' ? window._uxClientCtx() : {};
      var planId = clientCtx.ACTIVE_PLAN_ID || (typeof window.ACTIVE_PLAN_ID !== 'undefined' ? window.ACTIVE_PLAN_ID : null);
      return Object.assign({
        planId: planId,
        endAt: endMs || null,
        total: totalSec || null,
        paused: false,
        pausedRemainingMs: 0,
        exerciseName: (exEl && exEl.textContent.trim()) || (activeCardTitle && activeCardTitle.textContent.trim()) || '',
        lastSetText: (lastEl && lastEl.textContent.trim()) || '',
        nextActionText: (nextEl && nextEl.textContent.trim()) || '',
        updatedAt: Date.now(),
      }, extra || {});
    }

    function togglePause() {
      var ctx = loadContext() || captureUiContext();
      if (!ctx) return;
      if (ctx.paused) {
        ctx = resumeState(ctx, Date.now());
        saveContext(ctx);
        try {
          if (ctx.endAt) localStorage.setItem('vdsen_restEnd', String(ctx.endAt));
          if (ctx.total) localStorage.setItem('vdsen_restTotal', String(ctx.total));
        } catch (_) {}
        if (typeof window._restTimer === 'undefined' || !window._restTimer) {
          // Re-activate native timer tick cleanly when resuming from paused reload
          var remSec = computeRemainingSeconds(ctx.endAt, Date.now());
          if (typeof window.resetRestTimer === 'function' && remSec > 0) {
            window.resetRestTimer(remSec);
          }
        }
      } else {
        ctx = pauseState(ctx, Date.now());
        saveContext(ctx);
        try { localStorage.removeItem('vdsen_restEnd'); } catch (_) {}
        try {
          if (window._restTimer) { clearInterval(window._restTimer); window._restTimer = null; }
        } catch (_) {}
      }
      paintContextAndControls(ctx);
    }

    function cancelExplicitly() {
      hideMiniBar();
      _lastAnnouncedSec = null;
      saveContext(null);
      if (typeof window.stopRestTimer === 'function') window.stopRestTimer();
      announce('Temporizador cancelado');
    }

    function wrapGlobals() {
      if (typeof window.startRestTimer === 'function' && !window.startRestTimer.__uxWrapped) {
        var origStart = window.startRestTimer;
        window.startRestTimer = function (seconds, lastSetKey) {
          hideMiniBar();
          _lastAnnouncedSec = null;
          var res = origStart.apply(this, arguments);
          var ctx = captureUiContext({ total: Number(seconds) || Number(localStorage.getItem('vdsen_restTotal')) || 90 });
          saveContext(ctx);
          paintContextAndControls(ctx);
          announce('Descanso iniciado: ' + formatCountdown(ctx.total || 90));
          return res;
        };
        window.startRestTimer.__uxWrapped = true;
      }

      if (typeof window.stopRestTimer === 'function' && !window.stopRestTimer.__uxWrapped) {
        var origStop = window.stopRestTimer;
        window.stopRestTimer = function () {
          hideMiniBar();
          saveContext(null);
          return origStop.apply(this, arguments);
        };
        window.stopRestTimer.__uxWrapped = true;
      }

      if (typeof window.adjustRestTimer === 'function' && !window.adjustRestTimer.__uxWrapped) {
        var origAdj = window.adjustRestTimer;
        window.adjustRestTimer = function (delta) {
          var ctx = loadContext();
          if (ctx && ctx.paused) {
            ctx = adjustState(ctx, delta, Date.now());
            saveContext(ctx);
            paintContextAndControls(ctx);
            return;
          }
          var res = origAdj.apply(this, arguments);
          var next = loadContext();
          if (next) {
            next.endAt = Number(localStorage.getItem('vdsen_restEnd') || next.endAt);
            next.total = Number(localStorage.getItem('vdsen_restTotal') || next.total);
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
          var ctx = captureUiContext({
            exerciseName: prev.exerciseName || '',
            setLabel: prev.setLabel || '',
            paused: false,
            pausedRemainingMs: 0,
            total: Number(seconds) || Number(localStorage.getItem('vdsen_restTotal')) || 90,
          });
          saveContext(ctx);
          paintContextAndControls(ctx);
          return res;
        };
        window.resetRestTimer.__uxWrapped = true;
      }
    }

    function restoreContextIfActive() {
      wrapGlobals();
      var ctx = loadContext();
      var ov = document.getElementById('restTimerOverlay');
      if (!ctx || !ov) return;
      // Clear stale context if plan switched and vdsen_restEnd was discarded cleanly (T123-C).
      var clientCtx = typeof window._uxClientCtx === 'function' ? window._uxClientCtx() : {};
      var curPlan = clientCtx.ACTIVE_PLAN_ID || (typeof window.ACTIVE_PLAN_ID !== 'undefined' ? window.ACTIVE_PLAN_ID : null);
      if (curPlan && ctx.planId && curPlan !== ctx.planId) {
        saveContext(null);
        return;
      }
      if (ctx.paused && ctx.pausedRemainingMs > 0) {
        ov.style.display = 'flex';
        paintContextAndControls(ctx);
        return;
      }
      if (ctx.endAt && ctx.endAt > Date.now() && localStorage.getItem('vdsen_restEnd')) {
        var rem = computeRemainingSeconds(ctx.endAt, Date.now());
        if (rem > 0) {
          var exEl = document.getElementById('restCurrentEx');
          var lastEl = document.getElementById('restLastSet');
          if (exEl && !exEl.textContent.trim() && ctx.exerciseName) exEl.textContent = ctx.exerciseName;
          if (lastEl && !lastEl.textContent.trim() && ctx.lastSetText) lastEl.textContent = ctx.lastSetText;
          paintContextAndControls(ctx);
        }
      }
    }

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') restoreContextIfActive();
    });
    window.addEventListener('pageshow', restoreContextIfActive);
    window.addEventListener('fbReady', function () {
      wrapGlobals();
      setTimeout(restoreContextIfActive, 180);
      setTimeout(restoreContextIfActive, 800);
    });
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
      minimizeToBar: minimizeToBar,
      expandFromBar: expandFromBar,
      restoreContextIfActive: restoreContextIfActive,
    };
  }

  installRuntime();

  return {
    CTX_KEY: CTX_KEY,
    computeRemainingSeconds: computeRemainingSeconds,
    pauseState: pauseState,
    resumeState: resumeState,
    adjustState: adjustState,
    formatCountdown: formatCountdown,
    shouldAnnounceRemaining: shouldAnnounceRemaining,
    triggerSafeVibrate: triggerSafeVibrate,
  };
});
