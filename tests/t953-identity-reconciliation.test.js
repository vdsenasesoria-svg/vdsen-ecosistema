'use strict';
// T953: the read-only identity reconciliation classifies without printing people and writes nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reconcile } = require('../scripts/audit/identity-reconciliation.cjs');

const base = { coaches: [{ id: 'coach' }], plans: [{ id: 'p1', clientId: 'a' }], phones: [], logs: [],
  accounts: [{ id: 'a', email: 'a@x.invalid' }],
  clients: [{ id: 'a', coachId: 'coach', displayName: 'Uno', email: 'a@x.invalid', activePlanId: 'p1' }] };
const of = (input, id) => reconcile(input).records.find((r) => r.id === id).findings;

test('a matching record is consistent', () => assert.deepEqual(of(base, 'a'), ['CONSISTENT']));

test('each inconsistency gets its own name and nothing is repaired', () => {
  const input = structuredClone(base);
  input.clients.push({ id: 'b', coachId: 'otro', displayName: ' ', email: 'a@x.invalid', activePlanId: 'p1' });
  input.phones.push({ uid: 'fantasma', email: 'f@x.invalid' }, { uid: 'a', email: 'distinto@x.invalid' });
  const before = structuredClone(input);
  assert.deepEqual(of(input, 'b'), ['DUPLICATE_PROFILE', 'LIST_VISIBILITY_ERROR', 'MISSING_AUTH', 'MISSING_DISPLAY_NAME', 'PLAN_BINDING_MISMATCH']);
  assert.deepEqual(of(input, 'a'), ['DUPLICATE_PROFILE', 'IDENTITY_MISMATCH']);
  assert.deepEqual(of(input, 'fantasma'), ['MISSING_PROFILE']);
  assert.deepEqual(input, before);
});

test('a new plan not yet trained is its own state, not a broken binding', () => {
  const input = structuredClone(base);
  input.logs.push({ id: 'a', planId: 'anterior', activeMesocycle: false });
  assert.deepEqual(of(input, 'a'), ['UNSTARTED_MESOCYCLE']);
});

test('without account data no one is reported as missing an account', () => {
  const input = structuredClone(base); input.accounts = null;
  assert.deepEqual(of(input, 'a'), ['CONSISTENT']);
});

test('the tool only reads and never asks for password fields', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'audit', 'identity-reconciliation.cjs'), 'utf8');
  assert.doesNotMatch(source, /method:\s*['"](POST|PATCH|PUT|DELETE)|passwordHash|writeFileSync/);
  assert.match(source, /fields=users\(localId,email,disabled\)/);
});
