'use strict';
// T1471 — technique video (YouTube) per catalog exercise: validation, identity resolution, embed lifecycle, save paths.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const CLIENT = read('vdsen-cliente.html');
const COACH = read('vdsen-coach.html');
const EDITOR = require('../assets/exercise-visual-metadata-editor.js');
const ADAPTER = require('../assets/coach-image-upload/firebase-adapter.js');

const A = 'AAAAAAAAAAA';
const B = 'BBBBBBBBBBB';
const url = (id) => 'https://youtu.be/' + id;

function fnSource(name) {
  const start = CLIENT.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing ' + name);
  const end = CLIENT.indexOf('\n}', start);
  return CLIENT.slice(start, end + 2);
}

function element() {
  const classes = new Set();
  return {
    innerHTML: '', focus() {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) }
  };
}

function athlete(entries, plan, extra = {}) {
  const els = { techVideoModal: element(), techVideoStage: element(), techVideoClose: element() };
  const sandbox = Object.assign({
    EXERCISE_CATALOG_ENTRIES: entries,
    ACTIVE_GYM_ID: '', ACTIVE_GYM_NAME: 'Sede Uno',
    CURRENT_WEEK: 1, LOGS: {},
    PLAN: { entrenamiento: { sesiones: [{ exercises: plan }] } },
    navigator: { onLine: true },
    setTimeout: () => {},
    document: { getElementById: (id) => els[id] || null, body: { style: {} }, activeElement: null },
    _escHTml: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  }, extra);
  vm.createContext(sandbox);
  const block = CLIENT.slice(CLIENT.indexOf('// ── T1471 — video de técnica'), CLIENT.indexOf('var _exerciseSheetPreviousFocus'));
  const helpers = ['_normalizeExerciseCatalogKey', '_mediaNameKey', '_catalogMediaFor', '_findPrescribedVariant',
    '_decorateResolvedExerciseCatalog', '_findVariantEquipmentCatalogMatch', '_safeClientMediaUrl', '_getPlanExerciseAt'].map(fnSource);
  vm.runInContext(helpers.join('\n') + '\n' + block, sandbox);
  sandbox.els = els;
  return sandbox;
}

test('the athlete parser accepts only https YouTube links', () => {
  const s = athlete([], []);
  for (const ok of [
    'https://www.youtube.com/watch?v=' + A, 'https://youtube.com/watch?t=3&v=' + A, 'https://m.youtube.com/watch?v=' + A,
    'https://youtu.be/' + A + '?si=x', 'https://www.youtube.com/shorts/' + A, 'https://www.youtube.com/embed/' + A
  ]) {
    assert.equal(s._youTubeVideoId(ok), A, ok);
    assert.equal(EDITOR.youTubeUrl(' ' + ok + ' '), ok, ok);
  }
  for (const bad of [
    'http://youtu.be/' + A, 'https://vimeo.com/123', 'https://youtube.com.evil.test/watch?v=' + A,
    'https://evil.test/?u=https://youtu.be/' + A, 'https://youtu.be/short', 'https://youtu.be/' + A + 'x',
    'https://youtu.be/' + A + '"><script>', 'javascript:alert(1)', 'https://www.youtube.com/@canal'
  ]) {
    assert.equal(s._youTubeVideoId(bad), '', bad);
    assert.throws(() => EDITOR.youTubeUrl(bad), /YouTube/, bad);
  }
  assert.equal(EDITOR.youTubeUrl(''), '', 'empty clears the video');
});

test('coach save paths keep videoUrl and allow clearing it', async () => {
  assert.equal(EDITOR.buildPatch({ videoUrl: url(A) }).videoUrl, url(A));
  assert.equal(EDITOR.buildPatch({ videoUrl: '' }).videoUrl, '');
  assert.equal('videoUrl' in EDITOR.buildPatch({}), false, 'a caller without the field never clears the stored video');
  const writes = [];
  const adapter = ADAPTER.createAdapter({ db: {}, doc: () => ({}), updateDoc: async (_ref, patch) => writes.push(patch) });
  await adapter.publishExerciseImage('ex1', { videoUrl: url(A) });
  assert.equal(writes[0].videoUrl, url(A));
  assert.match(read('assets/coach-image-upload/mount.js'), /videoUrl: opts\.read\('vm-video'\)/);
  assert.ok(COACH.includes("videoUrl:_visualEditorText('vm-video')"), 'metadata editor save');
  assert.ok(COACH.includes("document.getElementById('vm-video').value = exercise.videoUrl || ''"), 'editor prefill');
  assert.ok(COACH.includes('...(videoUrl ? { videoUrl } : {})'), 'create flow');
  assert.equal((COACH.match(/Video de técnica \(YouTube\)/g) || []).length, 2, 'create and edit fields');
});

test('the athlete catalog entry carries videoUrl', () => {
  assert.ok(CLIENT.includes('videoUrl: ex.videoUrl || null,'));
});

test('video resolves by exerciseId first, then exact name or alias', () => {
  const s = athlete([
    { exerciseId: 'id-1', name: 'Remo sintético', videoUrl: url(A) },
    { exerciseId: 'id-2', name: 'Press sintético', aliases: ['Press alterno'], videoUrl: url(B) }
  ], []);
  assert.equal(s._resolveTechniqueVideoId({ exerciseId: 'id-1', exerciseName: 'Press sintético' }), A);
  assert.equal(s._resolveTechniqueVideoId({ exerciseId: 'otro', exerciseName: 'Press alterno' }), B);
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Press' }), '', 'no partial-name guessing');
});

