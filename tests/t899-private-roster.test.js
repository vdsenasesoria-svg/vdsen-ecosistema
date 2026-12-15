'use strict';
// T899: the private copy of the commercial roster can replace the file without being able to change who is a member.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRosterSource, membershipDigest, COLLECTION, DOCUMENT } = require('../api/_commercialRosterSource');
const { rosterKey } = require('../api/_rosterIds');
const sync = require('../api/_planActivationSync');

const IDS = ['synthetic-member-a', 'synthetic-member-b', 'synthetic-member-c'];
const file = () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', confirmedBy: 'owner',
  confirmedAt: '2026-11-24T22:43:46Z', activeUids: IDS.slice(0, 2).map(rosterKey), inactiveUids: [rosterKey(IDS[2])] });
const bundled = () => sync.validateCommercialRoster(file());

function db(data, options = {}) {
  const calls = { reads: 0, paths: [] };
  return { calls, collection: (c) => ({ doc: (d) => ({ get: async () => {
    calls.reads++; calls.paths.push(c + '/' + d);
    if (options.fail && options.fail()) throw new Error('unavailable');
    const value = typeof data === 'function' ? data() : data;
    return { exists: !!value, data: () => value };
  } }) }) };
}
const source = (database, extra = {}) => createRosterSource({ db: database, bundled, validate: sync.validateCommercialRoster, ...extra });

test('PR01 an equal private copy is used, also when it stores ids instead of digests', async () => {
  for (const stored of [file(), { ...file(), activeUids: IDS.slice(0, 2), inactiveUids: [IDS[2]] }]) {
    const d = db(stored), out = await source(d).current();
    assert.equal(out.source, 'private');
    assert.equal(out.roster.activeSet.has(IDS[0]), true);
    assert.equal(out.roster.activeSet.has(IDS[2]), false);
    assert.deepEqual(d.calls.paths, [COLLECTION + '/' + DOCUMENT]);
  }
});

test('PR02 a copy that adds, removes or reorders a member is ignored', async () => {
  const variants = {
    added: { ...file(), activeUids: [...file().activeUids, rosterKey('synthetic-intruder')] },
    removed: { ...file(), activeUids: file().activeUids.slice(0, 1) },
    reordered: { ...file(), activeUids: file().activeUids.slice().reverse() },
    revived: { ...file(), activeUids: [...file().activeUids, rosterKey(IDS[2])], inactiveUids: [] },
  };
  for (const [name, stored] of Object.entries(variants)) {
    const out = await source(db(stored)).current();
    assert.equal(out.source, 'bundled', name);
    assert.equal(out.reason, 'PRIVATE_DIFFERS', name);
    assert.equal(out.roster.activeSet.has('synthetic-intruder'), false, name);
    assert.equal(out.roster.inactiveSet.has(IDS[2]), true, name);
  }
});

test('PR03 a missing, broken or unreachable copy falls back to the file; a failed read is asked again', async () => {
  assert.equal((await source(db(null)).current()).reason, 'PRIVATE_MISSING');
  assert.equal((await source(db({ schema: 'something-else' })).current()).reason, 'PRIVATE_INVALID');
  let down = true;
  const d = db(file(), { fail: () => down }), s = source(d);
  assert.equal((await s.current()).reason, 'PRIVATE_UNAVAILABLE');
  down = false;
  assert.equal((await s.current()).source, 'private');
  assert.equal(d.calls.reads, 2);
});

test('PR04 a good answer is remembered for a few minutes and then read again', async () => {
  let at = 0;
  const d = db(file()), s = source(d, { now: () => at, ttlMs: 1000 });
  await s.current(); at = 999; await s.current(); assert.equal(d.calls.reads, 1);
  at = 1000; await s.current(); assert.equal(d.calls.reads, 2);
});

test('PR05 once the file is retired the private copy is required: nothing falls back', async () => {
  const retired = () => null;
  const ok = await createRosterSource({ db: db(file()), bundled: retired, validate: sync.validateCommercialRoster }).current();
  assert.equal(ok.source, 'private');
  for (const d of [db(null), db({ schema: 'x' }), db(file(), { fail: () => true })])
    await assert.rejects(createRosterSource({ db: d, bundled: retired, validate: sync.validateCommercialRoster }).current(), /COMMERCIAL_ROSTER_UNAVAILABLE/);
});

test('PR06 what is reported is an outcome, never a member', async () => {
  const seen = [];
  await source(db(file()), { onResult: (...args) => seen.push(args) }).current();
  assert.deepEqual(seen, [['private', null]]);
});

test('PR07 the deployed handlers read through the private source; membership digests ignore the storage form', () => {
  assert.match(fs.readFileSync('api/_planActivationSync.js', 'utf8'), /commercialRosterSource: createDefaultRosterSource\(fbAdmin\.getDb\(\)\)/);
  const trigger = fs.readFileSync('api/autonomous-progression-trigger.js', 'utf8');
  assert.match(trigger, /commercialRosterSource: deps\.commercialRosterSource,/);
  assert.match(trigger, /commercialRosterSource: planSyncLib\.createDefaultRosterSource\(/);
  assert.equal(membershipDigest(bundled()), membershipDigest(sync.validateCommercialRoster({ ...file(), activeUids: IDS.slice(0, 2), inactiveUids: [IDS[2]] })));
});

test('PR08 no rule opens the private collection to any app', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rules.includes(COLLECTION), false);
  assert.doesNotMatch(rules, /match \/\{[a-zA-Z]+=\*\*\}/);
});

test('PR09 plan activation asks the source and stops when it cannot answer', async () => {
  let asked = 0;
  const handler = sync.makeHandler({ db: {}, verifyIdToken: async () => ({ uid: 'synthetic-coach' }),
    commercialRosterSource: { current: async () => { asked++; throw new Error('COMMERCIAL_ROSTER_UNAVAILABLE'); } } });
  const out = {};
  const res = { setHeader() {}, status(code) { out.code = code; return this; }, json(body) { out.body = body; return this; }, end() {} };
  await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { clientId: 'synthetic-client', planId: 'synthetic-plan' } }, res);
  assert.equal(asked, 1);
  assert.equal(out.code, 500);
  assert.equal(out.body.commercialAuthorized, false);
  assert.equal(out.body.numericApplyAuthorized, false);
});
