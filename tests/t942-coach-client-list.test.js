// T942: who the coach's client list shows. The browser side is scripts/coach-client-list-e2e.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const lib = require('../assets/coach-client-list.js');

const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
const row = (name, flags) => ({ hay: lib.haystack({ displayName: name }), flags: Object.assign({ status: 'active' }, flags) });

test('search ignores case, accents, extra spaces and word order', () => {
  const hay = lib.haystack({ displayName: 'María de los Ángeles  Núñez Ibáñez', email: 'mn@example.invalid', phone: 5215500000001 });
  for (const q of ['nunez', 'NÚÑEZ', 'angeles ibanez', 'ibanez maria', '  de   los ', '5215500', 'mn@ex']) assert.equal(lib.matches(hay, q), true, q);
  assert.equal(lib.matches(hay, 'nunez perez'), false);
  assert.equal(lib.matches(hay, ''), true);
});

test('"all" lists every record that is not archived, whatever its plan, renewal or errors', () => {
  const rows = [row('Uno'), row('Dos', { noplan: true, status: 'inactive' }), row('Tres', { renew: true, logerr: true, pending: true }), row('Cuatro', { archived: true, status: 'inactive' }), { hay: '', flags: {} }];
  const all = lib.view(rows, 'all', '');
  assert.deepEqual(all.visible, [0, 1, 2, 4]);
  assert.deepEqual([all.shown, all.total, all.archived], [4, 4, 1]);
  assert.equal(lib.countText(all), 'Mostrando 4 de 4 clientes · archivados: 1');
  assert.deepEqual(lib.view(rows, 'archived', '').visible, [3]);
  assert.deepEqual(lib.view(rows, 'inactive', '').visible, [1]);
  assert.deepEqual(lib.view(rows, 'noplan', '').visible, [1]);
});

test('a search that only finds archived records says so', () => {
  const state = lib.view([row('Ana'), row('Zoe', { archived: true })], 'all', 'zoe');
  assert.deepEqual([state.shown, state.archivedMatches], [0, 1]);
});

test('the diagnosis names the step at which a record stops showing', () => {
  const zoe = { displayName: 'Zoe' };
  assert.equal(lib.explain(zoe, undefined, 'all', '').stage, 'server');
  assert.equal(lib.explain(zoe, row('Zoe'), 'all', 'ana').stage, 'search');
  assert.equal(lib.explain(zoe, row('Zoe', { archived: true }), 'all', '').stage, 'filtered');
  assert.equal(lib.explain(zoe, row('Zoe'), 'pending', '').stage, 'filtered');
  assert.equal(lib.explain(zoe, row('Zoe'), 'all', 'zo').stage, 'shown');
});

test('the page wires the contract: module, counter, clear, refresh, archived filter and unconfirmed warning', () => {
  for (const piece of ['<script src="assets/coach-client-list.js"></script>', 'id="clientListCount"', 'id="clientListClear"', 'id="clientListWarning"',
    'data-client-filter="archived"', 'window._reloadClientList = () => loadClientList();', 'if (seq !== _clientListSeq) return;']) assert.ok(html.includes(piece), piece);
  assert.equal(html.includes('container.innerHTML += `<style>@keyframes pulseLive'), false);
});
