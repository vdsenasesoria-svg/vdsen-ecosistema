'use strict';
// T1498/T1499: 3D models by exact exercise name (library MIT), in the exercise card of both apps.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'assets/visor3d');
const v = require(path.join(dir, 'ejercicios.js'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

test('every mapped exercise, each with both bodies, its rig and every piece of equipment it names', () => {
  const ids = Object.keys(v.EJERCICIOS);
  assert.ok(ids.length >= 10);
  for (const id of ids) for (const sex of ['male', 'female']) {
    const data = fs.readFileSync(path.join(dir, 'datos/clips', `${id}-${sex}.bin`));
    assert.equal(data.subarray(0, 4).toString(), 'TTF1', id);
    const header = JSON.parse(data.subarray(8, data.readUInt32LE(4)).toString().replace(/[\0\s]+$/, ''));
    const needs = [['rigs', header.rig], ...[header.prop, header.stationary, ...(header.pieces || []).map((p) => p[0]), ...(header.rigid || [])].filter(Boolean).map((n) => ['equipment', n])];
    for (const [folder, name] of needs) for (const ext of ['json', 'bin']) assert.ok(fs.existsSync(path.join(dir, 'datos', folder, `${name}.${ext}`)), `${id}: ${name}.${ext}`);
    assert.ok(v.EJERCICIOS[id].musculos.length > 0, id);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'datos/clips')).length, ids.length * 2, 'only the mapped exercises are copied');
  for (const sex of ['male', 'female']) assert.ok(fs.existsSync(path.join(dir, 'datos/skins', sex + '.jpg')));
});

test('the licences travel with the files', () => {
  assert.match(read('assets/visor3d/LICENSE.txt'), /MIT License[\s\S]*Copyright \(c\)/);
  assert.match(read('assets/visor3d/datos/equipment/gym3d-LICENSE.txt'), /devteamdrew/i);
  assert.match(read('assets/visor3d/three-LICENSE.txt'), /three\.js authors/i);
});

test('only an exact plan name gets the model; another movement never does', () => {
  assert.equal(v.idDe('Curl femoral sentado'), 'seated-leg-curl');
  assert.equal(v.idDe('  EXTENSIÓN DE CUÁDRICEPS '), 'machine-leg-extension');
  assert.equal(v.idDe('Nombre raro', 'Jalón al pecho agarre neutro'), 'neutral-grip-lat-pulldown');
  for (const otro of ['Curl femoral', 'Curl femoral sentado unilateral con pausa', 'Press banca', '', undefined, 'constructor', '__proto__']) assert.equal(v.idDe(otro), '', String(otro));
});

test('T1499: a model of another machine carries its note, an exact one has none, and no name points to two models', () => {
  assert.equal(v.idDe('Peso muerto rumano en Smith'), 'barbell-romanian-deadlift');
  assert.match(v.notaDe('Peso muerto rumano en Smith'), /barra libre/);
  assert.equal(v.notaDe('Hack squat'), '');
  for (const raro of ['', undefined, 'constructor', '__proto__']) assert.equal(v.notaDe(raro), '');
  const clave = (n) => n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const due = new Map();
  for (const [id, e] of Object.entries(v.EJERCICIOS)) for (const n of [...e.nombres, ...Object.keys(e.parecidos || {})]) {
    assert.ok(!due.has(clave(n)) || due.get(clave(n)) === id, n); due.set(clave(n), id); assert.equal(v.idDe(n), id, n);
  }
});

test('T1499: the superset card opens the model of each exercise of the pair', () => {
  const src = read('vdsen-cliente.html');
  assert.match(src, /function _ss3dButtonsHtml\(/);
  assert.match(src, /_ss3dButtonsHtml\(di, ssMembers, grp\) : ''/);
});

test('T1499: without a model the superset card offers the video, and a model of another machine keeps its video', () => {
  const src = read('vdsen-cliente.html');
  const fn = src.slice(src.indexOf('function _ss3dButtonsHtml('), src.indexOf('function _closeExercise3d()'));
  const ejercicios = [{ tres: 'x' }, { video: 'y' }, {}];
  const botones = new Function('_techVideoExerciseAt', '_exercise3dId', '_resolveTechniqueVideoId', '_escHTml', fn + 'return _ss3dButtonsHtml;')((d, i) => ejercicios[i], (e) => e.tres, (e) => e.video, String);
  const html = botones(0, [0, 1, 2], 'b');
  assert.match(html, /openExerciseVisualSheet\(0,0\)[^>]*>Ver B1 en 3D</);
  assert.match(html, /openTechniqueVideo\(0,1\)[^>]*>Ver B2 en video</);
  assert.ok(!html.includes('B3'));
  assert.equal(botones(0, [2], 'b'), '');
  assert.match(src, /\(!id3d \|\| soloParecido\) && typeof _resolveTechniqueVideoId/);
});

test('the body follows the athlete: H and M as the apps write them', () => {
  for (const s of ['M', 'F', 'mujer', 'Femenino', 'female']) assert.equal(v.cuerpo(s), 'female', s);
  for (const s of ['H', 'hombre', 'Masculino', 'male', '', undefined]) assert.equal(v.cuerpo(s), 'male', String(s));
  assert.equal(v.cuerpo('', undefined, 'M'), 'female');
});

test('the viewer is downloaded only when a card is opened, and no app carries it up front', () => {
  for (const app of ['vdsen-cliente.html', 'vdsen-coach.html']) {
    const src = read(app);
    assert.ok(src.includes('assets/visor3d/ejercicios.js'), app);
    assert.ok(!src.includes('assets/visor3d/visor.js'), app);
    assert.ok(!/talktofit/i.test(src), app);
  }
  assert.match(read('assets/visor3d/ejercicios.js'), /import\(base \+ 'visor\.js'\)/);
  assert.ok(!/talktofit/i.test(read('assets/visor3d/ejercicios.js') + read('assets/visor3d/visor.js')));
  assert.ok(!/visor3d\/(visor\.js|datos)/.test(read('sw.js')), 'only the small map is precached, not the viewer or the models');
});
