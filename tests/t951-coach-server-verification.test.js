'use strict';
// T951: the coach list is checked against the server without the device's stored copy, and repaired without erasing it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../assets/coach-client-list.js');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');

test('the server list is asked for with the Coach own token and owner filter, and parsed', async () => {
  let seen;
  const fetch = async (url, options) => { seen = { url, options }; return { ok: true, json: async () => [
    { document: { name: 'projects/p/databases/(default)/documents/clients/abc', fields: { displayName: { stringValue: 'Uno' }, archived: { booleanValue: true }, phone: { integerValue: '5' } } } },
    { readTime: 'x' }] }; };
  const rows = await lib.fetchServerList({ fetch, projectId: 'demo-p', coachId: 'coach1', token: 'T' });
  assert.deepEqual(rows, [{ id: 'abc', displayName: 'Uno', phone: 5, archived: true }]);
  assert.equal(seen.url, 'https://firestore.googleapis.com/v1/projects/demo-p/databases/(default)/documents:runQuery');
  assert.equal(seen.options.headers.authorization, 'Bearer T');
  assert.equal(JSON.parse(seen.options.body).structuredQuery.where.fieldFilter.value.stringValue, 'coach1');
  await assert.rejects(lib.fetchServerList({ fetch: async () => ({ ok: false, status: 403 }), projectId: 'demo-p', coachId: 'c', token: 'T' }), /SERVER_LIST_HTTP_403/);
});

test('a difference is read twice, then the stored copy is left aside, then it is announced', () => {
  const same = lib.compare([{ id: 'a' }], ['a']), lacking = lib.compare([{ id: 'a' }, { id: 'b' }], ['a']), ghost = lib.compare([{ id: 'a' }], ['a', 'z']);
  assert.deepEqual(lacking.missing.map(r => r.id), ['b']);
  assert.deepEqual(ghost.extra, ['z']);
  assert.equal(lib.nextStep(same, false, false), 'ok');
  assert.equal(lib.nextStep(lacking, false, false), 'recheck');
  assert.equal(lib.nextStep(lacking, true, false), 'switch');
  assert.equal(lib.nextStep(ghost, true, true), 'warn');
});

test('the copyable diagnosis carries figures only', () => {
  const text = lib.report({ build: 'x', host: 'h', server: 3, loaded: 2, missing: 1, pending: 0, online: true });
  assert.match(text, /servidor \(lectura directa\): 3/);
  assert.match(text, /faltan en pantalla: 1/);
  assert.doesNotMatch(text, /@/);
});

test('unsent writes are only counted, and nothing stored on the device is ever erased', async () => {
  assert.equal(await lib.countPendingWrites(undefined, 'p'), null);
  assert.equal(await lib.countPendingWrites({ databases: async () => [] }, 'p'), 0);
  const module = fs.readFileSync(path.join(__dirname, '..', 'assets', 'coach-client-list.js'), 'utf8');
  for (const source of [module, COACH]) assert.doesNotMatch(source, /clearIndexedDbPersistence|deleteDatabase/);
  assert.doesNotMatch(module, /readwrite/);
});

test('every load is verified and the direct-read mode reuses the same startup', () => {
  assert.match(COACH, /_verifyClientList\(seq, snap\.empty \? \[\] : _lastCoachRowData\.map\(r => r\.c\.id\)\)/);
  assert.match(COACH, /if \(_coachServerOnly\) \{ try \{ initializeFirestore\(app, \{ localCache: memoryLocalCache\(\) \}\)/);
  assert.match(COACH, /sessionStorage\.getItem\(_SERVER_ONLY_KEY\)\) return false/);   // one automatic reload per tab
});
