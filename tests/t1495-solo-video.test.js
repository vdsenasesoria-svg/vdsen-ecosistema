'use strict';
// T1495 — an exercise carries a YouTube link only. Both apps neither upload, show nor read exercise photos; stored ones are kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
const client = read('vdsen-cliente.html');
const coach = read('vdsen-coach.html');
const ON = 'window.VDSEN_EXERCISE_PHOTOS === true';

function grab(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && !--depth) return source.slice(start, i + 1);
  }
  throw new Error('sin cierre: ' + name);
}

function mediaHtml(windowValue, exercise) {
  const build = new Function('window', '_escHTml', grab(client, '_safeClientMediaUrl') + grab(client, '_buildExerciseMediaHtml') + 'return _buildExerciseMediaHtml;')(windowValue, (s) => String(s));
  return build(exercise);
}

const EXERCISE = { mediaClientVisible: true, imageUrl: 'https://example.test/foto.jpg', videoUrl: 'https://youtu.be/AAAAAAAAAAA' };

test('the athlete sees the video link and no photo', () => {
  for (const win of [{}, undefined]) {
    const html = mediaHtml(win, EXERCISE);
    assert.ok(!html.includes('<img'));
    assert.ok(html.includes('youtu.be/AAAAAAAAAAA'));
  }
  assert.equal(mediaHtml({}, { mediaClientVisible: true, imageUrl: EXERCISE.imageUrl }), '');
  assert.ok(mediaHtml({ VDSEN_EXERCISE_PHOTOS: true }, EXERCISE).includes('<img'));
});

test('neither app turns exercise photos on', () => {
  for (const source of [client, coach]) assert.ok(!/VDSEN_EXERCISE_PHOTOS\s*=(?!=)/.test(source));
});

test('the athlete app builds no photo block and reads no stored photo', () => {
  assert.match(grab(client, '_buildExerciseVisualSheetHtml'), /VDSEN_EXERCISE_PHOTOS === true \? _buildExerciseSheetMediaHtml\(catData\) : ''/);
  const at = client.indexOf('const _pfClientPhotos');
  assert.match(client.slice(at, at + 320), /VDSEN_EXERCISE_PHOTOS === true\s*\? FB\.getDocs\(.*'exercise_photos'\).*\s*: Promise\.resolve\(null\)/);
});

test('every Coach photo entry point is off', () => {
  for (const name of ['_openPlanExercisePhoto', '_hydratePlanExercisePhotoThumbs', '_loadClientPrescriptionPhotoOverrides']) {
    assert.match(grab(coach, name), /VDSEN_EXERCISE_PHOTOS !== true/, name);
  }
  for (const marker of ['<select id="exFilterPhoto"', '<span class="vdsen-ex-thumb"', '<button type="button" class="vdsen-ex-photo-btn"']) {
    const at = coach.indexOf(marker);
    assert.ok(at > 0 && coach.slice(at - 120, at).includes(ON), marker);
  }
  assert.ok(coach.includes('const _safeThumb = ' + ON));
  const mounts = coach.split('\n').filter((line) => line.includes('if (COACH_IMAGE_UPLOAD_ENABLED && window.VDSEN_COACH_IMAGE_MOUNT'));
  assert.equal(mounts.length, 2);
  for (const line of mounts) assert.ok(line.includes(ON));
});

test('saving the exercise editor keeps the stored photo references', () => {
  // The two photo fields stay in the form, hidden and filled with the stored value, so a save writes them back unchanged.
  assert.match(coach, /'<div' \+ \(window\.VDSEN_EXERCISE_PHOTOS === true \? '' : ' hidden'\) \+ '>' \+\n\s*'<label>Asset local<input id="vm-asset"/);
  assert.ok(coach.includes("document.getElementById('vm-asset').value = exercise.assetRef || '';"));
  assert.ok(coach.includes("document.getElementById('vm-image').value = exercise.imageUrl || '';"));
  assert.ok(coach.includes('<input id="vm-video"'));
});
