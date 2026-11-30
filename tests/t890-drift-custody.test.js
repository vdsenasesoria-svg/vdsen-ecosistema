'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { encryptReport, RECIPIENT, FINGERPRINT } = require('../scripts/pilot/drift-custody.cjs');

test('only approved recipient and successful encryption produce public evidence', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't890-custody-'));
  try {
    const opts = { directory: dir, recipient: RECIPIENT, ageBinary: 'fake', runId: '123', codeSha: 'a'.repeat(40) };
    const report = { coverageStatus: 'PARTIAL', entries: [{ uid: 'fictional-client' }] };
    assert.throws(() => encryptReport(report, { ...opts, recipient: 'age1other' }), /RECIPIENT_NOT_APPROVED/);
    assert.throws(() => encryptReport(report, { ...opts, spawn: () => ({ status: 1 }) }), /ENCRYPTION_FAILED/);
    assert.equal(fs.existsSync(path.join(dir, 'custody-evidence.json')), false);
    const evidence = encryptReport(report, { ...opts, spawn: (_bin, args, input) => {
      assert.match(input.input, /fictional-client/);
      fs.writeFileSync(args[3], 'fictional-ciphertext');
      return { status: 0 };
    } });
    assert.equal(evidence.recipientSha256, FINGERPRINT);
    assert.equal(evidence.coverage, 'PARTIAL');
    assert.doesNotMatch(JSON.stringify(evidence), /fictional-client/);
    assert.equal(fs.existsSync(path.join(dir, 'scoped-plan-drift.json')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
