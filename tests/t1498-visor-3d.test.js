'use strict';
// T1498: 3D trial for ten exercises (library MIT), in the exercise card of both apps.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'assets/visor3d');
const v = require(path.join(dir, 'ejercicios.js'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

test('ten exercises, each with both bodies, its rig and every piece of equipment it names', () => {
  const ids = Object.keys(v.EJERCICIOS);
  assert.equal(ids.length, 10);
  for (const id of ids) for (const sex of ['male', 'female']) {
    const data = fs.readFileSync(path.join(dir, 'datos/clips', `${id}-${sex}.bin`));
    assert.equal(data.subarray(0, 4).toString(), 'TTF1', id);
    const header = JSON.parse(data.subarray(8, data.readUInt32LE(4)).toString().replace(/[\0\s]+$/, ''));
    const needs = [['rigs', header.rig], ...[header.prop, header.stationary, ...(header.pieces || []).map((p) => p[0]), ...(header.rigid || [])].filter(Boolean).map((n) => ['equipment', n])];
    for (const [folder, name] of needs) for (const ext of ['json', 'bin']) assert.ok(fs.existsSync(path.join(dir, 'datos', folder, `${name}.${ext}`)), `${id}: ${name}.${ext}`);
    assert.ok(v.EJERCICIOS[id].musculos.length > 0, id);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'datos/clips')).length, 20, 'only the ten exercises are copied');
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
