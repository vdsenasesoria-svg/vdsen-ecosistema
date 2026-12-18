/* VDSEN Coach Expediente & Clinical Photo Intake UX Module (T977, T978)
 * Strictly decoupled from Claude's coach-client-list logic and client list/identity state.
 * Preserves all T897 static security boundaries using object URLs only.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_COACH_PHOTO_UX = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function formatFileSize(bytes) {
    var b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
    return Math.max(1, Math.round(b / 1024)) + ' KB';
  }

  function summarizePhotoMeta(file, width, height) {
    var name = (file && file.name) ? String(file.name) : 'imagen';
    var size = (file && typeof file.size === 'number') ? file.size : 0;
    var type = (file && file.type) ? String(file.type) : 'image/jpeg';
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    return {
      name: name,
      sizeBytes: size,
      sizeLabel: formatFileSize(size),
      type: type,
      dimensions: w && h ? (w + '×' + h + ' px') : 'Pendiente de lectura',
    };
  }

  function computeLightboxZoom(currentZoom, action) {
    var z = Number(currentZoom) || 1;
    if (action === 'in') return Math.min(3, +(z + 0.5).toFixed(1));
    if (action === 'out') return Math.max(1, +(z - 0.5).toFixed(1));
    if (action === 'reset') return 1;
    return z >= 2 ? 1 : 2;
  }

  function stepLightboxIndex(currentIdx, total, delta) {
    var len = Math.max(1, Number(total) || 1);
    var cur = Number(currentIdx) || 0;
    var step = Number(delta) || 0;
    return ((cur + step) % len + len) % len;
  }

  function formatCoachFilterCount(visibleCount, totalCount) {
    var v = Math.max(0, Number(visibleCount) || 0);
    var t = Math.max(0, Number(totalCount) || 0);
    return 'Mostrando ' + v + ' de ' + t + ' clientes';
  }

  function shouldShowCoachEmptySearch(visibleCount, totalCount, query) {
    var v = Math.max(0, Number(visibleCount) || 0);
    var t = Math.max(0, Number(totalCount) || 0);
    var q = String(query == null ? '' : query).trim();
    return v === 0 && (t > 0 || q.length > 0);
  }

  function openLightbox(srcUrl, caption, galleryItems, startIndex) {
    if (typeof document === 'undefined' || !srcUrl) return null;
    var existing = document.getElementById('uxPhotoLightbox');
    if (existing) existing.remove();
    var prevFocus = document.activeElement;

    var items = Array.isArray(galleryItems) && galleryItems.length
      ? galleryItems.map(function (it) { return { src: it.src, caption: it.caption || 'Fotografía de evaluación clínica' }; })
      : [{ src: srcUrl, caption: caption || 'Vista clínica de evaluación' }];
    var idx = Math.max(0, Math.min(items.length - 1, Number(startIndex) || 0));
    var zoom = 1;
    var ov = document.createElement('div');
    ov.id = 'uxPhotoLightbox';
    ov.className = 'ux-photo-lightbox';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.setAttribute('aria-label', 'Inspección clínica de fotografía');

    var navHtml = items.length > 1
      ? '<button type="button" data-ux-lb-prev aria-label="Fotografía anterior">◀ Anterior</button>' +
        '<button type="button" data-ux-lb-next aria-label="Siguiente fotografía">Siguiente ▶</button>'
      : '';
    ov.innerHTML =
      '<div style="display:flex;align-items:center;gap:10px;justify-content:center;flex-wrap:wrap">' +
        '<div style="color:#F4F4F0;font-size:13px;font-weight:700;text-align:center" data-ux-lb-cap></div>' +
        (items.length > 1 ? '<span class="ux-lb-count" data-ux-lb-count></span>' : '') +
      '</div>' +
      '<div style="overflow:auto;max-width:100%;max-height:76vh;display:flex;align-items:center;justify-content:center">' +
        '<img alt="Fotografía de evaluación clínica" style="transform:scale(1)" />' +
      '</div>' +
      '<div class="ux-photo-lightbox-bar">' +
        navHtml +
        '<button type="button" data-ux-lb-zoom="out">− Alejar</button>' +
        '<button type="button" data-ux-lb-zoom="toggle" aria-pressed="false">Zoom 1x / 2x</button>' +
        '<button type="button" data-ux-lb-zoom="in">+ Acercar</button>' +
        '<button type="button" data-ux-lb-close>Cerrar</button>' +
      '</div>';

    var img = ov.querySelector('img');
    var capEl = ov.querySelector('[data-ux-lb-cap]');
    var cntEl = ov.querySelector('[data-ux-lb-count]');

    function paintSlide() {
      var cur = items[idx] || items[0];
      img.src = cur.src;
      capEl.textContent = cur.caption;
      if (cntEl) cntEl.textContent = (idx + 1) + ' / ' + items.length;
    }

    function updateZoom(action) {
      zoom = computeLightboxZoom(zoom, action);
      img.style.transform = 'scale(' + zoom + ')';
      var tBtn = ov.querySelector('[data-ux-lb-zoom="toggle"]');
      if (tBtn) {
        tBtn.textContent = 'Zoom ' + zoom + 'x';
        tBtn.setAttribute('aria-pressed', zoom > 1 ? 'true' : 'false');
      }
    }

    function stepSlide(delta) {
      if (items.length <= 1) return;
      idx = stepLightboxIndex(idx, items.length, delta);
      updateZoom('reset');
      paintSlide();
    }

    paintSlide();

    ov.querySelectorAll('[data-ux-lb-zoom]').forEach(function (b) {
      b.addEventListener('click', function () { updateZoom(b.getAttribute('data-ux-lb-zoom')); });
    });
    var prevBtn = ov.querySelector('[data-ux-lb-prev]');
    var nextBtn = ov.querySelector('[data-ux-lb-next]');
    if (prevBtn) prevBtn.addEventListener('click', function () { stepSlide(-1); });
    if (nextBtn) nextBtn.addEventListener('click', function () { stepSlide(1); });

    function close() {
      document.removeEventListener('keydown', onKey, true);
      ov.remove();
      if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
        try { prevFocus.focus(); } catch (_) {}
      }
    }
    function onKey(ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close();
        return;
      }
      if (ev.key === 'ArrowLeft' && items.length > 1) {
        ev.preventDefault();
        stepSlide(-1);
        return;
      }
      if (ev.key === 'ArrowRight' && items.length > 1) {
        ev.preventDefault();
        stepSlide(1);
        return;
      }
      if (ev.key === 'Tab') {
        var btns = ov.querySelectorAll('button:not([disabled])');
        if (!btns.length) return;
        var first = btns[0];
        var last = btns[btns.length - 1];
        if (ev.shiftKey && (document.activeElement === first || !ov.contains(document.activeElement))) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    }
    ov.querySelector('[data-ux-lb-close]').addEventListener('click', close);
    ov.addEventListener('click', function (ev) { if (ev.target === ov) close(); });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(ov);
    try { ov.querySelector('[data-ux-lb-close]').focus(); } catch (_) {}
    return ov;
  }

  function renderPreUploadPreview(hostEl, fileList, progressInfo) {
    if (typeof document === 'undefined' || !hostEl) return;
    var old = hostEl.querySelector('[data-ux-previews]');
    if (old) old.remove();
    var files = Array.from(fileList || []);
    if (!files.length) return;

    var wrap = document.createElement('div');
    wrap.setAttribute('data-ux-previews', '1');
    wrap.innerHTML =
      '<div style="font-size:12px;font-weight:700;color:#F4F4F0;margin-top:8px" data-ux-upload-status></div>' +
      '<div class="ux-photo-preview-grid"></div>';

    var stEl = wrap.querySelector('[data-ux-upload-status]');
    stEl.textContent = progressInfo || (files.length + ' archivo(s) listos para compresión segura (<500 KB c/u)');

    var grid = wrap.querySelector('.ux-photo-preview-grid');
    files.forEach(function (file, idx) {
      var card = document.createElement('div');
      card.className = 'ux-photo-preview-card';
      var meta = summarizePhotoMeta(file);
      var objUrl = null;
      try { objUrl = URL.createObjectURL(file); } catch (_) {}
      var img = document.createElement('img');
      img.alt = 'Vista previa ' + meta.name;
      if (objUrl) {
        img.src = objUrl;
        img.addEventListener('load', function () {
          meta = summarizePhotoMeta(file, img.naturalWidth, img.naturalHeight);
          var cap = card.querySelector('[data-ux-pmeta]');
          if (cap) cap.textContent = meta.sizeLabel + ' · ' + meta.dimensions;
          try { URL.revokeObjectURL(objUrl); } catch (_) {}
        });
      }
      var cap = document.createElement('div');
      cap.setAttribute('data-ux-pmeta', '1');
      cap.textContent = '#' + (idx + 1) + ' · ' + meta.sizeLabel;
      card.appendChild(img);
      card.appendChild(cap);
      grid.appendChild(card);
    });
    hostEl.appendChild(wrap);
  }

  function isEditableTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = String(el.tagName).toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el.isContentEditable;
  }

  function pickVisibleCoachSearch(candidates) {
    var list = Array.isArray(candidates) ? candidates : [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (item && item.visible && typeof item.focus === 'function') return item;
    }
    return null;
  }

  function shouldClearSearchOnEscape(key, targetId, currentValue) {
    if (key !== 'Escape') return false;
    if (targetId !== 'inicioQuickSearch' && targetId !== 'clientSearchInput') return false;
    return String(currentValue == null ? '' : currentValue).length > 0;
  }

  function shouldShowBackToTop(scrollY, threshold) {
    var y = Number(scrollY) || 0;
    var lim = Number(threshold) > 0 ? Number(threshold) : 600;
    return y > lim;
  }

  function formatCoachNetworkState(isOnline, wasOffline) {
    if (isOnline === false) {
      return { visible: true, state: 'offline', text: 'Sin conexión · lectura en caché local' };
    }
    if (wasOffline) {
      return { visible: true, state: 'online', text: 'Conexión restablecida' };
    }
    return { visible: false, state: 'online', text: '' };
  }

  function installCoachModalUx() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenCoachUxInstalled) return;
    window.__vdsenCoachUxInstalled = true;

    function normalizeClientModalLayout() {
      var modal = document.getElementById('clientModal');
      if (!modal || getComputedStyle(modal).display === 'none') return;

      // Ensure quick-switcher pill strip wraps cleanly on mobile instead of clipping siblings horizontally.
      var pills = modal.querySelectorAll('button[onclick*="showClientDetail"]');
      if (pills.length > 0 && pills[0].parentElement) {
        var strip = pills[0].parentElement;
        strip.classList.add('client-quick-pills');
        strip.setAttribute('data-ux-quick-pills', '1');
        strip.style.setProperty('display', 'flex', 'important');
        strip.style.setProperty('flex-wrap', 'wrap', 'important');
        strip.style.setProperty('overflow-x', 'visible', 'important');
      }

      // Ensure tablist wraps comfortably on mobile (<640px) so all tabs fit inside viewport.
      var firstTab = document.getElementById('ctab_ficha') || modal.querySelector('.vdsen-tab-btn');
      if (firstTab && firstTab.parentElement) {
        var tBar = firstTab.parentElement;
        tBar.classList.add('client-tabs-bar');
        tBar.style.setProperty('display', 'flex', 'important');
        tBar.style.setProperty('flex-wrap', 'wrap', 'important');
        tBar.style.setProperty('overflow-x', 'visible', 'important');
      }
    }

    // Observe async renders inside #clientModal so wrapped layout & touch targets hold even after async reloads
    function ensureModalObserver() {
      var modal = document.getElementById('clientModal');
      if (modal && !modal.dataset.uxObserved && typeof MutationObserver !== 'undefined') {
        modal.dataset.uxObserved = '1';
        var tid = null;
        new MutationObserver(function () {
          if (tid) return;
          tid = setTimeout(function () { tid = null; normalizeClientModalLayout(); }, 0);
        }).observe(modal, { childList: true, subtree: true });
      }
    }

    function ensureCoachIconLabels() {
      var btns = document.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.getAttribute('aria-label')) continue;
        var txt = (b.textContent || '').trim();
        if (txt === '✕' || txt === '×') b.setAttribute('aria-label', 'Cerrar');
        else if (txt === '◀') b.setAttribute('aria-label', 'Cliente anterior');
        else if (txt === '▶') b.setAttribute('aria-label', 'Siguiente cliente');
        else if (txt === '...' || txt === '⋯') b.setAttribute('aria-label', 'Más acciones');
      }
    }

    // Keyboard shortcuts: Escape clears active Coach search; '/' focuses visible search; Alt+1..4 switches client tabs
    document.addEventListener('keydown', function (ev) {
      var tgt = ev.target;
      if (shouldClearSearchOnEscape(ev.key, tgt && tgt.id, tgt && tgt.value)) {
        ev.preventDefault();
        tgt.value = '';
        try { tgt.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
        return;
      }
      if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (isEditableTarget(ev.target)) return;
        var clientInp = document.getElementById('clientSearchInput');
        var inicioInp = document.getElementById('inicioQuickSearch');
        var list = [clientInp, inicioInp].filter(Boolean).map(function (el) {
          var cs = getComputedStyle(el);
          return {
            el: el,
            visible: cs.display !== 'none' && cs.visibility !== 'hidden' && (el.offsetParent !== null || cs.position === 'fixed'),
            focus: function () { el.focus(); try { el.select(); } catch (_) {} },
          };
        });
        var chosen = pickVisibleCoachSearch(list);
        if (chosen) {
          ev.preventDefault();
          chosen.focus();
        }
        return;
      }
      if (!ev.altKey || isEditableTarget(ev.target)) return;
      var modal = document.getElementById('clientModal');
      if (!modal || getComputedStyle(modal).display === 'none') return;
      var map = { '1': 'ficha', '2': 'plan', '3': 'seguimiento', '4': 'monitor' };
      var tab = map[ev.key];
      if (tab && typeof window._switchClientTab === 'function') {
        ev.preventDefault();
        window._switchClientTab(tab);
      }
    });

    // Attach clinical zoom (and multi-photo navigation) on rendered evaluation photos inside #advisoryRenewalBlock / modal
    document.addEventListener('click', function (ev) {
      var target = ev.target;
      var box = target && target.tagName === 'IMG' && target.closest('#advisoryRenewalBlock, [data-photo-box], [data-old]');
      if (box) {
        ev.preventDefault();
        var imgs = Array.prototype.slice.call(box.querySelectorAll('img')).filter(function (im) { return !!im.src; });
        var gallery = imgs.map(function (im) { return { src: im.src, caption: im.alt || 'Fotografía de seguimiento clínico' }; });
        var startIdx = Math.max(0, imgs.indexOf(target));
        openLightbox(target.src, target.alt || 'Fotografía de seguimiento clínico', gallery, startIdx);
      }
    });

    // Hook showClientDetail non-invasively (never touching #clientes list code)
    function hookShowClientDetail() {
      if (typeof window.showClientDetail === 'function' && !window.showClientDetail.__uxWrapped) {
        var orig = window.showClientDetail;
        window.showClientDetail = function () {
          var res = orig.apply(this, arguments);
          ensureModalObserver();
          setTimeout(normalizeClientModalLayout, 40);
          setTimeout(normalizeClientModalLayout, 250);
          return res;
        };
        window.showClientDetail.__uxWrapped = true;
      }
    }

    var _coachWasOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
    var _coachNetTimer = null;

    function updateCoachNetworkBanner() {
      var online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      var info = formatCoachNetworkState(online, _coachWasOffline);
      if (!online) _coachWasOffline = true;
      var el = document.getElementById('uxCoachNetBanner');
      if (!el && document.body) {
        el = document.createElement('div');
        el.id = 'uxCoachNetBanner';
        el.className = 'ux-net-banner';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.setAttribute('data-ux-net-banner', '1');
        el.innerHTML = '<span class="ux-net-dot" aria-hidden="true"></span><span data-ux-net-text></span>';
        document.body.appendChild(el);
      }
      if (!el) return;
      if (_coachNetTimer) { clearTimeout(_coachNetTimer); _coachNetTimer = null; }
      el.setAttribute('data-net-state', info.state);
      var txt = el.querySelector('[data-ux-net-text]');
      if (txt) txt.textContent = info.text;
      el.hidden = !info.visible;
      if (online && info.visible) {
        _coachWasOffline = false;
        _coachNetTimer = setTimeout(function () { el.hidden = true; }, 3500);
      }
    }

    window.addEventListener('online', updateCoachNetworkBanner);
    window.addEventListener('offline', updateCoachNetworkBanner);

    function installBackToTop() {
      if (!document.body || document.getElementById('uxCoachBackToTop')) return;
      var btn = document.createElement('button');
      btn.id = 'uxCoachBackToTop';
      btn.type = 'button';
      btn.className = 'ux-back-to-top';
      btn.setAttribute('aria-label', 'Volver arriba');
      btn.textContent = '↑ Arriba';
      btn.hidden = true;
      document.body.appendChild(btn);

      var syncBackToTop = function () {
        var y = window.scrollY || document.documentElement.scrollTop || 0;
        btn.hidden = !shouldShowBackToTop(y, 600);
      };
      window.addEventListener('scroll', syncBackToTop, { passive: true });
      btn.addEventListener('click', function () {
        var rm = false;
        try { rm = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
        try { window.scrollTo({ top: 0, behavior: rm ? 'auto' : 'smooth' }); } catch (_) { window.scrollTo(0, 0); }
      });
      syncBackToTop();
    }

    function installCoachCockpitHelpers() {
      var clientesSec = document.getElementById('clientes');
      var clientList = document.getElementById('clientList');
      var searchInp = document.getElementById('clientSearchInput');
      var quickInp = document.getElementById('inicioQuickSearch');

      [searchInp, quickInp].forEach(function (inp) {
        if (!inp || inp.dataset.uxHintMounted) return;
        inp.dataset.uxHintMounted = '1';
        var hint = document.createElement('span');
        hint.className = 'ux-shortcut-hint';
        hint.setAttribute('aria-hidden', 'true');
        hint.textContent = '/ buscar · Esc limpiar';
        inp.insertAdjacentElement('afterend', hint);
      });

      if (!clientesSec || !clientList) return;

      var cntEl = document.getElementById('uxCoachFilterCount');
      if (!cntEl) {
        cntEl = document.createElement('div');
        cntEl.id = 'uxCoachFilterCount';
        cntEl.className = 'ux-coach-filter-count';
        cntEl.setAttribute('role', 'status');
        cntEl.setAttribute('aria-live', 'polite');
        clientList.parentElement.insertBefore(cntEl, clientList);
      }

      var emptyEl = document.getElementById('uxCoachEmptyState');
      if (!emptyEl) {
        emptyEl = document.createElement('div');
        emptyEl.id = 'uxCoachEmptyState';
        emptyEl.className = 'ux-coach-empty';
        emptyEl.hidden = true;
        emptyEl.innerHTML =
          '<p>Sin coincidencias para tu búsqueda</p>' +
          '<button type="button" id="uxCoachClearSearchBtn" class="ux-empty-clear-btn">Limpiar búsqueda</button>';
        cntEl.insertAdjacentElement('afterend', emptyEl);
        var clearBtn = emptyEl.querySelector('#uxCoachClearSearchBtn');
        if (clearBtn) {
          clearBtn.addEventListener('click', function () {
            if (searchInp) {
              searchInp.value = '';
              try { searchInp.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
            }
            if (quickInp) {
              quickInp.value = '';
              try { quickInp.dispatchEvent(new Event('input', { bubbles: true })); } catch (_) {}
            }
            var allChip = document.querySelector('#clientFilterBar [data-client-filter="all"]');
            if (allChip && !allChip.classList.contains('active')) allChip.click();
            setTimeout(syncCoachFilterUi, 20);
          });
        }
      }

      function syncCoachFilterUi() {
        var rows = clientList.querySelectorAll('._client-row');
        var total = rows.length;
        var visible = 0;
        for (var i = 0; i < rows.length; i++) {
          var r = rows[i];
          if (!r.hidden && r.style.display !== 'none') visible++;
        }
        var q = searchInp ? searchInp.value : '';
        if (total === 0 && !String(q || '').trim()) {
          cntEl.hidden = true;
          emptyEl.hidden = true;
          return;
        }
        cntEl.hidden = false;
        cntEl.textContent = formatCoachFilterCount(visible, total);
        emptyEl.hidden = !shouldShowCoachEmptySearch(visible, total, q);
      }

      if (!clientList.dataset.uxCountObs && typeof MutationObserver !== 'undefined') {
        clientList.dataset.uxCountObs = '1';
        var ct = null;
        new MutationObserver(function () {
          if (ct) return;
          ct = setTimeout(function () { ct = null; syncCoachFilterUi(); }, 0);
        }).observe(clientList, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
      }
      if (searchInp && !searchInp.dataset.uxCountBound) {
        searchInp.dataset.uxCountBound = '1';
        searchInp.addEventListener('input', function () { setTimeout(syncCoachFilterUi, 10); });
      }
      var fBar = document.getElementById('clientFilterBar');
      if (fBar && !fBar.dataset.uxCountBound) {
        fBar.dataset.uxCountBound = '1';
        fBar.addEventListener('click', function () { setTimeout(syncCoachFilterUi, 20); });
      }
      syncCoachFilterUi();
    }

    if (document.readyState !== 'loading') {
      hookShowClientDetail();
      normalizeClientModalLayout();
      ensureCoachIconLabels();
      updateCoachNetworkBanner();
      installBackToTop();
      installCoachCockpitHelpers();
    } else {
      document.addEventListener('DOMContentLoaded', function () {
        hookShowClientDetail();
        normalizeClientModalLayout();
        ensureCoachIconLabels();
        updateCoachNetworkBanner();
        installBackToTop();
        installCoachCockpitHelpers();
      });
    }
    setTimeout(function () { hookShowClientDetail(); ensureCoachIconLabels(); installCoachCockpitHelpers(); }, 300);
  }

  function buildSkeletonMarkup(variant, count) {
    var n = Math.max(1, Math.min(8, Number(count) || 3));
    var out = '';
    for (var i = 0; i < n; i++) {
      if (variant === 'card') {
        out += '<div class="ux-skeleton-card" aria-hidden="true">' +
          '<div class="ux-skeleton-line w-60"></div>' +
          '<div class="ux-skeleton-line w-85"></div>' +
          '<div class="ux-skeleton-line w-40"></div>' +
          '</div>';
      } else {
        out += '<div class="ux-skeleton-row" aria-hidden="true">' +
          '<div class="ux-skeleton-line w-40"></div>' +
          '<div class="ux-skeleton-line w-60"></div>' +
          '</div>';
      }
    }
    return out;
  }

  installCoachModalUx();

  return {
    formatFileSize: formatFileSize,
    summarizePhotoMeta: summarizePhotoMeta,
    computeLightboxZoom: computeLightboxZoom,
    stepLightboxIndex: stepLightboxIndex,
    openLightbox: openLightbox,
    renderPreUploadPreview: renderPreUploadPreview,
    formatCoachNetworkState: formatCoachNetworkState,
    isEditableTarget: isEditableTarget,
    pickVisibleCoachSearch: pickVisibleCoachSearch,
    shouldClearSearchOnEscape: shouldClearSearchOnEscape,
    shouldShowBackToTop: shouldShowBackToTop,
    formatCoachFilterCount: formatCoachFilterCount,
    shouldShowCoachEmptySearch: shouldShowCoachEmptySearch,
    buildSkeletonMarkup: buildSkeletonMarkup,
  };
});
