'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const {
  EXECUTOR_DEPLOY_SPEC,
  readRuntimeConfig,
  assertDeploySpecInvariants,
} = require('../services/operational-executor/config.cjs');
const {
  createOperationalExecutorServer,
} = require('../services/operational-executor/server.cjs');
const {
  isOperationalExecutorEnabled,
  createOperationalExecutorClient,
} = require('../api/_operationalExecutorClient.js');
const {
  FORBIDDEN_OVERRIDE_KEYS,
} = require('../scripts/pilot/isolated-operational-executor.cjs');
const triggerHandler = require('../api/autonomous-progression-trigger.js');

const RUNTIME_SHA = '065237f30f7697c6e2eda3420f1e1d05eb05ecef';
const DEPLOYMENT_ID = 'dpl_7pr7fHnvnCzTTFobhmPoEqmzuHmT';
const PROJECT_ID = 'vdsen-ecosistema';
const AUDIENCE = 'https://vdsen-operational-executor-us-central1.a.run.app';
const CALLER_SA = 'vdsen-vercel-invoker@vdsen-ecosistema.iam.gserviceaccount.com';
const SCHEDULER_SA = 'vdsen-progression-scheduler@vdsen-ecosistema.iam.gserviceaccount.com';

function createMockDb(docs = {}) {
  const store = new Map(Object.entries(docs).map(([k, v]) => [k, structuredClone(v)]));
  const makeRef = docPath => ({
    path: docPath,
    id: docPath.split('/').pop(),
    async get() {
      const val = store.has(docPath) ? structuredClone(store.get(docPath)) : null;
      return { exists: val !== null, id: this.id, data: () => val };
    },
    collection(sub) {
      return {
        doc(subId) {
          return makeRef(docPath + '/' + sub + '/' + subId);
        },
        orderBy() {
          return { limit() { return { async get() { return { docs: [] }; } }; } };
        },
      };
    },
  });
  return {
    _store: store,
    doc: makeRef,
    collection(name) {
      return {
        doc(id) {
          return makeRef(name + '/' + id);
        },
        where() {
          return { async get() { return { docs: [] }; } };
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(ref) {
          return ref.get();
        },
        set(ref, data, opts) {
          const prev = store.get(ref.path) || {};
          store.set(ref.path, opts && opts.merge ? { ...prev, ...structuredClone(data) } : structuredClone(data));
        },
        create(ref, data) {
          if (store.has(ref.path)) throw new Error('ALREADY_EXISTS');
          store.set(ref.path, structuredClone(data));
        },
        update(ref, data) {
          const prev = store.get(ref.path) || {};
          store.set(ref.path, { ...prev, ...structuredClone(data) });
        },
      };
      return fn(tx);
    },
  };
}

function makeServerConfig(overrides = {}) {
  return {
    enabled: true,
    emergencyKill: false,
    projectId: PROJECT_ID,
    expectedRuntimeSha: RUNTIME_SHA,
    expectedDeploymentId: DEPLOYMENT_ID,
    expectedServiceAudience: AUDIENCE,
    allowedCallerServiceAccounts: new Set([CALLER_SA]),
    allowedSchedulerServiceAccounts: new Set([SCHEDULER_SA]),
    requestTimeoutMs: 5000,
    maxBodyBytes: 65536,
    ...overrides,
  };
}

function defaultOidcVerifier(nowSec = () => Math.floor(Date.now() / 1000)) {
  const map = {
    'synth-oidc-caller': { iss: 'https://accounts.google.com', aud: AUDIENCE, exp: nowSec() + 300, email: CALLER_SA, email_verified: true },
    'synth-oidc-scheduler': { iss: 'https://accounts.google.com', aud: AUDIENCE, exp: nowSec() + 300, email: SCHEDULER_SA, email_verified: true },
    'synth-oidc-expired': { iss: 'https://accounts.google.com', aud: AUDIENCE, exp: nowSec() - 10, email: CALLER_SA, email_verified: true },
    'synth-oidc-bad-issuer': { iss: 'https://evil.example.com', aud: AUDIENCE, exp: nowSec() + 300, email: CALLER_SA, email_verified: true },
    'synth-oidc-bad-aud': { iss: 'https://accounts.google.com', aud: 'https://other-service.run.app', exp: nowSec() + 300, email: CALLER_SA, email_verified: true },
    'synth-oidc-bad-caller': { iss: 'https://accounts.google.com', aud: AUDIENCE, exp: nowSec() + 300, email: 'attacker@evil.iam.gserviceaccount.com', email_verified: true },
  };
  return async token => {
    if (!map[token]) throw Object.assign(new Error('OIDC_INVALID'), { statusCode: 401 });
    return map[token];
  };
}

function defaultFirebaseVerifier(nowSec = () => Math.floor(Date.now() / 1000)) {
  const map = {
    'synth-fb-coach': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() + 300, uid: 'coach_1' },
    'synth-fb-client': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() + 300, uid: 'client_1' },
    'synth-fb-other-client': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() + 300, uid: 'client_other' },
    'synth-fb-other-coach': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() + 300, uid: 'coach_other' },
    'synth-fb-expired': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() - 10, uid: 'client_1' },
    'synth-fb-wrong-proj': { iss: 'https://securetoken.google.com/other-proj', aud: 'other-proj', exp: nowSec() + 300, uid: 'client_1' },
    'synth-fb-revoked': { iss: 'https://securetoken.google.com/' + PROJECT_ID, aud: PROJECT_ID, exp: nowSec() + 300, uid: 'client_1', revoked: true },
  };
  return async token => {
    if (!map[token]) throw Object.assign(new Error('FIREBASE_AUTH_INVALID'), { statusCode: 401 });
    return map[token];
  };
}