test('one catalog for every gym: a stored gym changes nothing, linked names get the video, conflicts show nothing', () => {
  const s = athlete([
    { exerciseId: 'a', name: 'Jalón', gym: 'Sede Dos', videoUrl: url(B) },
    { exerciseId: 'c', name: 'Curl martillo', mediaNames: ['Curl martillo en polea'], videoUrl: url(B) },
    { exerciseId: 'd', name: 'Fondos', videoUrl: url(A) },
    { exerciseId: 'e', name: 'Fondos', videoUrl: url(B) },
    { exerciseId: 'f', name: 'Remo ★ |', videoUrl: url(A) },
    { exerciseId: 'g', name: 'Press', videoUrl: url(A) },
    { exerciseId: 'h', name: 'Press plano', mediaNames: ['Press'], videoUrl: url(B) }
  ], []);
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Jalón' }), B);
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Curl martillo en polea' }), B, 'linked name');
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Fondos' }), '');
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'remo' }), A, 'decorations in a catalog name do not matter');
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Press' }), A, 'its own entry wins over a linked one');
});

test('a substitute shows its own video, never the original one', () => {
  const plan = [{ exerciseId: 'o', nombre: 'Original', videoUrl: url(A), mediaClientVisible: true }];
  const s = athlete([{ exerciseId: 'o', name: 'Original', videoUrl: url(A) }, { exerciseId: 's', name: 'Sustituto', videoUrl: url(B) }], plan,
    { LOGS: { exsub_1_0_0: { nombre: 'Sustituto' } } });
  assert.equal(s._resolveTechniqueVideoId(s._techVideoExerciseAt(0, 0)), B);
  s.LOGS.exsub_1_0_0 = { nombre: 'Sin video' };
  assert.equal(s._resolveTechniqueVideoId(s._techVideoExerciseAt(0, 0)), '');
  assert.ok(CLIENT.includes('exerciseName: _exSubData.nombre, videoUrl: null'), 'card drops the original plan video');
});

test('card button: 44px, none without video, no duplicate of the visible plan link', () => {
  const plan = [{ nombre: 'Con video' }, { nombre: 'Sin video' }, { nombre: 'Con video', videoUrl: url(B), mediaClientVisible: true }];
  const s = athlete([{ exerciseId: 'x', name: 'Con video', videoUrl: url(A) }], plan);
  const html = s._buildTechniqueVideoButtonHtml(plan[0], 0, 0);
  assert.match(html, /Ver técnica/);
  assert.match(html, /min-height:44px/);
  assert.match(html, /openTechniqueVideo\(0,0\)/);
  assert.equal(s._buildTechniqueVideoButtonHtml(plan[1], 0, 1), '');
  assert.equal(s._buildTechniqueVideoButtonHtml(plan[2], 0, 2), '');
  assert.equal(s._resolveTechniqueVideoId(plan[2]), B, 'the sheet embeds the visible plan video');
  assert.equal(s._resolveTechniqueVideoId({ nombre: 'Con video', videoUrl: url(B) }), A, 'hidden plan video is ignored');
});

test('opens embedded on youtube-nocookie and closing removes the player', () => {
  const s = athlete([{ exerciseId: 'x', name: 'Con video', videoUrl: url(A) }], [{ nombre: 'Con video' }]);
  s.openTechniqueVideo(0, 0);
  assert.match(s.els.techVideoStage.innerHTML, new RegExp('<iframe src="https://www\\.youtube-nocookie\\.com/embed/' + A + '\\?'));
  assert.equal(s.els.techVideoModal.classList.contains('open'), true);
  assert.equal(s.document.body.style.overflow, 'hidden');
  let stopped = 0;
  s._handleTechniqueVideoKeydown({ key: 'Escape', preventDefault() {}, stopImmediatePropagation() { stopped++; } });
  assert.equal(stopped, 1, 'the sheet underneath never sees this Escape');
  assert.equal(s.els.techVideoStage.innerHTML, '');
  assert.equal(s.els.techVideoModal.classList.contains('open'), false);
  assert.equal(s.document.body.style.overflow, '');
});

test('offline shows a message instead of the player', () => {
  const s = athlete([{ exerciseId: 'x', name: 'Con video', videoUrl: url(A) }], [{ nombre: 'Con video' }], { navigator: { onLine: false } });
  s.openTechniqueVideo(0, 0);
  assert.match(s.els.techVideoStage.innerHTML, /Sin conexión/);
  assert.doesNotMatch(s.els.techVideoStage.innerHTML, /<iframe/);
});

test('both workout card headers and the sheet expose the button; the sheet closes the player', () => {
  assert.ok((CLIENT.match(/_buildTechniqueVideoButtonHtml\(ej, di, ei\)/g) || []).length >= 3);
  assert.match(fnSource('openExerciseVisualSheet'), /_techVideoButton\(di, ei\)/);
  assert.match(fnSource('closeExerciseVisualSheet'), /closeTechniqueVideo\(\)/);
  assert.ok(CLIENT.includes('id="techVideoModal"'));
});
