'use strict';
// T1145: a "no authority yet" answer must not make the Client ask again for every saved set (W3: 73 requests in the window, all answered without authority), and
// must not be mistaken for a processed result. Real _scheduleTrustedProgression from vdsen-cliente.html in a vm (harness of T671).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('vdsen-cliente.html', 'utf8');
const start = html.indexOf('function _scheduleTrustedProgression(');
const source = html.slice(start, html.indexOf('// T570-R: the athlete app never creates canonical records.', start));
const rid = '11111111-1111-4111-8111-111111111111';
const tick = () => new Promise((r) => setTimeout(r, 10));
function client(engineStatus, clock) {
  const calls = [];
  const box = { USER: { uid: 'u', getIdToken: async () => 't' }, ACTIVE_PLAN_ID: 'p', FB: { db: {}, waitForPendingWrites: async () => {} }, _trustedProgressionPending: Object.create(null),
    console: { warn() {} }, Promise, Date: clock || Date,
    fetch: async (url, init) => { calls.push(url); return { status: 200, ok: true, headers: { get: () => rid }, json: async () => ({ status: engineStatus.current, created: [] }) }; } };
  vm.createContext(box); vm.runInContext(source, box);
  return { box, calls, save: async () => { box._scheduleTrustedProgression('u', 'p'); await tick(); } };
}
test('T1145 authority-denied answers space the requests: 24 saved sets send ONE request, not 24', async () => {
  for (const st of ['OUT_OF_NUMERIC_PILOT', 'OUT_OF_ALLOWLIST', 'DISARMED', 'OUT_OF_CANARY']) {
    const c = client({ current: st });
    for (let i = 0; i < 24; i++) await c.save();
    assert.equal(c.calls.length, 1, st);
  }
});
test('T1145 the wait is bounded: after it ends one more request is made', async () => {
  let now = 1000000; const D = class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
  const c = client({ current: 'OUT_OF_NUMERIC_PILOT' }, D);
  await c.save(); await c.save(); assert.equal(c.calls.length, 1);
  now += 5 * 60 * 1000 + 1; await c.save(); assert.equal(c.calls.length, 2);
});
test('T1145 only authority-denied answers wait: processed and error answers keep their own behaviour', async () => {
  for (const st of ['NO_CHANGE', 'MATERIALIZED', 'PLAN_MISMATCH', 'SOURCE_INVALID']) {
    const c = client({ current: st }); await c.save(); await c.save(); assert.equal(c.calls.length, 2, st);
  }
});
test('T1145 a new authority is not blocked for another account/plan', async () => {
  const c = client({ current: 'OUT_OF_NUMERIC_PILOT' }); await c.save();
  c.box.ACTIVE_PLAN_ID = 'p2'; c.box._scheduleTrustedProgression('u', 'p2'); await tick();
  assert.equal(c.calls.length, 2);
});
