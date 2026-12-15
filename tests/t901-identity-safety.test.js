'use strict';
// T901: merging or repairing client records must never move a plan to another client, drop training history or point a
// phone at another account's address. The coach functions run here against an in-memory store.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('vdsen-coach.html', 'utf8').replace(/\r\n/g, '\n');
function source(signature) {
  const start = html.indexOf('  ' + signature);
  assert.ok(start >= 0, signature);
  const end = html.indexOf('\n  }\n', start);
  return html.slice(start, end + 4);
}
const oneLine = (name) => html.split('\n').find((line) => line.startsWith('  function ' + name + '('));

function world(docs) {
  const store = new Map(Object.entries(docs)), writes = [];
  const ref = (_db, ...path) => path.join('/');
  const snap = (path) => ({ exists: () => store.has(path), data: () => structuredClone(store.get(path)), id: path.split('/').pop() });
  const deps = {
    db: {}, currentCoach: { uid: 'coach' }, ensureCoachDoc: async () => {}, showToast: () => {}, loadClientList: async () => {},
    doc: ref, collection: ref,
    where: (field, _op, value) => ({ field, value }), query: (col, ...filters) => ({ col, filters }),
    getDoc: async (path) => {
      // A missing phone entry reads as denied, as the rules do.
      if (path.startsWith('phone_index/') && !store.has(path)) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
      return snap(path);
    },
    getDocs: async (target) => {
      const col = typeof target === 'string' ? target : target.col;
      const docs = [...store.keys()].filter((key) => key.startsWith(col + '/') && key.split('/').length === col.split('/').length + 1)
        .filter((key) => (target.filters || []).every((f) => store.get(key)[f.field] === f.value)).map(snap);
      return { docs, empty: docs.length === 0 };
    },
    setDoc: async (path, data, options) => { writes.push(['set', path]); store.set(path, options && options.merge ? { ...store.get(path), ...data } : data); },
    updateDoc: async (path, data) => { writes.push(['update', path]); store.set(path, { ...store.get(path), ...data }); },
    deleteDoc: async (path) => { writes.push(['delete', path]); store.delete(path); },
    document: { getElementById: () => ({ disabled: false, textContent: '' }) },
  };
  const code = [oneLine('_isPhoneAddress'), source('function _phoneDigits('), source('async function _ownPhoneEntry('),
    source('async function _clientHoldsTraining('), source('async function mergeClients('), source('async function repairPhoneIndexAll()'),
    'return { mergeClients, repairPhoneIndexAll };'].join('\n');
  return { store, writes, ...new Function(...Object.keys(deps), code)(...Object.values(deps)) };
}

const PHONE = '525500000001';
const keeper = (extra = {}) => ({ coachId: 'coach', phone: '+' + PHONE, email: PHONE + '@phone.vdsen.invalid', activePlanId: null, ...extra });

test('IS01 a duplicate with a plan or training history is not merged and nothing changes', async () => {
  const cases = {
    activePlan: { 'clients/dup': { coachId: 'coach', activePlanId: 'plan-dup' } },
    logbook: { 'clients/dup': { coachId: 'coach' }, 'logs/dup': { entries: { log_1_0_0_s0: { done: true } } } },
    mesocycle: { 'clients/dup': { coachId: 'coach' }, 'logs/dup/mesos/plan-old': { planId: 'plan-old', entries: {} } },
    storedPlan: { 'clients/dup': { coachId: 'coach' }, 'plans/p1': { coachId: 'coach', clientId: 'dup' } },
  };
  for (const [name, docs] of Object.entries(cases)) {
    const w = world({ 'clients/keep': keeper(), ...docs });
    await assert.rejects(w.mergeClients('keep', 'dup'), /no se puede trasladar/, name);
    assert.deepEqual(w.writes, [], name);
  }
});

test('IS02 a failed read stops the merge before any write', async () => {
  const w = world({ 'clients/keep': keeper(), 'clients/dup': { coachId: 'coach' } });
  w.store.get = ((get) => (key) => { if (key === 'plans/x') throw new Error('unavailable'); return get.call(w.store, key); })(w.store.get);
  w.store.set('plans/x', {});
  await assert.rejects(w.mergeClients('keep', 'dup'), /unavailable/);
  assert.deepEqual(w.writes, []);
});

test('IS03 the other account\'s address is never copied to the record or the phone index', async () => {
  const w = world({
    'clients/keep': keeper({ phone: '', email: '' }),
    'clients/dup': { coachId: 'coach', phone: '+' + PHONE, email: 'other.account@example.com' },
    ['phone_index/' + PHONE]: { uid: 'dup', email: 'other.account@example.com' },
  });
  await w.mergeClients('keep', 'dup');
  assert.equal(w.store.get('clients/keep').email, '');
  assert.equal(w.store.get('clients/keep').phone, '+' + PHONE);
  assert.equal(w.store.has('phone_index/' + PHONE), false);
  assert.equal(w.store.has('clients/dup'), false);
});

test('IS04 an entry of the duplicate is repointed only to the keeper\'s own real e-mail; its own entry stays untouched', async () => {
  const own = world({
    'clients/keep': keeper({ email: 'keeper@example.com' }),
    'clients/dup': { coachId: 'coach', phone: '+' + PHONE },
    ['phone_index/' + PHONE]: { uid: 'dup', email: 'x@phone.vdsen.invalid' },
  });
  await own.mergeClients('keep', 'dup');
  assert.equal(own.store.get('phone_index/' + PHONE).uid, 'keep');
  assert.equal(own.store.get('phone_index/' + PHONE).email, 'keeper@example.com');

  const kept = world({
    'clients/keep': keeper(),
    'clients/dup': { coachId: 'coach', phone: '+' + PHONE },
    ['phone_index/' + PHONE]: { uid: 'keep', email: 'signs-in-with@example.com' },
  });
  await kept.mergeClients('keep', 'dup');
  assert.equal(kept.store.get('phone_index/' + PHONE).email, 'signs-in-with@example.com');
});

test('IS05 repairing phone access creates what is missing and overwrites nothing', async () => {
  const w = world({
    'clients/a': { coachId: 'coach', phone: '+525500000002', email: 'edited-later@example.com' },
    'clients/b': { coachId: 'coach', phone: '+525500000003', email: 'missing@example.com' },
    'phone_index/525500000002': { uid: 'a', email: 'signs-in-with@example.com' },
  });
  await w.repairPhoneIndexAll();
  assert.equal(w.store.get('phone_index/525500000002').email, 'signs-in-with@example.com');
  assert.equal(w.store.get('phone_index/525500000003').email, 'missing@example.com');
});

test('IS06 editing a client writes the index only when the phone changes, and with the address it already had', () => {
  assert.match(html, /const _ownAddress = String\(\(_oldEntry && _oldEntry\.uid === clientId && _oldEntry\.email\) \|\| c\.email \|\| ''\)/);
  assert.match(html, /_newDigits\.length >= 11 && _ownAddress && _oldDigits !== _newDigits\)/);
  assert.doesNotMatch(html, /email: String\(newEmail \|\| c\.email\)\.toLowerCase\(\)/);
});
