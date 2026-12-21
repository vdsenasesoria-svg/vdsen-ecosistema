'use strict';
// T1431: dumbbells -- the athlete logs the load PER HAND (the logged number is ONE dumbbell). Increments act on that per-hand number; nothing is invented where there is no data.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const LC = require('../assets/equipment-load-contract.js');
const R = require('../assets/progression-equipment-resolver.js');
const CTX = require('../assets/equipment-context.js');
const CAT = require('../assets/exercise-visual-catalog.js');
const P = require(path.join(__dirname, '..', 'api', '_individualPermit.js'));
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const LOADS = []; for (let v = 2; v <= 40; v += 2) LOADS.push(v);          // the owner's Coach-configured dumbbells: 20 discrete loads, 2..40 kg step 2, PER HAND
const cfg = () => CTX.setEquipmentIncrement(CTX.normalizeConfig(null), { scope: 'SHARED', equipmentId: 'functional-dumbbells', meta: R.normalizeLoadIncrementInput({ kind: 'AVAILABLE_LOADS', unit: 'KG', loads: LOADS.join(' ') }), provenance: { now: '2026-12-20T00:00:00.000Z', uid: 'coach-1' } });
const magnitude = (prev, raw, dir) => ({ direction: dir || 'UP', evidence: { unit: 'KG' }, candidates: [{ dimension: 'LOAD', previousValue: prev, rawCandidate: raw }] });
const refFor = (config) => CTX.equipmentRefForExercise({ catalog: CAT, exerciseId: 'sf-sd-dumbbells', config });
const base = () => ({ ownerId: 'owner-1', clientId: 'A', planId: 'plan-A', planRevision: 'rev-1', planContentHash: 'hash-1', pids: ['pid-1'], adjustmentTypes: ['LOAD'], requiredLoadContract: 'PER_HAND',
  limits: { maxLoadPct: 10, maxLoadAbs: 4 }, maxApplications: 1, targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z',
  runtime: { sha: 'abc', deploymentId: 'dpl_1' }, generation: 4, stopEpoch: 2 });
const ctx = (over = {}) => ({ nowMs: NOW, ownerId: 'owner-1', clientId: 'A', planId: 'plan-A', planRevision: 'rev-1', planContentHash: 'hash-1', pid: 'pid-1', dimension: 'LOAD', target: { week: 2, dayIndex: 0 },
  runtime: { sha: 'abc', deploymentId: 'dpl_1' }, generation: 4, stopEpoch: 2, key: 'k1', previous: 30, applied: 32, representable: true, loadContract: { contract: 'PER_HAND', scope: 'OWNER_DECISION', reason: null }, ...over });

test('T1431.1 dumbbells: the owner decision fixes PER_HAND for the canonical equipment, at the LOWEST precedence', () => {
  const r = LC.resolveContract({ equipmentId: 'functional-dumbbells', exerciseId: 'ex-1' });
  assert.deepEqual([r.contract, r.scope, r.reason], ['PER_HAND', 'OWNER_DECISION', null]);
  const g = LC.gateLoad({ equipmentId: 'functional-dumbbells', exerciseId: 'ex-1', recordedUnit: 'KG', direction: 'UP' });
  assert.equal(g.allowed, true); assert.equal(g.contract, 'PER_HAND');
  const inv = LC.emptyInventory(); inv.shared['functional-dumbbells'] = { contract: 'TOTAL', confirmedAt: '2026-12-21T00:00:00.000Z' };
  assert.equal(LC.resolveContract({ inventory: inv, equipmentId: 'functional-dumbbells' }).contract, 'TOTAL', 'a later Coach confirmation overrides the standing decision');
  assert.equal(LC.resolveContract({ equipmentId: 'selectorized-leg-press' }).reason, 'LOAD_CONTRACT_UNCONFIRMED', 'the decision covers dumbbells ONLY: other equipment stays unconfirmed');
  assert.equal(LC.resolveContract({ equipmentId: 'barbell' }).contract, null);
});

test('T1431.2 the logged load is ONE dumbbell: 30 kg -> 32 kg per hand is realizable and nothing is doubled or halved', () => {
  const res = R.resolveForCandidate({ magnitude: magnitude(30, 31.5), equipment: refFor(cfg()) });
  assert.equal(res.resolutionState, 'RESOLVED');
  assert.equal(res.realizableLoad, 32, 'the per-hand grid is searched with the per-hand number');
  assert.equal(res.currentLoad, 30);
});

