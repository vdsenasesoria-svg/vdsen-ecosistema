'use strict';
// GET-only verification of the already approved SAFE_OFF anchor while pilot cohorts remain live.
// This report is diagnostic evidence, never a substitute for a release-run preflight or rollback artifact.
const assert = require('node:assert/strict');
const A = require('./app-live.cjs');
const G = require('./numeric-guard.cjs');
const { git, verifyDeployment } = require('./lib.cjs');

async function verifyReviewedRollback(s, token, opts = {}) {
  const fetcher = opts.fetch || global.fetch;
  const b = A.SAFE_OFF_BASELINE;
  let code = 'ROLLBACK_REFERENCE_NOT_APPROVED_SAFE_OFF';
  let httpStatus = null;
  const get = async path => {
    const allowed = ['/v13/deployments/' + b.deployment,
      '/v9/projects/' + s.production_project,
      '/v9/projects/' + s.production_project + '/env?decrypt=false'];
    assert.ok(allowed.includes(path), 'READ_ENDPOINT_NOT_ALLOWED');
    const r = await fetcher('https://api.vercel.com' + path + (path.includes('?') ? '&' : '?') +
      'teamId=' + encodeURIComponent(s.vercel_team), {
      method: 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000), redirect: 'error',
    });
    if (path.startsWith('/v13/deployments/')) httpStatus = r.status;
    assert.ok(r.ok, 'API GET failed: HTTP ' + r.status);
    return r.json();
  };
  try {
    assert.ok(token);
    assert.equal(s.rollback_deployment, b.deployment);
    assert.equal(s.rollback_runtime_sha, b.runtimeSha);
    code = 'ROLLBACK_METADATA_UNVERIFIED';
    const deployment = await get('/v13/deployments/' + b.deployment);
    verifyDeployment(deployment, s, b.runtimeSha);
    assert.equal(deployment.teamId || deployment.ownerId, s.vercel_team);
    assert.equal(deployment.target, 'production');
    code = 'ROLLBACK_OFF_BUILD_UNVERIFIED';
    const proof = await (opts.verifyOffBuild || (() => A.verifySafeOffBaseline(s, true,
      () => get('/v13/deployments/' + b.deployment))))();
    A.assertSafeRollbackProof({ production_runtime_sha: s.runtime_sha,
      safe_off_deployment: b.deployment, safe_off_evidence_sha256: proof.evidenceSha256 }, proof);
    assert.equal(proof.artifactDigest, b.evidenceArtifactDigest);
    code = 'PROJECT_NUMERIC_GUARD_UNVERIFIED';
    const numeric = await (opts.collectNumericProof || (() => G.collectEvidence(s, s.runtime_sha,
      { git, vercelGet: get })))();
    G.assertDisarmedEvidence(numeric, { project: s.production_project, team: s.vercel_team, runtimeSha: s.runtime_sha });
    G.assertFresh(numeric);
    return { status: 'PASS', deployment: b.deployment, runtime_sha: b.runtimeSha,
      http_status: httpStatus, off_build_proof: proof,
      numeric_guard: { status: numeric.status, captured_at: numeric.captured_at, env_fingerprint: numeric.env_fingerprint },
      checked_at: new Date().toISOString() };
  } catch (_) {
    return { status: 'FAIL', code, http_status: httpStatus, checked_at: new Date().toISOString() };
  }
}

async function verifySafeOffAnchor(s, token, opts = {}) {
  const fetcher = opts.fetch || global.fetch;
  const b = A.SAFE_OFF_BASELINE;
  let code = 'SAFE_OFF_METADATA_UNVERIFIED';
  let httpStatus = null;
  const get = async path => {
    const allowed = ['/v13/deployments/' + b.deployment,
      '/v9/projects/' + s.production_project,
      '/v9/projects/' + s.production_project + '/env?decrypt=false'];
    assert.ok(allowed.includes(path), 'READ_ENDPOINT_NOT_ALLOWED');
    const r = await fetcher('https://api.vercel.com' + path + (path.includes('?') ? '&' : '?') +
      'teamId=' + encodeURIComponent(s.vercel_team), {
      method: 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000), redirect: 'error',
    });
    if (path.startsWith('/v13/deployments/')) httpStatus = r.status;
    assert.ok(r.ok, 'API GET failed: HTTP ' + r.status);
    return r.json();
  };
  try {
    assert.ok(token);
    const deployment = await get('/v13/deployments/' + b.deployment);
    assert.equal(deployment.id, b.deployment);
    assert.equal(deployment.projectId, s.production_project);
    assert.equal(deployment.teamId || deployment.ownerId, s.vercel_team);
    assert.equal(deployment.readyState, 'READY');
    assert.equal(deployment.target, 'production');
    const m = deployment.meta || {};
    assert.equal(m.githubCommitSha, b.runtimeSha);
    if (m.githubCommitOrg !== undefined || m.githubCommitRepo !== undefined || m.githubCommitRef !== undefined) {
      assert.equal(m.githubCommitOrg, 'vdsenasesoria-svg');
      assert.equal(m.githubCommitRepo, 'vdsen-ecosistema');
    }
    code = 'SAFE_OFF_BUILD_UNVERIFIED';
    const proof = await (opts.verifyOffBuild || (() => A.verifySafeOffBaseline(s, true,
      () => get('/v13/deployments/' + b.deployment))))();
    A.assertSafeRollbackProof({ production_runtime_sha: s.runtime_sha,
      safe_off_deployment: b.deployment, safe_off_evidence_sha256: proof.evidenceSha256 }, proof);
    assert.equal(proof.artifactDigest, b.evidenceArtifactDigest);
    code = 'PROJECT_NUMERIC_GUARD_UNVERIFIED';
    const numeric = await (opts.collectNumericProof || (() => G.collectEvidence(s, s.runtime_sha,
      { git, vercelGet: get })))();
    G.assertDisarmedEvidence(numeric, { project: s.production_project, team: s.vercel_team, runtimeSha: s.runtime_sha });
    G.assertFresh(numeric);
    return {
      status: 'PASS',
      deployment: b.deployment,
      runtime_sha: b.runtimeSha,
      official_release_run: b.officialReleaseRun,
      http_status: httpStatus,
      distinct_from_current_production: s.production_deployment !== b.deployment,
      matches_reviewed_rollback_state: s.rollback_deployment === b.deployment && s.rollback_runtime_sha === b.runtimeSha,
      off_build_proof: proof,
      numeric_guard: { status: numeric.status, captured_at: numeric.captured_at, env_fingerprint: numeric.env_fingerprint },
      checked_at: new Date().toISOString(),
    };
  } catch (_) {
    return { status: 'FAIL', code, deployment: b.deployment, http_status: httpStatus, checked_at: new Date().toISOString() };
  }
}

module.exports = { verifyReviewedRollback, verifySafeOffAnchor };
