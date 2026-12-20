'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const LC = require('../assets/equipment-load-contract.js');

const NOW = '2026-12-20T12:00:00.000Z';
const inv = () => LC.emptyInventory();

test('T1409.1 no information -> unconfirmed, LOAD blocked with an explanation (nothing is invented)', () => {
  const g = LC.gateLoad({ inventory: inv(), equipmentId: 'eq-db', exerciseId: 'ex-1', direction: 'UP' });
  assert.equal(g.allowed, false); assert.equal(g.reason, 'LOAD_CONTRACT_UNCONFIRMED'); assert.match(g.explain, /confirmar/);
});

test('T1409.2 precedence: client exception > exercise > gym > shared; each level wins only when present', () => {
  const i = inv();
  i.shared['eq-db'] = { contract: 'TOTAL', confirmedAt: NOW };
  assert.equal(LC.resolveContract({ inventory: i, equipmentId: 'eq-db' }).contract, 'TOTAL');
  i.gyms.gymA = { 'eq-db': { contract: 'PER_HAND', confirmedAt: NOW } };
  assert.deepEqual(['PER_HAND', 'GYM_EQUIPMENT'], [LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymA' }).contract, LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymA' }).scope]);
  assert.equal(LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymB' }).contract, 'TOTAL', 'another gym inherits the shared level');
  i.exercises['ex-1'] = { contract: 'BAR_TOTAL', confirmedAt: NOW };
  assert.equal(LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymA', exerciseId: 'ex-1' }).contract, 'BAR_TOTAL');
  i.clients.c1 = { 'ex-1': { contract: 'PER_HAND', confirmedAt: NOW } };
  const r = LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymA', exerciseId: 'ex-1', clientId: 'c1' });
  assert.deepEqual([r.contract, r.scope], ['PER_HAND', 'CLIENT_EXERCISE']);
  assert.equal(LC.resolveContract({ inventory: i, equipmentId: 'eq-db', gymId: 'gymA', exerciseId: 'ex-1', clientId: 'c2' }).scope, 'EXERCISE', 'the exception is per client');
});

test('T1409.3 an invalid higher level blocks; it never falls through to a lower level', () => {
  const i = inv(); i.shared['eq'] = { contract: 'TOTAL', confirmedAt: NOW }; i.exercises['ex'] = { contract: 'WHATEVER', confirmedAt: NOW };
  const g = LC.gateLoad({ inventory: i, equipmentId: 'eq', exerciseId: 'ex' });
  assert.equal(g.allowed, false); assert.equal(g.reason, 'LOAD_CONTRACT_UNKNOWN');
  const j = inv(); j.shared['eq'] = { contract: 'TOTAL' };   // present but never confirmed by the Coach
  assert.equal(LC.gateLoad({ inventory: j, equipmentId: 'eq' }).reason, 'LOAD_CONTRACT_NOT_CONFIRMED');
});

test('T1409.4 unit of the contract is never converted: a mismatch blocks', () => {
  const i = inv(); i.shared['eq'] = { contract: 'PER_HAND', unit: 'kg', confirmedAt: NOW };
  assert.equal(LC.gateLoad({ inventory: i, equipmentId: 'eq', recordedUnit: 'KG', direction: 'UP' }).allowed, true);
  const g = LC.gateLoad({ inventory: i, equipmentId: 'eq', recordedUnit: 'LB', direction: 'UP' });
  assert.deepEqual([g.allowed, g.reason], [false, 'LOAD_CONTRACT_UNIT_MISMATCH']);
});

test('T1409.5 assistance: a larger number is EASIER, so an upward number change is refused', () => {
  const i = inv(); i.shared['eq-assist'] = { contract: 'ASSISTANCE', unit: 'KG', confirmedAt: NOW };
  assert.equal(LC.gateLoad({ inventory: i, equipmentId: 'eq-assist', recordedUnit: 'KG', direction: 'UP_NUMBER' }).reason, 'LOAD_CONTRACT_DIRECTION');
  assert.equal(LC.gateLoad({ inventory: i, equipmentId: 'eq-assist', recordedUnit: 'KG', direction: 'DOWN_NUMBER' }).allowed, true);
});

test('T1409.6 classification: confirmed / deducible / ambiguous / no info', () => {
  const ok = LC.classify({ equipmentId: 'e', incrementValid: true, contract: { contract: 'TOTAL' } });
  assert.equal(ok.status, 'CONFIRMED');
  const ded = LC.classify({ equipmentId: 'e', incrementValid: true, contract: { reason: 'LOAD_CONTRACT_UNCONFIRMED' }, deducibleFrom: 'same machine id as another confirmed exercise' });
  assert.deepEqual([ded.status, ded.missing], ['DEDUCIBLE', ['loadContract']]);
  const amb = LC.classify({ equipmentCandidates: ['b', 'a'], incrementValid: false, contract: { reason: 'LOAD_CONTRACT_UNCONFIRMED' } });
  assert.deepEqual([amb.status, amb.candidates], ['AMBIGUOUS', ['a', 'b']]);
  const none = LC.classify({ incrementValid: false, contract: { reason: 'LOAD_CONTRACT_UNCONFIRMED' } });
  assert.equal(none.status, 'NO_INFO');
  const part = LC.classify({ equipmentId: 'e', incrementValid: false, contract: { reason: 'LOAD_CONTRACT_UNCONFIRMED' } });
  assert.deepEqual([part.status, part.missing], ['AMBIGUOUS', ['increment', 'loadContract']]);
});

test('T1409.7 pending view: minimal questions deduplicated per equipment, confirmed rows never asked', () => {
  const rows = [
    { name: 'Press banca mancuernas', equipmentId: 'eq-db', classification: { status: 'CONFIRMED', missing: [] } },
    { name: 'Press inclinado mancuernas', equipmentId: 'eq-db-inc', classification: { status: 'AMBIGUOUS', missing: ['loadContract'] } },
    { name: 'Curl mancuernas', equipmentId: 'eq-db-inc', classification: { status: 'AMBIGUOUS', missing: ['loadContract', 'increment'] } },
    { name: 'Jalon', exerciseId: 'ex-j', classification: { status: 'NO_INFO', missing: ['equipmentIdentity', 'increment', 'loadContract'] } }
  ];
  const v = LC.pendingView(rows);
  assert.deepEqual(v.counts, { CONFIRMED: 1, DEDUCIBLE: 0, AMBIGUOUS: 2, NO_INFO: 1 });
  assert.equal(v.questions.length, 2, 'two equipments, not four exercises');
  const q = v.questions.find((x) => x.equipmentId === 'eq-db-inc');
  assert.deepEqual(q.exercises, ['Curl mancuernas', 'Press inclinado mancuernas']); assert.deepEqual(q.missing, ['increment', 'loadContract']);
  assert.ok(!v.questions.some((x) => x.exercises.includes('Press banca mancuernas')));
});
