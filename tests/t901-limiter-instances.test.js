'use strict';
// T901: under a burst, a slow store or a restart, the shared count refuses; only an unreachable counter is skipped.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../api/_loginThrottle');

const KEY = T.attemptKey('s', 'phone', 'synthetic');
// One store shared by every instance; transactions are applied one at a time, as the database does for one document.
function store(clock, costMs = 0) {
  const docs = new Map();
  let line = Promise.resolve();
  const db = {
    collection: (c) => ({ doc: (d) => c + '/' + d }),
    runTransaction: (fn) => {
      const run = line.then(async () => {
        clock.at += costMs;
        const writes = [];
        const result = await fn({
          get: async (path) => ({ exists: docs.has(path), data: () => docs.get(path) }),
          set: (path, value) => writes.push([path, value]),
          update: (path, value) => writes.push([path, { ...docs.get(path), ...value }]),
        });
        writes.forEach(([path, value]) => docs.set(path, value));
        return result;
      });
      line = run.catch(() => {});
      return run;
    },
  };
  return { db, docs };
}
const tally = async (promises) => {
  const out = await Promise.all(promises);
  return { allowed: out.filter(Boolean).length, refused: out.filter((v) => !v).length };
};

test('LI01 several instances on one key never pass the limit, and a new instance keeps refusing', async () => {
  const clock = { at: 1_000_000 }, s = store(clock), now = () => clock.at;
  const instances = [0, 1, 2].map(() => T.createCounter({ db: s.db, now }));
  const out = await tally(Array.from({ length: 60 }, (_, i) => instances[i % 3]('phone', KEY)));
  assert.deepEqual(out, { allowed: T.LIMITS.phone, refused: 60 - T.LIMITS.phone });
  assert.equal(await T.createCounter({ db: s.db, now })('phone', KEY), false);
  assert.equal([...s.docs.values()][0].count, T.LIMITS.phone);
});

test('LI02 with a slow store, what waited too long in line is refused before the web would give up', async () => {
  const clock = { at: 1_000_000 }, s = store(clock, 500), count = T.createCounter({ db: s.db, now: () => clock.at });
  const out = await tally(Array.from({ length: 30 }, () => count('address', KEY)));
  assert.ok(out.allowed <= 6, String(out.allowed));
  assert.equal(out.allowed + out.refused, 30);
  // A later, lone attempt is counted normally: the refusal belongs to the burst, not to the key.
  assert.equal(await count('address', KEY), true);
});

test('LI03 a collision between instances counts as no; another failure reaches the caller', async () => {
  const failing = (code) => T.createCounter({ db: { collection: () => ({ doc: () => 'x' }), runTransaction: async () => { throw Object.assign(new Error('x'), { code }); } } });
  assert.equal(await failing(10)('phone', KEY), false);
  await assert.rejects(failing(14)('phone', KEY), /x/);
});

test('LI04 an unreachable or late counter leaves the degraded allowance in charge (T903 contract v1) and says so', async () => {
  const seen = [];
  const shared = T.createRemoteCounter({ secret: () => 's', env: { VDSEN_OPERATIONAL_EXECUTOR_URL: 'https://executor.invalid' },
    getToken: async () => 'token', timeoutMs: 20, fetch: () => new Promise(() => {}) });
  const allow = T.createLayeredThrottle({ local: T.createMemoryThrottle(), shared, onUnavailable: (reason) => seen.push(reason) });
  const results = [];
  for (let i = 0; i <= T.DEGRADED_LIMITS.phone; i++) results.push(await allow({ address: 'a', phone: 'p' }));
  assert.equal(results.filter(Boolean).length, T.DEGRADED_LIMITS.phone);
  assert.equal(results[T.DEGRADED_LIMITS.phone], false);
  assert.deepEqual([...new Set(seen)], ['TIMEOUT']);
});
