'use strict';
// T903: the attempts a burst can obtain while the shared count is slow or down, across several instances.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../api/_loginThrottle');

const attempt = { address: '203.0.113.9', phone: '00000000003' };
const instance = (shared, clock) => T.createLayeredThrottle({ now: () => clock.at, local: T.createMemoryThrottle({ now: () => clock.at }), shared });
const down = async () => { throw Object.assign(new Error('TIMEOUT'), { reason: 'TIMEOUT' }); };

test('DG01 degraded contract is versioned and smaller than the floor', () => {
  assert.equal(T.DEGRADED_VERSION, 1);
  assert.ok(T.DEGRADED_LIMITS.phone < T.LIMITS.phone && T.DEGRADED_LIMITS.address < T.LIMITS.address);
});

test('DG02 with the counter down, N instances admit at most N x the degraded allowance, never N x the floor', async () => {
  const clock = { at: 1_000_000 };
  for (const n of [1, 3, 6]) {
    const fleet = Array.from({ length: n }, () => instance(down, clock));
    let admitted = 0;
    for (let i = 0; i < 40; i++) if (await fleet[i % n](attempt)) admitted++;
    assert.ok(admitted <= n * T.DEGRADED_LIMITS.phone, n + ' instances admitted ' + admitted);
    assert.ok(admitted < n * T.LIMITS.phone || n === 0);
  }
});

test('DG03 a parallel burst on one phone is cut at the in-flight cap before it reaches the counter', async () => {
  const clock = { at: 1_000_000 };
  let calls = 0, release;
  const gate = new Promise((r) => { release = r; });
  const allow = instance(async () => { calls++; await gate; return true; }, clock);
  const burst = Array.from({ length: 14 }, () => allow(attempt));
  await new Promise((r) => setImmediate(r));
  release();
  const out = await Promise.all(burst);
  assert.equal(calls, T.MAX_IN_FLIGHT);
  assert.equal(out.filter(Boolean).length, T.MAX_IN_FLIGHT);
});

test('DG04 a timeout burst cannot admit more than the degraded allowance', async () => {
  const clock = { at: 1_000_000 };
  const allow = instance(() => new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('t'), { reason: 'TIMEOUT' })), 20)), clock);
  const out = await Promise.all(Array.from({ length: 14 }, () => allow(attempt)));
  assert.ok(out.filter(Boolean).length <= T.MAX_IN_FLIGHT);
  const later = [];
  for (let i = 0; i < 10; i++) later.push(await allow(attempt));
  assert.ok(out.filter(Boolean).length + later.filter(Boolean).length <= T.DEGRADED_LIMITS.phone);
});

test('DG05 a refusal from the shared count is remembered briefly, and a healthy count still decides', async () => {
  const clock = { at: 1_000_000 };
  let calls = 0;
  const allow = instance(async () => { calls++; return false; }, clock);
  assert.equal(await allow(attempt), false);
  assert.equal(await allow(attempt), false);
  assert.equal(calls, 1);
  clock.at += T.DENY_MEMORY_MS + 1;
  assert.equal(await allow(attempt), false);
  assert.equal(calls, 2);
  const open = instance(async () => true, clock);
  for (let i = 0; i < 10; i++) assert.equal(await open({ address: 'a', phone: 'p' }), true);
  assert.equal(await open({ address: 'a', phone: 'p' }), false, 'the floor still applies when the count says yes');
});

test('DG06 legitimate sign-ins keep working: a few failures in a degraded window do not lock the phone', async () => {
  const clock = { at: 1_000_000 };
  const allow = instance(down, clock);
  for (let i = 0; i < 3; i++) assert.equal(await allow(attempt), true);
});
