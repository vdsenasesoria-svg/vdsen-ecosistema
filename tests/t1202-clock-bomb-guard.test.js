'use strict';
// T1202: a test whose fixture carries an absolute date in the future of the day it was written passes until that
// instant and then fails on EVERY base (post-#433 Release Check, 2026-12-20T00:00Z). A test file that contains such a date
// must control the clock (node:test mock timers) or be listed here after being verified under a shifted wall clock
// (the whole unit suite was run with the clock +14 d and +60 d; see docs/engine-validation/T1201-T1235-CONTINUITY-NOTES.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = __dirname;
const FROM = Date.parse('2026-12-19T00:00:00Z');
const VERIFIED_UNDER_SHIFTED_CLOCK = new Set([
  't1112-window-lifecycle.test.js', 't1115-activation-intent.test.js', 't1124-engine-stage.test.js', 't1131-window-contract-lint.test.js',
  't518-provenance-bulk-impact.test.js', 't587-plan-normalization.test.js', 't602-temporal-authority.test.js', 't881-auto-renewal-pilot-scope.test.js',
  't890-closed-v2-runtime-emulator.cjs', 't890-closed-v2-runtime.test.js', 't890-v1-to-v2-transition.test.js', 't894-shorten-window-governance.test.cjs',
  't915-renewal-stop-inside-transaction.test.js', 't1202-clock-bomb-guard.test.js',
  't242-canonical-evidence-timestamp.test.js', 't890-drift-evidence.test.js', 't890-integral-v2-suite.test.js', 't894-shorten-window-offline.test.cjs',
  't907-closure.test.js', 't909-temporal-matrix.test.js',
  // T1340/T1349/T1367: fixed instants are INPUTS (nowMs / clock injected); verified under wall clock +14 d, +60 d and +400 d (all 22 tests pass)
  't1340-individual-permit.test.js', 't1349-magnitude-analysis.test.js', 't1367-supervision.test.js',
  // T1431: instants are injected (nowMs / clock arguments); the channel and dumbbell tests read no wall clock
  't1431-dumbbell-per-hand.test.js', 't1431-permit-channel.test.js',
  // emulator files: they inject their own clock (T_NOW / fixed instants); the future literals are inputs relative to it
  't657-canary-expiry-emulator.cjs', 't890-scoped-drift-emulator.cjs',
]);
test('T1202 every test file with a future absolute date controls the clock or was verified under a shifted wall clock', () => {
  const offenders = [];
  for (const f of fs.readdirSync(dir).filter(n => /\.(?:test\.js|test\.cjs|cjs)$/.test(n))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const dates = [...src.matchAll(/\b(20\d\d-\d\d-\d\d)T\d\d:\d\d/g)].map(m => Date.parse(m[1] + 'T00:00:00Z')).filter(Number.isFinite);
    if (!dates.some(d => d >= FROM)) continue;
    if (/mock\.timers\.enable/.test(src) || VERIFIED_UNDER_SHIFTED_CLOCK.has(f)) continue;
    offenders.push(f);
  }
  assert.deepEqual(offenders, [], 'future absolute date without a controlled clock: ' + offenders.join(', '));
});
