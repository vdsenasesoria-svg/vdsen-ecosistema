'use strict';
// T1483: a training document reached Firestore's limit of index entries and stopped accepting sets.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SRC = read('vdsen-cliente.html').replace(/\r\n/g, '\n');

test('the large training maps are exempt from single-field indexes', () => {
  const got = JSON.parse(read('firestore.indexes.json')).fieldOverrides.map((o) => [o.collectionGroup + '.' + o.fieldPath, o.indexes.length]);
  assert.deepEqual(got.sort(), [['logs.entries', 0], ['logs.exerciseHistory', 0], ['mesos.entries', 0], ['mesos.exerciseHistory', 0], ['mesos.progressionApplications', 0]]);
});

test('no query filters or orders by an exempted field', () => {
  const files = ['vdsen-cliente.html', 'vdsen-coach.html']
    .concat(['api', 'assets', 'services', 'scripts'].flatMap((d) => fs.readdirSync(path.join(__dirname, '..', d), { recursive: true }).map((f) => d + '/' + f)))
    .filter((f) => /\.(c?js|html)$/.test(f) && !/node_modules/.test(f));
  for (const f of files) assert.doesNotMatch(read(f), /(where|orderBy)\(\s*['"`](entries|exerciseHistory|progressionApplications)\b/, f);
});

test('ICS is three choices that keep the engine thresholds; older 1-10 records fall in their band (T1487)', () => {
  const at = SRC.indexOf('var ICS_CHOICES'), end = SRC.indexOf('function _icsChoiceHtml', at);
  const ctx = {};
  require('node:vm').runInNewContext(SRC.slice(at, end), ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.ICS_CHOICES)), [['Mal', 6], ['Regular', 7], ['Bien', 9]]);
  assert.deepEqual([4, 5, 6, 7, 8, 9, 10].map(ctx._icsWord), ['Mal', 'Mal', 'Mal', 'Regular', 'Bien', 'Bien', 'Bien']);
  assert.equal(ctx._icsChoiceOf(''), null); assert.equal(ctx._icsWord(undefined), '—');
  assert.ok(!SRC.includes('setIcsQuick'), 'the 6-10 shortcuts are gone');
});
