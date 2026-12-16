'use strict';
// T907: a bound STOP release closes by time alone. Synthetic controls only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stopOpen, scopeAllows } = require('../api/_stopControl.js');

const T0 = Date.parse('2030-01-01T18:00:00Z'), END = T0 + 120 * 60000;
const bound = { enabled: true, stopped: false, stopEpoch: 12, releaseScope: { cohortId: 'cohort-03', startsAt: new Date(T0).toISOString(), expiresAt: new Date(END).toISOString() } };

test('CL01 the release is open exactly from its start until its end', () => {
  for (const [at, open] of [[T0 - 1, false], [T0, true], [END - 1, true], [END, false], [END + 86400000, false]]) {
    assert.equal(stopOpen(bound, at, 'cohort-03'), open, String(at - T0));
    assert.equal(stopOpen(bound, new Date(at).toISOString(), 'cohort-03'), open, 'ISO clocks too');
  }
});

test('CL02 it opens one cohort only, and STOP or revocation win inside the window', () => {
  assert.equal(stopOpen(bound, T0 + 1, 'cohort-01'), false);
  assert.equal(stopOpen(Object.assign({}, bound, { stopped: true }), T0 + 1, 'cohort-03'), false);
  assert.equal(stopOpen(Object.assign({}, bound, { enabled: false }), T0 + 1, 'cohort-03'), false);
});

test('CL03 anything unreadable is closed', () => {
  for (const stop of [null, undefined, {}, { enabled: true }, { enabled: true, stopped: false, releaseScope: {} },
    { enabled: true, stopped: false, releaseScope: { startsAt: 'x', expiresAt: 'y' } }]) assert.equal(stopOpen(stop, T0), false, JSON.stringify(stop));
  assert.equal(stopOpen(bound, NaN), false);
  assert.equal(stopOpen(bound, 'not a time'), false);
  assert.equal(scopeAllows({ enabled: true, stopped: false }, T0), true, 'an unbound release keeps its meaning');
});

test('CL04 it needs no process: the answer depends only on the stored control and the server clock', () => {
  const restored = JSON.parse(JSON.stringify(bound));
  assert.equal(stopOpen(restored, END + 1), false, 'after a restart, with the watcher down and the network lost');
});

test('CL05 every engine path reads STOP through the one helper', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  for (const file of ['api/_autonomousProgressionSweep.js', 'api/_numericPilotContract.js', 'api/_planActivationSync.js',
    'services/operational-executor/server.cjs', 'scripts/pilot/renewal-fence-v2.cjs', 'scripts/pilot/operational-renewal-v2.cjs',
    'scripts/pilot/operational-authorization.cjs']) {
    const source = read(file);
    assert.match(source, /_stopControl\.js/, file);
    assert.ok(!/stop(Doc|Control)?\??\.stopped !== false|control\.stopped === false/.test(source), 'no private reading in ' + file);
  }
});

