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
