/* VDSEN Advisory Renewal Form UX Module (T978)
 * Strictly observes T897 client boundary: anonymous fragment-token form only.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_RENEWAL_UX = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var PHOTO_GUIDE_ITEMS = [
    '3 ángulos requeridos: frente, perfil lateral y espalda (cuerpo completo visible).',
    'Iluminación uniforme frontal sin contraluz ni sombras duras; fondo despejado.',
    'Postura relajada natural (misma hora en ayunas o condición comparable al bloque anterior).',
    'Por seguridad de tu enlace anónimo, las fotos se envían por el canal directo con tu coach y él las adjunta a tu expediente clínico.',
  ];

  function countAnsweredFields(answersMap) {
    var total = 14;
    var map = answersMap || {};
    var answered = 0;
    for (var k in map) {
      if (Object.prototype.hasOwnProperty.call(map, k)) {
        if (String(map[k] == null ? '' : map[k]).trim().length > 0) answered++;
      }
    }
    var capped = Math.min(total, answered);
    var percent = Math.round((capped / total) * 100);
    return { answered: capped, total: total, percent: percent };
  }

  function formatRenewalStatusNotice(kind) {
    if (kind === 'expired') return 'Este enlace superó su fecha límite. Pide un nuevo enlace de renovación a tu coach.';
    if (kind === 'revoked') return 'Este enlace fue revocado por tu coach para proteger tu ficha. Solicita uno vigente.';
    if (kind === 'used') return 'Ya recibimos esta ficha de renovación. No necesitas reenviarla.';
    return 'Abre el enlace completo exacto que te compartió tu coach (token inválido o incompleto).';
  }

  function computeRenewalStep(answered, total, submitted) {
    var labels = ['1. Guía fotos', '2. Cuestionario', '3. Envío'];
    if (submitted) return { step: 3, labels: labels };
    var a = Math.max(0, Number(answered) || 0);
    var t = Math.max(1, Number(total) || 14);
    if (a >= t) return { step: 3, labels: labels };
    if (a > 0) return { step: 2, labels: labels };
    return { step: 1, labels: labels };
  }

  function validateRenewalFieldInline(value, required) {
    if (!required) return { valid: true, message: '' };
    var txt = String(value == null ? '' : value).trim();
    if (!txt) return { valid: false, message: 'Campo recomendado antes de enviar tu ficha.' };
    return { valid: true, message: '' };
  }

  function summarizeRequiredReadiness(fields) {
    var list = Array.isArray(fields) ? fields : [];
    var total = list.length;
    var ready = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].ready) ready++;
    }
    var pending = Math.max(0, total - ready);
    var percent = total > 0 ? Math.round((ready / total) * 100) : 100;
    return { ready: ready, pending: pending, total: total, percent: percent };
  }

  function summarizeSelectedFileMeta(file, maxBytes) {
    var limit = Number(maxBytes) > 0 ? Number(maxBytes) : (8 * 1024 * 1024);
    var rawName = (file && file.name) ? String(file.name) : 'archivo';
    var displayName = rawName.length > 32 ? (rawName.slice(0, 29) + '...') : rawName;
    var sizeBytes = Math.max(0, Number(file && file.size) || 0);
    var sizeLabel = sizeBytes >= 1024 * 1024
      ? ((sizeBytes / (1024 * 1024)).toFixed(2) + ' MB')
      : (Math.max(1, Math.round(sizeBytes / 1024)) + ' KB');
    var oversizeWarning = sizeBytes > limit;
    return {
      name: rawName,
      displayName: displayName,
      sizeBytes: sizeBytes,
      sizeLabel: sizeLabel,
      oversizeWarning: oversizeWarning,
      warningText: oversizeWarning ? 'Archivo > 8 MB: puede tardar más en enviarse (solo informativo).' : '',
    };
  }

  function installRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenRenewalUxInstalled) return;
    window.__vdsenRenewalUxInstalled = true;

    var _dirty = false;
    var _submitted = false;
    var _submitting = false;

    function injectUpfrontGuides() {
      var formView = document.getElementById('formView');
      if (!formView) return;

      if (!document.getElementById('uxRenewalPhotosGuide')) {
        var box = document.createElement('section');
        box.id = 'uxRenewalPhotosGuide';
        box.className = 'ux-renewal-photos';
        box.setAttribute('aria-label', 'Instrucciones obligatorias de fotografías');
        box.innerHTML =
          '<h2>Fotografías de reevaluación obligatorias</h2>' +
          '<p style="font-size:13px;line-height:1.45;color:#B8B8B0;margin:0 0 8px">' +
            'Prepara tus fotografías antes de concluir tu renovación para evaluar el bloque con precisión:' +
          '</p>' +
          '<div class="ux-renewal-angles" aria-label="Ángulos requeridos">' +
            '<div class="ux-angle-card"><strong>1. Frente</strong><span>Cuerpo completo, postura relajada</span></div>' +
            '<div class="ux-angle-card"><strong>2. Perfil lateral</strong><span>Mismo ángulo e iluminación uniforme</span></div>' +
            '<div class="ux-angle-card"><strong>3. Espalda</strong><span>Sin contraluz ni sombras duras</span></div>' +
          '</div>' +
          '<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.5;color:#F4F4F0">' +
            PHOTO_GUIDE_ITEMS.map(function (it) { return '<li style="margin-bottom:4px">' + it + '</li>'; }).join('') +
          '</ul>';

        var form = formView.querySelector('form') || document.getElementById('renewalForm');
        if (form && form.parentElement) form.parentElement.insertBefore(box, form);
        else formView.insertBefore(box, formView.firstChild);
      }

      if (!document.getElementById('uxRenewalProgress')) {
        var prog = document.createElement('div');
        prog.id = 'uxRenewalProgress';
        prog.className = 'ux-renewal-progress';
        prog.setAttribute('role', 'status');
        prog.setAttribute('aria-live', 'polite');
        prog.innerHTML =
          '<div class="ux-renewal-steps" data-ux-renewal-steps>' +
            '<span class="ux-step-pill" data-ux-step="1" aria-current="step">1. Guía fotos</span>' +
            '<span class="ux-step-pill" data-ux-step="2">2. Cuestionario</span>' +
            '<span class="ux-step-pill" data-ux-step="3">3. Envío</span>' +
          '</div>' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;color:#F4F4F0">' +
            '<span>Progreso de ficha</span><span data-ux-prog-txt>0 / 14 respondidas</span>' +
          '</div>' +
          '<div class="ux-progress-track"><div class="ux-progress-fill" data-ux-prog-fill style="width:0%"></div></div>';
        var guide = document.getElementById('uxRenewalPhotosGuide');
        if (guide && guide.parentElement) guide.parentElement.insertBefore(prog, guide.nextSibling);
      }

      if (!document.getElementById('uxRenewalFeedback')) {
        var fb = document.createElement('div');
        fb.id = 'uxRenewalFeedback';
        fb.className = 'ux-renewal-feedback';
        fb.hidden = true;
        fb.setAttribute('role', 'status');
        fb.setAttribute('aria-live', 'polite');
        fb.setAttribute('data-ux-renewal-feedback', '1');
        var progEl = document.getElementById('uxRenewalProgress');
        if (progEl && progEl.parentElement) progEl.parentElement.insertBefore(fb, progEl.nextSibling);
      }

      if (!document.getElementById('uxRenewalReadiness')) {
        var rd = document.createElement('div');
        rd.id = 'uxRenewalReadiness';
        rd.className = 'ux-renewal-readiness';
        rd.innerHTML =
          '<span data-ux-rd-txt>Listos: 0 / 0 · Pendientes: 0</span>' +
          '<button type="button" class="ux-jump-pending-btn" data-ux-jump-pending hidden>Ir al primer pendiente</button>';
        var anchor = document.getElementById('uxRenewalFeedback') || document.getElementById('uxRenewalProgress');
        if (anchor && anchor.parentElement) anchor.parentElement.insertBefore(rd, anchor.nextSibling);
      }
    }

    function updateFeedback(kind, msg) {
      var fb = document.getElementById('uxRenewalFeedback');
      if (!fb) return;
      if (!msg) {
        fb.hidden = true;
        fb.textContent = '';
        fb.removeAttribute('data-ux-fb-kind');
        return;
      }
      fb.setAttribute('data-ux-fb-kind', kind || 'info');
      fb.textContent = msg;
      fb.hidden = false;
    }

    var _firstPendingEl = null;

    function updateProgress() {
      var form = document.getElementById('formView');
      if (!form) return;
      var answers = {};
      var fields = form.querySelectorAll('textarea, input, select, [data-field]');
      for (var i = 0; i < fields.length; i++) {
        var el = fields[i];
        var key = el.getAttribute('name') || el.getAttribute('data-field') || el.id || ('f_' + i);
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT') {
          if (String(el.value || '').trim()) answers[key] = el.value;
        }
      }
      var pressed = form.querySelectorAll('[aria-pressed="true"], .on[data-val], .opt.on');
      for (var j = 0; j < pressed.length; j++) {
        var groupKey =
          pressed[j].getAttribute('data-key') ||
          pressed[j].getAttribute('data-q') ||
          (pressed[j].parentElement && pressed[j].parentElement.getAttribute('data-q')) ||
          ('p_' + j);
        answers[groupKey] = '1';
      }

      var stats = countAnsweredFields(answers);
      var stepInfo = computeRenewalStep(stats.answered, stats.total, _submitted);
      var txtEl = document.querySelector('[data-ux-prog-txt]');
      var fillEl = document.querySelector('[data-ux-prog-fill]');
      if (txtEl) txtEl.textContent = stats.answered + ' / ' + stats.total + ' respondidas (' + stats.percent + '%)';
      if (fillEl) fillEl.style.width = stats.percent + '%';
      document.querySelectorAll('[data-ux-step]').forEach(function (sp) {
        var idx = Number(sp.getAttribute('data-ux-step'));
        if (idx === stepInfo.step) sp.setAttribute('aria-current', 'step');
        else sp.removeAttribute('aria-current');
        sp.setAttribute('data-ux-step-done', idx < stepInfo.step ? '1' : '0');
      });

      // Readiness summary over [required] controls, or question blocks when fields omit required attribute
      var reqEls = Array.prototype.slice.call(form.querySelectorAll('input[required], textarea[required], select[required]'));
      var readinessList = [];
      _firstPendingEl = null;
      if (reqEls.length) {
        for (var r = 0; r < reqEls.length; r++) {
          var isR = String(reqEls[r].value || '').trim().length > 0;
          readinessList.push({ ready: isR });
          if (!isR && !_firstPendingEl) _firstPendingEl = reqEls[r];
        }
      } else {
        var qEls = form.querySelectorAll('textarea, input:not([type="file"]), select, .chips');
        for (var q = 0; q < qEls.length; q++) {
          var qe = qEls[q];
          var qReady = qe.classList.contains('chips')
            ? !!qe.querySelector('[aria-pressed="true"]')
            : String(qe.value || '').trim().length > 0;
          readinessList.push({ ready: qReady });
          if (!qReady && !_firstPendingEl) {
            _firstPendingEl = qe.classList.contains('chips') ? (qe.querySelector('button') || qe) : qe;
          }
        }
      }
      var rdStats = summarizeRequiredReadiness(readinessList);
      var rdTxt = document.querySelector('[data-ux-rd-txt]');
      var jumpBtn = document.querySelector('[data-ux-jump-pending]');
      if (rdTxt) rdTxt.textContent = 'Listos: ' + rdStats.ready + ' / ' + rdStats.total + ' · Pendientes: ' + rdStats.pending;
      if (jumpBtn) jumpBtn.hidden = rdStats.pending === 0 || !_firstPendingEl;

      if (stats.answered > 0) _dirty = true;
    }

    function guardSubmitDoubleClick() {
      var host = document.getElementById('renewalForm') || document.getElementById('formView');
      if (!host || host.dataset.uxWired) return;
      host.dataset.uxWired = '1';
      var markSubmitting = function () {
        if (_submitting) return;
        _submitting = true;
        updateFeedback('loading', 'Enviando ficha de renovación…');
        setTimeout(function () {
          var doneEl = document.getElementById('done');
          var errEl = document.getElementById('err');
          if (doneEl && !doneEl.hidden && getComputedStyle(doneEl).display !== 'none') {
            _submitted = true;
            _dirty = false;
            updateFeedback('ok', 'Ficha enviada correctamente.');
            updateProgress();
          } else if (errEl && (errEl.textContent || '').trim()) {
            updateFeedback('error', errEl.textContent.trim());
          } else {
            updateFeedback('', '');
          }
          _submitting = false;
        }, 1200);
      };
      host.addEventListener('submit', markSubmitting);
      var sendBtn = document.getElementById('send');
      if (sendBtn) sendBtn.addEventListener('click', markSubmitting);
      host.addEventListener('input', function (ev) {
        updateProgress();
        var tgt = ev.target;
        if (tgt && tgt.classList && tgt.classList.contains('ux-field-warn')) {
          var res = validateRenewalFieldInline(tgt.value, tgt.hasAttribute('required'));
          if (res.valid) {
            tgt.classList.remove('ux-field-warn');
            var next = tgt.nextElementSibling;
            if (next && next.classList.contains('ux-inline-hint')) next.remove();
          }
        }
      });
      host.addEventListener('focusout', function (ev) {
        var tgt = ev.target;
        if (!tgt || !tgt.matches || !tgt.matches('input[required], textarea[required]')) return;
        var res = validateRenewalFieldInline(tgt.value, true);
        var next = tgt.nextElementSibling;
        if (!res.valid) {
          tgt.classList.add('ux-field-warn');
          if (!next || !next.classList.contains('ux-inline-hint')) {
            var hint = document.createElement('div');
            hint.className = 'ux-inline-hint';
            hint.textContent = res.message;
            tgt.insertAdjacentElement('afterend', hint);
          }
        } else {
          tgt.classList.remove('ux-field-warn');
          if (next && next.classList.contains('ux-inline-hint')) next.remove();
        }
      });
      host.addEventListener('click', function () { setTimeout(updateProgress, 10); });
      var errEl = document.getElementById('err');
      if (errEl && typeof MutationObserver !== 'undefined') {
        new MutationObserver(function () {
          var txt = (errEl.textContent || '').trim();
          if (txt) updateFeedback('error', txt);
        }).observe(errEl, { childList: true, characterData: true, subtree: true });
      }
      var jumpBtn = document.querySelector('[data-ux-jump-pending]');
      if (jumpBtn && !jumpBtn.dataset.uxBound) {
        jumpBtn.dataset.uxBound = '1';
        jumpBtn.addEventListener('click', function () {
          if (!_firstPendingEl) return;
          var rm = false;
          try { rm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
          try { _firstPendingEl.scrollIntoView({ behavior: rm ? 'auto' : 'smooth', block: 'center' }); } catch (_) {}
          try { _firstPendingEl.focus(); } catch (_) {}
        });
      }
      if (!document.body.dataset.uxFileMetaBound) {
        document.body.dataset.uxFileMetaBound = '1';
        document.addEventListener('change', function (ev) {
          var inp = ev.target;
          if (!inp || inp.tagName !== 'INPUT' || inp.type !== 'file') return;
          var next = inp.nextElementSibling && inp.nextElementSibling.classList.contains('ux-file-meta-list')
            ? inp.nextElementSibling
            : null;
          var files = Array.prototype.slice.call(inp.files || []);
          if (!files.length) {
            if (next) next.remove();
            return;
          }
          if (!next) {
            next = document.createElement('div');
            next.className = 'ux-file-meta-list';
            inp.insertAdjacentElement('afterend', next);
          }
          next.innerHTML = '';
          files.forEach(function (f) {
            var meta = summarizeSelectedFileMeta(f);
            var row = document.createElement('div');
            row.className = 'ux-file-meta-item' + (meta.oversizeWarning ? ' ux-file-meta-warn' : '');
            row.textContent = meta.displayName + ' · ' + meta.sizeLabel + (meta.warningText ? (' · ' + meta.warningText) : '');
            next.appendChild(row);
          });
        });
      }
      window.addEventListener('offline', function () { updateFeedback('offline', 'Sin conexión · revisa tu internet antes de enviar.'); });
      window.addEventListener('online', function () { updateFeedback('ok', 'Conexión restablecida · ya puedes enviar.'); });
    }

    window.addEventListener('beforeunload', function (ev) {
      if (_dirty && !_submitted) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });

    function boot() {
      injectUpfrontGuides();
      guardSubmitDoubleClick();
      updateProgress();
      var fv = document.getElementById('formView');
      if (fv && !fv.dataset.uxProgObs && typeof MutationObserver !== 'undefined') {
        fv.dataset.uxProgObs = '1';
        var pt = null;
        new MutationObserver(function (mutations) {
          var onlyUx = mutations.every(function (m) {
            return m.target && m.target.closest && (m.target.closest('#uxRenewalReadiness') || m.target.closest('#uxRenewalProgress') || m.target.closest('#uxRenewalFeedback'));
          });
          if (onlyUx || pt) return;
          pt = setTimeout(function () { pt = null; updateProgress(); }, 0);
        }).observe(fv, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
      }
    }

    if (document.readyState !== 'loading') setTimeout(boot, 120);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 120); });
  }

  installRuntime();

  return {
    PHOTO_GUIDE_ITEMS: PHOTO_GUIDE_ITEMS,
    countAnsweredFields: countAnsweredFields,
    formatRenewalStatusNotice: formatRenewalStatusNotice,
    computeRenewalStep: computeRenewalStep,
    validateRenewalFieldInline: validateRenewalFieldInline,
    summarizeRequiredReadiness: summarizeRequiredReadiness,
    summarizeSelectedFileMeta: summarizeSelectedFileMeta,
  };
});
