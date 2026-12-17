/* VDSEN Coach Experimental Visual Photo Comparator (T1019)
 * Strictly manual comparison: 2 dates, 3 angles (Frente/Perfil/Espalda),
 * zoom (1x-3x), pointer drag/pan, manual X/Y sliders, alignment grid & fullscreen.
 * Safety invariants: ZERO URLs persisted, ZERO client browser cache of photo bytes,
 * ZERO body-proportion edits, ZERO automatic scoring, revokes all owned object URLs on close.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_PHOTO_COMPARATOR = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var ANGLES = ['todas', 'frente', 'perfil', 'espalda'];

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clampZoom(z) {
    var num = Number(z);
    if (!Number.isFinite(num)) return 1;
    return Math.min(3, Math.max(1, Math.round(num * 10) / 10));
  }

  function clampOffset(px) {
    var num = Number(px);
    if (!Number.isFinite(num)) return 0;
    return Math.min(180, Math.max(-180, Math.round(num)));
  }

  function normalizeAngle(raw) {
    var a = String(raw || '').toLowerCase().trim();
    if (a === 'frente' || a === 'frontal' || a === 'front') return 'frente';
    if (a === 'perfil' || a === 'lateral' || a === 'side') return 'perfil';
    if (a === 'espalda' || a === 'back' || a === 'posterior') return 'espalda';
    return 'frente';
  }

  function sanitizeCompareMeta(item, index) {
    var src = item || {};
    var ts = Number(src.dateTs || src.createdAt) || (Date.now() - ((index || 0) * 86400000));
    var dateLabel = src.dateLabel ? String(src.dateLabel) : new Date(ts).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
    return {
      id: String(src.id || ('photo_' + (index || 0))),
      angle: normalizeAngle(src.angle || src.label || ''),
      dateTs: ts,
      dateLabel: dateLabel,
      label: src.label ? String(src.label) : ('Foto ' + ((index || 0) + 1)),
    };
  }

  function filterPhotosByAngle(items, angle) {
    var list = Array.isArray(items) ? items.slice() : [];
    list.sort(function (a, b) { return (Number(a.dateTs) || 0) - (Number(b.dateTs) || 0); });
    if (!angle || angle === 'todas') return list;
    var target = normalizeAngle(angle);
    var filtered = list.filter(function (x) { return normalizeAngle(x.angle) === target; });
    return filtered.length ? filtered : list;
  }

  function pickDefaultPair(items) {
    var sorted = filterPhotosByAngle(items, 'todas');
    if (!sorted.length) return { left: null, right: null };
    if (sorted.length === 1) return { left: sorted[0], right: sorted[0] };
    return { left: sorted[0], right: sorted[sorted.length - 1] };
  }

  function buildComparatorState(items) {
    var pair = pickDefaultPair(items);
    return {
      angle: 'todas',
      leftId: pair.left ? pair.left.id : null,
      rightId: pair.right ? pair.right.id : null,
      zoom: 1,
      panX: 0,
      panY: 0,
      grid: false,
      fullscreen: false,
    };
  }

  function installComparatorRuntime() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (window.__vdsenPhotoComparatorInstalled) return;
    window.__vdsenPhotoComparatorInstalled = true;

    var _ownedUrls = [];
    var _prevFocus = null;
    var _activeKeyHandler = null;

    function createOwnedUrl(blobOrFile) {
      if (!blobOrFile || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
      var u = URL.createObjectURL(blobOrFile);
      _ownedUrls.push(u);
      return u;
    }

    function releaseOwnedUrls() {
      var count = _ownedUrls.length;
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (var i = 0; i < _ownedUrls.length; i++) {
          try { URL.revokeObjectURL(_ownedUrls[i]); } catch (_) {}
        }
      }
      _ownedUrls = [];
      return count;
    }

    function closeComparator() {
      if (_activeKeyHandler) {
        document.removeEventListener('keydown', _activeKeyHandler);
        _activeKeyHandler = null;
      }
      if (document.fullscreenElement) {
        try { document.exitFullscreen(); } catch (_) {}
      }
      var dlg = document.getElementById('uxPhotoComparator');
      if (dlg) dlg.remove();
      var released = releaseOwnedUrls();
      try {
        if (_prevFocus && typeof _prevFocus.focus === 'function' && _prevFocus.isConnected) {
          _prevFocus.focus();
        }
      } catch (_) {}
      _prevFocus = null;
      return released;
    }

    function resolveItemUrl(item) {
      if (!item) return '';
      if (item.blob || item.file) return createOwnedUrl(item.blob || item.file);
      if (item.objectUrl && String(item.objectUrl).indexOf('blob:') === 0) return String(item.objectUrl);
      if (item.src && String(item.src).indexOf('blob:') === 0) return String(item.src);
      return '';
    }

    function openComparator(rawItems) {
      closeComparator();
      _prevFocus = document.activeElement;

      var items = (Array.isArray(rawItems) ? rawItems : []).map(function (it, idx) {
        var meta = sanitizeCompareMeta(it, idx);
        return Object.assign({}, meta, {
          url: resolveItemUrl(it),
        });
      });

      var state = buildComparatorState(items);

      var ov = document.createElement('div');
      ov.id = 'uxPhotoComparator';
      ov.className = 'ux-cmp-modal';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-labelledby', 'uxCmpTitle');

      ov.innerHTML =
        '<div class="ux-cmp-shell">' +
          '<div class="ux-cmp-head">' +
            '<div class="ux-cmp-title-wrap">' +
              '<span class="ux-cmp-exp-badge">Comparación visual manual · Experimental</span>' +
              '<h2 id="uxCmpTitle">Comparador de fotografías</h2>' +
            '</div>' +
            '<button type="button" class="ux-cmp-btn" data-ux-cmp-close aria-label="Cerrar comparador">Cerrar</button>' +
          '</div>' +
          '<div class="ux-cmp-bar">' +
            '<div class="ux-cmp-angles" role="group" aria-label="Ángulos">' +
              ANGLES.map(function (a) {
                var lbl = a === 'todas' ? 'Todos' : (a.charAt(0).toUpperCase() + a.slice(1));
                return '<button type="button" class="ux-cmp-btn" data-ux-cmp-angle="' + a + '" aria-pressed="' + (state.angle === a ? 'true' : 'false') + '">' + lbl + '</button>';
              }).join('') +
            '</div>' +
            '<div class="ux-cmp-controls">' +
              '<button type="button" class="ux-cmp-btn" data-ux-cmp-zoom="out">− Alejar</button>' +
              '<span class="ux-cmp-zoom-readout" data-ux-cmp-zoomval>1x</span>' +
              '<button type="button" class="ux-cmp-btn" data-ux-cmp-zoom="in">+ Acercar</button>' +
              '<button type="button" class="ux-cmp-btn" data-ux-cmp-zoom="reset">Reiniciar</button>' +
              '<button type="button" class="ux-cmp-btn" data-ux-cmp-grid aria-pressed="false">Cuadrícula: OFF</button>' +
              '<button type="button" class="ux-cmp-btn" data-ux-cmp-full aria-pressed="false">Pantalla completa</button>' +
            '</div>' +
            '<div class="ux-cmp-sliders">' +
              '<label>Mover X <input type="range" min="-150" max="150" step="2" value="0" data-ux-cmp-pan="x"></label>' +
              '<label>Mover Y <input type="range" min="-150" max="150" step="2" value="0" data-ux-cmp-pan="y"></label>' +
              '<label class="ux-cmp-btn" style="cursor:pointer">+ Cargar fotos locales<input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-ux-cmp-files></label>' +
            '</div>' +
          '</div>' +
          '<div class="ux-cmp-stages">' +
            '<div class="ux-cmp-pane">' +
              '<div class="ux-cmp-pane-head">' +
                '<label for="uxCmpSelLeft">Anterior</label>' +
                '<select id="uxCmpSelLeft" class="ux-cmp-select" data-ux-cmp-sel="left"></select>' +
              '</div>' +
              '<div class="ux-cmp-viewport" data-ux-cmp-viewport="left">' +
                '<div class="ux-cmp-grid-lines" hidden></div>' +
                '<img alt="Fotografía fecha anterior" class="ux-cmp-img" data-ux-cmp-img="left" draggable="false">' +
                '<div class="ux-cmp-empty" data-ux-cmp-empty="left">Sin fotografía cargada para comparar. Usa las fotos del expediente o carga vistas temporales arriba.</div>' +
              '</div>' +
            '</div>' +
            '<div class="ux-cmp-pane">' +
              '<div class="ux-cmp-pane-head">' +
                '<label for="uxCmpSelRight">Actual</label>' +
                '<select id="uxCmpSelRight" class="ux-cmp-select" data-ux-cmp-sel="right"></select>' +
              '</div>' +
              '<div class="ux-cmp-viewport" data-ux-cmp-viewport="right">' +
                '<div class="ux-cmp-grid-lines" hidden></div>' +
                '<img alt="Fotografía fecha actual" class="ux-cmp-img" data-ux-cmp-img="right" draggable="false">' +
                '<div class="ux-cmp-empty" data-ux-cmp-empty="right">Sin fotografía cargada para comparar.</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<p class="ux-cmp-note">Visualización clínica manual: no calcula porcentaje graso ni altera proporciones o iluminación. Las imágenes temporales se liberan al cerrar.</p>' +
        '</div>';

      function syncOptionsAndView() {
        var visibleList = filterPhotosByAngle(items, state.angle);
        var ensureValidSelection = function (idKey, fallbackItem) {
          var exists = visibleList.some(function (x) { return x.id === state[idKey]; });
          if (!exists) state[idKey] = fallbackItem ? fallbackItem.id : null;
        };
        var pair = pickDefaultPair(visibleList);
        ensureValidSelection('leftId', pair.left);
        ensureValidSelection('rightId', pair.right);

        ['left', 'right'].forEach(function (side) {
          var sel = ov.querySelector('[data-ux-cmp-sel="' + side + '"]');
          var idKey = side === 'left' ? 'leftId' : 'rightId';
          var chosenId = state[idKey];
          if (sel) {
            sel.innerHTML = visibleList.length
              ? visibleList.map(function (it) {
                  return '<option value="' + escapeHtml(it.id) + '"' + (it.id === chosenId ? ' selected' : '') + '>' +
                    escapeHtml(it.dateLabel + ' · ' + it.angle + ' (' + it.label + ')') + '</option>';
                }).join('')
              : '<option value="">Sin elementos</option>';
          }
          var found = visibleList.filter(function (it) { return it.id === chosenId; })[0] || null;
          var img = ov.querySelector('[data-ux-cmp-img="' + side + '"]');
          var empty = ov.querySelector('[data-ux-cmp-empty="' + side + '"]');
          if (found && found.url && img) {
            img.src = found.url;
            img.style.display = 'block';
            img.style.transform = 'translate(' + state.panX + 'px, ' + state.panY + 'px) scale(' + state.zoom + ')';
            if (empty) empty.hidden = true;
          } else {
            if (img) img.style.display = 'none';
            if (empty) empty.hidden = false;
          }
          var vp = ov.querySelector('[data-ux-cmp-viewport="' + side + '"]');
          var gl = vp ? vp.querySelector('.ux-cmp-grid-lines') : null;
          if (gl) gl.hidden = !state.grid;
        });

        var zReadout = ov.querySelector('[data-ux-cmp-zoomval]');
        if (zReadout) zReadout.textContent = state.zoom + 'x';
        var gridBtn = ov.querySelector('[data-ux-cmp-grid]');
        if (gridBtn) {
          gridBtn.setAttribute('aria-pressed', state.grid ? 'true' : 'false');
          gridBtn.textContent = state.grid ? 'Cuadrícula: ON' : 'Cuadrícula: OFF';
        }
        var fullBtn = ov.querySelector('[data-ux-cmp-full]');
        if (fullBtn) {
          fullBtn.setAttribute('aria-pressed', state.fullscreen ? 'true' : 'false');
          ov.classList.toggle('ux-cmp-fullscreen', state.fullscreen);
        }
        ov.querySelectorAll('[data-ux-cmp-angle]').forEach(function (btn) {
          btn.setAttribute('aria-pressed', btn.getAttribute('data-ux-cmp-angle') === state.angle ? 'true' : 'false');
        });
        var pxIn = ov.querySelector('[data-ux-cmp-pan="x"]');
        var pyIn = ov.querySelector('[data-ux-cmp-pan="y"]');
        if (pxIn) pxIn.value = String(state.panX);
        if (pyIn) pyIn.value = String(state.panY);
      }

      ov.querySelectorAll('[data-ux-cmp-angle]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          state.angle = btn.getAttribute('data-ux-cmp-angle') || 'todas';
          syncOptionsAndView();
        });
      });
      ov.querySelectorAll('[data-ux-cmp-zoom]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var act = btn.getAttribute('data-ux-cmp-zoom');
          if (act === 'in') state.zoom = clampZoom(state.zoom + 0.5);
          else if (act === 'out') state.zoom = clampZoom(state.zoom - 0.5);
          else { state.zoom = 1; state.panX = 0; state.panY = 0; }
          syncOptionsAndView();
        });
      });
      ov.querySelector('[data-ux-cmp-grid]').addEventListener('click', function () {
        state.grid = !state.grid;
        syncOptionsAndView();
      });
      ov.querySelector('[data-ux-cmp-full]').addEventListener('click', function () {
        state.fullscreen = !state.fullscreen;
        if (state.fullscreen && ov.requestFullscreen) {
          try { ov.requestFullscreen().catch(function () {}); } catch (_) {}
        } else if (!state.fullscreen && document.fullscreenElement) {
          try { document.exitFullscreen(); } catch (_) {}
        }
        syncOptionsAndView();
      });
      ov.querySelectorAll('[data-ux-cmp-pan]').forEach(function (slider) {
        slider.addEventListener('input', function () {
          var axis = slider.getAttribute('data-ux-cmp-pan');
          if (axis === 'x') state.panX = clampOffset(slider.value);
          else state.panY = clampOffset(slider.value);
          syncOptionsAndView();
        });
      });
      ov.querySelectorAll('[data-ux-cmp-sel]').forEach(function (sel) {
        sel.addEventListener('change', function () {
          var side = sel.getAttribute('data-ux-cmp-sel');
          if (side === 'left') state.leftId = sel.value;
          else state.rightId = sel.value;
          syncOptionsAndView();
        });
      });
      ov.querySelector('[data-ux-cmp-files]').addEventListener('change', function (ev) {
        var chosen = Array.prototype.slice.call(ev.target.files || []).slice(0, 6);
        ev.target.value = '';
        chosen.forEach(function (file, i) {
          var idx = items.length;
          var meta = sanitizeCompareMeta({
            id: 'local_' + idx + '_' + Date.now(),
            dateTs: file.lastModified || (Date.now() - (i * 86400000)),
            label: file.name || ('Local ' + (idx + 1)),
            angle: state.angle === 'todas' ? 'frente' : state.angle,
          }, idx);
          meta.url = createOwnedUrl(file);
          items.push(meta);
        });
        var pair = pickDefaultPair(filterPhotosByAngle(items, state.angle));
        if (pair.left) state.leftId = pair.left.id;
        if (pair.right) state.rightId = pair.right.id;
        syncOptionsAndView();
      });

      // Pointer drag/pan inside photo stages
      ov.querySelectorAll('[data-ux-cmp-viewport]').forEach(function (vp) {
        var dragging = false;
        var startX = 0, startY = 0, baseX = 0, baseY = 0;
        vp.addEventListener('pointerdown', function (ev) {
          dragging = true;
          startX = ev.clientX;
          startY = ev.clientY;
          baseX = state.panX;
          baseY = state.panY;
        });
        vp.addEventListener('pointermove', function (ev) {
          if (!dragging) return;
          state.panX = clampOffset(baseX + (ev.clientX - startX));
          state.panY = clampOffset(baseY + (ev.clientY - startY));
          syncOptionsAndView();
        });
        var stopDrag = function () { dragging = false; };
        vp.addEventListener('pointerup', stopDrag);
        vp.addEventListener('pointercancel', stopDrag);
      });

      ov.querySelector('[data-ux-cmp-close]').addEventListener('click', closeComparator);
      ov.addEventListener('click', function (ev) { if (ev.target === ov) closeComparator(); });

      _activeKeyHandler = function (ev) {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          closeComparator();
        } else if (ev.key === 'Tab') {
          var focusables = Array.from(ov.querySelectorAll('button, select, input[type="range"], [tabindex]:not([tabindex="-1"])')).filter(function (el) { return !el.disabled && !el.hidden; });
          if (!focusables.length) return;
          var idx = focusables.indexOf(document.activeElement);
          if (ev.shiftKey) {
            if (idx <= 0) { ev.preventDefault(); focusables[focusables.length - 1].focus(); }
          } else if (idx === -1 || idx >= focusables.length - 1) {
            ev.preventDefault(); focusables[0].focus();
          }
        }
      };
      document.addEventListener('keydown', _activeKeyHandler);

      syncOptionsAndView();
      document.body.appendChild(ov);
      try { ov.querySelector('[data-ux-cmp-close]').focus(); } catch (_) {}
      return ov;
    }

    function collectPhotosFromBlock(block) {
      if (!block) return [];
      var imgs = block.querySelectorAll('[data-photo-box] img, [data-old] img');
      var out = [];
      for (var i = 0; i < imgs.length; i++) {
        var src = imgs[i].getAttribute('src') || '';
        if (src.indexOf('blob:') !== 0) continue;
        out.push({
          id: 'dom_photo_' + i,
          src: src,
          dateLabel: imgs[i].getAttribute('alt') || ('Foto ' + (i + 1)),
          dateTs: Date.now() + (i * 1000),
          angle: ['frente', 'perfil', 'espalda'][i % 3],
          label: 'Foto ' + (i + 1),
        });
      }
      return out;
    }

    function injectTriggerButtons() {
      var block = document.getElementById('advisoryRenewalBlock');
      if (!block) return;
      if (block.querySelector('[data-ux-open-comparator]')) return;
      var verFotosBtn = block.querySelector('[data-act="photos"]');
      if (!verFotosBtn || !verFotosBtn.parentElement) return;
      var cmpBtn = document.createElement('button');
      cmpBtn.type = 'button';
      cmpBtn.className = 'btn-secondary';
      cmpBtn.setAttribute('data-ux-open-comparator', '1');
      cmpBtn.style.cssText = 'min-height:44px;font-size:12px';
      cmpBtn.textContent = 'Comparar fotos (Experimental)';
      cmpBtn.addEventListener('click', function () {
        openComparator(collectPhotosFromBlock(block));
      });
      verFotosBtn.parentElement.insertBefore(cmpBtn, verFotosBtn.nextSibling);
    }

    function wireCoachObserver() {
      injectTriggerButtons();
      var modal = document.getElementById('clientModal');
      if (modal && !modal.__uxComparatorObserved) {
        modal.__uxComparatorObserved = true;
        var mo = new MutationObserver(injectTriggerButtons);
        mo.observe(modal, { childList: true, subtree: true });
      }
    }

    if (document.readyState !== 'loading') setTimeout(wireCoachObserver, 250);
    else document.addEventListener('DOMContentLoaded', function () { setTimeout(wireCoachObserver, 250); });

    window.VDSEN_PHOTO_COMPARATOR_RUNTIME = {
      openComparator: openComparator,
      closeComparator: closeComparator,
      injectTriggerButtons: injectTriggerButtons,
      collectPhotosFromBlock: collectPhotosFromBlock,
      getOwnedUrlCount: function () { return _ownedUrls.length; },
    };
  }

  installComparatorRuntime();

  return {
    ANGLES: ANGLES,
    clampZoom: clampZoom,
    clampOffset: clampOffset,
    normalizeAngle: normalizeAngle,
    sanitizeCompareMeta: sanitizeCompareMeta,
    filterPhotosByAngle: filterPhotosByAngle,
    pickDefaultPair: pickDefaultPair,
    buildComparatorState: buildComparatorState,
  };
});
