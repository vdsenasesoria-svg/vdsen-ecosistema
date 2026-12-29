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

test('the free ICS box does not repeat a number that has its own button', () => {
  const at = SRC.indexOf('function updateICSColor(key)'), end = SRC.indexOf('\n}', at) + 2;
  const state = new Set(), btns = [6, 7, 8, 9, 10].map((v) => ({ textContent: String(v), on: false, classList: { toggle(_, x) { this.o.on = x; } } }));
  btns.forEach((b) => { b.classList.o = b; });
  const el = { value: '10', classList: { toggle: (c, x) => (x ? state.add(c) : state.delete(c)) }, closest: () => ({ querySelectorAll: () => btns }) };
  const ctx = { document: { getElementById: () => el } };
  require('node:vm').runInNewContext(SRC.slice(at, end) + '\nthis.f = updateICSColor;', ctx);
  ctx.f('k'); assert.ok(state.has('dup')); assert.deepEqual(btns.filter((b) => b.on).map((b) => b.textContent), ['10']);
  el.value = '4'; ctx.f('k'); assert.ok(!state.has('dup') && state.has('low')); assert.equal(btns.filter((b) => b.on).length, 0);
  assert.ok(SRC.includes("(Number(_icsVal)>=6?' dup':'')"), 'same on first paint');
});
