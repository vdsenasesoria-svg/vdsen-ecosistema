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
          '<p style="font-size:13px;line-height:1.45;color:#B0B0A8;margin:0 0 8px">' +
            'Prepara tus fotografías antes de concluir tu renovación para evaluar el bloque con precisión:' +
          '</p>' +
          '<ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.5;color:#F4F4F0">' +
            PHOTO_GUIDE_ITEMS.map(function (it) { return '<li style="margin-bottom:4px">' + it + '</li>'; }).join('') +
          '</ul>' +
          '<div class="ux-renewal-delivery">' +
            '<strong>Entrega privada paso a paso:</strong> ' +
            '1) Toma tus fotos de frente, perfil y espalda con luz frontal uniforme. ' +
            '2) Envíalas por el chat privado directo con tu coach (esta ficha anónima no sube imágenes por seguridad). ' +
            '3) Completa al menos un campo abajo y pulsa <em>Enviar ficha a mi coach</em>.' +
          '</div>';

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
          '<div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;color:#F4F4F0">' +
            '<span>Progreso de ficha</span><span data-ux-prog-txt>0 / 14 respondidas</span>' +
          '</div>' +
          '<div class="ux-progress-track"><div class="ux-progress-fill" data-ux-prog-fill style="width:0%"></div></div>';
        var guide = document.getElementById('uxRenewalPhotosGuide');
        if (guide && guide.parentElement) guide.parentElement.insertBefore(prog, guide.nextSibling);
      }
    }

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
      var txtEl = document.querySelector('[data-ux-prog-txt]');
      var fillEl = document.querySelector('[data-ux-prog-fill]');
      if (txtEl) txtEl.textContent = stats.answered + ' / ' + stats.total + ' respondidas (' + stats.percent + '%)';
      if (fillEl) fillEl.style.width = stats.percent + '%';
      if (stats.answered > 0) _dirty = true;
    }

    function guardSubmitDoubleClick() {
      var host = document.getElementById('renewalForm') || document.getElementById('formView');
      if (!host || host.dataset.uxWired) return;
      host.dataset.uxWired = '1';
      var markSubmitting = function () {
        if (_submitting) return;
        _submitting = true;
        setTimeout(function () {
          var doneEl = document.getElementById('done');
          if (doneEl && !doneEl.hidden && getComputedStyle(doneEl).display !== 'none') {
            _submitted = true;
            _dirty = false;
          }
          _submitting = false;
        }, 1200);
      };
      host.addEventListener('submit', markSubmitting);
      var sendBtn = document.getElementById('send');
      if (sendBtn) sendBtn.addEventListener('click', markSubmitting);
      host.addEventListener('input', updateProgress);
      host.addEventListener('click', function () { setTimeout(updateProgress, 10); });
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
    }

    if (document.readyState !== 'loading') setTimeout(boot, 120);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(boot, 120); });
  }

  installRuntime();

  return {
    PHOTO_GUIDE_ITEMS: PHOTO_GUIDE_ITEMS,
    countAnsweredFields: countAnsweredFields,
    formatRenewalStatusNotice: formatRenewalStatusNotice,
  };
});
