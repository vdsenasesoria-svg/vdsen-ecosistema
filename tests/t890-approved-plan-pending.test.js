'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fnSrc } = require('./helpers/coach-assign-harness.js');

test('approved plan with pending log initialization does not dispatch engine sync', async () => {
  const docs = { 'plans/approved': { coachId: 'coach', clientId: 'client', status: 'draft_approved' },
    'clients/client': { coachId: 'coach', activePlanId: 'old' } };
  let syncCalls = 0;
  const ctx = { auth: { currentUser: { uid: 'coach' } }, db: {},
    doc: (_db, col, id) => col + '/' + id,
    runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => !!docs[ref], data: () => docs[ref] }),
      update: (ref, patch) => Object.assign(docs[ref], patch) }),
    _resolveOptionalPlanSection: () => ({ action: 'PRESERVE' }),
    _isAuthoritativeActivationEnabled: () => false,
    _initNewPlanWeekOne: async () => 'PENDING',
    _recoverAmbiguousLogInitialization: async () => 'PENDING',
    _syncPlanEngineAfterActivation: async () => { syncCalls++; },
    _assignErr: (code, message) => Object.assign(new Error(message), { assignCode: code }),
  };
  vm.createContext(ctx); vm.runInContext(fnSrc('_vdsenActivatePlanInFirestore'), ctx);
  await assert.rejects(ctx._vdsenActivatePlanInFirestore('approved', 'client'), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.equal(docs['clients/client'].activePlanId, 'approved');
  await assert.rejects(ctx._vdsenActivatePlanInFirestore('approved', 'client'), e => e.assignCode === 'LOG_INIT_PENDING');
  assert.equal(syncCalls, 0);
});

test('approved activation requires positive READY evidence before synchronization', async () => {
  for (const value of [undefined, null, 'UNKNOWN']) {
    const docs = { 'plans/approved': { coachId: 'coach', clientId: 'client', status: 'draft_approved' },
      'clients/client': { coachId: 'coach', activePlanId: 'old' } };
    let syncCalls = 0;
    const ctx = { auth: { currentUser: { uid: 'coach' } }, db: {}, doc: (_db, col, id) => col + '/' + id,
      runTransaction: async (_db, fn) => fn({ get: async ref => ({ exists: () => !!docs[ref], data: () => docs[ref] }),
        update: (ref, patch) => Object.assign(docs[ref], patch) }),
      _resolveOptionalPlanSection: () => ({ action: 'PRESERVE' }), _isAuthoritativeActivationEnabled: () => false,
      _initNewPlanWeekOne: async () => value, _syncPlanEngineAfterActivation: async () => { syncCalls++; },
      _assignErr: (code, message) => Object.assign(new Error(message), { assignCode: code }) };
    vm.createContext(ctx); vm.runInContext(fnSrc('_vdsenActivatePlanInFirestore'), ctx);
    await assert.rejects(ctx._vdsenActivatePlanInFirestore('approved', 'client'), e => e.assignCode === 'LOG_INIT_PENDING');
    assert.equal(syncCalls, 0);
  }
});
