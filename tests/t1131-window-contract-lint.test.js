'use strict';
// T1131: regression tests for the operational faults of the W3 morning, found before any window starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { lintWindowContract } = require('../scripts/pilot/window-contract-lint.cjs');
const good = { cohortId: 'cohort-03', windowOperationId: 'w3-shorten-cohort-03-20261219-1521', releaseReason: 'W3_COHORT_03_WINDOW', stopReason: 'FLEET_STOP_W3_CLOSE',
  startsAt: '2026-12-19T14:00:00Z', expiresAt: '2026-12-19T16:00:00Z', activationDeadline: '2026-12-19T14:15:00Z', expectedStopEpoch: 21 };

test('a well formed contract passes', () => assert.deepEqual(lintWindowContract(good), { ok: true, problems: [] }));

test('the W3 release failure is caught: a release reason with lowercase or a hyphen is refused by the lint exactly as the lane refuses it', () => {
  const r = lintWindowContract({ ...good, releaseReason: 'W3_cohort-03_window' });
  assert.equal(r.ok, false); assert.match(r.problems[0], /^RELEASE_REASON_INVALID/);
  const src = fs.readFileSync('scripts/pilot/operational-source-migration.cjs', 'utf8');
  assert.match(src, /const STOP_REASON = \/\^\[A-Z0-9_\]\{8,80\}\$\/;/, 'the lint mirrors the lane regex');
  assert.match(src, /STOP_RELEASE_IDENTITY_INVALID/);
});

test('every other format or timing fault is reported before the window', () => {
  const p = (over) => lintWindowContract({ ...good, ...over }).problems.map((x) => x.split(':')[0]);
  assert.deepEqual(p({ cohortId: 'cohort-3' }), ['COHORT_INVALID']);
  assert.deepEqual(p({ windowOperationId: 'has space' }), ['WINDOW_OPERATION_ID_INVALID']);
  assert.deepEqual(p({ stopReason: 'short' }), ['STOP_REASON_INVALID']);
  assert.deepEqual(p({ startsAt: '2026-12-19 08:00' }), ['STARTS_AT_INVALID']);
  assert.deepEqual(p({ expiresAt: '2026-12-19T13:00:00Z', activationDeadline: undefined }), ['WINDOW_EMPTY']);
  assert.deepEqual(p({ expiresAt: '2026-12-19T16:01:00Z' }), ['WINDOW_TOO_LONG']);
  assert.deepEqual(p({ activationDeadline: '2026-12-19T16:00:00Z' }), ['ACTIVATION_DEADLINE_OUTSIDE_WINDOW']);
  assert.deepEqual(p({ activationDeadline: '2026-12-19T14:00:00Z' }), ['ACTIVATION_DEADLINE_OUTSIDE_WINDOW']);
  assert.deepEqual(p({ releaseAt: '2026-12-19T13:59:00Z' }), ['RELEASE_BEFORE_START']);
  assert.deepEqual(p({ expectedStopEpoch: -1 }), ['STOP_EPOCH_INVALID']);
});
