'use strict';
// T899: a burst on one phone number must not slip past the shared limit through failed transactions.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../api/_loginThrottle.js');

// A store whose transactions collide, as Firestore's do, whenever two of them overlap on the same document.
function store() {
  const docs = new Map(), busy = new Set(), stats = { transactions: 0, collisions: 0 };
  return { stats, docs, collection: (c) => ({ doc: (d) => ({ path: c + '/' + d }) }),
    runTransaction: async (fn) => {
      stats.transactions++;
      let held = null;
      try {
        let write = null;
        const result = await fn({
          get: async (ref) => {
            if (busy.has(ref.path)) { stats.collisions++; throw Object.assign(new Error('ABORTED'), { code: 10 }); }
            busy.add(ref.path); held = ref.path;
            await new Promise((r) => setImmediate(r));
            return { exists: docs.has(ref.path), data: () => docs.get(ref.path) };
          },
          set: (ref, value) => { write = () => docs.set(ref.path, value); },
          update: (ref, value) => { write = () => docs.set(ref.path, { ...docs.get(ref.path), ...value }); },
        });
        if (write) write();
        return result;
      } finally { if (held) busy.delete(held); }
    } };
}
const key = T.attemptKey('synthetic', 'phone', '520000000000');

test('LB01 sixty simultaneous attempts: exactly the limit passes and nothing fails', async () => {
  const db = store(), count = T.createCounter({ db });
  const results = await Promise.all(Array.from({ length: 60 }, () => count('phone', key)));
  assert.equal(results.filter(Boolean).length, T.LIMITS.phone);
  assert.equal(db.stats.collisions, 0);
  assert.equal(db.stats.transactions, T.LIMITS.phone + 1, 'an exhausted counter is not read again');
});

test('LB02 a collision with another instance counts as no, not as an outage', async () => {
  const db = { collection: () => ({ doc: () => ({}) }), runTransaction: async () => { throw Object.assign(new Error('ABORTED'), { code: 10 }); } };
  assert.equal(await T.createCounter({ db })('phone', key), false);
});

test('LB03 a real outage is still reported, so the local floor decides', async () => {
  const db = { collection: () => ({ doc: () => ({}) }), runTransaction: async () => { throw Object.assign(new Error('UNAVAILABLE'), { code: 14 }); } };
  await assert.rejects(T.createCounter({ db })('phone', key), /UNAVAILABLE/);
});

test('LB04 the window reopens after it ends', async () => {
  let at = 1000;
  const db = store(), count = T.createCounter({ db, now: () => at });
  for (let i = 0; i < T.LIMITS.phone; i++) assert.equal(await count('phone', key), true);
  assert.equal(await count('phone', key), false);
  at += T.WINDOW_MS;
  assert.equal(await count('phone', key), true);
});
