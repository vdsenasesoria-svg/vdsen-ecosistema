'use strict';
// T900: the roster is private, and only a copy that matches the reviewed pin grants anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRosterSource, membershipDigest, PIN_SCHEMA, COLLECTION, DOCUMENT, DOCUMENT_PATH } = require('../api/_commercialRosterSource');
const { rosterKey } = require('../api/_rosterIds');
const sync = require('../api/_planActivationSync');
const ops = require('../scripts/pilot/numeric-cohort-ops.cjs');

const IDS = ['synthetic-member-a', 'synthetic-member-b', 'synthetic-member-c'];
const file = () => ({ schema: 'vdsen-commercial-roster-v1', firebaseProject: 'vdsen-ecosistema', confirmedBy: 'owner',
  confirmedAt: '2026-11-24T22:43:46Z', activeUids: IDS.slice(0, 2).map(rosterKey), inactiveUids: [rosterKey(IDS[2])] });
const pinOf = (roster) => ({ schema: PIN_SCHEMA, firebaseProject: roster.firebaseProject,
  activeCount: roster.activeUids.length, inactiveCount: roster.inactiveUids.length, membershipDigest: membershipDigest(roster) });
const pin = pinOf(file());

const variants = () => ({
  added: { ...file(), activeUids: [...file().activeUids, rosterKey('synthetic-intruder')] },
  removed: { ...file(), activeUids: file().activeUids.slice(0, 1) },
  replaced: { ...file(), activeUids: [file().activeUids[0], rosterKey('synthetic-intruder')] },
  reordered: { ...file(), activeUids: file().activeUids.slice().reverse() },
  revived: { ...file(), activeUids: [...file().activeUids, rosterKey(IDS[2])], inactiveUids: [] },
});

function db(data, options = {}) {
  const calls = { reads: 0, paths: [] };
  return { calls, collection: (c) => ({ doc: (d) => ({ get: async () => {
    calls.reads++; calls.paths.push(c + '/' + d);
    if (options.fail && options.fail()) throw new Error('unavailable');
    const value = typeof data === 'function' ? data() : data;
    return { exists: !!value, data: () => value };
  } }) }) };
}
const source = (database, extra = {}) => createRosterSource({ db: database, pin, validate: sync.validateCommercialRoster, ...extra });

test('PR01 a copy that matches the pin is used, whether it stores ids or digests', async () => {
  for (const stored of [file(), { ...file(), activeUids: IDS.slice(0, 2), inactiveUids: [IDS[2]] }]) {
    const d = db(stored), out = await source(d).current();
    assert.equal(out.source, 'private');
    assert.equal(out.roster.activeSet.has(IDS[0]), true);
    assert.equal(out.roster.activeSet.has(IDS[2]), false);
    assert.deepEqual(d.calls.paths, [COLLECTION + '/' + DOCUMENT]);
  }
});

test('PR02 a copy that adds, removes, replaces or reorders a member grants nothing', async () => {
  for (const [name, stored] of Object.entries(variants())) {
    await assert.rejects(source(db(stored)).current(), /^Error: COMMERCIAL_ROSTER_PIN_MISMATCH$/, name);
  }
  await assert.rejects(source(db({ ...file(), firebaseProject: 'other-project' })).current(), /COMMERCIAL_ROSTER_/);
});

test('PR03 a missing, broken or unreachable copy refuses, and the next request asks again', async () => {
  await assert.rejects(source(db(null)).current(), /COMMERCIAL_ROSTER_MISSING/);
  await assert.rejects(source(db({ schema: 'something-else' })).current(), /COMMERCIAL_ROSTER_INVALID/);
  let down = true;
  const d = db(file(), { fail: () => down }), s = source(d);
  await assert.rejects(s.current(), /COMMERCIAL_ROSTER_UNAVAILABLE/);
  down = false;
  assert.equal((await s.current()).source, 'private');
  assert.equal(d.calls.reads, 2);
});

test('PR04 a verified answer is remembered for a few minutes and never served after that without a new read', async () => {
  let at = 0, down = false;
  const d = db(file(), { fail: () => down }), s = source(d, { now: () => at, ttlMs: 1000 });
  await s.current(); at = 999; await s.current(); assert.equal(d.calls.reads, 1);
  at = 1000; down = true;
  await assert.rejects(s.current(), /COMMERCIAL_ROSTER_UNAVAILABLE/);
  await assert.rejects(s.current(), /COMMERCIAL_ROSTER_UNAVAILABLE/);
  assert.equal(d.calls.reads, 3);
});

