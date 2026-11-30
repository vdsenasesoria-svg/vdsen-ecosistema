'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { api } = require('../scripts/release/live.cjs');

test('release HTTP failures identify the operation without disclosing request or response data', async () => {
  const originalFetch = global.fetch;
  let readResponse = false;
  global.fetch = async () => ({
    ok: false, status: 404,
    text: async () => { readResponse = true; return 'private-response'; },
  });
  try {
    await assert.rejects(
      api('https://example.invalid/private-resource?private-query=private-value', 'test-credential', 'GET', undefined, 'vercel.rollback-deployment'),
      error => {
        assert.match(error.message, /HTTP 404 \[vercel\.rollback-deployment\]/);
        for (const privateText of ['example.invalid', 'private-resource', 'private-query', 'private-value', 'test-credential', 'private-response']) {
          assert.ok(!error.message.includes(privateText));
        }
        return true;
      },
    );
    assert.equal(readResponse, false);
  } finally {
    global.fetch = originalFetch;
  }
});
