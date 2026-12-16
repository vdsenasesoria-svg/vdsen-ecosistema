'use strict';
// T905: the administrative paths of the coach app never reset an existing client record, never take another client's
// phone entry and never erase training history on a single confirmation. In-memory store, synthetic identities.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('vdsen-coach.html', 'utf8').replace(/\r\n/g, '\n');
function source(signature) {
  const start = html.indexOf('  ' + signature);
  assert.ok(start >= 0, signature);
  return html.slice(start, html.indexOf('\n  }\n', start) + 4);
}

const PHONE = '525500000001';
function world(docs, answers = []) {
  const store = new Map(Object.entries(docs)), writes = [], asked = [];
  const ref = (_db, ...path) => path.join('/');
  const snap = (path) => ({ exists: () => store.has(path), data: () => structuredClone(store.get(path)), id: path.split('/').pop(), ref: path });
  const deps = {
    db: {}, currentCoach: { uid: 'coach' }, doc: ref, collection: ref, showToast: () => {}, loadClientList: async () => {},
    closeClientModal: () => {}, _escH: (s) => s, window: {},
    _askConfirm: async (message) => { asked.push(message); return answers.shift() === true; },
    where: (field, _op, value) => ({ field, value }), query: (col, ...filters) => ({ col, filters }),
    getDoc: async (path) => {
      if (path.startsWith('phone_index/') && !store.has(path)) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      return snap(path);
    },
    getDocs: async (target) => {
      const col = typeof target === 'string' ? target : target.col;
      const found = [...store.keys()].filter((key) => key.startsWith(col + '/') && key.split('/').length === col.split('/').length + 1)
        .filter((key) => (target.filters || []).every((f) => store.get(key)[f.field] === f.value)).map(snap);
      return { docs: found, empty: found.length === 0 };
    },
    setDoc: async (path, data, options) => { writes.push(['set', path]); store.set(path, options && options.merge ? { ...store.get(path), ...data } : data); },
    deleteDoc: async (path) => { writes.push(['delete', path]); store.delete(path); },
    updateDoc: async (path, data) => { writes.push(['update', path]); store.set(path, { ...store.get(path), ...data }); },
  };
  const code = [source('async function _ownPhoneEntry('), source('async function _linkClientRecord('),
    source('async function _clientHoldsTraining('), source('async function deleteClient('), source('async function reactivateClient('),
    'return { _linkClientRecord, deleteClient, reactivateClient };'].join('\n');
  return { store, writes, asked, ...new Function(...Object.keys(deps), code)(...Object.values(deps)) };
}

const identity = { email: PHONE + '@phone.vdsen.invalid', name: 'Synthetic', phone: '+' + PHONE };

test('AD01 recovering an existing account keeps its plan, nutrition and name', async () => {
  const record = { coachId: 'coach', displayName: 'Kept', activePlanId: 'plan-a', nutritionPlan: { calorias: 2000 }, supplementPlan: { texto: 'x' } };
  const w = world({ 'clients/u1': record });
  await w._linkClientRecord('u1', false, identity);
  const after = w.store.get('clients/u1');
  for (const key of ['displayName', 'activePlanId', 'nutritionPlan', 'supplementPlan']) assert.deepEqual(after[key], record[key], key);
  assert.equal(after.phone, identity.phone);
});

test('AD02 a new account starts empty and gets its phone entry', async () => {
  const w = world({});
  const result = await w._linkClientRecord('u2', true, identity);
  assert.equal(result.phoneIndexed, true);
  assert.deepEqual([w.store.get('clients/u2').activePlanId, w.store.get('clients/u2').nutritionPlan], [null, {}]);
  assert.equal(w.store.get('phone_index/' + PHONE).uid, 'u2');
});

test('AD03 another client\'s phone entry is never taken over', async () => {
  const w = world({ ['phone_index/' + PHONE]: { uid: 'other', email: 'other@example.invalid' } });
  const result = await w._linkClientRecord('u3', true, identity);
  assert.deepEqual(result, { phoneIndexed: false, phoneTaken: true });
  assert.equal(w.store.get('phone_index/' + PHONE).uid, 'other');
});

const seeded = () => ({
  'clients/u4': { coachId: 'coach', phone: '+' + PHONE, activePlanId: 'plan-a' },
  'plans/plan-a': { coachId: 'coach', clientId: 'u4' },
  'logs/u4': { entries: { log_1_0_0_s0: { done: true } } },
  ['phone_index/' + PHONE]: { uid: 'other', email: 'other@example.invalid' },
});

test('AD04 a record with history is never deleted: declining the archive touches nothing', async () => {
  const w = world(seeded(), [false, true]);
  await w.deleteClient('u4', 'Synthetic');
  assert.equal(w.asked.length, 1);
  assert.deepEqual(w.writes, []);
});

test('AD05 accepting sets the record aside and keeps its plan, logbook and phone entries', async () => {
  const w = world(seeded(), [true, true, true]);
  const before = structuredClone([...w.store]);
  await w.deleteClient('u4', 'Synthetic');
  assert.deepEqual(w.writes, [['update', 'clients/u4']]);
  assert.equal(w.store.get('clients/u4').archived, true);
  for (const [path, data] of before) if (path !== 'clients/u4') assert.deepEqual(w.store.get(path), data, path);
  const eligibility = require('../api/_clientEligibility.js');
  assert.equal(eligibility.isClientStatusValid(w.store.get('clients/u4')), false, 'the engine leaves it out');
  await w.reactivateClient('u4', 'Synthetic');
  assert.equal(eligibility.isClientStatusValid(w.store.get('clients/u4')), true, 'and back');
});

test('AD06 an empty record needs one confirmation', async () => {
  const w = world({ 'clients/u5': { coachId: 'coach', activePlanId: null } }, [true]);
  await w.deleteClient('u5', 'Synthetic');
  assert.equal(w.asked.length, 1);
  assert.equal(w.store.has('clients/u5'), false);
});
