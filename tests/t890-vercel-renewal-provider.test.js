'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPromotionRecord, createVercelRenewalProvider, promotionJournal, compensateRenewalPromotion } =
  require('../scripts/pilot/renewal-promotion.cjs');
const { fixture, fakeDb } = require('./helpers/t890-v2-fence-fixture.js');

const scope = { production_project: 'prj_synthetic', vercel_team: 'team_synthetic',
  production_origin: 'https://synthetic.example' };
const candidate = 'dpl_candidate', previous = 'dpl_previous', previousSha = 'b'.repeat(40);
const lockPath = 'releaseControl/numericPilotGlobalLock';
const opPath = 'releaseControl/numericPilot/operations/operation-1';
const projectData = { id: scope.production_project, accountId: scope.vercel_team };

test('Vercel renewal adapter sends the authenticated and scoped project query with rollbackInfo=true', async () => {
  const latest = { type: 'promote', fromDeploymentId: previous, toDeploymentId: candidate,
    requestedAt: 1, jobStatus: 'succeeded' };
  let data = { ...projectData, lastAliasRequest: latest };
  const provider = createVercelRenewalProvider(scope, 'synthetic-token', async (url, options) => {
    const request = new URL(url);
    assert.equal(request.origin, 'https://api.vercel.com');
    assert.equal(request.pathname, '/v9/projects/' + scope.production_project);
    assert.deepEqual(Object.fromEntries(request.searchParams), { rollbackInfo: 'true', teamId: scope.vercel_team });
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.authorization, 'Bearer synthetic-token');
    assert.equal(options.redirect, 'error');
    return { ok: true, json: async () => data };
  });
  assert.deepEqual(await provider.readJob(), latest);
  for (const invalid of [{ id: 'prj_other' }, { accountId: 'team_other' }, { rollingRelease: { activeStage: true } }]) {
    data = { ...projectData, ...invalid };
    await assert.rejects(provider.readJob(), /VERCEL_ALIAS_JOB_PROJECT_UNVERIFIED/);
  }
});

test('Vercel promotion and rollback HTTP acknowledgments do not establish a documented job identity', async () => {
  for (const [action, version, target, status] of [
    ['promote', 'v10', candidate, 201], ['promote', 'v10', candidate, 202], ['rollback', 'v1', previous, 201],
  ]) {
    const provider = createVercelRenewalProvider(scope, 'synthetic-token', async (url, options) => {
      const request = new URL(url);
      assert.equal(request.pathname, '/' + version + '/projects/' + scope.production_project + '/' + action + '/' + target);
      assert.equal(request.searchParams.get('teamId'), scope.vercel_team);
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.authorization, 'Bearer synthetic-token');
      assert.equal(options.body, '{}');
      return { status, headers: new Headers({ 'x-vercel-id': 'edge-request-id' }),
        json() { assert.fail('Undocumented response body must not supply evidence'); } };
    });
    assert.deepEqual(await provider.post(action, target), { httpStatus: status });
    assert.equal(provider.readJobById, undefined);
  }
});

test('the Vercel transport blocks a new undocumented send and keeps an older tuple-based attempt reserved', async () => {
  const { docs, input } = fixture();
  const op = docs[opPath];
  const promotion = createPromotionRecord(op, input.dispatchClaim, {
    deploymentId: candidate, previousDeploymentId: previous, previousRuntimeSha: previousSha,
  }, {}, input.clock());
  docs[opPath] = { ...op, promotion, status: 'PROMOTING' };
  const latest = { type: 'promote', fromDeploymentId: previous, toDeploymentId: candidate,
    requestedAt: input.clock() + 10, jobStatus: 'succeeded' };
  const requests = [];
  const provider = createVercelRenewalProvider(scope, 'synthetic-token', async (url, options) => {
    const request = new URL(url);
    requests.push(request.pathname);
    assert.equal(options.method, 'GET', 'The journal must not POST without a supported receipt lookup');
    if (request.pathname === '/v9/projects/' + scope.production_project) {
      assert.equal(request.searchParams.get('rollbackInfo'), 'true');
      return { ok: true, json: async () => ({ ...projectData, lastAliasRequest: latest }) };
    }
    assert.equal(request.pathname, '/v13/deployments/' + previous);
    return { ok: true, json: async () => ({ id: previous, projectId: scope.production_project,
      teamId: scope.vercel_team, target: 'production', readyState: 'READY', meta: { githubCommitSha: previousSha } }) };
  });
  const db = fakeDb(docs);
  const opts = { ...input, db, provider };
  await assert.rejects(promotionJournal(opts).submit('forward', previous, candidate),
    /RENEWAL_PROVIDER_CORRELATION_UNAVAILABLE/);
  assert.equal(db.docs[opPath].promotion.forward, null);
  assert.deepEqual(db.docs[lockPath], docs[lockPath]);

  const { jobStatus, ...identity } = latest;
  const oldRequest = { ...identity, authorizedAt: input.clock(),
    evidence: { ...identity, status: jobStatus, source: 'VERCEL_ALIAS_JOB' } };
  db.docs[opPath].promotion.forward = oldRequest;
  const result = await compensateRenewalPromotion({ ...opts, clock: () => input.clock() + 24 * 3600000,
    errorCode: 'SYNTHETIC_INTERRUPTION' });
  assert.equal(result.status, 'ROLLBACK_REQUIRED');
  assert.equal(result.reason, 'RENEWAL_FORWARD_JOB_INDETERMINATE');
  assert.deepEqual(db.docs[opPath].promotion.forward, oldRequest);
  assert.equal(db.docs[lockPath].status, 'ROLLBACK_REQUIRED');
  assert.equal(db.docs[lockPath].activeOperationId, input.operationId);
  assert.equal(db.docs[lockPath].version, input.generation);
  assert.deepEqual(requests, ['/v9/projects/' + scope.production_project, '/v13/deployments/' + previous]);
});
