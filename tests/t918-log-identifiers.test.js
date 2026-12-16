'use strict';
// T918: the executor's log lines follow an actor without naming the account.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('no executor log line carries an account identifier, an e-mail of a person or a phone', () => {
  for (const file of ['scripts/pilot/isolated-operational-executor.cjs', 'services/operational-executor/server.cjs']) {
    const source = fs.readFileSync(file, 'utf8');
    const lines = source.match(/log\(\{[\s\S]*?\}\);/g) || [];
    assert.ok(lines.length, file + ' still logs');
    for (const line of lines) assert.doesNotMatch(line, /^\s*(actorUid|clientId|uid|phone|password|token),?\s*$|\b(actorUid|clientId|uid|phone|password|token):/m, line);
  }
});
