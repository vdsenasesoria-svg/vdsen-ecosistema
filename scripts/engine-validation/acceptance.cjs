'use strict';
const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');
const { batch } = require('./simulate.cjs');
const shadow = require('../../assets/progression-auto-apply-shadow.js');

const root = resolve(__dirname, '../..');
const TEST_GROUPS = {
  sourceAndUnits: ['tests/t956-t968/causal.test.js', 'tests/t504-readiness-matrix.test.js',
    'tests/t758-autonomous-substitution-progression.test.js'],
  progressionAndTopology: ['tests/t956-t968/progression.test.js', 'tests/t584-double-progression.test.js'],
  authorityAndExplaining: ['tests/t956-t968/authority-explain.test.js', 'tests/t909-temporal-matrix.test.js'],
  ledgerAndPersistence: ['tests/t910-ledger-rollback.test.js', 'tests/t915-commit-confirmation.test.js',
    'tests/t915-renewal-stop-inside-transaction.test.js', 'tests/t917-authority-journey.test.js'],
};

function runUnit(files) {
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 120000,
  });
  if (run.error || run.status === null) return { status: 'BLOCKED', suites: files };
  const count = key => Number(run.stdout.match(new RegExp('^# ' + key + ' (\\d+)$', 'm'))?.[1]);
  const executed = { tests: count('tests'), pass: count('pass'), fail: count('fail'),
    cancelled: count('cancelled'), skipped: count('skipped'), todo: count('todo') };
  const complete = Object.values(executed).every(Number.isSafeInteger) && executed.tests > 0 &&
    executed.tests === executed.pass + executed.fail + executed.cancelled + executed.skipped + executed.todo;
  return { status: run.status !== 0 ? 'FAIL' : !complete || executed.skipped || executed.todo ? 'INDETERMINATE' : 'PASS',
    executed, suites: files };
}

function runEmulator() {
  const run = spawnSync(process.execPath, ['scripts/test-auto-apply-emulator.cjs'], {
    cwd: root, encoding: 'utf8', timeout: 240000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, VDSEN_EMU_ONLY: 'T817 full cycle closure', VDSEN_EMU_RULES: 'firestore.t689.rules' },
  });
  if (run.error || run.status === null) return { status: 'BLOCKED', suite: 'T817' };
  const m = run.stdout.match(/\[suite\] T817 full cycle closure: pass=(\d+) fail=(\d+)/);
  return { status: run.status !== 0 ? 'FAIL' : m && Number(m[1]) > 0 && Number(m[2]) === 0 ? 'PASS' : 'INDETERMINATE',
    suite: 'T817', pass: m ? Number(m[1]) : null, fail: m ? Number(m[2]) : null };
}

function accept(runIsolatedEmulator = false) {
  const checks = Object.fromEntries(Object.entries(TEST_GROUPS).map(([group, files]) => [group, runUnit(files)]));
  checks.persistedCycle = runIsolatedEmulator ? runEmulator() : { status: 'NOT_TESTED', suite: 'T817' };
  checks.numericLibraryDefault = { status: shadow.NUMERIC_APPLY_ENABLED === false ? 'NO_CHANGE' : 'FAIL',
    enabled: shadow.NUMERIC_APPLY_ENABLED };
  const simulation = batch(2, 956);
  const { contradictory, duplicateRecords, duplicateReplays } = simulation.totals;
  checks.syntheticSimulation = { status: contradictory === 0 && duplicateRecords === 0 &&
      duplicateReplays === simulation.scenarios ? 'PASS' : 'FAIL',
    scenarios: simulation.scenarios, contradictory, duplicateReplays, duplicateRecords };
  // Test success establishes the exercised contracts. Advancing beyond simulation needs evidence from the new operating stage.
  checks.realEvidence = { status: 'NOT_TESTED', condition: 'Ciclo real W3 con evidencia de extremo a extremo' };
  const engineering = Object.entries(checks).filter(([name]) => name !== 'realEvidence');
  const overall = engineering.some(([, row]) => row.status === 'FAIL') ? 'FAIL'
    : engineering.some(([, row]) => row.status === 'BLOCKED') ? 'BLOCKED'
    : engineering.some(([, row]) => ['NOT_TESTED', 'INDETERMINATE'].includes(row.status)) ? 'INDETERMINATE' : 'PASS';
  return { schema: 'vdsen-engine-acceptance-v1', engineering: overall, operationalAdvance: 'BLOCKED', checks };
}

if (require.main === module) {
  if (process.argv.slice(2).some(arg => arg !== '--emulator')) throw new TypeError('USAGE: acceptance.cjs [--emulator]');
  const result = accept(process.argv.includes('--emulator'));
  console.log(JSON.stringify(result, null, 2));
  if (result.engineering !== 'PASS') process.exitCode = result.engineering === 'FAIL' ? 1 : 2;
}
module.exports = { accept };
