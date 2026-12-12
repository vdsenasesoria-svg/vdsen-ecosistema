'use strict';
// T894 (INT-08): which transaction failures the engine retries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isContentionError } = require('../api/_autonomousProgression.js');

test('a transaction closed by the server under contention is retried; other invalid arguments are not', () => {
  assert.equal(isContentionError({ code: 3, message: '3 INVALID_ARGUMENT: Transaction is invalid or closed.' }), true);
  assert.equal(isContentionError({ code: 10, message: '10 ABORTED: Too much contention.' }), true);
  assert.equal(isContentionError({ code: 3, message: '3 INVALID_ARGUMENT: Value for argument "data" is not a valid Firestore document.' }), false);
  assert.equal(isContentionError({ code: 7, message: 'Transaction is invalid or closed.' }), false);
  assert.equal(isContentionError(null), false);
});

const { retryClosedTransactions } = require('../api/_retryClosedTransactions.js');

test('a database handle retries a closed transaction a bounded number of times and nothing else', async () => {
  const closed = () => Object.assign(new Error('3 INVALID_ARGUMENT: Transaction is invalid or closed.'), { code: 3 });
  let calls = 0, fail = 2;
  const db = retryClosedTransactions({ async runTransaction(body) { calls++; if (fail-- > 0) throw closed(); return body(); } }, { delayMs: 1 });
  assert.equal(await db.runTransaction(async () => 'ok'), 'ok');
  assert.equal(calls, 3);
  calls = 0; fail = 100;
  await assert.rejects(db.runTransaction(async () => 'ok'), /invalid or closed/);
  assert.equal(calls, 4);
  calls = 0; fail = 0;
  await assert.rejects(db.runTransaction(async () => { throw new Error('V2_STOP_ACTIVE'); }), /V2_STOP_ACTIVE/);
  assert.equal(calls, 1);
  assert.equal(retryClosedTransactions(db), db);
});
