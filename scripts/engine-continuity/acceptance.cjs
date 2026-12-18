'use strict';
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const suites = {
  recoveryAndResearch: ['tests/t986-engine-recovery.test.js', 'tests/t990-engine-experiments.test.js'],
  establishedGuards: ['tests/t956-t968/causal.test.js', 'tests/t910-ledger-rollback.test.js'],
};

function run(files) {
  const proc = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: root, encoding: 'utf8', timeout: 120_000, maxBuffer: 2 * 1024 * 1024,
  });
  const metric = name => Number(proc.stdout?.match(new RegExp('^# ' + name + ' (\\d+)$', 'm'))?.[1]);
  const results = Object.fromEntries(['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].map(name => [name, metric(name)]));
  if (proc.error || proc.status === null) return { status: 'BLOCKED', files, results };
  return { status: proc.status !== 0 ? 'FAIL'
    : results.tests > 0 && results.tests === results.pass ? 'PASS' : 'INDETERMINATE', files, results };
}

function acceptance(includeEmulator = false) {
  const results = Object.fromEntries(Object.entries(suites).map(([name, files]) => [name, run(files)]));
  const isolated = /^demo-[a-z0-9-]+$/.test(process.env.GCLOUD_PROJECT || '') &&
    /^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(process.env.FIRESTORE_EMULATOR_HOST || '');
  results.emulator = !includeEmulator ? { status: 'NOT_TESTED' } : isolated
    ? run(['tests/t986-t1005/observation-emulator.cjs']) : { status: 'BLOCKED', reason: 'DEMO_EMULATOR_REQUIRED' };
  const statuses = Object.values(results).map(r => r.status);
  return { schema: 'vdsen-a3-acceptance-v1', local: statuses.includes('FAIL') ? 'FAIL'
    : statuses.includes('BLOCKED') ? 'BLOCKED' : statuses.every(s => s === 'PASS') ? 'PASS' : 'INDETERMINATE',
    production: 'BLOCKED', results };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--emulator')) throw new TypeError('Use acceptance.cjs [--emulator]');
  const report = acceptance(args.includes('--emulator'));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.local === 'FAIL' ? 1 : report.local === 'PASS' ? 0 : 2;
}
module.exports = { acceptance };
