'use strict';
// T1493 — the Coach loads one YouTube link per exercise from the catalog row; the athlete sees it on that exercise (T1471 player).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
const EDITOR = require('../assets/exercise-visual-metadata-editor.js');
const A = 'https://youtu.be/AAAAAAAAAAA';

function fnSource(name) {
  const start = COACH.indexOf('  function ' + name + '(');
  assert.ok(start >= 0, 'missing ' + name);
  return COACH.slice(start, COACH.indexOf('\n  }', start) + 4);
}

// Just enough of a page for the dialog: elements by id, created from the markup the dialog writes.
function coach(entries) {
  const byId = {}, writes = [], toasts = [], opened = [];
  const make = () => ({ value: '', textContent: '', style: {}, disabled: false, remove() { for (const k of Object.keys(byId)) delete byId[k]; } });
  const document = {
    getElementById: (id) => byId[id] || null,
    createElement: () => Object.defineProperty(make(), 'innerHTML', { set(html) { for (const m of html.matchAll(/id="([^"]+)"/g)) byId[m[1]] = make(); } }),
    body: { appendChild(node) { byId[node.id] = node; } },
  };
  const sandbox = { document, _allExercises: entries, db: {}, window: { VDSEN_VISUAL_METADATA_EDITOR: EDITOR, _filterExercisesAdv() { sandbox.rerendered = true; }, open: (u) => opened.push(u) },
    doc: (_db, _c, id) => id, updateDoc: async (id, patch) => writes.push([id, patch]), showToast: (t) => toasts.push(t) };
  vm.createContext(sandbox);
  vm.runInContext(fnSource('_videoTargets') + '\n' + fnSource('openExerciseVideoEditor'), sandbox);
  return { sandbox, byId, writes, toasts, opened };
}
const catalog = () => [
  { id: 'a', name: 'Press Inclinado', coachId: 'c' },
  { id: 'b', name: 'press  inclinado', coachId: 'c' },
  { id: 'c', name: 'Press Inclinado', gym: 'Otra sede', coachId: 'c' },
  { id: 'd', name: 'Remo en polea', coachId: 'c' },
];

test('saving a link writes only videoUrl, to every entry with that name', async () => {
  const c = coach(catalog());
  c.sandbox.openExerciseVideoEditor(c.sandbox._allExercises[0]);
  c.byId['exv-url'].value = ' ' + A + ' ';
  await c.byId['exv-save'].onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(c.writes)), [['a', { videoUrl: A }], ['b', { videoUrl: A }], ['c', { videoUrl: A }]]);
  assert.match(c.toasts[0], /Video guardado en 3 fichas/);
  assert.equal(c.sandbox.rerendered, true);
  assert.equal(c.byId.exerciseVideoEditor, undefined, 'the dialog closes');
});

test('a link that is not YouTube, or an empty one, is refused and nothing is written', async () => {
  for (const bad of ['https://vimeo.com/1', 'javascript:alert(1)', '']) {
    const c = coach(catalog());
    c.sandbox.openExerciseVideoEditor(c.sandbox._allExercises[3]);
    c.byId['exv-url'].value = bad;
    await c.byId['exv-save'].onclick();
    assert.equal(c.writes.length, 0, bad);
    assert.match(c.byId['exv-status'].textContent, /YouTube/, bad);
  }
});

test('removing is offered only when there is a link, and clears it', async () => {
  const none = coach(catalog());
  none.sandbox.openExerciseVideoEditor(none.sandbox._allExercises[3]);
  assert.equal(none.byId['exv-remove'], undefined);
  const c = coach([{ id: 'd', name: 'Remo en polea', videoUrl: A }]);
  c.sandbox.openExerciseVideoEditor(c.sandbox._allExercises[0]);
  assert.equal(c.byId['exv-url'].value, A);
  c.byId['exv-try'].onclick();
  assert.deepEqual(c.opened, [A]);
  await c.byId['exv-remove'].onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(c.writes)), [['d', { videoUrl: '' }]]);
});

test('the catalog row offers the button and the list can be filtered by video; the dialog warns about private videos', () => {
  assert.match(COACH, /_videoBtn\.onclick = \(\) => openExerciseVideoEditor\(ex\);/);
  assert.match(COACH, /id="exFilterVideo"/);
  assert.match(COACH, /video === 'without' && hasVideo/);
  assert.equal((COACH.match(/<b>No listado<\/b>/g) || []).length, 2, 'in the dialog and when creating an exercise');
});

test('the athlete sees "Ver técnica" on the strength card itself, before the "Ver más" block, and only once', () => {
  const client = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8').replace(/\r\n/g, '\n');
  const card = client.slice(client.indexOf('function _buildExCard('), client.indexOf('// ── B.0 Banner superserie'));
  assert.equal(card.split('_buildTechniqueVideoButtonHtml(ej, di, ei)').length, 2);
  assert.ok(card.indexOf('_buildTechniqueVideoButtonHtml(ej, di, ei)') < card.indexOf('_exMoreBtnHtml(di, ei,'));
});
