'use strict';
// T1364: a set save can never keep the button on "GUARDANDO…" indefinitely, and a slow save is never reported as confirmed.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
function extract(name) { const i = SRC.indexOf('function ' + name + '('); let d = 0, j = SRC.indexOf('{', i); for (let k = j; k < SRC.length; k++) { if (SRC[k] === '{') d++; else if (SRC[k] === '}' && --d === 0) return SRC.slice(i, k + 1); } throw new Error('no ' + name); }
function sandbox(limit) {
  const log = { badge: 0, err: [] };
  const ctx = { _syncPending: 0, _SAVE_WATCHDOG_MS: limit, console, Promise, setTimeout, clearTimeout, _renderSyncBadge() { log.badge = ctx._syncPending; }, _showSaveErrBadge(m) { log.err.push(m); } };
  vm.createContext(ctx); vm.runInContext(extract('_awaitSaveBounded'), ctx);
  return { ctx, log };
}
test('T1364.1 a save that settles in time is returned untouched and leaves no badge', async () => {
  const { ctx, log } = sandbox(200);
  assert.equal(await ctx._awaitSaveBounded(Promise.resolve(true)), true); assert.equal(await ctx._awaitSaveBounded(Promise.resolve(false)), false);
  assert.equal(ctx._syncPending, 0); assert.equal(log.badge, 0);
});
test('T1364.2 a save that does not settle is released at the limit as "held": sticky badge on, then off when it confirms', async () => {
  const { ctx, log } = sandbox(40); let confirm; const p = new Promise((r) => { confirm = r; });
  const t0 = Date.now(), r = await ctx._awaitSaveBounded(p);
  assert.equal(r, true); assert.ok(Date.now() - t0 < 400); assert.equal(ctx._syncPending, 1); assert.equal(log.badge, 1);
  confirm(true); await new Promise((x) => setTimeout(x, 10)); assert.equal(ctx._syncPending, 0); assert.equal(log.badge, 0); assert.deepEqual(log.err, []);
});
test('T1364.3 a held save that is later refused shows a retryable error, never a success', async () => {
  const { ctx, log } = sandbox(30); let refuse; const p = new Promise((r) => { refuse = r; });
  await ctx._awaitSaveBounded(p); refuse(false); await new Promise((x) => setTimeout(x, 10));
  assert.equal(ctx._syncPending, 0); assert.equal(log.err.length, 1);
  const { ctx: c2, log: l2 } = sandbox(30); let rej; const p2 = new Promise((_, r) => { rej = r; });
  await c2._awaitSaveBounded(p2); rej(new Error('x')); await new Promise((x) => setTimeout(x, 10)); assert.equal(l2.err.length, 1);
});
test('T1364.4 the set-save flow goes through the bounded wait and the badge text tells slow from offline', () => {
  assert.match(SRC, /var _setSaved = typeof _awaitSaveBounded === 'function' \? await _awaitSaveBounded\(_savePromise\) : await _savePromise;/);
  assert.match(SRC, /_SAVE_WATCHDOG_MS = 15000/);
  assert.match(SRC, /Conexión lenta: tu registro está guardado en este dispositivo/); assert.match(SRC, /Sin conexión: tu registro está guardado en este dispositivo/);
});
