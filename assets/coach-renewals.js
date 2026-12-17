// VDSEN App Coach: advisory renewals (validity, individual link, WhatsApp message, answers, re-evaluation, history).
// Nothing here activates a plan, edits a prescription, changes membership or grants the engine any authority.
(function (root) {
  'use strict';
  var R = root.VDSENRenewals;
  var deps = null;
  var state = empty();

  function empty() { return { uid: null, advisory: {}, status: {}, renewals: [], responses: [], noticeDays: R.DEFAULT_NOTICE_DAYS, coachName: '', unsubs: [], error: '', ready: 0, reviewOpen: {} }; }
  function today() { return R.dayOf(Date.now()); }
  function esc(v) { return deps.escH(String(v == null ? '' : v)); }
  function f() { return deps.fs; }
  function ref(path, id) { return f().doc(deps.db, path, id); }
  function fmt(ms) { return ms ? new Date(ms).toLocaleDateString('es-MX', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; }
  function fmtDay(day) { return R.isDay(day) ? fmt(new Date(day + 'T12:00:00').getTime()) : ''; }
  function client(id) { return (deps.clients() || []).filter(function (c) { return c.id === id; })[0] || null; }

  function renewalsOf(clientId) { return state.renewals.filter(function (r) { return r.clientId === clientId; }); }
  function summary(clientId) {
    var validity = R.validityState(state.advisory[clientId], today(), state.noticeDays);
    var renewal = R.currentRenewal(renewalsOf(clientId));
    var commercial = R.commercialState(state.status[clientId]);
    // Somebody confirmed as inactive is not chased for a renewal.
    var out = { validity: validity, renewal: renewal, process: R.processState(renewal), commercial: commercial,
      notice: commercial.code === 'INACTIVO' ? null : R.notice(validity, renewal) };
    // An archived record keeps its history but is nobody to remind.
    if ((client(clientId) || {}).archived === true) out.notice = null;
    return out;
  }

  // ── Data ──────────────────────────────────────────────────────────────────
  function init(d) { deps = d; }

  function start(uid) {
    if (state.uid === uid) return;
    stop();
    state.uid = uid;
    var mine = function (name) { return f().query(f().collection(deps.db, name), f().where('coachId', '==', uid)); };
    var listen = function (name, apply) {
      state.unsubs.push(f().onSnapshot(mine(name), function (snap) {
        if (state.uid !== uid) return;
        var docs = [];
        snap.forEach(function (d) { docs.push(Object.assign({ id: d.id }, d.data())); });
        apply(docs);
        state.ready++;
        ingest();
        changed();
      }, function (error) {
        state.error = 'No se pudieron leer las renovaciones (' + (error && error.code || 'error') + ').';
        changed();
      }));
    };
    listen('advisory', function (docs) { state.advisory = {}; state.status = {}; docs.forEach(function (d) { state.advisory[d.id] = d.validUntil; state.status[d.id] = d.status; }); });
    listen('renewals', function (docs) { state.renewals = docs; });
    listen('renewal_responses', function (docs) { state.responses = docs; });
    f().getDoc(ref('coaches', uid)).then(function (snap) {
      if (state.uid !== uid || !snap.exists()) return;
      state.noticeDays = R.noticeDaysOf(snap.data().renewalNoticeDays);
      state.coachName = snap.data().displayName || '';
      changed();
    }).catch(function () {});
  }

  function stop() {
    state.unsubs.forEach(function (u) { try { u(); } catch (_) {} });
    release();
    state = empty();
  }

  var ingesting = {};
  // Copies each answer into its renewal record once, so the history does not depend on the link.
  function ingest() {
    state.responses.forEach(function (res) {
      var r = state.renewals.filter(function (x) { return (x.tokens || []).indexOf(res.id) >= 0; })[0];
      if (!r || r.receivedAt || ingesting[r.id]) return;
      var at = res.submittedAt && res.submittedAt.toMillis ? res.submittedAt.toMillis() : null;
      if (!at) return;
      ingesting[r.id] = true;
      f().updateDoc(ref('renewals', r.id), { receivedAt: at, answers: res.answers || {} })
        .catch(function () {}).then(function () { delete ingesting[r.id]; });
    });
  }

  var refreshers = [];
  function changed() {
    refreshers = refreshers.filter(function (x) { return x.el.isConnected; });
    refreshers.forEach(function (x) {
      // Never repaint under the coach's cursor: what they are typing would be lost.
      if (!x.el.contains(document.activeElement) || !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) x.paint();
    });
    if (deps.changed) deps.changed();
  }
  function keepFresh(el, paint) {
    refreshers = refreshers.filter(function (x) { return x.el !== el && x.el.isConnected; });
    refreshers.push({ el: el, paint: paint });
  }

  async function ensureRenewal(c) {
    var open = R.currentRenewal(renewalsOf(c.id));
    if (open && R.isOpen(open)) return open;
    var id = R.newToken(root.crypto).slice(0, 24);
    var record = { coachId: state.uid, clientId: c.id, createdAt: Date.now(), tokens: [], cycleValidUntil: state.advisory[c.id] || null, previousPlanId: c.activePlanId || null };
    await f().setDoc(ref('renewals', id), record);
    var local = Object.assign({ id: id }, record);
    state.renewals = state.renewals.filter(function (x) { return x.id !== id; }).concat(local);
    return local;
  }

  function linkAlive(r) { return !!(r.token && !r.linkRevoked && r.linkExpiresAt > Date.now() + 3600000); }

  // The same link is handed out while it lives; a new one only when it expired, was revoked or was already answered.
  async function ensureLink(c) {
    var r = await ensureRenewal(c);
    if (linkAlive(r) && !r.receivedAt) return { renewal: r, url: R.linkUrl(deps.origin, r.token) };
    var token = R.newToken(root.crypto);
    var expires = Date.now() + R.LINK_DAYS * 86400000;
    var patch = { token: token, tokens: (r.tokens || []).concat(token), linkExpiresAt: expires, linkRevoked: false };
    var batch = f().writeBatch(deps.db);
    batch.set(ref('renewal_links', token), { coachId: state.uid, greeting: R.firstName(c.displayName), createdAt: f().serverTimestamp(), expiresAt: new Date(expires), revoked: false });
    batch.update(ref('renewals', r.id), patch);
    await batch.commit();
    Object.assign(r, patch);
    return { renewal: r, url: R.linkUrl(deps.origin, token) };
  }

  async function revoke(r) {
    if (r.token && !r.linkRevoked) await f().updateDoc(ref('renewal_links', r.token), { revoked: true });
    await f().updateDoc(ref('renewals', r.id), { linkRevoked: true });
  }

  // The commercial record holds only what the coach stated: a validity date, a classification, or both.
  function advisoryRecord(day, status) {
    var record = { coachId: state.uid, updatedAt: Date.now() };
    if (day) record.validUntil = day;
    if (status) record.status = status;
    return record;
  }
  async function writeAdvisory(clientId, day, status) {
    if (!day && !status) await f().deleteDoc(ref('advisory', clientId));
    else await f().setDoc(ref('advisory', clientId), advisoryRecord(day, status));
    state.advisory[clientId] = day || undefined;
    state.status[clientId] = status || undefined;
    changed();
  }
  async function setValidUntil(clientId, day) {
    if (day && !R.isDay(day)) throw new Error('Fecha no válida');
    await writeAdvisory(clientId, day, state.status[clientId]);
  }
  async function setStatus(clientId, status) {
    var next = R.commercialState(status).code;
    await writeAdvisory(clientId, state.advisory[clientId], next === 'PENDIENTE' ? '' : next);
  }

  async function complete(c, r, day) {
    if (!R.isDay(day)) throw new Error('Indica la nueva fecha de vigencia');
    if (r.token && !r.linkRevoked) await revoke(r);
    var batch = f().writeBatch(deps.db);
    batch.set(ref('advisory', c.id), advisoryRecord(day, state.status[c.id]));
    batch.update(ref('renewals', r.id), { completedAt: Date.now(), newValidUntil: day,
      newPlanId: c.activePlanId && c.activePlanId !== r.previousPlanId ? c.activePlanId : null });
    await batch.commit();
  }

  // ── Photographs: private files in Storage (never a public link), one index document each in the client's photo library. ──
  // The index lives in clients/{id}/exercise_photos with kind 'renewal'; the file under the per-client path of that library,
  // which only this coach can write and only this coach or that athlete can read.
  var MAX_PHOTO_BYTES = 500 * 1024;
  var shown = [];
  function encodePhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('No se pudo leer la imagen')); };
      img.onload = function () {
        URL.revokeObjectURL(url);
        var side = 1600;
        var attempt = function (left) {
          var scale = Math.min(1, side / Math.max(img.width, img.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            if (blob && blob.size <= MAX_PHOTO_BYTES) return resolve(blob);
            if (!left) return reject(new Error('La imagen es demasiado grande'));
            side = Math.round(side * 0.75);
            attempt(left - 1);
          }, 'image/jpeg', 0.82);
        };
        attempt(4);
      };
      img.src = url;
    });
  }
  function photoDoc(clientId, id) { return f().doc(deps.db, 'clients', clientId, 'exercise_photos', id); }
  function photoQuery(clientId, renewalId) {
    return f().query(f().collection(deps.db, 'clients', clientId, 'exercise_photos'), f().where('kind', '==', 'renewal'), f().where('renewalId', '==', renewalId));
  }
  function filePath(clientId, photoId) { return 'exercise-media/' + state.uid + '/clients/' + clientId + '/' + photoId + '/image-' + R.newToken(root.crypto).slice(0, 16); }
  async function addPhotos(c, r, files, hostEl) {
    var photoUx = root.VDSEN_COACH_PHOTO_UX;
    for (var i = 0; i < files.length; i++) {
      if (photoUx && hostEl) {
        photoUx.renderPreUploadPreview(hostEl, files, 'Optimizando y subiendo fotografía ' + (i + 1) + ' de ' + files.length + '…');
      }
      var blob = await encodePhoto(files[i]);
      var id = R.newToken(root.crypto).slice(0, 24);
      var path = filePath(c.id, id);
      // The index goes first: the file rule only accepts a file whose index document exists.
      await f().setDoc(photoDoc(c.id, id), { coachId: state.uid, clientId: c.id, kind: 'renewal', renewalId: r.id, path: path, consentAt: Date.now(), createdAt: Date.now() });
      try {
        await deps.storage.upload(path, blob, { contentType: 'image/jpeg' });
      } catch (error) {
        await f().deleteDoc(photoDoc(c.id, id)).catch(function () {});
        throw error;
      }
    }
    if (photoUx && hostEl) {
      photoUx.renderPreUploadPreview(hostEl, files, 'Subida completada (' + files.length + '/' + files.length + ').');
    }
    await f().updateDoc(ref('renewals', r.id), { photosReceivedAt: Date.now() });
  }
  async function removePhoto(clientId, photo) {
    try { await deps.storage.remove(photo.path); } catch (error) { if (!error || error.code !== 'storage/object-not-found') throw error; }
    await f().deleteDoc(photoDoc(clientId, photo.id));
  }
  function release() { shown.forEach(function (u) { URL.revokeObjectURL(u); }); shown = []; }
  async function paintPhotos(box, clientId, renewalId) {
    var snap = await f().getDocs(photoQuery(clientId, renewalId));
    var list = [];
    snap.forEach(function (d) { list.push(Object.assign({ id: d.id }, d.data())); });
    list.sort(function (a, b) { return a.createdAt - b.createdAt; });
    release();
    box.textContent = list.length ? '' : 'Sin fotografías guardadas.';
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var wrap = document.createElement('div');
      wrap.style.cssText = 'display:inline-block;margin:0 8px 8px 0;text-align:center;vertical-align:top;max-width:130px';
      try {
        var url = URL.createObjectURL(await deps.storage.blob(p.path));
        shown.push(url);
        var img = document.createElement('img');
        img.src = url; img.alt = 'Fotografía de reevaluación del ' + fmt(p.createdAt);
        img.style.cssText = 'width:110px;height:146px;object-fit:cover;border:1px solid var(--border);border-radius:4px;display:block';
        wrap.appendChild(img);
      } catch (error) {
        var failed = document.createElement('div');
        failed.textContent = 'No se pudo descargar la foto del ' + fmt(p.createdAt) + ' (' + (error && error.code || 'error') + ').';
        wrap.appendChild(failed);
      }
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'btn-secondary'; del.textContent = 'Quitar';
      del.style.cssText = 'font-size:11px;margin-top:4px;min-height:32px';
      del.onclick = (function (photo) {
        return async function () {
          if (!(await deps.confirm('¿Eliminar definitivamente esta fotografía?'))) return;
          try { await removePhoto(clientId, photo); await paintPhotos(box, clientId, renewalId); } catch (error) { fail(error); }
        };
      })(p);
      wrap.appendChild(del); box.appendChild(wrap);
    }
  }

  // ── Message dialog ────────────────────────────────────────────────────────
  async function openMessage(c) {
    var made = await ensureLink(c);
    var coach = deps.coach() || {};
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:99998;display:flex;align-items:center;justify-content:center;padding:16px';
    ov.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Mensaje de renovación" style="background:#141414;border:1px solid var(--border-strong);border-radius:4px;padding:18px;max-width:540px;width:100%;max-height:90vh;overflow-y:auto">' +
      '<div style="font-weight:700;margin-bottom:4px">Mensaje de renovación</div>' +
      '<div style="font-size:12px;color:var(--text-muted);margin-bottom:10px">Puedes editarlo. Tú confirmas el envío en WhatsApp. El enlace vence el ' + esc(fmt(made.renewal.linkExpiresAt)) + '.</div>' +
      '<textarea class="input-field" data-msg style="width:100%;height:260px;font-size:13px;line-height:1.5"></textarea>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">' +
      '<button type="button" class="btn-primary" data-do="wa" style="min-height:44px">Abrir WhatsApp</button>' +
      '<button type="button" class="btn-secondary" data-do="copy" style="min-height:44px">Copiar mensaje</button>' +
      '<button type="button" class="btn-secondary" data-do="sent" style="min-height:44px">Ya lo envié</button>' +
      '<button type="button" class="btn-secondary" data-do="close" style="min-height:44px;margin-left:auto">Cerrar</button></div></div>';
    var box = ov.querySelector('[data-msg]');
    box.value = R.message(R.firstName(c.displayName), made.url, state.coachName || coach.displayName);
    var phone = String(c.phone || '').replace(/\D/g, '');
    ov.addEventListener('click', async function (e) {
      var act = e.target === ov ? 'close' : e.target.getAttribute('data-do');
      if (!act) return;
      if (act === 'close') return ov.remove();
      if (act === 'copy') return copy(box.value, 'Mensaje copiado');
      if (act === 'wa') { root.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(box.value), '_blank', 'noopener'); return; }
      try {
        await f().updateDoc(ref('renewals', made.renewal.id), { sentAt: Date.now() });
        deps.showToast('Marcada como enviada');
        ov.remove();
      } catch (error) { fail(error); }
    });
    document.body.appendChild(ov);
  }

  function copy(text, ok) {
    var done = function () { deps.showToast(ok); };
    if (root.navigator.clipboard) return root.navigator.clipboard.writeText(text).then(done, function () { root.prompt('Copia el texto:', text); });
    root.prompt('Copia el texto:', text);
  }
  function fail(error) { deps.showToast('No se pudo guardar: ' + (error && (error.message || error.code) || 'error'), true); }

  // ── Client block ──────────────────────────────────────────────────────────
  function chip(text, color) { return '<span class="vdsen-badge-prio" style="color:' + color + ';border-color:' + color + '55;background:' + color + '14">' + esc(text) + '</span>'; }
  function validityColor(code) { return code === 'VENCIDO' ? '#E05A5A' : code === 'PROXIMO' ? '#C6FF00' : code === 'VIGENTE' ? '#44BB88' : '#A8A8A0'; }
  function btn(act, label, primary) { return '<button type="button" data-act="' + act + '" class="' + (primary ? 'btn-primary' : 'btn-secondary') + '" style="min-height:44px;font-size:12px">' + esc(label) + '</button>'; }
  function row(html) { return '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px">' + html + '</div>'; }
  function statusSelect(clientId, attr, label) {
    var current = R.commercialState(state.status[clientId]).code;
    var option = function (value, text) { return '<option value="' + value + '"' + (value === current ? ' selected' : '') + '>' + text + '</option>'; };
    return '<select ' + attr + ' class="input-field" style="width:auto" aria-label="' + esc(label) + '">' +
      option('PENDIENTE', 'Pendiente de clasificación') + option('ACTIVO', 'Activo confirmado') + option('INACTIVO', 'Inactivo confirmado') + '</select>';
  }
  function answersHtml(answers) {
    return R.ANSWER_FIELDS.filter(function (q) { return answers && answers[q.key]; }).map(function (q) {
      return '<div style="margin-top:8px"><div style="font-size:11px;color:var(--text-muted)">' + esc(q.label) + '</div><div style="font-size:13px;white-space:pre-wrap">' + esc(answers[q.key]) + '</div></div>';
    }).join('');
  }

  function clientBlockHtml(clientId) {
    var s = summary(clientId), r = s.renewal, open = r && R.isOpen(r);
    var html = '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><strong style="margin-right:auto">Renovación de asesoría</strong>' +
      chip(s.validity.label, validityColor(s.validity.code)) + (r ? chip(s.process.label, '#F4F4F0') : '') + '</div>';
    if (state.error) html += '<div style="color:#E05A5A;font-size:12px;margin-top:8px">' + esc(state.error) + '</div>';
    html += row('<label style="font-size:12px;color:var(--text-muted)">Clasificación comercial</label>' + statusSelect(clientId, 'data-status-own', 'Clasificación comercial') +
      '<span style="font-size:11px;color:var(--text-muted)">No activa planes ni cambia quién usa el motor.</span>');
    html += row('<label style="font-size:12px;color:var(--text-muted)">Asesoría vigente hasta <input type="date" data-valid class="input-field" style="width:auto;margin-left:6px" value="' + esc(state.advisory[clientId] || '') + '"></label>' + btn('valid', 'Guardar fecha'));
    html += row(btn('send', open && r.sentAt ? 'Reenviar ficha por WhatsApp' : 'Enviar ficha por WhatsApp', true) + btn('copy', 'Copiar enlace') +
      (root.navigator.share ? btn('share', 'Compartir enlace') : '') + (open && linkAlive(r) && !r.receivedAt ? btn('revoke', 'Revocar enlace') : ''));
    if (open) {
      var dates = ['Iniciada ' + fmt(r.createdAt)];
      if (r.sentAt) dates.push('enviada ' + fmt(r.sentAt));
      if (r.receivedAt) dates.push('recibida ' + fmt(r.receivedAt));
      if (linkAlive(r) && !r.receivedAt) dates.push('enlace vigente hasta ' + fmt(r.linkExpiresAt));
      if (r.photosReceivedAt) dates.push('fotos ' + fmt(r.photosReceivedAt));
      html += '<div style="font-size:11px;color:var(--text-muted);margin-top:8px">' + esc(dates.join(' · ')) + '</div>';
      if (r.receivedAt) html += '<div style="border-top:1px solid var(--border);margin-top:10px;padding-top:4px">' + answersHtml(r.answers) + '</div>' +
        (deps.nextPlan ? row(btn('nextplan', 'Preparar siguiente plan', true)) : '');
      html += '<div style="border-top:1px solid var(--border);margin-top:12px;padding-top:10px"><strong style="font-size:13px">Reevaluación visual</strong>' +
        row('<label class="btn-secondary" style="min-height:44px;font-size:12px;display:inline-flex;align-items:center;cursor:pointer">Guardar fotos recibidas<input type="file" accept="image/*" multiple data-photos style="display:none"></label>' +
          btn('photos', 'Ver fotos') + (r.photosReceivedAt ? '' : btn('photosok', 'Marcar fotos recibidas')) + (r.reevaluation === 'PENDIENTE' ? '' : btn('reeval', 'Dejar pendiente')) + (r.reevaluation === 'COMPLETADA' ? '' : btn('reevaldone', 'Marcar reevaluada'))) +
        '<div style="font-size:11px;color:var(--text-muted);margin-top:6px">Voluntarias y con ropa deportiva habitual. Se guardan en privado hasta que las quites o elimines al cliente.</div>' +
        '<div data-photo-box style="margin-top:8px;font-size:12px;color:var(--text-muted)"></div></div>';
      html += '<div style="margin-top:8px"><textarea data-notes class="input-field" rows="3" style="width:100%" placeholder="Observaciones del coach sobre este periodo">' + esc(r.coachNotes || '') + '</textarea></div>' + row(btn('notes', 'Guardar observaciones'));
      html += '<div style="border-top:1px solid var(--border);margin-top:12px;padding-top:4px">' + row('<label style="font-size:12px;color:var(--text-muted)">Nueva vigencia <input type="date" data-next class="input-field" style="width:auto;margin-left:6px" value="' +
        esc(R.nextValidUntil(state.advisory[clientId], today(), 1)) + '"></label>' + btn('complete', 'Completar renovación', true) + btn('cancel', 'Cancelar renovación')) +
        '<div style="font-size:11px;color:var(--text-muted);margin-top:6px">Completar no activa ni modifica ningún plan.</div></div>';
    }
    var past = renewalsOf(clientId).filter(function (x) { return !R.isOpen(x); }).sort(function (a, b) { return b.createdAt - a.createdAt; });
    if (past.length) {
      html += '<details style="margin-top:12px"><summary style="cursor:pointer;font-size:12px;color:var(--text-muted)">Historial de renovaciones (' + past.length + ')</summary>' + past.map(function (x) {
        var head = x.completedAt ? 'Completada ' + fmt(x.completedAt) + (x.newValidUntil ? ' · vigente hasta ' + fmtDay(x.newValidUntil) : '') : 'Cancelada ' + fmt(x.cancelledAt);
        return '<div style="border-top:1px solid var(--border);margin-top:8px;padding-top:6px"><div style="font-size:12px">' + esc(head + (x.newPlanId ? ' · con plan nuevo' : '')) + '</div>' +
          answersHtml(x.answers) + (x.coachNotes ? '<div style="font-size:12px;color:var(--text-muted);white-space:pre-wrap;margin-top:6px">' + esc(x.coachNotes) + '</div>' : '') +
          (x.photosReceivedAt ? '<button type="button" data-act="oldphotos" data-renewal="' + esc(x.id) + '" class="btn-secondary" style="font-size:11px;margin-top:6px">Ver fotos</button><div data-old="' + esc(x.id) + '"></div>' : '') + '</div>';
      }).join('') + '</details>';
    }
    return html;
  }

  function renderClientBlock(el, clientId) {
    var paint = function () { el.innerHTML = clientBlockHtml(clientId); };
    var run = async function (act, target) {
      var c = client(clientId);
      if (!c) return deps.showToast('Cliente no disponible; actualiza la lista', true);
      var r = R.currentRenewal(renewalsOf(clientId));
      var value = function (sel) { var n = el.querySelector(sel); return n ? n.value : ''; };
      if (act === 'valid') { await setValidUntil(clientId, value('[data-valid]')); deps.showToast('Vigencia guardada'); }
      if (act === 'send') await openMessage(c);
      if (act === 'copy') { var made = await ensureLink(c); await copy(made.url, 'Enlace copiado'); }
      if (act === 'share') { var share = await ensureLink(c); try { await root.navigator.share({ title: 'Ficha de renovación VDSEN', url: share.url }); } catch (_) {} }
      if (act === 'revoke' && r && await deps.confirm('El enlace dejará de funcionar. ¿Revocarlo?')) await revoke(r);
      if (act === 'nextplan' && r) await deps.nextPlan(clientId);
      if (act === 'photosok' && r) { await f().updateDoc(ref('renewals', r.id), { photosReceivedAt: Date.now() }); deps.showToast('Recepción registrada'); }
      if (act === 'photos' && r) await paintPhotos(el.querySelector('[data-photo-box]'), clientId, r.id);
      if (act === 'oldphotos') await paintPhotos(el.querySelector('[data-old="' + target.getAttribute('data-renewal') + '"]'), clientId, target.getAttribute('data-renewal'));
      if (act === 'reeval' && r) await f().updateDoc(ref('renewals', r.id), { reevaluation: 'PENDIENTE' });
      if (act === 'reevaldone' && r) await f().updateDoc(ref('renewals', r.id), { reevaluation: 'COMPLETADA', reevaluatedAt: Date.now() });
      if (act === 'notes' && r) { await f().updateDoc(ref('renewals', r.id), { coachNotes: value('[data-notes]').slice(0, 4000) }); deps.showToast('Observaciones guardadas'); }
      if (act === 'complete' && r && await deps.confirm('¿Completar la renovación con la nueva vigencia? No activa ni modifica ningún plan.')) { await complete(c, r, value('[data-next]')); deps.showToast('Renovación completada'); }
      if (act === 'cancel' && r && await deps.confirm('¿Cancelar esta renovación? Queda en el historial.')) { await revoke(r); await f().updateDoc(ref('renewals', r.id), { cancelledAt: Date.now() }); }
    };
    el.onclick = async function (e) {
      var target = e.target.closest('[data-act]');
      if (!target || target.disabled) return;
      target.disabled = true;
      try { await run(target.getAttribute('data-act'), target); } catch (error) { fail(error); }
      target.disabled = false;
    };
    el.onchange = async function (e) {
      if (e.target.hasAttribute('data-status-own')) {
        var chosen = e.target;
        try { await setStatus(clientId, chosen.value); deps.showToast('Clasificación guardada'); chosen.blur(); } catch (error) { fail(error); }
        return;
      }
      if (!e.target.hasAttribute('data-photos') || !e.target.files.length) return;
      var c = client(clientId), r = R.currentRenewal(renewalsOf(clientId));
      if (!c || !r) return;
      var input = e.target, files = Array.prototype.slice.call(input.files);
      input.value = '';
      if (!(await deps.confirm('¿Confirmas que el cliente envió estas fotografías voluntariamente, con ropa deportiva habitual, y autoriza que las guardes para su reevaluación?'))) return;
      try {
        deps.showToast('Guardando fotografías…');
        var photoHost = el.querySelector('[data-photo-box]');
        await addPhotos(c, r, files, photoHost);
        deps.showToast('Fotografías guardadas');
        await paintPhotos(el.querySelector('[data-photo-box]'), clientId, r.id);
      } catch (error) { fail(error); }
    };
    keepFresh(el, paint);
    paint();
  }

  // ── Renewals section ──────────────────────────────────────────────────────
  function panelHtml() {
    var rows = (deps.clients() || []).filter(function (c) { return c.archived !== true; }).map(function (c) { return { c: c, s: summary(c.id) }; });
    var dated = rows.filter(function (x) { return x.s.validity.code !== 'SIN_FECHA' || x.s.renewal; });
    var undated = rows.filter(function (x) { return x.s.validity.code === 'SIN_FECHA' && !x.s.renewal; });
    var rank = function (x) { return x.s.notice ? x.s.notice.severity : 3; };
    dated.sort(function (a, b) { return rank(a) - rank(b) || (a.s.validity.days === null ? 1e9 : a.s.validity.days) - (b.s.validity.days === null ? 1e9 : b.s.validity.days); });
    var line = function (x) {
      var until = state.advisory[x.c.id] ? 'vigente hasta ' + fmtDay(state.advisory[x.c.id]) : '';
      return '<div class="vdsen-row"><div class="min-w-0"><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><strong style="font-size:14px">' + esc(x.c.displayName || 'Cliente') + '</strong>' +
        chip(x.s.validity.label, validityColor(x.s.validity.code)) + (x.s.renewal ? chip(x.s.process.label, '#F4F4F0') : '') + '</div>' +
        '<div style="font-size:12px;color:var(--text-muted)">' + esc(until) + '</div></div>' +
        '<button type="button" data-open="' + esc(x.c.id) + '" class="btn-secondary" style="min-height:40px;font-size:12px;flex-shrink:0">Abrir</button></div>';
    };
    var count = function (code) { return rows.filter(function (x) { return x.s.commercial.code === code; }).length; };
    var pending = rows.filter(function (x) { return x.s.commercial.code === 'PENDIENTE'; });
    var classified = rows.filter(function (x) { return x.s.commercial.code !== 'PENDIENTE'; });
    // What the owner needs to decide: the plan, the validity, an open renewal; "Ver" opens the record and its engine diagnosis.
    var reviewRow = function (x) {
      var name = x.c.displayName || 'Cliente';
      return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px"><span style="font-size:13px;margin-right:auto">' + esc(name) + '</span>' +
        chip(x.c.activePlanId ? 'Con plan' : 'Sin plan', '#A8A8A0') + chip(x.s.validity.label, validityColor(x.s.validity.code)) +
        (x.s.renewal ? chip(x.s.process.label, '#F4F4F0') : '') +
        '<button type="button" data-view="' + esc(x.c.id) + '" class="btn-secondary" style="min-height:36px;font-size:12px" aria-label="Ver ficha y diagnóstico de ' + esc(name) + '">Ver</button>' +
        statusSelect(x.c.id, 'data-status="' + esc(x.c.id) + '"', 'Clasificación de ' + name) + '</div>';
    };
    var group = function (key, title, list) {
      return list.length ? '<details style="margin-top:8px"' + (state.reviewOpen[key] ? ' open' : '') + '><summary data-review="' + key + '" style="cursor:pointer;font-size:12px;color:var(--text-muted);min-height:32px">' +
        title + ' (' + list.length + ')</summary>' + list.map(reviewRow).join('') + '</details>' : '';
    };
    var review = '<div class="card p-4 mb-3"><strong>Clasificación comercial</strong>' +
      '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">' + chip('Activos confirmados ' + count('ACTIVO'), '#44BB88') +
      chip('Inactivos ' + count('INACTIVO'), '#A8A8A0') + chip('Por clasificar ' + pending.length, '#C6FF00') + '</div>' +
      group('pending', 'Revisar pendientes', pending) + group('done', 'Ver clasificados', classified) +
      '<div style="font-size:11px;color:var(--text-muted);margin-top:8px">Es tu registro comercial. No activa planes ni cambia quién usa el motor.</div></div>';
    return review + '<div class="card p-4 mb-3">' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><strong style="margin-right:auto">Vigencia de asesorías</strong>' +
      '<label style="font-size:12px;color:var(--text-muted)">Avisar <input type="number" min="1" max="60" data-notice class="input-field" style="width:70px;margin:0 6px" value="' + state.noticeDays + '"> días antes</label></div>' +
      (state.error ? '<div style="color:#E05A5A;font-size:12px;margin-top:8px">' + esc(state.error) + '</div>' : '') +
      '<div style="margin-top:8px">' + (dated.map(line).join('') || '<div style="font-size:12px;color:var(--text-muted)">Aún no hay fechas de vigencia. Asígnalas abajo.</div>') + '</div>' +
      (undated.length ? '<details style="margin-top:8px"' + (dated.length ? '' : ' open') + '><summary style="cursor:pointer;font-size:12px;color:var(--text-muted)">Sin fecha de vigencia (' + undated.length + ')</summary>' +
        undated.map(function (x) {
          return '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px"><span style="font-size:13px;margin-right:auto">' + esc(x.c.displayName || 'Cliente') + '</span>' +
            '<input type="date" data-date="' + esc(x.c.id) + '" class="input-field" style="width:auto" aria-label="Vigencia de ' + esc(x.c.displayName || 'cliente') + '"></div>';
        }).join('') + '</details>' : '') + '</div>';
  }

  function renderPanel(el) {
    var paint = function () { el.innerHTML = panelHtml(); };
    el.onclick = function (e) {
      // The list being reviewed stays open while each choice repaints the panel.
      var summaryEl = e.target.closest('[data-review]');
      if (summaryEl) state.reviewOpen[summaryEl.getAttribute('data-review')] = !summaryEl.closest('details').open;
      var target = e.target.closest('[data-open],[data-view]');
      if (target) deps.openClient(target.getAttribute('data-open') || target.getAttribute('data-view'));
    };
    el.onchange = async function (e) {
      try {
        if (e.target.hasAttribute('data-status')) { await setStatus(e.target.getAttribute('data-status'), e.target.value); deps.showToast('Clasificación guardada'); e.target.blur(); }
        if (e.target.hasAttribute('data-date') && e.target.value) { await setValidUntil(e.target.getAttribute('data-date'), e.target.value); deps.showToast('Vigencia guardada'); e.target.blur(); }
        if (e.target.hasAttribute('data-notice')) {
          var days = R.noticeDaysOf(e.target.value);
          await f().updateDoc(ref('coaches', state.uid), { renewalNoticeDays: days });
          state.noticeDays = days;
          e.target.blur();
          changed();
        }
      } catch (error) { fail(error); }
    };
    keepFresh(el, paint);
    paint();
  }

  function inboxItems() {
    return (deps.clients() || []).map(function (c) {
      var s = summary(c.id);
      if (!s.notice) return null;
      return { id: 'adv_' + c.id, category: 'renovaciones', severity: Math.min(2, s.notice.severity), title: c.displayName || 'Cliente',
        detail: s.notice.detail, ctaLabel: s.notice.cta, action: 'detail', targetId: c.id, tab: 'plan', openRenewal: true,
        ts: (s.renewal && s.renewal.receivedAt) || 0 };
    }).filter(Boolean);
  }
  function needsRenewal(clientId) {
    var s = summary(clientId);
    return !!(s.notice || (s.renewal && R.isOpen(s.renewal)));
  }

  async function forget(clientId) {
    var snap = await f().getDocs(f().query(f().collection(deps.db, 'clients', clientId, 'exercise_photos'), f().where('kind', '==', 'renewal')));
    var photos = [];
    snap.forEach(function (d) { photos.push(Object.assign({ id: d.id }, d.data())); });
    for (var i = 0; i < photos.length; i++) await removePhoto(clientId, photos[i]);
    var own = renewalsOf(clientId);
    for (var j = 0; j < own.length; j++) if (own[j].token && !own[j].linkRevoked && !own[j].receivedAt) await revoke(own[j]);
    if (state.advisory[clientId] || state.status[clientId]) await writeAdvisory(clientId, '', '');
  }

  root.VDSENCoachRenewals = { forget: forget, init: init, start: start, stop: stop, summary: summary, renderClientBlock: renderClientBlock,
    renderPanel: renderPanel, inboxItems: inboxItems, needsRenewal: needsRenewal };
})(window);
