'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const RECIPIENT = 'age153nsmktunkn0avnfxa95vtktsu64hzw4rr4ku5m6d9ydv6nvs3zsltafu0';
const FINGERPRINT = '6d655276889086d5f138c2071c03ddbeffcdf0e8aaffcb9d8c2631040b922285';

function encryptReport(report, opts) {
  if (opts.recipient !== RECIPIENT || crypto.createHash('sha256').update(opts.recipient).digest('hex') !== FINGERPRINT)
    throw new Error('RECIPIENT_NOT_APPROVED');
  if (!['COMPLETE', 'PARTIAL'].includes(report.coverageStatus)) throw new Error('COVERAGE_INVALID');
  if (!/^\d+$/.test(opts.runId || '') || !/^[a-f0-9]{40}$/.test(opts.codeSha || '')) throw new Error('PROVENANCE_INVALID');
  fs.mkdirSync(opts.directory, { recursive: true });
  const ciphertext = path.join(opts.directory, 'scoped-plan-drift.json.age');
  const result = (opts.spawn || spawnSync)(opts.ageBinary, ['-r', RECIPIENT, '-o', ciphertext], {
    input: JSON.stringify(report), encoding: 'utf8', windowsHide: true,
  });
  if (result.error || result.status !== 0 || !fs.existsSync(ciphertext)) throw new Error('ENCRYPTION_FAILED');
  const bytes = fs.readFileSync(ciphertext);
  if (!bytes.length) throw new Error('ENCRYPTION_FAILED');
  const evidence = { schema: 'vdsen-drift-custody-v1', status: 'ENCRYPTED', coverage: report.coverageStatus,
    recipientSha256: FINGERPRINT, ciphertextSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    runId: opts.runId, codeSha: opts.codeSha };
  fs.writeFileSync(path.join(opts.directory, 'custody-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  return evidence;
}

module.exports = { encryptReport, RECIPIENT, FINGERPRINT };
