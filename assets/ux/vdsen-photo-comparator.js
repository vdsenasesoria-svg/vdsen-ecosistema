/* VDSEN Coach Visual Photo Comparator (T1188)
 * Strictly manual comparison: 2 dates, 3 angles (Frente/Perfil/Espalda),
 * zoom (1x-3x), X/Y alignment offsets, alignment grid & fullscreen.
 * Safety invariants: synthetic/authorized photos only, ZERO URL persistence,
 * ZERO anatomy edits, ZERO automatic body-fat/diagnosis scoring, revokes object URLs on close.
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
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function clampZoom(z) {
    var n = Number(z);
    if (!Number.isFinite(n)) return 1;
    return Math.min(3, Math.max(1, Math.round(n * 10) / 10));
  }

  function clampOffset(px) {
    var n = Number(px);
    if (!Number.isFinite(n)) return 0;
    return Math.min(180, Math.max(-180, Math.round(n)));
  }

  function normalizeAngle(raw) {
    var a = String(raw || '').toLowerCase().trim();
    if (a === 'perfil' || a === 'lateral' || a === 'side') return 'perfil';
    if (a === 'espalda' || a === 'back' || a === 'posterior') return 'espalda';
    return 'frente';
  }

  function sanitizeCompareMeta(item, idx) {
    var s = item || {};
    var ts = Number(s.dateTs || s.createdAt) || (Date.now() - ((idx || 0) * 86400000));
    return {
      id: String(s.id || ('photo_' + (idx || 0))),
      angle: normalizeAngle(s.angle || s.label || ''),
      dateTs: ts,
      dateLabel: s.dateLabel ? String(s.dateLabel) : new Date(ts).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' }),
      label: s.label ? String(s.label) : ('Foto ' + ((idx || 0) + 1)),
      src: s.src ? String(s.src) : '',
    };
  }

  function filterPhotosByAngle(items, angle) {
    var list = (Array.isArray(items) ? items : []).map(sanitizeCompareMeta);
    list.sort(function (a, b) { return a.dateTs - b.dateTs; });
    if (!angle || angle === 'todas') return list;
    var norm = normalizeAngle(angle);
    return list.filter(function (p) { return p.angle === norm; });
  }

  function createState(items, opts) {
    var o = opts || {};
    var angle = ANGLES.indexOf(o.angle) >= 0 ? o.angle : 'todas';
    var filtered = filterPhotosByAngle(items, angle);
    return {
      items: (Array.isArray(items) ? items : []).map(sanitizeCompareMeta),
      angle: angle,
      leftId: o.leftId || (filtered[0] && filtered[0].id) || '',
      rightId: o.rightId || (filtered[filtered.length - 1] && filtered[filtered.length - 1].id) || '',
      zoom: clampZoom(o.zoom || 1),
      offsetX: clampOffset(o.offsetX || 0),
      offsetY: clampOffset(o.offsetY || 0),
      grid: o.grid !== false,
      fullscreen: Boolean(o.fullscreen),
      ownedObjectUrls: [],
    };
  }

  function findPhoto(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || null;
  }

  function renderHtml(state) {
    var filtered = filterPhotosByAngle(state.items, state.angle);
    var left = findPhoto(filtered, state.leftId);
    var right = findPhoto(filtered, state.rightId);
    var optsHtml = function (selectedId) {
      return filtered.map(function (p) {
        return '<option value="' + escapeHtml(p.id) + '"' + (p.id === selectedId ? ' selected' : '') + '>' +
          escapeHtml(p.dateLabel + ' · ' + p.angle.toUpperCase()) + '</option>';
      }).join('');
    };
    var tf = 'transform:translate(' + state.offsetX + 'px,' + state.offsetY + 'px) scale(' + state.zoom + ');';
    var pane = function (side, photo) {
      return '<div class="ux-pc-pane" data-side="' + side + '">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px">' +
          '<label style="font-size:11px;color:var(--ux-muted)">' + (side === 'left' ? 'Referencia' : 'Comparación') + '</label>' +
          '<select class="input-field vdsen-touch-44" data-pc-select="' + side + '" aria-label="Seleccionar foto ' + side + '">' + optsHtml(photo ? photo.id : '') + '</select>' +
        '</div>' +
        '<div class="ux-pc-stage">' +
          (photo && photo.src ? '<img src="' + escapeHtml(photo.src) + '" alt="' + escapeHtml(photo.label) + '" style="' + tf + '">' : '<span style="font-size:12px;color:var(--ux-muted)">Sin imagen</span>') +
          (state.grid ? '<div class="ux-pc-guide" aria-hidden="true"></div>' : '') +
        '</div>' +
      '</div>';
    };

    return '<div class="ux-pc-wrap' + (state.fullscreen ? ' is-fullscreen' : '') + '" role="region" aria-label="Comparador visual manual de fotografías">' +
      '<div class="ux-pc-toolbar">' +
        ANGLES.map(function (a) {
          return '<button type="button" class="ux-gym-btn vdsen-touch-44' + (state.angle === a ? ' ux-gym-btn--accent' : '') + '" data-pc-angle="' + a + '">' + escapeHtml(a.toUpperCase()) + '</button>';
        }).join('') +
        '<button type="button" class="ux-gym-btn vdsen-touch-44" data-pc-zoom="-0.5" aria-label="Alejar zoom">−</button>' +
        '<span class="ux-tabular" style="font-size:12px">' + state.zoom.toFixed(1) + 'x</span>' +
        '<button type="button" class="ux-gym-btn vdsen-touch-44" data-pc-zoom="0.5" aria-label="Acercar zoom">+</button>' +
        '<button type="button" class="ux-gym-btn vdsen-touch-44" data-pc-grid="1" aria-pressed="' + (state.grid ? 'true' : 'false') + '">Guía</button>' +
        '<button type="button" class="ux-gym-btn vdsen-touch-44" data-pc-full="1" aria-pressed="' + (state.fullscreen ? 'true' : 'false') + '">Pantalla completa</button>' +
      '</div>' +
      '<div class="ux-pc-grid">' + pane('left', left) + pane('right', right) + '</div>' +
      '<div class="ux-gym-dock-sub" style="margin-top:8px">Comparación estrictamente manual (sin diagnóstico automático ni persistencia local de URLs).</div>' +
    '</div>';
  }

  function mount(hostEl, items, opts) {
    if (!hostEl) return null;
    var state = createState(items, opts);
    function paint() { hostEl.innerHTML = renderHtml(state); }
    function onClick(e) {
      var btn = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!btn || !hostEl.contains(btn)) return;
      if (btn.dataset.pcAngle) {
        // T1473: keep "reference = oldest, comparison = newest" for the new angle (otherwise both panes fell back to the oldest).
        state.angle = btn.dataset.pcAngle;
        var shown = filterPhotosByAngle(state.items, state.angle);
        state.leftId = (shown[0] && shown[0].id) || '';
        state.rightId = (shown[shown.length - 1] && shown[shown.length - 1].id) || '';
        paint();
      }
      else if (btn.dataset.pcZoom) { state.zoom = clampZoom(state.zoom + Number(btn.dataset.pcZoom)); paint(); }
      else if (btn.dataset.pcGrid) { state.grid = !state.grid; paint(); }
      else if (btn.dataset.pcFull) { state.fullscreen = !state.fullscreen; paint(); }
    }
    function onChange(e) {
      var sel = e.target && e.target.closest ? e.target.closest('select[data-pc-select]') : null;
      if (!sel || !hostEl.contains(sel)) return;
      if (sel.dataset.pcSelect === 'left') state.leftId = sel.value;
      else state.rightId = sel.value;
      paint();
    }
    hostEl.addEventListener('click', onClick);
    hostEl.addEventListener('change', onChange);
    paint();
    return {
      getState: function () { return state; },
      destroy: function () {
        hostEl.removeEventListener('click', onClick);
        hostEl.removeEventListener('change', onChange);
        for (var i = 0; i < state.ownedObjectUrls.length; i++) {
          try { URL.revokeObjectURL(state.ownedObjectUrls[i]); } catch (_) {}
        }
        state.ownedObjectUrls = [];
        hostEl.innerHTML = '';
      },
    };
  }

  return {
    ANGLES: ANGLES,
    clampZoom: clampZoom,
    clampOffset: clampOffset,
    normalizeAngle: normalizeAngle,
    sanitizeCompareMeta: sanitizeCompareMeta,
    filterPhotosByAngle: filterPhotosByAngle,
    createState: createState,
    renderHtml: renderHtml,
    mount: mount,
  };
});
