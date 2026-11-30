'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { probe } = require('../scripts/release/app-diagnostics.cjs');

test('an HTTP diagnostic error cannot consume or emit private response data', async () => {
  const original = global.fetch;
  let read = false;
  global.fetch = async () => ({ ok: false, status: 404,
    text: async () => { read = true; return 'private-response'; } });
  try {
    const result = await probe('reviewed rollback', 'https://example.invalid/private-resource', 'private-credential');
    assert.equal(result.status, 404);
    assert.equal(result.detail, 'error-body-withheld');
    assert.equal(read, false);
    for (const privateText of ['private-response', 'private-resource', 'private-credential']) {
      assert.ok(!JSON.stringify(result).includes(privateText));
    }
  } finally { global.fetch = original; }
});

test('a diagnostic transport exception cannot emit request or credential material', async () => {
  const original = global.fetch;
  global.fetch = async () => { throw new Error('private-credential at https://example.invalid/private-resource'); };
  try {
    const result = await probe('reviewed rollback', 'https://example.invalid/private-resource', 'private-credential');
    assert.equal(result.status, 'NETWORK');
    assert.equal(result.detail, 'transport-error');
    assert.ok(!JSON.stringify(result).includes('private-credential'));
    assert.ok(!JSON.stringify(result).includes('private-resource'));
  } finally { global.fetch = original; }
});
