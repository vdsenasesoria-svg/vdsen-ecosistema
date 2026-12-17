'use strict';
// T969: exercise history lost by one copy of the logbook is detected on load and only those exercises are sent again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8').replace(/\r\n/g, '\n');
const fn = name => { const a = html.indexOf('function ' + name + '('); assert.ok(a >= 0, name); const b = html.indexOf('\n}', a); return html.slice(a, html.indexOf('\n', a) > b ? b : b + 2); };
const oneLine = name => { const a = html.indexOf('function ' + name + '('); return html.slice(a, html.indexOf('\n', a)); };
const ctx = { Object, JSON, Number, Array };
vm.createContext(ctx);
vm.runInContext([fn('_deepEq'), oneLine('_hasKey'), oneLine('_cloneJ'), oneLine('_noSts'), fn('_mapDiff'), fn('_historyBehind')].join('\n'), ctx);

const snap = (data, metadata) => ({ exists: () => data !== null, data: () => data, metadata: metadata || {} });
const doc = history => ({ planId: 'plan-a', entries: { a: 1 }, exerciseHistory: history });
const behind = (meso, root, plan = 'plan-a') => JSON.parse(JSON.stringify(ctx._historyBehind(meso, root, plan)));
const rec = (updatedAt, load) => ({ updatedAt, load });

test('each exercise keeps its newest record, whichever copy holds it', () => {
  const meso = doc({ x: rec(20, 50), y: rec(5, 10), solo_meso: rec(1, 1), igual: rec(3, 3) });
  const root = doc({ x: rec(10, 45), y: rec(9, 12), solo_raiz: rec(2, 2), igual: rec(3, 3) });
  assert.deepEqual(behind(snap(meso), snap(root)), { x: rec(20, 50), y: rec(9, 12), solo_meso: rec(1, 1), solo_raiz: rec(2, 2) });
});

test('nothing is reconciled across plans, without both copies, or from unconfirmed reads', () => {
  const meso = doc({ x: rec(20, 50) }), root = doc({ x: rec(10, 45) });
  assert.deepEqual(behind(snap(meso), snap(root), 'plan-b'), {});
  assert.deepEqual(behind(snap(meso), snap({ ...root, planId: 'plan-z' })), {});
  assert.deepEqual(behind(snap(meso), null), {});
  assert.deepEqual(behind(snap(null), snap(root)), {});
  assert.deepEqual(behind(snap(meso, { fromCache: true }), snap(root)), {});
  assert.deepEqual(behind(snap(meso), snap(root, { hasPendingWrites: true })), {});
});

test('the next save sends exactly the reconciled exercises and deletes nothing', () => {
  const local = { x: rec(20, 50), z: rec(1, 1) }, base = { x: rec(20, 50), z: rec(1, 1) };
  delete base.x;
  const diff = JSON.parse(JSON.stringify(ctx._mapDiff(local, base, false)));
  assert.deepEqual(diff, { set: { x: rec(20, 50) }, del: [] });
});

test('the load path applies it before the save and leaves a new plan alone', () => {
  assert.match(html, /var _histBehind = _historyBehind\(_mesoSnap, rootSnap, activePlanId\);/);
  assert.match(html, /delete _histBaseline\[k\]; \}\);/);
  assert.match(html, /_histBehind\)\.length && !planChanged\) \{ _rootWriteUnconfirmed = true;/);
});