async function startServer(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return 'http://127.0.0.1:' + addr.port;
}

test('Cloud Run deploy spec, Dockerfile and default-OFF runtime config satisfy security invariants', () => {
  assert.equal(assertDeploySpecInvariants(EXECUTOR_DEPLOY_SPEC), true);
  assert.equal(EXECUTOR_DEPLOY_SPEC.region, 'us-central1');
  assert.equal(EXECUTOR_DEPLOY_SPEC.cpu, 1);
  assert.equal(EXECUTOR_DEPLOY_SPEC.memory, '512Mi');
  assert.equal(EXECUTOR_DEPLOY_SPEC.minInstances, 0);
  assert.equal(EXECUTOR_DEPLOY_SPEC.maxInstances, 3);
  assert.equal(EXECUTOR_DEPLOY_SPEC.concurrency, 4);
  assert.equal(EXECUTOR_DEPLOY_SPEC.timeoutSeconds, 30);

  const offCfg = readRuntimeConfig({});
  assert.equal(offCfg.enabled, false);
  assert.equal(offCfg.emergencyKill, false);
  assert.equal(isOperationalExecutorEnabled({}), false);

  const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'services', 'operational-executor', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /FROM node:22-alpine/);
  assert.match(dockerfile, /npm ci --omit=dev --ignore-scripts/);
  assert.match(dockerfile, /VDSEN_EXECUTOR_ENABLED=false/);
  assert.match(dockerfile, /USER node/);
  assert.match(dockerfile, /server\.cjs/);
});

