'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../scripts/release/app-live.cjs');
const G = require('../scripts/release/numeric-guard.cjs');
const { verifyReviewedRollback, verifySafeOffAnchor } = require('../scripts/release/rollback-readiness.cjs');
const state = require('../.release/vdsen-client.json');
const b = A.SAFE_OFF_BASELINE;
const s = { ...state, runtime_sha: 'bb5725c77d3ac5c94b72ad3eacd34d2f65ef235c', production_deployment: 'dpl_candidate_prod', rollback_deployment: b.deployment, rollback_runtime_sha: b.runtimeSha };
const proof = () => ({ status: 'OFF_AT_IMMUTABLE_BUILD', deployment: b.deployment,
  officialReleaseRun: b.officialReleaseRun, artifactDigest: b.evidenceArtifactDigest, evidenceSha256: 'a'.repeat(64) });
const metadata = () => ({ id: b.deployment, projectId: s.production_project, teamId: s.vercel_team,
  readyState: 'READY', target: 'production', meta: { githubCommitSha: b.runtimeSha } });

function fixture(over = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.ok(url.endsWith('teamId=' + s.vercel_team));
    if (url.includes('/v13/deployments/')) {
      return { ok: over.status === undefined || over.status === 200, status: over.status || 200,
        json: async () => { assert.notEqual(over.status, 404, 'error response body must not be consumed'); return over.deployment || metadata(); } };
    }
    if (url.includes('/env?')) return { ok: true, status: 200, json: async () => ({ envs: over.envs || [] }) };
    assert.ok(url.includes('/v9/projects/' + s.production_project + '?'));
    return { ok: true, status: 200, json: async () => ({ id: s.production_project, accountId: s.vercel_team }) };
  };
  return { calls, opts: { fetch: fetcher, verifyOffBuild: async () => over.proof || proof() } };
}

test('rollback readiness independently verifies live scope, official OFF build and fresh global guard with GET only', async () => {
  const f = fixture();
  const result = await verifyReviewedRollback(s, 'private-test-credential', f.opts);
  assert.equal(result.status, 'PASS');
  assert.equal(result.http_status, 200);
  assert.equal(result.numeric_guard.status, 'DISARMED');
  assert.equal(result.off_build_proof.artifactDigest, b.evidenceArtifactDigest);
  assert.equal(f.calls.length, 3);
  assert.ok(!JSON.stringify(result).includes('private-test-credential'));
  assert.equal(result.numeric_guard.flags, undefined, 'do not print raw variable values');
});

test('an unavailable rollback fails before historical proof or environment reads without exposing the request', async () => {
  const f = fixture({ status: 404 });
  f.opts.verifyOffBuild = async () => assert.fail('must stop before build proof');
  const result = await verifyReviewedRollback(s, 'private-test-credential', f.opts);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.code, 'ROLLBACK_METADATA_UNVERIFIED');
  assert.equal(result.http_status, 404);
  assert.equal(f.calls.length, 1);
  assert.ok(!JSON.stringify(result).includes('private-test-credential'));
});

test('wrong deployment, project, team, SHA, readiness or target cannot become an approved rollback', async () => {
  for (const change of [{ id: 'dpl_wrong' }, { projectId: 'prj_wrong' }, { teamId: 'team_wrong' },
    { meta: { githubCommitSha: 'b'.repeat(40) } }, { readyState: 'BUILDING' }, { target: 'preview' }]) {
    const f = fixture({ deployment: { ...metadata(), ...change } });
    f.opts.verifyOffBuild = async () => assert.fail('metadata mismatch must stop before build proof');
    const result = await verifyReviewedRollback(s, 'private-test-credential', f.opts);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.code, 'ROLLBACK_METADATA_UNVERIFIED');
    assert.equal(f.calls.length, 1);
  }
});

test('missing, wrong-run or wrong-digest historical OFF evidence fails closed', async () => {
  for (const p of [{}, { ...proof(), officialReleaseRun: '1' }, { ...proof(), artifactDigest: 'sha256:' + 'b'.repeat(64) }]) {
    const f = fixture({ proof: p });
    const result = await verifyReviewedRollback(s, 'private-test-credential', f.opts);
    assert.equal(result.status, 'FAIL');
    assert.equal(result.code, 'ROLLBACK_OFF_BUILD_UNVERIFIED');
  }
});

test('global Numeric Apply ON or a stale numeric proof prevents readiness', async () => {
  const on = fixture({ envs: [{ key: G.FLAG_NUMERIC, type: 'plain', value: 'true', target: ['production'] }] });
  assert.equal((await verifyReviewedRollback(s, 'private-test-credential', on.opts)).status, 'FAIL');
  const stale = fixture();
  stale.opts.collectNumericProof = async () => G.evaluateProductionEnv([], {
    project: s.production_project, team: s.vercel_team, runtimeSha: s.runtime_sha, now: Date.now() - G.MAX_EVIDENCE_AGE_MS - 1000 });
  const result = await verifyReviewedRollback(s, 'private-test-credential', stale.opts);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.code, 'PROJECT_NUMERIC_GUARD_UNVERIFIED');
});

