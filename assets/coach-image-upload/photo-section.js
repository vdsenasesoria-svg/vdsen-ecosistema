/* VDSEN Coach — "Foto del ejercicio" section for the EXISTING visual metadata editor.
 *
 * AUGMENTS the editor, it does not fork it. The editor already has correct Save semantics (one updateDoc
 * with the metadata patch) and identity guards; this module adds a photo area and intercepts Save in the
 * CAPTURE phase. When a photo is staged the controller performs ONE Firestore write carrying both the image
 * fields and the editor's own metadata, and the original handler is stopped so a second racing updateDoc
 * cannot drop the image fields. When nothing is staged it returns { handled:false } and the editor save runs
 * exactly as before.
 *
 * PROCESS ONCE: the preview is the blob returned by prepare(), and savePrepared uploads THAT SAME blob. The
 * raw File is never previewed and never uploaded.
 */
(function (root) {
  'use strict';

  var ORIGIN = {
    UPLOADED: 'Foto subida',
    EXTERNAL: 'URL externa',
    ASSET: 'Asset local',
    NONE: 'Sin foto',
    STAGED: 'Foto nueva sin guardar',
    PENDING_REMOVE: 'La foto se eliminará al guardar',
  };
  var MESSAGES = {
    STORAGE_UNAVAILABLE: 'No se pudo iniciar el almacenamiento de imágenes.',
    INVALID: 'La imagen no es válida.',
    PROCESSING: 'Procesando imagen…',
    READY: 'Foto lista',
    UPLOADING: 'Subiendo…',
    SAVING: 'Guardando…',
    FAILED: 'No se pudo guardar la imagen.',
    CONTEXT: 'El editor cambió; vuelve a abrirlo.',
  };

  function createPhotoSection(deps) {
    /* deps = { env, controllerApi, pathsApi, getContext, generation } */
    var staged = null;
    var removeStaged = false;
    var previewUrl = null;     // THIS module creates it, so THIS module revokes it
    var gen = 0;
    var els = {};

    function revokePreview() {
      if (previewUrl) { try { deps.env.URL.revokeObjectURL(previewUrl); } catch (e) {} previewUrl = null; }
    }

    // Drops any staged photo and its preview URL. Called on every lifecycle boundary.
    function invalidate() {
      gen++;
      staged = null;
      removeStaged = false;
      revokePreview();
    }

    // The managed object currently referenced, if any. assetRef is canonical, but historical rows may
    // carry the path in imageUrl, so both are inspected.
    function currentManagedPath() {
      var ctx = deps.getContext();
      var ex = (ctx && ctx.exercise) || {};
      if (deps.pathsApi.isManagedPathFor(ex.assetRef, ctx.coachUid, ctx.exerciseId)) return ex.assetRef;
      if (deps.pathsApi.isManagedPathFor(ex.imageUrl, ctx.coachUid, ctx.exerciseId)) return ex.imageUrl;
      return '';
    }

    // ORIGIN IS DERIVED FROM THE ORIGINAL PERSISTED VALUES, not from whatever is in the inputs.
    function originLabel() {
      if (removeStaged) return ORIGIN.PENDING_REMOVE;
      if (staged) return ORIGIN.STAGED;
      var ex = (deps.getContext().exercise) || {};
      if (currentManagedPath()) return ORIGIN.UPLOADED;
      if (ex.imageUrl && /^https:\/\//i.test(ex.imageUrl)) return ORIGIN.EXTERNAL;
      if (ex.assetRef && /^assets\//i.test(ex.assetRef)) return ORIGIN.ASSET;
      return ORIGIN.NONE;
    }

    function persistedPreviewSrc() {
      var ex = (deps.getContext().exercise) || {};
      if (ex.imageUrl && /^https:\/\//i.test(ex.imageUrl)) return ex.imageUrl;
      return '';
    }

    function setStatus(text) {
      if (els.status) els.status.textContent = text || '';
    }

    function render() {
      if (!els.root) return;
      var src = previewUrl || persistedPreviewSrc();
      if (els.origin) els.origin.textContent = originLabel();
      // NO innerHTML and NO string concatenation of the URL. An ^https:// check does not make
      // concatenation into an attribute safe: a quote in a historical or manipulated Firestore value could
      // inject an event handler. The element is built with DOM APIs and the URL goes through the src
      // PROPERTY, so an adversarial value can only ever become a (failed) URL, never markup.
      if (els.preview) {
        while (els.preview.firstChild) els.preview.removeChild(els.preview.firstChild);
        if (src) {
          var img = deps.env.document.createElement('img');
          img.alt = 'Foto del ejercicio';
          img.style.maxWidth = '100%';
          img.style.maxHeight = '170px';
          img.style.borderRadius = '6px';
          img.style.border = '1px solid #444';
          img.style.display = 'block';
          img.src = src;
          els.preview.appendChild(img);
        } else {
          var ph = deps.env.document.createElement('div');
          ph.style.cssText = 'color:#777;font-size:12px;border:1px dashed #444;border-radius:6px;padding:12px;text-align:center';
          ph.textContent = 'Sin foto';
          els.preview.appendChild(ph);
        }
      }
      if (els.meta) {
        els.meta.textContent = staged
          ? staged.width + '×' + staged.height + ' · ' + (staged.bytes / 1024).toFixed(0) + ' KiB (procesada)'
          : '';
      }
      var ex = deps.getContext().exercise || {};
      var hasAny = !!(currentManagedPath() || persistedPreviewSrc() || ex.assetRef);
      if (els.pick) els.pick.textContent = (staged || hasAny) ? 'Cambiar en galería' : 'Elegir de galería';
      if (els.discard) els.discard.style.display = (staged || removeStaged) ? '' : 'none';
      if (els.remove) els.remove.style.display = (hasAny && !removeStaged) ? '' : 'none';
      if (typeof deps.onStateChange === 'function') {
        try {
          deps.onStateChange({
            origin: originLabel(),
            staged: !!staged,
            removeStaged: !!removeStaged,
            hasAny: hasAny,
            status: els.status ? els.status.textContent : '',
          });
        } catch (e) {}
      }
    }

    async function onFileChosen(file) {
      if (!file) return;
      var ctx = deps.getContext();
      if (!ctx || !ctx.coachUid || !ctx.exerciseId) { setStatus(MESSAGES.CONTEXT); return; }
      var myGen = ++gen;
      removeStaged = false;
      revokePreview();
      staged = null;
      if (els.pick) els.pick.disabled = true;
      if (els.cameraBtn) els.cameraBtn.disabled = true;
      setStatus(MESSAGES.PROCESSING);
      try {
        var token = deps.generation.token();
        var prep = await deps.controllerApi.prepare(file, { token: token, coachUid: ctx.coachUid, exerciseId: ctx.exerciseId });
        if (myGen !== gen) return;   // a superseded selection must never replace the current one
        if (!prep.ok) { staged = null; setStatus(MESSAGES.INVALID); return; }
        // KEEP THE EXACT OBJECT. Rebuilding it field by field dropped `ok: true` (and coachUid /
        // exerciseId / quality / attempts), so savePrepared() saw prepared.ok === undefined and returned
        // IMAGE_INVALID with zero uploads. Holding the same reference also makes the contract literal:
        // the preview and the upload use the same prepared object, and the two schemas cannot drift.
        staged = prep;
        previewUrl = deps.env.URL.createObjectURL(staged.blob);
        setStatus(MESSAGES.READY);
      } catch (e) {
        if (myGen === gen) { staged = null; revokePreview(); setStatus(MESSAGES.INVALID); }
      } finally {
        if (els.pick) els.pick.disabled = false;
        if (els.cameraBtn) els.cameraBtn.disabled = false;
        if (myGen === gen) render();
      }
    }

    function discard() {
      invalidate();
      setStatus('');
      render();
    }

    function stageRemoval() {
      invalidate();
      removeStaged = true;
      setStatus('La foto se eliminará al guardar.');
      render();
    }

    /* Called from the capture-phase Save handler.
     *   { handled:false }             nothing staged -> the original editor save must run
     *   { handled:true, ok, message } the controller ran (or failed) and owns the write
     */
    async function persist(metadata) {
      var ctx = deps.getContext();
      if (!ctx || !ctx.coachUid || !ctx.exerciseId || !ctx.exercise) return { handled: true, ok: false, message: MESSAGES.CONTEXT };
      if (ctx.coachId !== ctx.coachUid) return { handled: true, ok: false, message: MESSAGES.CONTEXT };
      if (!removeStaged && !staged) return { handled: false };

      var token = deps.generation.token();
      try {
        if (removeStaged) {
          setStatus(MESSAGES.UPLOADING);
          var rr = await deps.controllerApi.removeImage({
            token: token, coachUid: ctx.coachUid, exerciseId: ctx.exerciseId,
            currentPath: currentManagedPath(), metadata: metadata,
          });
          if (!rr.ok) return { handled: true, ok: false, message: rr.message };
          return { handled: true, ok: true, removed: true, removedPath: rr.removedPath || null, message: 'Foto eliminada', cleanup: rr.cleanup };
        }
        setStatus(MESSAGES.UPLOADING);
        var r = await deps.controllerApi.savePrepared(staged, {
          token: token, coachUid: ctx.coachUid, exerciseId: ctx.exerciseId,
          currentPath: currentManagedPath(), metadata: metadata,
        });
        if (!r.ok) return { handled: true, ok: false, message: r.message };
        setStatus(MESSAGES.SAVING);
        // A PENDING old-object cleanup is NOT a failure: Firestore already points at the new object.
        return { handled: true, ok: true, url: r.url, path: r.path, replaced: !!r.replaced, message: r.warning || 'Imagen actualizada', cleanup: r.cleanup };
      } catch (e) {
        // Includes the Storage-unavailable case, so the coach gets a friendly message instead of a raw
        // getProvider exception, and the rest of the editor stays usable.
        var msg = (e && e.message === 'adapter-unavailable') ? MESSAGES.STORAGE_UNAVAILABLE : MESSAGES.FAILED;
        return { handled: true, ok: false, message: msg };
      }
    }

    function attach(overlay, saveBtn) {
      var box = deps.env.document.createElement('div');
      box.id = 'vm-photo-section';
      box.style.cssText = 'width:100%;box-sizing:border-box;flex:1 0 100%;margin:14px 0;padding:12px;border:1px solid #2A2A2A;border-radius:4px;background:#111111';
      box.innerHTML = [
        '<div style="font-size:11px;letter-spacing:1.1px;text-transform:uppercase;color:#B4B4AE;font-weight:700;margin-bottom:8px">Foto del ejercicio</div>',
        '<div id="vm-photo-preview"></div>',
        '<div id="vm-photo-source" style="margin-top:8px;font-size:12px;color:#C6FF00;font-weight:600"></div>',
        '<div id="vm-photo-meta" style="font-size:11px;color:#9A9A94;min-height:14px"></div>',
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">',
          '<button type="button" id="vm-photo-camera-btn" class="btn-secondary" style="min-height:44px;border-color:rgba(198,255,0,.55);color:#C6FF00">Tomar foto</button>',
          '<button type="button" id="vm-photo-pick" class="btn-secondary" style="min-height:44px">Elegir de galería</button>',
          '<button type="button" id="vm-photo-discard" class="btn-secondary" style="display:none;min-height:44px">Descartar selección</button>',
          '<button type="button" id="vm-photo-remove" class="btn-secondary" style="display:none;min-height:44px;border-color:rgba(201,59,59,.55);color:#E05A5A">Eliminar foto</button>',
        '</div>',
        '<input type="file" id="vm-photo-camera" accept="image/jpeg,image/png,image/webp" capture="environment" style="display:none">',
        '<input type="file" id="vm-photo-file" accept="image/jpeg,image/png,image/webp" style="display:none">',
        '<div id="vm-photo-status" style="font-size:12px;min-height:16px;margin-top:8px;color:#F4F4F0" aria-live="polite"></div>',
      ].join('');
      saveBtn.parentNode.insertBefore(box, saveBtn);

      els = {
        root: box,
        preview: box.querySelector('#vm-photo-preview'),
        origin: box.querySelector('#vm-photo-source'),
        meta: box.querySelector('#vm-photo-meta'),
        cameraBtn: box.querySelector('#vm-photo-camera-btn'),
        camera: box.querySelector('#vm-photo-camera'),
        pick: box.querySelector('#vm-photo-pick'),
        discard: box.querySelector('#vm-photo-discard'),
        remove: box.querySelector('#vm-photo-remove'),
        file: box.querySelector('#vm-photo-file'),
        status: box.querySelector('#vm-photo-status'),
      };

      var handlePickedFile = function (inputEl) {
        var f = inputEl && inputEl.files && inputEl.files[0];
        if (inputEl) inputEl.value = '';   // cleared so choosing the SAME file twice still fires a change event
        if (f && typeof deps.onFilePicked === 'function') { try { deps.onFilePicked(f); } catch (e) {} }
        onFileChosen(f);
      };
      if (els.cameraBtn) els.cameraBtn.onclick = function () { if (els.camera) els.camera.click(); };
      if (els.camera) els.camera.onchange = function () { handlePickedFile(els.camera); };
      els.pick.onclick = function () { els.file.click(); };
      els.file.onchange = function () { handlePickedFile(els.file); };
      els.discard.onclick = discard;
      els.remove.onclick = stageRemoval;

      render();
      // SYNCHRONOUS. The click handler must know whether it owns this Save BEFORE any async work, because
    // event propagation cannot be cancelled after the microtask queue has run.
    function hasPendingChange() { return !!(removeStaged || staged); }

    return { persist: persist, hasPendingChange: hasPendingChange, invalidate: invalidate, destroy: destroy, originLabel: originLabel, stageFile: onFileChosen };
    }

    function destroy() {
      invalidate();
      if (els.root && els.root.parentNode) els.root.parentNode.removeChild(els.root);
      els = {};
    }

    return { attach: attach, invalidate: invalidate, destroy: destroy, ORIGIN: ORIGIN };
  }

  root.VDSEN_COACH_IMAGE_UI = { createPhotoSection: createPhotoSection, ORIGIN: ORIGIN, MESSAGES: MESSAGES };
  if (typeof module === 'object' && module.exports) module.exports = root.VDSEN_COACH_IMAGE_UI;
})(typeof window !== 'undefined' ? window : globalThis);