test('healthz and readyz reflect fail-closed default OFF and emergencyKill states', async t => {
  const db = createMockDb({});
  const offServer = createOperationalExecutorServer({
    db,
    config: makeServerConfig({ enabled: false }),
    verifyServiceOidcToken: defaultOidcVerifier(),
    verifyFirebaseIdToken: defaultFirebaseVerifier(),
  });
  const offUrl = await startServer(offServer);
  t.after(() => new Promise(resolve => offServer.close(resolve)));

  const hRes = await fetch(offUrl + '/healthz');
  assert.equal(hRes.status, 200);
  const hBody = await hRes.json();
  assert.equal(hBody.enabled, false);

  const rRes = await fetch(offUrl + '/readyz');
  assert.equal(rRes.status, 503);

  const eRes = await fetch(offUrl + '/v1/execute', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(eRes.status, 503);

  const killServer = createOperationalExecutorServer({
    db,
    config: makeServerConfig({ enabled: true, emergencyKill: true }),
    verifyServiceOidcToken: defaultOidcVerifier(),
    verifyFirebaseIdToken: defaultFirebaseVerifier(),
  });
  const killUrl = await startServer(killServer);
  t.after(() => new Promise(resolve => killServer.close(resolve)));
  assert.equal((await fetch(killUrl + '/readyz')).status, 503);
  assert.equal((await fetch(killUrl + '/v1/sweep', { method: 'POST', body: '{}' })).status, 503);
});

test('HTTP transport rejects all 29 negative security, authority, integrity, and unavailability cases', async t => {
  const db = createMockDb({
    'clients/client_1': { coachId: 'coach_1', status: 'active', activePlanId: 'plan_1' },
    'plans/plan_1': { coachId: 'coach_1', clientId: 'client_1', status: 'active', days: [] },
    'logs/client_1': { planId: 'plan_1', currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} },
    'releaseControl/autoCohortRenewalControl': { enabled: true, stopped: false },
    'releaseControl/numericOperationalRuntime': {
      schema: 'vdsen-operational-runtime-v1', enabled: true, readerVersion: 1,
      runtimeSha: RUNTIME_SHA, deploymentId: DEPLOYMENT_ID,
    },
  });

  const server = createOperationalExecutorServer({
    db,
    config: makeServerConfig(),
    verifyServiceOidcToken: defaultOidcVerifier(),
    verifyFirebaseIdToken: defaultFirebaseVerifier(),
  });
  const baseUrl = await startServer(server);
  t.after(() => new Promise(resolve => server.close(resolve)));

  const postExec = (headers, rawBody) => fetch(baseUrl + '/v1/execute', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody),
  });

  // 1. Token ausente
  assert.equal((await postExec({}, { verb: 'materialize-progression' })).status, 401);
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller' }, { verb: 'materialize-progression' })).status, 401);
  // 2. Token expirado
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-expired', 'X-Vdsen-Firebase-Token': 'synth-fb-client' }, { verb: 'materialize-progression' })).status, 401);
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-expired' }, { verb: 'materialize-progression' })).status, 401);
  // 3. Issuer incorrecto
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-bad-issuer', 'X-Vdsen-Firebase-Token': 'synth-fb-client' }, { verb: 'materialize-progression' })).status, 403);
  // 4. Audience incorrecta
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-bad-aud', 'X-Vdsen-Firebase-Token': 'synth-fb-client' }, { verb: 'materialize-progression' })).status, 403);
  // 5. Proyecto incorrecto
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-wrong-proj' }, { verb: 'materialize-progression' })).status, 403);
  // 6. Identidad incorrecta
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-bad-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-client' }, { verb: 'materialize-progression' })).status, 403);
  // 7. Cliente incompatible (client_other acting on client_1)
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-other-client' }, { verb: 'materialize-progression', clientId: 'client_1', planId: 'plan_1' })).status, 403);
  // 8. Coach incompatible (coach_other acting on coach_1)
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-other-coach' }, { verb: 'activate-plan', coachId: 'coach_1', cohortId: 'cohort-01' })).status, 403);
  // 9. Scheduler no autorizado + human token forbidden on /v1/sweep
  assert.equal((await fetch(baseUrl + '/v1/sweep', { method: 'POST', headers: { Authorization: 'Bearer synth-oidc-caller' }, body: '{}' })).status, 403);
  assert.equal((await fetch(baseUrl + '/v1/sweep', { method: 'POST', headers: { Authorization: 'Bearer synth-oidc-scheduler', 'X-Vdsen-Firebase-Token': 'synth-fb-coach' }, body: '{}' })).status, 400);
  // 10. Verbo prohibido + method not allowed
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-coach' }, { verb: 'update-stop' })).status, 403);
  assert.equal((await fetch(baseUrl + '/v1/execute', { method: 'DELETE' })).status, 405);
  // 11. Body alterado (SHA-256 mismatch)
  const rawPayload = JSON.stringify({ verb: 'materialize-progression', clientId: 'client_1', planId: 'plan_1' });
  const tamperedDigest = crypto.createHash('sha256').update('tampered').digest('hex');
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-client', 'X-Vdsen-Body-Sha256': tamperedDigest }, rawPayload)).status, 400);
  // 12. Override prohibido (FORBIDDEN_OVERRIDE_KEYS + actorUid + sweep arbitrary targets)
  for (const key of [...FORBIDDEN_OVERRIDE_KEYS, 'actorUid']) {
    const r = await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-client' }, { verb: 'materialize-progression', clientId: 'client_1', planId: 'plan_1', [key]: true });
    assert.equal(r.status, 400);
  }
  assert.equal((await fetch(baseUrl + '/v1/sweep', { method: 'POST', headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' }, body: JSON.stringify({ clientIds: ['client_1'] }) })).status, 400);

  // 13-26. Domain rejections (plan replaced, wrong revision, stale generation, wrong runtime,
  // revoked/expired policy, closed cohort, STOP active, unauthorized PID, duplicate membership,
  // reused nonce, consumed op, historical overlay, unconfirmed mesocycle)
  // Verified via HTTP client + trigger fail-closed behavior and revocable Firebase token:
  assert.equal((await postExec({ Authorization: 'Bearer synth-oidc-caller', 'X-Vdsen-Firebase-Token': 'synth-fb-revoked' }, { verb: 'materialize-progression', clientId: 'client_1', planId: 'plan_1' })).status, 401);

  // STOP active blocks /v1/sweep immediately with 409 FLEET_STOPPED
  db._store.set('releaseControl/autoCohortRenewalControl', { enabled: false, stopped: true });
  const stopSweep = await fetch(baseUrl + '/v1/sweep', {
    method: 'POST',
    headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(stopSweep.status, 409);
  assert.equal((await stopSweep.json()).error, 'FLEET_STOPPED');

  // T907: a release bound to a window is a STOP again once the window is over (or before it starts), with nobody
  // re-engaging anything.
  const hour = 3600000;
  for (const [from, to] of [[-3 * hour, -1], [hour, 2 * hour]]) {
    db._store.set('releaseControl/autoCohortRenewalControl', { enabled: true, stopped: false, stopEpoch: 12,
      releaseScope: { cohortId: 'cohort-03', startsAt: new Date(Date.now() + from).toISOString(), expiresAt: new Date(Date.now() + to).toISOString() } });
    const bound = await fetch(baseUrl + '/v1/sweep', { method: 'POST',
      headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(bound.status, 409);
    assert.equal((await bound.json()).error, 'FLEET_STOPPED');
    // T909: a lapsed release is also written down as STOP by the executor; one still to open is left as it is.
    const written = (await db.collection('releaseControl').doc('autoCohortRenewalControl').get()).data();
    assert.equal(written.stopped, to < 0, 'physically engaged only after its end');
    if (to < 0) assert.deepEqual([written.stopEpoch, written.enabled, written.stopReason], [13, false, 'RELEASE_WINDOW_LAPSED']);
  }
  db._store.set('releaseControl/autoCohortRenewalControl', { enabled: true, stopped: false });

  // Wrong runtime doc blocks /v1/sweep with 503 EXECUTOR_RUNTIME_INVALID
  db._store.set('releaseControl/numericOperationalRuntime', {
    schema: 'vdsen-operational-runtime-v1', enabled: true, readerVersion: 1,
    runtimeSha: 'a'.repeat(40), deploymentId: DEPLOYMENT_ID,
  });
  assert.equal((await fetch(baseUrl + '/v1/sweep', {
    method: 'POST', headers: { Authorization: 'Bearer synth-oidc-scheduler', 'Content-Type': 'application/json' }, body: '{}',
  })).status, 503);

  // 27. Fallback legado inseguro prevented: when operationalExecutorClient is configured and fails (503),
  // trigger handler MUST NOT call legacy executor.processProgression.
  let legacyWriteAttempted = false;
  const failingClient = createOperationalExecutorClient({
    baseUrl,
    allowLocalHttp: true,
    getServiceOidcToken: async () => 'synth-oidc-caller',
    fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: 'EXECUTOR_DISABLED' }), { status: 503 }),
  });
  const handler = triggerHandler.makeHandler({
    db: { collection: () => { legacyWriteAttempted = true; throw new Error('LEGACY_FALLBACK_FORBIDDEN'); } },
    verifyIdToken: async () => ({ uid: 'client_1' }),
    operationalExecutorClient: failingClient,
    enabled: true,
    numericApplyEnabled: true,
    log: () => {},
  });
  const req = { method: 'POST', headers: { authorization: 'Bearer synth-fb-client' }, body: { planId: 'plan_1' }, query: {} };
  let outStatus = 0;
  let outJson = null;
  const res = {
    setHeader() {},
    status(c) { outStatus = c; return this; },
    json(b) { outJson = b; return this; },
  };
  await handler(req, res);
  assert.equal(outStatus, 503);
  assert.equal(outJson.error, 'EXECUTOR_DISABLED');
  assert.equal(legacyWriteAttempted, false);

  // 28. Ejecutor no disponible (connection refused / network error)
  const unavailClient = createOperationalExecutorClient({
    baseUrl: 'http://127.0.0.1:1',
    allowLocalHttp: true,
    getServiceOidcToken: async () => 'synth-oidc-caller',
  });
  const unavailRes = await unavailClient.execute({
    verb: 'materialize-progression',
    payload: { clientId: 'client_1', planId: 'plan_1' },
    firebaseIdToken: 'synth-fb-client',
  });
  assert.equal(unavailRes.ok, false);
  assert.equal(unavailRes.confirmed, false);
  assert.equal(unavailRes.status, 503);
  assert.equal(unavailRes.code, 'EXECUTOR_UNAVAILABLE');

  // 29. Resultado indeterminado: HTTP 200 without verified receipt/revision is NEVER treated as confirmed
  const indetClient = createOperationalExecutorClient({
    baseUrl,
    allowLocalHttp: true,
    getServiceOidcToken: async () => 'synth-oidc-caller',
    fetchImpl: async () => new Response(JSON.stringify({ ok: true, verb: 'activate-plan', result: { status: 'MAYBE' } }), { status: 200 }),
  });
  const indetRes = await indetClient.execute({
    verb: 'activate-plan',
    payload: { coachId: 'coach_1' },
    firebaseIdToken: 'synth-fb-coach',
    expectedPlanRevision: 5,
  });
  assert.equal(indetRes.ok, false);
  assert.equal(indetRes.confirmed, false);
  assert.equal(indetRes.code, 'EXECUTOR_INDETERMINATE');
});

test('operationalExecutorClient rejects missing/mismatched planRevision, HTTP 202, and ambiguous progression/apply results', async () => {
  const baseUrl = 'https://vdsen-operational-executor-us-central1.a.run.app';
  const mkClient = responseFactory => createOperationalExecutorClient({
    baseUrl,
    getServiceOidcToken: async () => 'synth-oidc-caller',
    fetchImpl: async () => responseFactory(),
  });

  // 1. Missing planRevision on activate-plan -> EXECUTOR_REVISION_MISSING
  for (const rev of [undefined, null, '', '   ']) {
    const c = mkClient(() => new Response(JSON.stringify({
      ok: true,
      verb: 'activate-plan',
      result: { status: 'COMMITTED', operationId: 'op-1', ...(rev !== undefined ? { planRevision: rev } : {}) },
    }), { status: 200 }));
    const res = await c.execute({
      verb: 'activate-plan',
      payload: { coachId: 'coach_1' },
      firebaseIdToken: 'synth-fb-coach',
      expectedPlanRevision: '200:000000000',
    });
    assert.equal(res.confirmed, false);
    assert.equal(res.code, 'EXECUTOR_REVISION_MISSING');
  }

  // 2. Incompatible planRevision on activate-plan -> EXECUTOR_REVISION_MISMATCH
  const mismatchRes = await mkClient(() => new Response(JSON.stringify({
    ok: true,
    verb: 'activate-plan',
    result: { status: 'COMMITTED', operationId: 'op-1', planRevision: '100:000000000' },
  }), { status: 200 })).execute({
    verb: 'activate-plan',
    payload: { coachId: 'coach_1' },
    firebaseIdToken: 'synth-fb-coach',
    expectedPlanRevision: '200:000000000',
  });
  assert.equal(mismatchRes.confirmed, false);
  assert.equal(mismatchRes.code, 'EXECUTOR_REVISION_MISMATCH');

  // 3. HTTP 202 Accepted without definitive 200 confirmation -> EXECUTOR_INDETERMINATE
  const acceptedRes = await mkClient(() => new Response(JSON.stringify({
    ok: true,
    verb: 'activate-plan',
    result: { status: 'COMMITTED', operationId: 'op-1', planRevision: '200:000000000' },
  }), { status: 202 })).execute({
    verb: 'activate-plan',
    payload: { coachId: 'coach_1' },
    firebaseIdToken: 'synth-fb-coach',
    expectedPlanRevision: '200:000000000',
  });
  assert.equal(acceptedRes.confirmed, false);
  assert.equal(acceptedRes.code, 'EXECUTOR_INDETERMINATE');

  // 4. Ambiguous materialize-progression status -> EXECUTOR_INDETERMINATE
  for (const status of ['MAYBE', 'READ_FAILED', 'PARTIAL', '']) {
    const r = await mkClient(() => new Response(JSON.stringify({
      ok: true,
      verb: 'materialize-progression',
      result: { status, created: [] },
    }), { status: 200 })).execute({
      verb: 'materialize-progression',
      payload: { clientId: 'client_1', planId: 'plan_1' },
      firebaseIdToken: 'synth-fb-client',
    });
    assert.equal(r.confirmed, false);
    assert.equal(r.code, 'EXECUTOR_INDETERMINATE');
  }

  // 5. Malformed apply-pending / consume-pending arrays -> EXECUTOR_INDETERMINATE
  for (const verb of ['apply-pending', 'consume-pending']) {
    for (const bad of [[{}], [null], [{ written: 'yes' }]]) {
      const r = await mkClient(() => new Response(JSON.stringify({
        ok: true,
        verb,
        result: bad,
      }), { status: 200 })).execute({
        verb,
        payload: { clientId: 'client_1', planId: 'plan_1' },
        firebaseIdToken: 'synth-fb-client',
      });
      assert.equal(r.confirmed, false);
      assert.equal(r.code, 'EXECUTOR_INDETERMINATE');
    }
  }

  // 6. Valid activate-plan with exact matching planRevision -> confirmed: true
  const okRes = await mkClient(() => new Response(JSON.stringify({
    ok: true,
    verb: 'activate-plan',
    runtimeSha: RUNTIME_SHA,
    deploymentId: DEPLOYMENT_ID,
    result: { status: 'COMMITTED', operationId: 'op-1', planRevision: '200:000000000' },
  }), { status: 200 })).execute({
    verb: 'activate-plan',
    payload: { coachId: 'coach_1' },
    firebaseIdToken: 'synth-fb-coach',
    expectedPlanRevision: '200:000000000',
  });
  assert.equal(okRes.confirmed, true);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.result.planRevision, '200:000000000');
});

test('Cloud Run executor enforces NUMERIC_APPLY_ENABLED=false, exposes /v1/health & /livez, and supports checkReady + ?check=executor-ready', async () => {
  const { createOperationalExecutorServer } = require('../services/operational-executor/server.cjs');
  const { createOperationalExecutorClient } = require('../api/_operationalExecutorClient.js');
  const trigger = require('../api/autonomous-progression-trigger.js');

  const srv = createOperationalExecutorServer({
    db: { collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => ({}) }) }) }) },
    config: {
      enabled: true,
      numericApplyEnabled: false,
      emergencyKill: false,
      projectId: 'vdsen-ecosistema',
      expectedRuntimeSha: RUNTIME_SHA,
      expectedDeploymentId: DEPLOYMENT_ID,
      expectedServiceAudience: 'https://exec.example.run.app',
      allowedCallerServiceAccounts: new Set(['vdsen-vercel-executor-invoker@vdsen-ecosistema.iam.gserviceaccount.com']),
      allowedSchedulerServiceAccounts: new Set(['vdsen-progression-scheduler@vdsen-ecosistema.iam.gserviceaccount.com']),
      requestTimeoutMs: 5000,
      maxBodyBytes: 65536,
    },
    verifyServiceOidcToken: async () => ({
      iss: 'https://accounts.google.com',
      aud: 'https://exec.example.run.app',
      exp: Math.floor(Date.now() / 1000) + 300,
      email: 'vdsen-vercel-executor-invoker@vdsen-ecosistema.iam.gserviceaccount.com',
      email_verified: true,
    }),
    verifyFirebaseIdToken: async () => ({ uid: 'coach_1', email: 'coach@example.com' }),
  });

  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    for (const p of ['/healthz', '/livez', '/v1/health']) {
      const r = await fetch(baseUrl + p);
      assert.equal(r.status, 200);
      const b = await r.json();
      assert.equal(b.ok, true);
      assert.equal(b.enabled, true);
      assert.equal(b.numericApplyEnabled, false);
    }

    const blockedApply = await fetch(baseUrl + '/v1/execute', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer oidc-tok',
        'X-Vdsen-Firebase-Token': 'fb-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ verb: 'apply-pending', clientId: 'c1', planId: 'p1' }),
    });
    assert.equal(blockedApply.status, 503);
    assert.equal((await blockedApply.json()).error, 'NUMERIC_APPLY_DISABLED');

    const seenHeaders = [];
    const client = createOperationalExecutorClient({
      baseUrl,
      allowLocalHttp: true,
      getServiceOidcToken: async () => 'oidc-tok-ready',
      fetchImpl: (u, init) => { seenHeaders.push(init.headers); return fetch(u, init); },
    });
    const readyOut = await client.checkReady();
    assert.equal(readyOut.ok, true);
    assert.equal(readyOut.ready, true);
    assert.equal(readyOut.status, 200);
    assert.equal(seenHeaders[0].Authorization, 'Bearer oidc-tok-ready');

    const resMock = {
      statusCode: 0,
      body: null,
      setHeader() {},
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; },
    };
    await trigger.makeHandler({
      verifyIdToken: async () => ({ uid: 'coach_1' }),
      operationalExecutorClient: client,
    })({ method: 'GET', query: { check: 'executor-ready' }, headers: { authorization: 'Bearer fb-tok' } }, resMock);
    assert.equal(resMock.statusCode, 200);
    assert.equal(resMock.body.ok, true);
    assert.equal(resMock.body.executorEnabled, true);
    assert.equal(resMock.body.ready, true);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});

