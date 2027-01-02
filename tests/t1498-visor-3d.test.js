'use strict';
// T1498 / T1501: 3D models (library MIT) in the exercise card of both apps. Data files are stored gzipped and unpacked in the browser.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'assets/visor3d');
const v = require(path.join(dir, 'ejercicios.js'));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

test('every exercise has both bodies, its rig and every piece of equipment it names, and nothing else is copied', () => {
  const ids = Object.keys(v.EJERCICIOS), used = new Set();
  assert.equal(ids.length, 115);
  const unpack = (f) => zlib.gunzipSync(fs.readFileSync(path.join(dir, 'datos', f + '.gz')));
  for (const id of ids) {
    assert.ok(v.EJERCICIOS[id].musculos.length > 0 && v.EJERCICIOS[id].nombres.length > 0, id);
    for (const sex of ['male', 'female']) {
      used.add(`clips/${id}-${sex}.bin`);
      const data = unpack(`clips/${id}-${sex}.bin`);
      assert.equal(data.subarray(0, 4).toString(), 'TTF1', id);
      const header = JSON.parse(data.subarray(8, data.readUInt32LE(4)).toString().replace(/[\0\s]+$/, ''));
      const needs = [['rigs', header.rig], ...[header.prop, header.stationary, ...(header.pieces || []).map((p) => p[0]), ...(header.rigid || [])].filter(Boolean).map((n) => ['equipment', n])];
      for (const [folder, name] of needs) for (const ext of ['json', 'bin']) used.add(`${folder}/${name}.${ext}`);
    }
  }
  const stored = ['clips', 'rigs', 'equipment'].flatMap((d) => fs.readdirSync(path.join(dir, 'datos', d)).filter((f) => f.endsWith('.gz')).map((f) => `${d}/${f.slice(0, -3)}`));
  assert.deepEqual(stored.sort(), [...used].sort());
  for (const f of used) if (f.endsWith('.json')) assert.equal(typeof JSON.parse(unpack(f)), 'object', f);
  for (const sex of ['male', 'female']) assert.ok(fs.existsSync(path.join(dir, 'datos/skins', sex + '.jpg')));
  assert.match(read('assets/visor3d/visor.js'), /DecompressionStream\(["']gzip["']\)/);
});

test('no name belongs to two models', () => {
  const key = (t) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  for (const [id, e] of Object.entries(v.EJERCICIOS)) for (const n of e.nombres) assert.equal(v.idDe(n), id, `${n} (${key(n)})`);
});

// The release uploads the repository with the Vercel CLI, whose limit on this plan is 100 MB: a bigger tree cannot be published.
test('the tree that gets published stays under the upload limit of the host', () => {
  const total = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 1 << 26 }).toString().split('\0').filter(Boolean)
    .reduce((sum, f) => sum + (fs.existsSync(path.join(root, f)) ? fs.statSync(path.join(root, f)).size : 0), 0);
  assert.ok(total < 90e6, `${(total / 1e6).toFixed(1)} MB`);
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
  for (const otro of ['Curl femoral', 'Curl femoral sentado unilateral con pausa', 'Press banca', 'Reverse Fly', '', undefined, 'constructor', '__proto__']) assert.equal(v.idDe(otro), '', String(otro));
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