test('T1431.3 increments are the Coach\'s available loads only: a step to a load that does not exist is not invented', () => {
  const res = R.resolveForCandidate({ magnitude: magnitude(40, 41.5), equipment: refFor(cfg()) });   // 40 is the heaviest dumbbell configured
  assert.notEqual(res.resolutionState, 'RESOLVED', 'there is no heavier dumbbell: no 42, no 41.5');
  assert.notEqual(res.realizableLoad, 41.5);
  const down = R.resolveForCandidate({ magnitude: magnitude(30, 28.3, 'DOWN'), equipment: refFor(cfg()) });
  assert.equal(down.resolutionState, 'RESOLVED'); assert.equal(down.realizableLoad, 28);
});

test('T1431.4 no configured increments -> the exact (verified) resolution does not exist: never RESOLVED, so a permit with requireRepresentable cannot apply it', () => {
  const res = R.resolveForCandidate({ magnitude: magnitude(30, 31.5), equipment: refFor(CTX.normalizeConfig(null)) });
  assert.notEqual(res.resolutionState, 'RESOLVED');
  const adv = R.resolveAdvisoryLoad({ magnitude: magnitude(30, 31.5) });
  const repr = !!res && res.resolutionState === 'RESOLVED';       // what the server hands the permit as `representable`
  assert.equal(repr, false);
  assert.deepEqual(P.verifyPermit(P.buildPermit(base()), ctx({ applied: adv.realizableLoad, representable: repr })), { ok: false, reason: 'LOAD_NOT_REPRESENTABLE' });
});

test('T1431.5 a permit that requires PER_HAND applies only when the contract of THIS exercise is confirmed PER_HAND', () => {
  const p = P.buildPermit(base());
  assert.deepEqual(P.verifyPermit(p, ctx()), { ok: true, reason: null });
  assert.equal(P.verifyPermit(p, ctx({ loadContract: { contract: null, scope: null, reason: 'LOAD_CONTRACT_UNCONFIRMED' } })).reason, 'LOAD_CONTRACT_UNCONFIRMED');
  assert.equal(P.verifyPermit(p, ctx({ loadContract: null })).reason, 'LOAD_CONTRACT_UNCONFIRMED', 'absent = denied');
  assert.equal(P.verifyPermit(p, ctx({ loadContract: { contract: 'TOTAL', scope: 'SHARED_EQUIPMENT', reason: null } })).reason, 'LOAD_CONTRACT_MISMATCH');
  assert.throws(() => P.buildPermit(Object.assign(base(), { requiredLoadContract: 'PER_ARM' })), /PERMIT_INVALID:LOAD_CONTRACT/);
  assert.equal(P.buildPermit(Object.assign(base(), { requiredLoadContract: undefined })).requiredLoadContract, undefined, 'without the binding the permit behaves as before');
});

test('T1431.6 loadContractFor reads the live Coach document; unit mismatch and unknown equipment deny', () => {
  const a = P.loadContractFor({ coachDoc: {}, exerciseId: 'ex-1', equipmentId: 'functional-dumbbells', clientId: 'A', recordedUnit: 'KG' });
  assert.deepEqual([a.contract, a.scope], ['PER_HAND', 'OWNER_DECISION']);
  const b = P.loadContractFor({ coachDoc: {}, exerciseId: 'ex-1', equipmentId: null, clientId: 'A', recordedUnit: 'KG' });
  assert.equal(b.contract, null); assert.equal(b.reason, 'LOAD_CONTRACT_UNCONFIRMED');
  const coachDoc = { loadContracts: { shared: { 'functional-dumbbells': { contract: 'PER_HAND', unit: 'LB', confirmedAt: '2026-12-21T00:00:00.000Z' } }, gyms: {}, exercises: {}, clients: {} } };
  assert.equal(P.loadContractFor({ coachDoc, exerciseId: 'ex-1', equipmentId: 'functional-dumbbells', clientId: 'A', recordedUnit: 'KG' }).reason, 'LOAD_CONTRACT_UNIT_MISMATCH');
});