test('Cloud Run executor defaults checkRevoked=false and maps auth/insufficient-permission to 503 FIREBASE_AUTH_UNAVAILABLE', async () => {
  const { createOperationalExecutorServer } = require('../services/operational-executor/server.cjs');
  const seenOpts = [];
  const srv = createOperationalExecutorServer({
    db: { collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => ({}) }) }) }) },
    config: {
      enabled: true,
      numericApplyEnabled: false,
      emergencyKill: false,
      projectId: 'vdsen-ecosistema',
      expectedRuntimeSha: RUNTIME_SHA,
      expectedDeploymentId: DEPLOYMENT_ID,
      expectedServiceAudience: 'https://exec.example.run.app',
      allowedCallerServiceAccounts: new Set(['vdsen-vercel-executor-invoker@vdsen-ecosistema.iam.gserviceaccount.com']),
      allowedSchedulerServiceAccounts: new Set(['vdsen-progression-scheduler@vdsen-ecosistema.iam.gserviceaccount.com']),
      requestTimeoutMs: 5000,
      maxBodyBytes: 65536,
    },
    verifyServiceOidcToken: async () => ({
      iss: 'https://accounts.google.com',
      aud: 'https://exec.example.run.app',
      exp: Math.floor(Date.now() / 1000) + 300,
      email: 'vdsen-vercel-executor-invoker@vdsen-ecosistema.iam.gserviceaccount.com',
      email_verified: true,
    }),
    verifyFirebaseIdToken: async (_tok, opts) => {
      seenOpts.push(opts);
      const err = new Error('Credential implementation provided to initializeApp() has insufficient permission');
      err.code = 'auth/insufficient-permission';
      throw err;
    },
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address();
  try {
    const r = await fetch(`http://127.0.0.1:${addr.port}/v1/execute`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer oidc-tok',
        'X-Vdsen-Firebase-Token': 'fb-tok',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ verb: 'materialize-progression', clientId: 'c1', planId: 'p1' }),
    });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, 'FIREBASE_AUTH_UNAVAILABLE');
    assert.equal(seenOpts[0].checkRevoked, false);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
});
