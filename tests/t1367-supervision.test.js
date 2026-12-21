'use strict';
// T1367-T1369: the Coach sees engine state and the individual permit of ONE client, read-only; the browser has no write path here.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const P = require('../api/_individualPermit.js');
function fakeDb(docs) {
  const mk = (p) => ({ get: async () => ({ exists: p in docs, data: () => docs[p] }), collection: (c) => ({ doc: (id) => mk(p + '/' + c + '/' + id) }) });
  return { collection: (c) => ({ doc: (id) => mk(c + '/' + id) }) };
}
const NOW = Date.parse('2026-12-20T12:00:00.000Z'), clock = () => NOW;
const permitPath = (c) => 'releaseControl/numericPilot/individualPermits/' + P.permitId(c);
const permitDoc = (over) => Object.assign(P.buildPermit({ ownerId: 'coach-1', clientId: 'A', planId: 'p', planRevision: 'r', planContentHash: 'h', pids: ['pid-1'], adjustmentTypes: ['LOAD'], limits: { maxLoadPct: 5 }, maxApplications: 1,
  targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z', runtime: { sha: 'a', deploymentId: 'd' }, generation: 3, stopEpoch: 2 }), over || {});
const stopDoc = { stopped: true, enabled: false, stopEpoch: 22 };

test('T1367.1 states: absent, active, used, revoked, expired, not started; STOP is reported with its epoch', async () => {
  const base = { 'clients/A': { coachId: 'coach-1' }, 'releaseControl/autoCohortRenewalControl': stopDoc };
  const status = async (permit) => (await P.supervisionStatus({ db: fakeDb(Object.assign({}, base, permit ? { [permitPath('A')]: permit } : {})), coachId: 'coach-1', clientId: 'A', clock }));
  assert.equal((await status(null)).permit.state, 'ABSENT');
  assert.equal((await status(permitDoc())).permit.state, 'ACTIVE');
  assert.equal((await status(permitDoc({ appliedCount: 1 }))).permit.state, 'USED');
  assert.equal((await status(permitDoc({ revoked: true }))).permit.state, 'REVOKED');
  assert.equal((await status(permitDoc({ expiresAt: '2026-12-20T11:30:00.000Z' }))).permit.state, 'EXPIRED');
  assert.equal((await status(permitDoc({ startsAt: '2026-12-20T13:00:00.000Z' }))).permit.state, 'NOT_STARTED');
  const r = await status(permitDoc()); assert.deepEqual(r.engine, { stopped: true, stopEpoch: 22 });
  assert.deepEqual(Object.keys(r.permit).sort(), ['adjustmentTypes', 'appliedCount', 'expiresAt', 'limits', 'maxApplications', 'pids', 'requireRepresentable', 'revokedAt', 'startsAt', 'state', 'targetExposure', 'targetRange']);
});
test('T1367.2 a Coach cannot read the status of a client that is not theirs; a released control reads as not stopped', async () => {
  const db = fakeDb({ 'clients/A': { coachId: 'coach-1' }, 'releaseControl/autoCohortRenewalControl': { stopped: false, enabled: true, stopEpoch: 23 } });
  await assert.rejects(() => P.supervisionStatus({ db, coachId: 'coach-2', clientId: 'A', clock }), /NOT_YOUR_CLIENT/);
  await assert.rejects(() => P.supervisionStatus({ db, coachId: 'coach-1', clientId: 'ZZ', clock }), /NOT_YOUR_CLIENT/);
  assert.equal((await P.supervisionStatus({ db, coachId: 'coach-1', clientId: 'A', clock })).engine.stopped, false);
});
test('T1367.3 the Coach page reads the status with a POST of op "status" only and never issues or writes numeric authority from the browser (revocation only, after confirmation)', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
  const fn = html.slice(html.indexOf('async function _loadSupervisionBox'), html.indexOf('function _renderShadowAutoFeed'));
  assert.ok(fn.length > 200); assert.match(fn, /op: 'status'/); assert.doesNotMatch(fn, /op: 'issue'/);   // T1431: the browser may only ASK the server to REVOKE (authority can only shrink), after an explicit confirmation; it never issues and never writes Firestore itself
  assert.match(fn, /window\.confirm\([\s\S]*?op: 'revoke'/); assert.doesNotMatch(fn, /setDoc|updateDoc|runTransaction|addDoc/);
});
