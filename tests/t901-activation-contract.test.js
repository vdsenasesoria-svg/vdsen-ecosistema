'use strict';
// T901: one contract for activating a plan. A new way of assigning a plan that skips it fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('vdsen-coach.html', 'utf8').replace(/\r\n/g, '\n');
const lines = html.split('\n');
// The function a line belongs to: the nearest function declared at the script's top level above it.
function owner(index) {
  for (let i = index; i >= 0; i--) {
    const match = /^  (?:async )?function ([\w$]+)\(/.exec(lines[i]) || /^  (?:window\.[\w$]+ = |const [\w$]+ = )?async function ([\w$]*)\(/.exec(lines[i]);
    if (match) return match[1];
  }
  return null;
}
const body = (name) => {
  const start = lines.findIndex((line) => new RegExp('^  (async )?function ' + name + '\\(').test(line));
  assert.ok(start >= 0, name);
  const end = lines.findIndex((line, i) => i > start && line === '  }');
  return lines.slice(start, end + 1).join('\n');
};

// A write that gives a client a plan: the field with anything other than null.
const writers = lines.map((line, i) => ({ line, i }))
  .filter(({ line }) => /(tx|t)\.update\(cRef, \{ activePlanId: |var clientUpdate = \{ activePlanId: |(updateDoc|setDoc)\(.*activePlanId: (?!null)|updates\.activePlanId\s*=/.test(line));

test('AC01 only the two activation routines give a client a plan', () => {
  assert.equal(writers.length, 3);
  assert.deepEqual([...new Set(writers.map(({ i }) => owner(i)))].sort(), ['_assignPlanTxn', '_vdsenActivatePlanInFirestore'].sort());
});

test('AC02 both routines initialize the logbook and ask the server to prepare the engine', () => {
  for (const name of new Set(writers.map(({ i }) => owner(i)))) {
    const code = body(name);
    assert.match(code, /_initNewPlanWeekOne|_recoverAmbiguousLogInitialization/, name);
    assert.match(code, /_syncPlanEngineAfterActivation\(/, name);
  }
});

test('AC03 every new plan carries exercise identities and a revision timestamp', () => {
  const calls = lines.map((line, i) => ({ line, i })).filter(({ line }) => /await _assignPlanTxn\(\{ kind: /.test(line));
  assert.ok(calls.length >= 6);
  for (const { line, i } of calls) {
    const block = lines.slice(i, i + 30).join('\n');
    assert.match(block, /_(stamp|restamp)PrescriptionIds\(|days = _restampPrescriptionIds\(|days: _restampPrescriptionIds\(/, line.trim().slice(0, 80));
    assert.match(block, /updatedAt: _nowIso/, line.trim().slice(0, 80));
  }
});

test('AC04 editing an active plan asks the server again', () => {
  const edits = lines.filter((line) => /_syncPlanEngineAfterEdit\(/.test(line));
  assert.ok(edits.length >= 8);
});
