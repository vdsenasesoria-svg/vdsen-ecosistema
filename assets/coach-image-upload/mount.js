/* VDSEN Coach — mount the "Foto del ejercicio" section into the EXISTING visual metadata editor.
 *
 * Kept separate from vdsen-coach.html so the integration is reviewable and testable on its own. It is
 * loaded as a classic script, so it reads the current exercise through a re-exported accessor
 * (window.VDSEN_VISUAL_EDITOR_CTX) rather than reaching into module scope.
 *
 * The Save interception happens in the CAPTURE phase: when a photo is staged the photo section runs the
 * controller and the original editor save is stopped, so ONE Firestore write publishes both the image and
 * the editor's metadata. When nothing is staged, mount() returns a handle whose persist() answers
 * { handled:false } and the editor save runs untouched.
 */
(function (root) {
  'use strict';

  function mount(opts) {
    var alive = true;   // cleared by destroy(); gates every late presentation effect
    var env = opts.env;
    var overlay = opts.overlay;
    var saveBtn = opts.saveBtn;
    var statusEl = opts.statusEl;
    var ctx = opts.ctx;
    var controller = opts.controller;
    var paths = opts.paths;

    var section = root.VDSEN_COACH_IMAGE_UI.createPhotoSection({
      env: env,
      controllerApi: controller,
      pathsApi: paths,
      getContext: function () {
        var c = ctx.current();
        return {
          coachUid: c.coachUid,
          coachId: c.coachId,
          exerciseId: c.exerciseId,
          exercise: c.exercise,
        };
      },
      generation: { token: function () { return ctx.token(); } },
      onStateChange: opts.onStateChange,
      onFilePicked: opts.onFilePicked,
    });

    var handle = section.attach(overlay, saveBtn);

    function buildMetadata() {
      if (typeof opts.buildMetadata === 'function') return opts.buildMetadata();
      return root.VDSEN_VISUAL_METADATA_EDITOR.buildPatch({
        gym: opts.read('vm-gym'),
        equipment: opts.read('vm-equipment'),
        assetRef: opts.read('vm-asset'),
        imageUrl: opts.read('vm-image'),
        technicalObjective: opts.read('vm-objective'),
        setup: opts.read('vm-setup'),
        execution: opts.read('vm-execution'),
        instructions: opts.read('vm-instructions'),
        commonErrors: opts.read('vm-errors'),
        variants: opts.read('vm-variants'),
        videoUrl: opts.read('vm-video'),
      });
    }

    // Capture phase. The decision to intercept is made SYNCHRONOUSLY, before any async work, because
    // propagation cannot be cancelled once the handler returns: stopPropagation() inside a .then() would
    // run after saveBtn.onclick had already been reached, allowing TWO Firestore publications for one Save.
    saveBtn.addEventListener('click', function (ev) {
      // Nothing staged: do not preventDefault, do not stop propagation, do not disable Save, do not start
      // async work. The original editor save runs exactly as it always did.
      if (!handle.hasPendingChange()) return;

      // From here this click belongs to the image path, so the original handler must never execute.
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (opts.onIntercept) opts.onIntercept();   // harness observation point, no product behaviour

      // THE UI IDENTITY THIS SAVE BELONGS TO, captured synchronously. Every presentation effect below is
      // gated on it, so nothing from this operation can reach a later session.
      var savedToken = ctx.token();
      var savedExercise = ctx.current && ctx.current() ? ctx.current().exerciseId : null;

      var metadata;
      try { metadata = buildMetadata(); }
      catch (e) {
        if (statusEl) statusEl.textContent = e.message || 'No se pudo guardar';
        return;   // original handler stays suppressed; nothing was written anywhere
      }

      saveBtn.disabled = true;
      var restore = function () { saveBtn.disabled = false; };

      // UI-only settlement check. It answers "is this the same editor session that started the save?" and
      // deliberately says nothing about whether the data operation succeeded.
      function stillMine() {
        if (!alive) return false;                       // the mount was destroyed
        if (ctx.token() !== savedToken) return false;   // generation, coach or exercise changed
        var c = ctx.current && ctx.current();
        if (!c || c.exerciseId !== savedExercise) return false;
        return true;
      }

      var runSave = typeof opts.beforePersist === 'function'
        ? Promise.resolve(opts.beforePersist()).then(function (pre) {
            if (pre && pre.ok === false) return { handled: true, ok: false, message: pre.message || 'No se pudo preparar el registro' };
            if (!stillMine()) return { handled: false };
            return handle.persist(metadata);
          })
        : Promise.resolve(handle.persist(metadata));

      runSave.then(function (out) {
        // CASE B: a committed publish must never be rolled back, so a suppressed UI is not a data failure.
        if (!out || out.handled !== true) { if (stillMine()) restore(); return; }
        if (!stillMine()) {
          // Late settlement: no stale toast, no stale onDone, no catalog reload into the next session.
          if (opts.onStaleSettlement) opts.onStaleSettlement(out);
          return;
        }
        if (out.ok) {
          if (root.showToast) root.showToast(out.message || 'Imagen actualizada', false);
          // cleanup === 'PENDING' is NOT a failure: Firestore already points at the new object and the only
          // residue is an orphaned old object. Reported, never escalated.
          section.destroy();
          if (opts.onDone) opts.onDone(out);
        } else {
          restore();
          if (statusEl) statusEl.textContent = out.message || 'No se pudo guardar la imagen';
        }
      }, function (err) {
        if (!stillMine()) return;
        restore();
        if (statusEl) statusEl.textContent = (err && err.message) || 'No se pudo guardar la imagen';
      });
    }, true);

    return {
      section: section, persist: handle.persist, hasPendingChange: handle.hasPendingChange,
      stageFile: handle.stageFile,
      isAlive: function () { return alive; },
      destroy: function () { if (!alive) return; alive = false; section.destroy(); },
    };
  }

  root.VDSEN_COACH_IMAGE_MOUNT = { mount: mount };
  if (typeof module === 'object' && module.exports) module.exports = root.VDSEN_COACH_IMAGE_MOUNT;
})(typeof window !== 'undefined' ? window : globalThis);
