/* VDSEN guided progress photos (T1473): frente / lado / espalda.
 * Athlete section (guide, voluntary consent, re-encode, upload, view, delete) and Coach comparison view.
 * The module never touches Firebase by itself: each app injects its own adapters.
 * Privacy invariants: photos are re-encoded in the browser (EXIF dropped) and read as bytes into object URLs that are
 * revoked on delete / close / logout. No download URL is ever requested or stored.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_PROGRESS_PHOTOS = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (root) {
  'use strict';

  var ANGLES = ['frente', 'lado', 'espalda'];
  var LABELS = { frente: 'Frente', lado: 'Lado (perfil)', espalda: 'Espalda' };
  var POSES = {
    frente: 'De pie, mirando a la cámara, pies al ancho de la cadera y brazos un poco separados del cuerpo.',
    lado: 'De perfil, mirada al frente y brazos relajados. Usa siempre el mismo lado.',
    espalda: 'De espaldas, misma separación de pies y brazos que en la foto de frente.'
  };
  var GUIDE = [
    'Misma hora, mismo lugar y ropa deportiva ajustada (idealmente en ayunas).',
    'Luz pareja de frente (una ventana o lámpara). Evita el contraluz y las sombras duras.',
    'Celular vertical, a la altura del ombligo y a unos 2 metros. Usa el temporizador.',
    'Fondo liso y cuerpo completo dentro del encuadre. Postura natural, sin meter el abdomen.',
    'Si prefieres, deja tu cara fuera del encuadre.'
  ];
  var MAX_BYTES = 512 * 1024;
  var TARGET_BYTES = 500 * 1024;
  var MAX_INPUT_BYTES = 30 * 1024 * 1024;

  function esc(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function millis(v) {
    if (v && typeof v.toMillis === 'function') return v.toMillis();
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function dayKey(ms) {
    var d = new Date(ms);
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function fmtDate(ms) { return ms ? new Date(ms).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Sin fecha'; }

  function newHex(bytes, cryptoObj) {
    var buf = new Uint8Array(bytes);
    (cryptoObj || root.crypto).getRandomValues(buf);
    return Array.prototype.map.call(buf, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }
  function filePath(coachId, clientId, photoId, fileName) {
    return 'progress-photos/' + coachId + '/' + clientId + '/' + photoId + '/' + fileName;
  }
  // The index document is data: a path that is not exactly this photo's own file is never read or deleted.
  function ownPath(item, clientId, coachId) {
    var parts = String((item && item.path) || '').split('/');
    return parts.length === 5 && parts[0] === 'progress-photos' && (!coachId || parts[1] === coachId)
      && parts[2] === clientId && parts[3] === item.id && /^image-[a-f0-9]{16}$/.test(parts[4]);
  }
  function buildRecord(ctx, angle, path, timestamp) {
    var week = Math.round(Number(ctx.week));
    return {
      coachId: ctx.coachId, clientId: ctx.uid, planId: String(ctx.planId || ''),
      week: week >= 1 && week <= 104 ? week : 1, angle: angle, path: path, consentAt: timestamp, createdAt: timestamp
    };
  }

  function userError(message) { var e = new Error(message); e.userMessage = message; return e; }
  function friendlyError(error) {
    if (error && error.userMessage) return error.userMessage;
    var code = String((error && error.code) || '');
    if (code === 'permission-denied' || code === 'storage/unauthorized') return 'No tienes permiso para hacer esto. Cierra sesión, vuelve a entrar y, si sigue, avisa a tu coach.';
    if (code === 'unavailable' || code === 'storage/retry-limit-exceeded' || code === 'storage/canceled') return 'No hay conexión con el servidor. Revisa tu internet e inténtalo de nuevo.';
    if (code === 'storage/quota-exceeded') return 'El almacenamiento está lleno por ahora. Avisa a tu coach.';
    return 'No se pudo completar. Inténtalo de nuevo.';
  }

  // Canvas re-encode: always JPEG, never above MAX_BYTES, and the original metadata (EXIF, location) is not carried over.
  function encodePhoto(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type || '') || /svg/.test(file.type)) return reject(userError('Elige una fotografía (JPG o PNG).'));
      if (file.size > MAX_INPUT_BYTES) return reject(userError('La imagen original es demasiado grande (máximo 30 MB).'));
      var url = URL.createObjectURL(file);
      var img = new Image();
      var unreadable = function () { URL.revokeObjectURL(url); reject(userError('No pudimos leer esa imagen. Prueba con una foto JPG o PNG.')); };
      img.onerror = unreadable;
      img.onload = function () {
        URL.revokeObjectURL(url);
        var side = 1600;
        var attempt = function (left) {
          var scale = Math.min(1, side / Math.max(img.width, img.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          var g = canvas.getContext('2d');
          g.fillStyle = '#fff';
          g.fillRect(0, 0, canvas.width, canvas.height);
          g.drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            if (blob && blob.size <= TARGET_BYTES) return resolve(blob);
            if (!left) return reject(userError('No pudimos reducir la imagen lo suficiente. Prueba con otra.'));
            side = Math.round(side * 0.75);
            attempt(left - 1);
          }, 'image/jpeg', 0.82);
        };
        attempt(5);
      };
      img.src = url;
    });
  }

  function guideSvg(angle) {
    var body = angle === 'lado'
      ? '<circle cx="24" cy="9" r="6"/><path d="M22 17c6 0 8 6 7 13l-2 12v26h-6V44l-2-12c-1-8 0-15 3-15z"/><path d="M28 9h3"/>'
      : '<circle cx="24" cy="9" r="6"/><path d="M15 18h18l6 22-4 1-5-16v17l1 26h-6l-1-22-1 22h-6l1-26V25l-5 16-4-1z"/>'
        + (angle === 'espalda' ? '<path d="M24 20v18"/>' : '<path d="M22 8h.01M26 8h.01M21.5 11.5q2.5 2 5 0"/>');
    return '<svg viewBox="0 0 48 72" width="40" height="60" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { var e = new Error('timeout'); e.code = 'unavailable'; reject(e); }, ms);
      promise.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }
  function ignoreMissing(error) { if (!error || error.code !== 'storage/object-not-found') throw error; }

  // ── Athlete ───────────────────────────────────────────────────────────────
  // deps: context() -> {uid, coachId, planId, week} | null; store {list(uid), create(uid, id, record), remove(uid, id)};
  //       storage() -> Promise<{upload(path, blob, meta), blob(path), remove(path)}>; timestamp(); online(); encode(file)
  function createAthlete(deps) {
    var encode = deps.encode || encodePhoto;
    var timeoutMs = deps.timeoutMs || 30000;
    var gen = 0, host = null, state = blank(null);

    function blank(uid) {
      return { uid: uid, items: [], urls: {}, failed: {}, pending: {}, loaded: false, loading: false, loadFailed: false, consent: false, busy: '', msg: '', error: false, older: false, confirmId: '' };
    }
    function reset() {
      gen++;
      Object.keys(state.urls).forEach(function (id) { URL.revokeObjectURL(state.urls[id]); });
      state = blank(null);
      if (host) host.innerHTML = '';
    }
    function say(msg, isError) { state.msg = msg; state.error = !!isError; paint(); }

    function byAngle(angle) {
      return state.items.filter(function (p) { return p.angle === angle; }).sort(function (a, b) { return millis(b.createdAt) - millis(a.createdAt); });
    }

    function button(attr, label, opts) {
      var o = opts || {};
      return '<button type="button" ' + attr + (o.disabled ? ' disabled' : '') + ' style="min-height:44px;min-width:44px;padding:8px 14px;border-radius:4px;cursor:pointer;font-family:var(--ff);font-size:12px;font-weight:700;'
        + (o.primary ? 'background:var(--accent-fill);color:var(--on-accent);border:1px solid var(--accent-fill)' : 'background:var(--dk);color:var(--tx);border:1px solid var(--bd)')
        + (o.disabled ? ';opacity:.45' : '') + '">' + esc(label) + '</button>';
    }
    function photoHtml(p) {
      var when = fmtDate(millis(p.createdAt)) + ' · Semana ' + Number(p.week || 1);
      var picture = state.urls[p.id]
        ? '<img src="' + esc(state.urls[p.id]) + '" alt="' + esc('Foto ' + (LABELS[p.angle] || '') + ' del ' + fmtDate(millis(p.createdAt))) + '" style="width:96px;height:128px;object-fit:cover;border:1px solid var(--bd);border-radius:4px;display:block">'
        : '<div style="width:96px;min-height:64px;font-size:11px;color:var(--mt)">' + (state.failed[p.id] ? 'No se pudo cargar esta foto.' : 'Cargando…') + '</div>';
      var actions = state.confirmId === p.id
        ? button('data-pp-delete="' + esc(p.id) + '"', 'Sí, eliminar', { disabled: !!state.busy }) + ' ' + button('data-pp-cancel="1"', 'Cancelar')
        : button('data-pp-ask="' + esc(p.id) + '"', 'Eliminar', { disabled: !!state.busy });
      return '<div style="margin-top:8px;display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">' + picture
        + '<div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start"><span style="font-size:11px;color:var(--mt)">' + esc(when) + '</span><div style="display:flex;gap:6px;flex-wrap:wrap">' + actions + '</div></div></div>';
    }

    function html() {
      var ctx = deps.context() || {};
      var canUpload = state.consent && !state.busy && state.loaded && !!ctx.coachId;
      var older = 0;
      var slots = ANGLES.map(function (angle) {
        var list = byAngle(angle);
        older += Math.max(0, list.length - 1);
        return '<div data-pp-slot="' + angle + '" style="border-top:1px solid var(--bd);padding:12px 0">'
          + '<div style="display:flex;gap:12px;align-items:center">'
          + '<div style="color:var(--mt);flex:0 0 40px">' + guideSvg(angle) + '</div>'
          + '<div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:800;color:var(--tx)">' + esc(LABELS[angle]) + '</div>'
          + '<div style="font-size:11px;color:var(--mt);line-height:1.45">' + esc(POSES[angle]) + '</div></div></div>'
          + '<input type="file" accept="image/*" data-pp-file="' + angle + '" hidden style="display:none">'
          + '<div style="margin-top:8px">' + button('data-pp-pick="' + angle + '" aria-label="' + esc('Tomar o elegir foto: ' + LABELS[angle]) + '"',
            state.busy === angle ? 'Subiendo…' : (list.length ? 'Nueva foto' : 'Tomar o elegir foto'), { primary: true, disabled: !canUpload }) + '</div>'
          + (list.length ? photoHtml(list[0]) : '')
          + (state.older ? list.slice(1).map(photoHtml).join('') : '')
          + '</div>';
      }).join('');
      return '<div style="background:var(--card);border:1px solid var(--bd);padding:16px;margin-bottom:10px">'
        + '<div class="sec-kicker">FOTOS DE AVANCE</div>'
        + '<div style="font-size:12px;color:var(--mt);line-height:1.5;margin-bottom:10px">Son opcionales. Solo tú y tu coach pueden verlas, y puedes eliminarlas cuando quieras.</div>'
        + '<details style="margin-bottom:10px"><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer;font-size:12px;font-weight:700;color:var(--tx)">Cómo tomarlas (postura y luz)</summary>'
        + '<ul style="margin:0 0 4px 18px;font-size:12px;color:var(--mt);line-height:1.6">' + GUIDE.map(function (g) { return '<li>' + esc(g) + '</li>'; }).join('') + '</ul></details>'
        + '<label style="display:flex;gap:10px;align-items:flex-start;min-height:44px;font-size:12px;color:var(--tx);line-height:1.5;margin-bottom:10px;cursor:pointer">'
        + '<input type="checkbox" data-pp-consent="1"' + (state.consent ? ' checked' : '') + ' style="width:22px;height:22px;flex:0 0 22px;margin:0">'
        + '<span>Acepto, de forma voluntaria, subir fotos de mi cuerpo para que mi coach revise mi avance.</span></label>'
        + (!ctx.coachId ? '<div style="font-size:12px;color:var(--mt);margin-bottom:8px">Tu cuenta aún no tiene un coach asignado.</div>'
          : (!state.consent ? '<div style="font-size:11px;color:var(--mt);margin-bottom:8px">Marca la casilla para activar la subida de fotos.</div>' : ''))
        + '<div role="status" aria-live="polite" style="font-size:12px;line-height:1.5;min-height:18px;color:' + (state.error ? 'var(--red)' : 'var(--mt)') + '">'
        + esc(state.msg || (state.loading ? 'Cargando tus fotos…' : '')) + '</div>'
        + slots
        + (state.loadFailed ? button('data-pp-reload="1"', 'Reintentar') : '')
        + (older ? button('data-pp-older="1"', state.older ? 'Ocultar anteriores' : 'Ver anteriores (' + older + ')') : '')
        + '</div>';
    }

    function paint() {
      if (!host) return;
      var guide = host.querySelector ? host.querySelector('details') : null;
      var open = !!(guide && guide.open);
      host.innerHTML = html();
      if (open) host.querySelector('details').open = true;
    }

    // Only the newest photo per angle is downloaded until the athlete asks for the older ones.
    async function hydrate() {
      var mine = gen;
      var wanted = [];
      ANGLES.forEach(function (angle) { var l = byAngle(angle); wanted = wanted.concat(state.older ? l : l.slice(0, 1)); });
      wanted = wanted.filter(function (p) { return !state.urls[p.id] && !state.failed[p.id] && !state.pending[p.id]; });
      if (!wanted.length) return;
      wanted.forEach(function (p) { state.pending[p.id] = true; });
      var storage = null;
      for (var i = 0; i < wanted.length; i++) {
        var p = wanted[i];
        try {
          if (!ownPath(p, state.uid)) throw new Error('path');
          storage = storage || await deps.storage();
          var blob = await storage.blob(p.path);
          if (mine !== gen) return;
          state.urls[p.id] = URL.createObjectURL(blob);
        } catch (_) {
          if (mine !== gen) return;
          state.failed[p.id] = true;
        }
        delete state.pending[p.id];
        paint();
      }
    }

    async function load() {
      var mine = gen;
      state.loading = true; state.loadFailed = false; state.msg = ''; state.error = false; paint();
      try {
        var items = await withTimeout(deps.store.list(state.uid), timeoutMs);
        if (mine !== gen) return;
        state.items = items.filter(function (p) { return ANGLES.indexOf(p.angle) >= 0; });
        state.loaded = true; state.loading = false; paint();
      } catch (error) {
        if (mine !== gen) return;
        state.loading = false; state.loadFailed = true;
        return say('No se pudieron cargar tus fotos. ' + friendlyError(error), true);
      }
      await hydrate();
    }

    async function upload(angle, file) {
      var ctx = deps.context();
      if (!ctx || ANGLES.indexOf(angle) < 0 || state.busy) return;
      if (!state.consent) return say('Marca primero la casilla de consentimiento.', true);
      if (!ctx.coachId) return say('Tu cuenta aún no tiene un coach asignado.', true);
      if (deps.online && !deps.online()) return say('Necesitas conexión a internet para subir fotos.', true);
      var mine = gen;
      state.busy = angle;
      say('Preparando la foto…');
      try {
        var blob = await encode(file);
        if (!blob || blob.type !== 'image/jpeg' || blob.size > MAX_BYTES) throw userError('No pudimos preparar la imagen. Prueba con otra.');
        if (mine !== gen) return;
        say('Subiendo…');
        var storage = await deps.storage();
        var id = newHex(12);
        var path = filePath(ctx.coachId, ctx.uid, id, 'image-' + newHex(8));
        if (mine !== gen) return;
        // The index goes first: the Storage rule only accepts a file whose index document names it.
        await withTimeout(deps.store.create(ctx.uid, id, buildRecord(ctx, angle, path, deps.timestamp())), timeoutMs);
        try {
          await storage.upload(path, blob, { contentType: 'image/jpeg' });
        } catch (error) {
          await storage.remove(path).catch(function () {});
          await withTimeout(deps.store.remove(ctx.uid, id), timeoutMs).catch(function () {});
          throw error;
        }
        if (mine !== gen) return;
        state.items.push({ id: id, angle: angle, path: path, week: ctx.week, createdAt: Date.now() });
        state.urls[id] = URL.createObjectURL(blob);
        state.busy = '';
        say('Foto guardada.');
      } catch (error) {
        if (mine !== gen) return;
        state.busy = '';
        say(friendlyError(error), true);
      }
    }

    async function remove(id) {
      var item = state.items.filter(function (p) { return p.id === id; })[0];
      if (!item || state.busy) return;
      var mine = gen;
      state.busy = 'delete';
      state.confirmId = '';
      say('Eliminando…');
      try {
        if (deps.online && !deps.online()) throw userError('Necesitas conexión a internet para eliminar fotos.');
        var storage = await deps.storage();
        // File first: if it cannot be deleted the entry stays visible, so the photo is never hidden but still stored.
        if (ownPath(item, state.uid)) await storage.remove(item.path).catch(ignoreMissing);
        await withTimeout(deps.store.remove(state.uid, id), timeoutMs);
        if (mine !== gen) return;
        if (state.urls[id]) { URL.revokeObjectURL(state.urls[id]); delete state.urls[id]; }
        state.items = state.items.filter(function (p) { return p.id !== id; });
        state.busy = '';
        say('Foto eliminada.');
        await hydrate();
      } catch (error) {
        if (mine !== gen) return;
        state.busy = '';
        say(friendlyError(error), true);
      }
    }

    function onClick(e) {
      var el = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!el) return;
      var d = el.dataset;
      if (d.ppPick) { var input = host.querySelector('input[data-pp-file="' + d.ppPick + '"]'); if (input) input.click(); }
      else if (d.ppAsk) { state.confirmId = d.ppAsk; paint(); }
      else if (d.ppCancel) { state.confirmId = ''; paint(); }
      else if (d.ppDelete) remove(d.ppDelete);
      else if (d.ppOlder) { state.older = !state.older; paint(); hydrate(); }
      else if (d.ppReload) load();
    }
    function onChange(e) {
      var el = e.target;
      if (!el || !el.dataset) return;
      if (el.dataset.ppConsent) { state.consent = !!el.checked; state.msg = ''; state.error = false; paint(); }
      else if (el.dataset.ppFile && el.files && el.files[0]) upload(el.dataset.ppFile, el.files[0]);
    }

    // The Check-in tab is re-rendered often: state lives here and each new host is painted from it.
    function mount(el) {
      var ctx = deps.context();
      if (!el || !ctx || !ctx.uid) return Promise.resolve();
      if (state.uid && state.uid !== ctx.uid) reset();
      host = el;
      el.addEventListener('click', onClick);
      el.addEventListener('change', onChange);
      var first = !state.uid;
      state.uid = ctx.uid;
      // A failed read is retried by the athlete (button), never by each re-render.
      if (first) return load();
      paint();
      return hydrate();
    }

    return { mount: mount, reset: reset, upload: upload, remove: remove, setConsent: function (v) { state.consent = !!v; paint(); }, getState: function () { return state; } };
  }

  // ── Coach ─────────────────────────────────────────────────────────────────
  // deps: coachId; list(clientId); removeDoc(clientId, id); storage {blob(path), remove(path)}; comparator; confirm(msg)
  var coachView = null;

  // One entry per local day, with the newest photo of each angle of that day. Only consented photos of this client.
  function groupByDate(items, clientId, coachId) {
    var days = {};
    (items || []).forEach(function (p) {
      var at = millis(p.createdAt);
      if (!at || !millis(p.consentAt) || ANGLES.indexOf(p.angle) < 0 || !ownPath(p, clientId, coachId)) return;
      var key = dayKey(at);
      var day = days[key] || (days[key] = { key: key, at: at, week: p.week, angles: {} });
      if (!day.angles[p.angle] || millis(day.angles[p.angle].createdAt) < at) day.angles[p.angle] = p;
    });
    return Object.keys(days).sort().map(function (k) { return days[k]; });
  }

  function closeCoach() {
    var v = coachView;
    coachView = null;
    if (!v) return;
    v.closed = true;
    if (v.compare) v.compare.destroy();
    v.compare = null;
    v.host.removeEventListener('click', v.onClick);
    v.host.removeEventListener('change', v.onChange);
    v.host.innerHTML = '';
  }

  async function openCoach(host, clientId, deps) {
    closeCoach();
    var view = coachView = { host: host, items: [], a: '', b: '', seq: 0, compare: null, closed: false };
    var current = function (seq) { return !view.closed && (seq === undefined || seq === view.seq); };

    function shell() {
      var days = groupByDate(view.items, clientId, deps.coachId);
      var select = function (which, label, value) {
        return '<label style="flex:1;min-width:140px;font-size:11px;color:var(--text-muted)">' + label
          + '<select class="input-field" data-pp-date="' + which + '" style="width:100%;min-height:44px">' + days.map(function (d) {
            return '<option value="' + esc(d.key) + '"' + (d.key === value ? ' selected' : '') + '>' + esc(fmtDate(d.at) + ' · Semana ' + Number(d.week || 1)) + '</option>';
          }).join('') + '</select></label>';
      };
      var rows = view.items.slice().sort(function (x, y) { return millis(y.createdAt) - millis(x.createdAt); }).map(function (p) {
        return '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;border-bottom:1px solid var(--border);padding:4px 0">'
          + '<span style="font-size:12px">' + esc(fmtDate(millis(p.createdAt)) + ' · ' + (LABELS[p.angle] || p.angle)) + '</span>'
          + '<button type="button" class="btn-secondary" data-pp-remove="' + esc(p.id) + '" style="min-height:44px;font-size:11px">Eliminar</button></div>';
      }).join('');
      host.innerHTML = '<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button type="button" class="btn-secondary" data-pp-close="1" style="min-height:44px">Cerrar fotos</button></div>'
        + (days.length
          ? '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">' + select('a', 'Fecha de referencia', view.a) + select('b', 'Fecha a comparar', view.b) + '</div>'
            + '<div data-pp-note="1" role="status" aria-live="polite" style="font-size:12px;color:var(--text-muted);margin-bottom:8px"></div>'
            + '<div data-pp-compare="1"></div>'
          : '<div style="font-size:13px;color:var(--text-muted)">El atleta todavía no ha subido fotos de avance.</div>')
        + (rows ? '<details style="margin-top:10px"><summary style="min-height:44px;display:flex;align-items:center;cursor:pointer;font-size:12px">Administrar fotos (' + view.items.length + ')</summary>' + rows + '</details>' : '');
    }

    async function compare() {
      var seq = ++view.seq;
      if (view.compare) { view.compare.destroy(); view.compare = null; }
      var days = groupByDate(view.items, clientId, deps.coachId);
      var box = host.querySelector('[data-pp-compare]');
      var note = host.querySelector('[data-pp-note]');
      if (!box) return;
      var chosen = days.filter(function (d) { return d.key === view.a || d.key === view.b; });
      note.textContent = 'Cargando fotos…';
      var items = [], urls = [], missing = [], failed = 0;
      for (var i = 0; i < chosen.length; i++) {
        for (var j = 0; j < ANGLES.length; j++) {
          var p = chosen[i].angles[ANGLES[j]];
          if (!p) { missing.push(LABELS[ANGLES[j]] + ' (' + fmtDate(chosen[i].at) + ')'); continue; }
          try {
            var blob = await deps.storage.blob(p.path);
            if (!current(seq)) { urls.forEach(function (u) { URL.revokeObjectURL(u); }); return; }
            var url = URL.createObjectURL(blob);
            urls.push(url);
            // The comparator calls the side view "perfil".
            items.push({ id: p.id, angle: p.angle === 'lado' ? 'perfil' : p.angle, dateTs: millis(p.createdAt), dateLabel: fmtDate(millis(p.createdAt)), label: LABELS[p.angle], src: url });
          } catch (_) { failed++; }
        }
      }
      if (!current(seq)) { urls.forEach(function (u) { URL.revokeObjectURL(u); }); return; }
      note.textContent = (failed ? 'No se pudieron descargar ' + failed + ' foto(s). ' : '') + (missing.length ? 'Sin foto: ' + missing.join(', ') + '.' : '');
      var both = ['frente', 'perfil', 'espalda'].filter(function (a) { return items.filter(function (x) { return x.angle === a; }).length > 1; });
      var any = items.length ? items[0].angle : 'frente';
      view.compare = deps.comparator.mount(box, items, { angle: both[0] || any });
      // The comparator revokes these when destroyed.
      Array.prototype.push.apply(view.compare.getState().ownedObjectUrls, urls);
    }

    async function refresh() {
      var list = await deps.list(clientId);
      if (!current()) return;
      view.items = list.slice();
      var days = groupByDate(view.items, clientId, deps.coachId);
      var has = function (key) { return days.some(function (d) { return d.key === key; }); };
      if (!has(view.a)) view.a = days.length ? days[0].key : '';
      if (!has(view.b)) view.b = days.length ? days[days.length - 1].key : '';
      shell();
      await compare();
    }

    function fail(error) {
      if (!current()) return;
      host.innerHTML = '<div role="alert" style="font-size:13px;color:#E8A040">' + esc('No se pudieron cargar las fotos (' + ((error && error.code) || 'error') + '). Vuelve a pulsar «Ver fotos de avance».') + '</div>';
    }

    view.onClick = async function (e) {
      var el = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!el) return;
      if (el.dataset.ppClose) return closeCoach();
      var id = el.dataset.ppRemove;
      if (!id) return;
      var item = view.items.filter(function (p) { return p.id === id; })[0];
      if (!item || !(await deps.confirm('¿Eliminar definitivamente esta fotografía del atleta?')) || !current()) return;
      try {
        if (ownPath(item, clientId, deps.coachId)) await deps.storage.remove(item.path).catch(ignoreMissing);
        await deps.removeDoc(clientId, id);
        if (current()) await refresh();
      } catch (error) { fail(error); }
    };
    view.onChange = function (e) {
      var which = e.target && e.target.dataset && e.target.dataset.ppDate;
      if (!which) return;
      view[which] = e.target.value;
      compare().catch(fail);
    };
    host.addEventListener('click', view.onClick);
    host.addEventListener('change', view.onChange);
    host.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">Cargando fotos…</div>';
    try { await refresh(); } catch (error) { fail(error); }
  }

  // Used when the Coach deletes a client, while the client record still grants access to the files.
  async function removeAllForClient(clientId, deps) {
    var items = await deps.list(clientId);
    for (var i = 0; i < items.length; i++) {
      if (ownPath(items[i], clientId, deps.coachId)) await deps.storage.remove(items[i].path).catch(ignoreMissing);
      await deps.removeDoc(clientId, items[i].id);
    }
  }

  return {
    ANGLES: ANGLES, LABELS: LABELS, MAX_BYTES: MAX_BYTES, newHex: newHex, filePath: filePath, ownPath: ownPath,
    buildRecord: buildRecord, friendlyError: friendlyError, encodePhoto: encodePhoto, guideSvg: guideSvg,
    createAthlete: createAthlete, groupByDate: groupByDate, openCoach: openCoach, closeCoach: closeCoach,
    removeAllForClient: removeAllForClient
  };
});
