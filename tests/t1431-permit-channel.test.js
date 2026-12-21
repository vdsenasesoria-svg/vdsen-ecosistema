'use strict';
// T1431: the protected channel of the individual permit. Production never exposes ISSUING over HTTP; only read-only status and revocation (which can only reduce authority) are reachable.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { createPermitSupervisionRoutes } = require(path.join(__dirname, '..', 'api', '_permitSupervisionRoute.js'));
const OPS = require(path.join(__dirname, '..', 'scripts', 'pilot', 'individual-permit-ops.cjs'));
const P = require(path.join(__dirname, '..', 'api', '_individualPermit.js'));

function fakeDb(seed) {
  const store = Object.assign({}, seed), key = (parts) => parts.join('/');
  const doc = (parts) => ({ _k: key(parts), collection: (c) => ({ doc: (d) => doc(parts.concat([c, d])) }),
    get: async () => ({ exists: store[key(parts)] !== undefined, data: () => store[key(parts)] }) });
  const db = { store, collection: (c) => ({ doc: (d) => doc([c, d]) }),
    runTransaction: async (fn) => fn({ get: (ref) => ref.get(), set: (ref, v, o) => { store[ref._k] = o && o.merge ? Object.assign({}, store[ref._k], v) : v; } }) };
  return db;
}
const res = () => { const r = { code: null, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; } }; return r; };
const permitDoc = (over) => Object.assign(P.buildPermit({ ownerId: 'coach-1', clientId: 'A', planId: 'p', planRevision: 'r', planContentHash: 'h', pids: ['pid-1'], adjustmentTypes: ['LOAD'], requiredLoadContract: 'PER_HAND',
  limits: { maxLoadPct: 10 }, maxApplications: 1, targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z', runtime: { sha: 'a', deploymentId: 'd' }, generation: 1, stopEpoch: 1 }), over || {});
const seed = () => ({ ['clients/A']: { coachId: 'coach-1' }, ['releaseControl/numericPilot/individualPermits/' + P.permitId('A')]: permitDoc(), ['releaseControl/autoCohortRenewalControl']: { enabled: true, stopped: true, stopEpoch: 24 } });
const verify = async (t) => { if (t === 'good') return { uid: 'coach-1' }; if (t === 'other') return { uid: 'coach-2' }; throw new Error('bad'); };
const call = async (routes, body, token) => { const r = res(); await routes.handle({ body, headers: token ? { authorization: 'Bearer ' + token } : {} }, r); return r; };

test('T1431.7 production route: ISSUE and any unknown op answer 404 as if absent, even with a valid token', async () => {
  const routes = createPermitSupervisionRoutes({ db: fakeDb(seed()), verifyIdToken: verify, clock: () => Date.parse('2026-12-20T12:00:00.000Z') });
  for (const op of ['issue', 'consume', undefined, '']) { const r = await call(routes, { op, clientId: 'A', request: {} }, 'good'); assert.equal(r.code, 404, String(op)); assert.deepEqual(r.body, { error: 'NOT_FOUND' }); }
});

test('T1431.8 status and revoke need a verified Coach and only the OWNER of the permit can touch it', async () => {
  const db = fakeDb(seed()), routes = createPermitSupervisionRoutes({ db, verifyIdToken: verify, clock: () => Date.parse('2026-12-20T12:00:00.000Z') });
  assert.equal((await call(routes, { op: 'status', clientId: 'A' })).code, 401);
  assert.equal((await call(routes, { op: 'status', clientId: 'A' }, 'junk')).code, 401);
  assert.equal((await call(routes, { op: 'revoke', clientId: 'A' }, 'other')).code, 409, 'another Coach cannot even read or revoke it');
  assert.equal((await call(routes, { op: 'status', clientId: 'A' }, 'other')).code, 409);
  const s = await call(routes, { op: 'status', clientId: 'A' }, 'good'); assert.equal(s.code, 200); assert.equal(s.body.permit.state, 'ACTIVE'); assert.equal(s.body.engine.stopped, true);
  const r = await call(routes, { op: 'revoke', clientId: 'A' }, 'good'); assert.equal(r.code, 200); assert.equal(r.body.status, 'REVOKED');
  const saved = db.store['releaseControl/numericPilot/individualPermits/' + P.permitId('A')];
  assert.equal(saved.revoked, true); assert.equal(saved.revokedBy, 'coach-1'); assert.ok(saved.revokedAt);
  assert.equal(P.verifyPermit(saved, { nowMs: Date.parse('2026-12-20T12:00:00.000Z') }).reason, 'PERMIT_REVOKED');
  assert.equal((await call(routes, { op: 'status', clientId: 'A' }, 'good')).body.permit.state, 'REVOKED');
});

test('T1431.9 a missing database or verifier leaves the route absent (404), never open', async () => {
  assert.equal((await call(createPermitSupervisionRoutes({}), { op: 'revoke', clientId: 'A' }, 'good')).code, 404);
});

const REQ = () => ({ clientId: 'A', pids: ['pid-1'], adjustmentTypes: ['LOAD'], requiredLoadContract: 'PER_HAND', requireRepresentable: true, maxApplications: 1, limits: { maxLoadPct: 10, maxLoadAbs: 4 },
  targetExposure: { week: 2, dayIndex: 0 }, startsAt: '2026-12-20T11:00:00.000Z', expiresAt: '2026-12-20T18:00:00.000Z' });
const ENV = (over) => Object.assign({ VDSEN_PERMIT_CHANNEL: 'protected-lane', GITHUB_ACTIONS: 'true', PERMIT_REQUEST_JSON: JSON.stringify(REQ()), PERMIT_COACH_ID: 'coach-1', PERMIT_COHORT_ID: 'cohort-04',
  VDSEN_NUMERIC_PILOT_RUNTIME_SHA: 'a'.repeat(40), VERCEL_DEPLOYMENT_ID: 'dpl_x' }, over || {});

test('T1431.10 protected issuing: first-pilot caps (one exercise, one application, LOAD only, contract and representability mandatory)', () => {
  assert.doesNotThrow(() => OPS.validateRequest(REQ()));
  const bad = (m, re) => assert.throws(() => OPS.validateRequest(Object.assign(REQ(), m)), re);
  bad({ pids: ['a', 'b'] }, /ONE_EXERCISE_ONLY/); bad({ maxApplications: 2 }, /ONE_APPLICATION_ONLY/); bad({ adjustmentTypes: ['LOAD', 'REPS'] }, /LOAD_ONLY/);
  bad({ adjustmentTypes: ['REPS'] }, /LOAD_ONLY/); bad({ requiredLoadContract: undefined }, /LOAD_CONTRACT_REQUIRED/); bad({ requireRepresentable: false }, /REPRESENTABLE_REQUIRED/); bad({ clientId: '' }, /CLIENT/);
});

test('T1431.11 protected issuing: refuses outside the protected lane, without the channel flag, with an unreadable request or an unbound runtime', async () => {
  const db = fakeDb(seed());
  const deny = (env, re) => assert.rejects(() => OPS.issue({ db, env }), re);
  await deny(ENV({ VDSEN_PERMIT_CHANNEL: '' }), /PERMIT_CHANNEL_NOT_PROTECTED/);
  await deny(ENV({ GITHUB_ACTIONS: '' }), /PERMIT_CHANNEL_NOT_IN_LANE/);
  await deny(ENV({ PERMIT_REQUEST_JSON: '{nope' }), /PERMIT_REQUEST_UNREADABLE/);
  await deny(ENV({ VDSEN_NUMERIC_PILOT_RUNTIME_SHA: 'abc' }), /PERMIT_RUNTIME_UNBOUND/);
  await deny(ENV({ PERMIT_REQUEST_JSON: JSON.stringify(Object.assign(REQ(), { maxApplications: 3 })) }), /ONE_APPLICATION_ONLY/);
});