test('PR05 without a valid pin nothing is accepted', async () => {
  for (const broken of [null, {}, { ...pin, schema: 'other' }, { ...pin, membershipDigest: 'x' }, { ...pin, activeCount: 3 }]) {
    await assert.rejects(source(db(file()), { pin: broken }).current(), /COMMERCIAL_ROSTER_PIN_MISMATCH/);
  }
});

test('PR06 what is reported is an outcome, never a member', async () => {
  const seen = [];
  await source(db(file()), { onResult: (...args) => seen.push(args) }).current();
  await assert.rejects(source(db(variants().added), { onResult: (...args) => seen.push(args) }).current());
  assert.deepEqual(seen, [['private', null], ['unavailable', 'COMMERCIAL_ROSTER_PIN_MISMATCH']]);
});

test('PR07 the deployed handlers read through the private source and the tree holds no roster', () => {
  assert.match(fs.readFileSync('api/_planActivationSync.js', 'utf8'), /commercialRosterSource: createDefaultRosterSource\(fbAdmin\.getDb\(\)\)/);
  const trigger = fs.readFileSync('api/autonomous-progression-trigger.js', 'utf8');
  assert.match(trigger, /commercialRosterSource: deps\.commercialRosterSource,/);
  assert.match(trigger, /commercialRosterSource: planSyncLib\.createDefaultRosterSource\(/);
  assert.equal(fs.existsSync('.release/commercial-roster-t876.json'), false);
  assert.throws(() => sync.loadCommercialRosterSafe(), /COMMERCIAL_ROSTER_MISSING/);
});

test('PR08 no rule opens the private collection to any app', () => {
  const rules = fs.readFileSync('firestore.rules', 'utf8');
  assert.equal(rules.includes(COLLECTION), false);
  assert.doesNotMatch(rules, /match \/\{[a-zA-Z]+=\*\*\}/);
});

test('PR09 plan activation asks the source and stops when it cannot answer', async () => {
  let asked = 0;
  const handler = sync.makeHandler({ db: {}, verifyIdToken: async () => ({ uid: 'synthetic-coach' }),
    commercialRosterSource: { current: async () => { asked++; throw new Error('COMMERCIAL_ROSTER_PIN_MISMATCH'); } } });
  const out = {};
  const res = { setHeader() {}, status(code) { out.code = code; return this; }, json(body) { out.body = body; return this; }, end() {} };
  await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { clientId: 'synthetic-client', planId: 'synthetic-plan' } }, res);
  assert.equal(asked, 1);
  assert.equal(out.code, 500);
  assert.equal(out.body.errorCode, 'COMMERCIAL_ROSTER_PIN_MISMATCH');
  assert.equal(out.body.commercialAuthorized, false);
  assert.equal(out.body.numericApplyAuthorized, false);
});

test('PR10 the operational tools apply the same rule and their errors name no member', async () => {
  const read = (stored) => async (docPath) => { assert.equal(docPath, DOCUMENT_PATH); return stored; };
  const ok = await ops.resolveCommercialRoster({ read: read(file()), pin });
  assert.equal(ok.activeSet.has(IDS[1]), true);
  for (const [name, stored] of Object.entries(variants())) {
    await assert.rejects(ops.resolveCommercialRoster({ read: read(stored), pin }), /COMMERCIAL_ROSTER_PIN_MISMATCH/, name);
  }
  await assert.rejects(ops.resolveCommercialRoster({ read: read(null), pin }), /COMMERCIAL_ROSTER_MISSING/);
  await assert.rejects(ops.resolveCommercialRoster({ read: async () => { throw new Error('403'); }, pin }), /COMMERCIAL_ROSTER_UNAVAILABLE/);
  await assert.rejects(ops.resolveCommercialRoster({ pin }), /COMMERCIAL_ROSTER_UNAVAILABLE/);
  // Against the committed pin, a synthetic copy is refused.
  await assert.rejects(ops.resolveCommercialRoster({ read: read(file()) }), /COMMERCIAL_ROSTER_PIN_MISMATCH/);
  const twice = { ...file(), activeUids: ['synthetic-duplicate-member', 'synthetic-duplicate-member'] };
  await assert.rejects(ops.resolveCommercialRoster({ read: read(twice), pin }),
    (err) => /COMMERCIAL_ROSTER_DUPLICATE_ACTIVE_UID_1/.test(err.message) && !err.message.includes('synthetic-duplicate-member'));
});