test('an arbitrary replacement rollback is refused before any request', async () => {
  const f = fixture();
  const result = await verifyReviewedRollback({ ...s, rollback_deployment: 'dpl_unapproved' }, 'private-test-credential', f.opts);
  assert.equal(result.status, 'FAIL');
  assert.equal(result.code, 'ROLLBACK_REFERENCE_NOT_APPROVED_SAFE_OFF');
  assert.equal(f.calls.length, 0);
});

test('verifySafeOffAnchor verifies live SAFE_OFF_BASELINE independently with GET only and reports distinctness flags', async () => {
  const f1 = fixture();
  const sameAsProd = await verifySafeOffAnchor({ ...state, production_deployment: b.deployment, rollback_deployment: 'dpl_4H91D85NYxvq4FSaJRvtdzRH3bcT' }, 'private-test-credential', f1.opts);
  assert.equal(sameAsProd.status, 'PASS');
  assert.equal(sameAsProd.deployment, b.deployment);
  assert.equal(sameAsProd.runtime_sha, b.runtimeSha);
  assert.equal(sameAsProd.http_status, 200);
  assert.equal(sameAsProd.distinct_from_current_production, false);
  assert.equal(sameAsProd.matches_reviewed_rollback_state, false);
  assert.equal(sameAsProd.numeric_guard.status, 'DISARMED');
  assert.equal(f1.calls.length, 3);
  assert.ok(!JSON.stringify(sameAsProd).includes('private-test-credential'));
  assert.equal(sameAsProd.numeric_guard.flags, undefined);

  const f2 = fixture();
  const afterPromote = await verifySafeOffAnchor({ ...state, production_deployment: 'dpl_new_candidate', rollback_deployment: b.deployment, rollback_runtime_sha: b.runtimeSha }, 'private-test-credential', f2.opts);
  assert.equal(afterPromote.status, 'PASS');
  assert.equal(afterPromote.distinct_from_current_production, true);
  assert.equal(afterPromote.matches_reviewed_rollback_state, true);
});

test('verifySafeOffAnchor fails closed on 404, metadata mismatch, tampered git repo, bad build proof, and armed numeric guard', async () => {
  const f404 = fixture({ status: 404 });
  f404.opts.verifyOffBuild = async () => assert.fail('must stop before build proof');
  const r404 = await verifySafeOffAnchor(state, 'private-test-credential', f404.opts);
  assert.equal(r404.status, 'FAIL');
  assert.equal(r404.code, 'SAFE_OFF_METADATA_UNVERIFIED');
  assert.equal(r404.http_status, 404);
  assert.equal(f404.calls.length, 1);

  for (const change of [
    { id: 'dpl_wrong' },
    { projectId: 'prj_wrong' },
    { teamId: 'team_wrong' },
    { readyState: 'BUILDING' },
    { target: 'preview' },
    { meta: { githubCommitSha: 'b'.repeat(40) } },
    { meta: { githubCommitSha: b.runtimeSha, githubCommitOrg: 'other-org', githubCommitRepo: 'vdsen-ecosistema' } },
  ]) {
    const fMeta = fixture({ deployment: { ...metadata(), ...change } });
    fMeta.opts.verifyOffBuild = async () => assert.fail('metadata mismatch must stop before build proof');
    const rMeta = await verifySafeOffAnchor(state, 'private-test-credential', fMeta.opts);
    assert.equal(rMeta.status, 'FAIL');
    assert.equal(rMeta.code, 'SAFE_OFF_METADATA_UNVERIFIED');
  }

  for (const badProof of [{}, { ...proof(), officialReleaseRun: '1' }, { ...proof(), artifactDigest: 'sha256:' + 'b'.repeat(64) }]) {
    const fProof = fixture({ proof: badProof });
    const rProof = await verifySafeOffAnchor(state, 'private-test-credential', fProof.opts);
    assert.equal(rProof.status, 'FAIL');
    assert.equal(rProof.code, 'SAFE_OFF_BUILD_UNVERIFIED');
  }

  const fOn = fixture({ envs: [{ key: G.FLAG_NUMERIC, type: 'plain', value: 'true', target: ['production'] }] });
  const rOn = await verifySafeOffAnchor(state, 'private-test-credential', fOn.opts);
  assert.equal(rOn.status, 'FAIL');
  assert.equal(rOn.code, 'PROJECT_NUMERIC_GUARD_UNVERIFIED');

  const fStale = fixture();
  fStale.opts.collectNumericProof = async () => G.evaluateProductionEnv([], {
    project: state.production_project, team: state.vercel_team, runtimeSha: state.runtime_sha, now: Date.now() - G.MAX_EVIDENCE_AGE_MS - 1000,
  });
  const rStale = await verifySafeOffAnchor(state, 'private-test-credential', fStale.opts);
  assert.equal(rStale.status, 'FAIL');
  assert.equal(rStale.code, 'PROJECT_NUMERIC_GUARD_UNVERIFIED');
});
