'use strict';
// T1485: the motor records live inside the mesocycle document, which has a hard size limit. Old ones are slimmed; nothing is lost.
const test = require('node:test'), assert = require('node:assert/strict');
const executor = require('../api/_autonomousProgression');
const magnitude = require('../assets/progression-magnitude-policy');

const record = (state, extra) => Object.assign({ key: 'v1_a', state, reasonCode: 'X', planId: 'p', clientId: 'c', prescriptionExerciseId: 'pid',
  source: { week: 1, dayIndex: 0, calculatedAt: 't' }, nextExposure: { week: 2, dayIndex: 0 }, confirmation: { a: 1 }, events: [{ state }],
  evaluator: { v: 1 }, sraTrace: { inputEvidence: [1, 2, 3] },
  magnitude: { mode: 'SHADOW', ruleId: 'A', reasonCodes: ['R'], coachReviewRequired: null, candidates: [{ dimension: 'LOAD', previousLoad: 10 }],
    evidence: { unit: 'KG', sets: [1] }, comparableExposures: [1], activationBlockers: ['B'] } }, extra);
const rebuild = (slim, parts) => Object.assign({}, slim, parts, parts.magnitude ? { magnitude: Object.assign({}, slim.magnitude, parts.magnitude) } : null);

test('a settled record keeps everything that is still read and nothing is lost', () => {
  for (const state of ['STALE', 'CONSUMED', 'OVERRIDDEN', 'REVERTED']) {
    const original = record(state), { records, archive } = executor.slimRecords({ v1_a: original }, []);
    const slim = records.v1_a;
    assert.equal(slim.sraTrace, undefined); assert.equal(slim.evaluator, undefined); assert.equal(slim.magnitude.evidence, undefined);
    for (const f of ['key', 'state', 'reasonCode', 'planId', 'clientId', 'prescriptionExerciseId', 'source', 'nextExposure', 'confirmation', 'events']) assert.deepEqual(slim[f], original[f], f);
    for (const f of ['mode', 'ruleId', 'reasonCodes', 'coachReviewRequired', 'candidates']) assert.deepEqual(slim.magnitude[f], original.magnitude[f], f);
    assert.deepEqual(rebuild(slim, archive.v1_a), original);
    assert.ok(magnitude.compact(slim.magnitude), 'the summary can still be built from it');
  }
});

test('records that can still decide only lose the provenance trace', () => {
  for (const state of ['PENDING', 'APPLIED', 'REJECTED']) {
    const original = record(state), { records, archive } = executor.slimRecords({ v1_a: original }, []);
    assert.deepEqual(records.v1_a.magnitude, original.magnitude); assert.deepEqual(records.v1_a.evaluator, original.evaluator);
    assert.deepEqual(Object.keys(archive.v1_a), ['sraTrace']);
  }
});

test('what was just decided stays whole, and a second pass moves nothing twice', () => {
  const fresh = executor.slimRecords({ v1_a: record('PENDING') }, ['v1_a']);
  assert.deepEqual(fresh.records.v1_a, record('PENDING')); assert.deepEqual(fresh.archive, {});
  const once = executor.slimRecords({ v1_a: record('STALE') }, []);
  assert.deepEqual(executor.slimRecords(once.records, []).archive, {});
});
