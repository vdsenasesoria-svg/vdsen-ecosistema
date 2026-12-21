'use strict';
// App-only production alias restoration to the LATEST PROTECTED RECOVERY BASELINE (T1451).
//
// Why this exists: the protected recovery lane (stage -> promote) only starts from a live alias that is a
// recognized protected baseline (PROTECTED_RECOVERY_BASELINES in closed-v2-recovery-evidence.cjs). When the live alias is a
// newer deployment of the SAME canonical lineage that was created outside the protected lane (for example a Vercel
// redeploy of a later canonical commit), the lane refuses with RECOVERY_V2_OFF_ALIAS_REQUIRED. The T782 restore workflow
// cannot help: it is pinned to an older baseline. This script moves the alias back to the latest protected baseline so the
// protected lane can start again. It is NOT a release: it publishes nothing new.
//
// Strict invariants (same family as T782):
//   - No Firestore reads/writes, no rules changes, no Numeric Apply changes.
//   - No new Vercel deployments (`vercel deploy` is never invoked); official rollback endpoint only.
//   - The target is ONLY the latest entry of PROTECTED_RECOVERY_BASELINES, never an input-chosen deployment.
//   - The live deployment being replaced must be READY production, on codex/client-app-next, strictly newer than the
//     baseline in commit history (baseline is its ancestor) and already integrated in canonical HEAD, and created after the
//     target. Anything else (another branch, a commit unknown to canonical, an older commit) is refused.
//   - Rejects concurrent alias changes (double read before mutating); verifies convergence and public bytes at the baseline.
//   - Fail-closed on any unexpected identity, status or error; never prints tokens.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { json, git, gitBinary } = require('./lib.cjs');
const appLive = require('./app-live.cjs');
const evidence = require('../pilot/closed-v2-recovery-evidence.cjs');

const EXPECTED_PROJECT = 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN';
const EXPECTED_TEAM = 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8';
const EXPECTED_ORIGIN = 'https://vdsen-ecosistema.vercel.app';
const CANONICAL_REF = 'codex/client-app-next';
const NOT_HTTP_SERVED = new Set(['vercel.json']);

function latestBaseline() {
  const list = evidence.PROTECTED_RECOVERY_BASELINES;
  assert.ok(Array.isArray(list) && list.length > 0, 'PROTECTED_BASELINE_MISSING');
  const b = list[list.length - 1];
  assert.equal(b.rollbackSafe, true, 'PROTECTED_BASELINE_NOT_ROLLBACK_SAFE');
  assert.match(b.deployment, /^dpl_[A-Za-z0-9]+$/, 'PROTECTED_BASELINE_DEPLOYMENT_INVALID');
  assert.match(b.runtimeSha, /^[0-9a-f]{40}$/, 'PROTECTED_BASELINE_SHA_INVALID');
  return b;
}

function validateIdentity(s) {
  assert.ok(s && typeof s === 'object', 'STATE_MANIFEST_MISSING');
  assert.equal(s.production_project, EXPECTED_PROJECT, 'PROJECT_IDENTITY_MISMATCH');
  assert.equal(s.vercel_team, EXPECTED_TEAM, 'TEAM_IDENTITY_MISMATCH');
  assert.equal(s.production_origin, EXPECTED_ORIGIN, 'PRODUCTION_ORIGIN_MISMATCH');
  assert.equal(s.numeric_apply_enabled, false, 'NUMERIC_APPLY_MUST_BE_FALSE');
  return s;
}

function assertTargetEligible(dep, baseline, s) {
  assert.ok(dep && typeof dep === 'object', 'TARGET_DEPLOYMENT_MISSING');
  assert.equal(dep.id || dep.uid, baseline.deployment, 'TARGET_DEPLOYMENT_ID_MISMATCH');
  assert.equal(dep.projectId, s.production_project, 'TARGET_PROJECT_MISMATCH');
  assert.equal(dep.teamId || dep.ownerId, s.vercel_team, 'TARGET_TEAM_MISMATCH');
  assert.equal(dep.readyState, 'READY', 'TARGET_NOT_READY');
  assert.equal(dep.target, 'production', 'TARGET_NOT_PRODUCTION');
  assert.equal(dep.meta && dep.meta.githubCommitSha, baseline.runtimeSha, 'TARGET_RUNTIME_SHA_MISMATCH');
  return { id: baseline.deployment, githubCommitSha: baseline.runtimeSha, readyState: dep.readyState, target: dep.target,
    createdAt: Number(dep.createdAt || dep.created) || null };
}

function assertCurrentIsNewerCanonical(dep, expectedId, baseline, targetMeta, s, isAncestor) {
  assert.ok(dep && typeof dep === 'object', 'CURRENT_DEPLOYMENT_MISSING');
  const id = dep.id || dep.uid;
  assert.equal(id, expectedId, 'CURRENT_DEPLOYMENT_ID_MISMATCH');
  assert.notEqual(id, baseline.deployment, 'ALIAS_ALREADY_ON_TARGET');
  assert.equal(dep.projectId, s.production_project, 'CURRENT_PROJECT_MISMATCH');
  assert.equal(dep.teamId || dep.ownerId, s.vercel_team, 'CURRENT_TEAM_MISMATCH');
  assert.equal(dep.readyState, 'READY', 'CURRENT_DEPLOYMENT_NOT_READY');
  assert.equal(dep.target, 'production', 'CURRENT_DEPLOYMENT_NOT_PRODUCTION');
  const meta = dep.meta || {};
  assert.equal(meta.githubCommitRef, CANONICAL_REF, 'REFUSING_OVERWRITE_NON_CANONICAL_DEPLOYMENT');
  assert.match(String(meta.githubCommitSha || ''), /^[0-9a-f]{40}$/, 'CURRENT_COMMIT_SHA_INVALID');
  assert.notEqual(meta.githubCommitSha, baseline.runtimeSha, 'CURRENT_ALREADY_BASELINE_COMMIT');
  if (meta.githubCommitOrg !== undefined) assert.equal(meta.githubCommitOrg, 'vdsenasesoria-svg', 'CURRENT_ORG_MISMATCH');
  if (meta.githubRepo !== undefined) assert.equal(meta.githubRepo, 'vdsen-ecosistema', 'CURRENT_REPO_MISMATCH');
  assert.ok(isAncestor(baseline.runtimeSha, meta.githubCommitSha), 'REFUSING_OVERWRITE_NOT_NEWER_THAN_BASELINE');
  assert.ok(isAncestor(meta.githubCommitSha, 'HEAD'), 'REFUSING_OVERWRITE_COMMIT_NOT_IN_CANONICAL');
  const created = Number(dep.createdAt || dep.created);
  assert.ok(Number.isFinite(created) && Number.isFinite(targetMeta.createdAt), 'DEPLOYMENT_TIMESTAMPS_MISSING');
  assert.ok(created > targetMeta.createdAt, 'CURRENT_MUST_POSTDATE_BASELINE');
  return { id, githubCommitSha: meta.githubCommitSha, githubCommitRef: meta.githubCommitRef, readyState: dep.readyState,
    target: dep.target, source: dep.source || null, createdAt: created };
}

function defaultIsAncestor(ancestor, descendant) {
  try { git('merge-base', '--is-ancestor', ancestor, descendant); return true; } catch (_) { return false; }
}

// Public surface of the BASELINE (read from the baseline commit, not from HEAD).
function baselineSurface(sha) {
  const manifest = JSON.parse(gitBinary('show', sha + ':.release/deployed-product.json').toString('utf8'));
  return Object.keys(manifest.files).filter((p) => !NOT_HTTP_SERVED.has(p));
}

async function restoreProtectedBaseline(opts = {}) {
  const env = opts.env || process.env;
  assert.equal(env.CLIENT_APP_RELEASE_ENABLED, 'true', 'CLIENT_APP_RELEASE_ENABLED_NOT_TRUE');
  const s = validateIdentity(opts.state || json('.release/vdsen-client.json'));
  const baseline = opts.baseline || latestBaseline();
  const targetId = String(env.TARGET_DEPLOYMENT || '').trim();
  const expectedCurrentId = String(env.EXPECTED_CURRENT_DEPLOYMENT || '').trim();
  assert.equal(targetId, baseline.deployment, 'TARGET_INPUT_MISMATCH');
  assert.match(expectedCurrentId, /^dpl_[A-Za-z0-9]+$/, 'EXPECTED_CURRENT_INPUT_INVALID');
  assert.notEqual(expectedCurrentId, targetId, 'ALIAS_ALREADY_ON_TARGET');

  const currentAppFn = opts.currentApp || appLive.currentApp;
  const deploymentFn = opts.deployment || appLive.deployment;
  const revertAppFn = opts.revertApp || appLive.revertApp;
  const verifyBytesFn = opts.verifyPublicBytes || ((st, sha, paths) => appLive.verifyPublicBytes(st, sha, paths));
  const surfaceFn = opts.surface || baselineSurface;
  const isAncestor = opts.isAncestor || defaultIsAncestor;
  const writeResultFn = opts.writeResult || ((out) => {
    fs.mkdirSync('release-output', { recursive: true });
    fs.writeFileSync('release-output/alias-restore-result.json', JSON.stringify(out, null, 2) + '\n');
  });

  const liveBefore1 = await currentAppFn(s);
  assert.equal(liveBefore1, expectedCurrentId, 'LIVE_ALIAS_MISMATCH_BEFORE');
  const targetMeta = assertTargetEligible(await deploymentFn(s, targetId), baseline, s);
  const currentMeta = assertCurrentIsNewerCanonical(await deploymentFn(s, expectedCurrentId), expectedCurrentId, baseline, targetMeta, s, isAncestor);
  const paths = surfaceFn(baseline.runtimeSha);
  assert.ok(Array.isArray(paths) && paths.length > 0, 'BASELINE_SURFACE_EMPTY');

  const liveBefore2 = await currentAppFn(s);
  assert.equal(liveBefore2, liveBefore1, 'CONCURRENT_ALIAS_CHANGE');

  const report = {
    schema: 'vdsen-alias-restore-protected-baseline-v1',
    run_id: env.GITHUB_RUN_ID || 'local',
    project: s.production_project, team: s.vercel_team, origin: s.production_origin,
    alias_before: liveBefore2, current_deployment_meta: currentMeta,
    target_deployment: targetId, target_deployment_meta: targetMeta,
    baseline_run_id: baseline.runId, baseline_runtime_sha: baseline.runtimeSha,
    firestore_mutated: false, numeric_apply_enabled: false, new_deployment_created: false,
    mutation_attempted: false, alias_after: null, verified_public_paths_count: 0, status: 'PREFLIGHT_VERIFIED',
  };
  try {
    report.mutation_attempted = true;
    await revertAppFn(s, targetId);
    const liveAfter = await currentAppFn(s);
    assert.equal(liveAfter, targetId, 'ALIAS_DID_NOT_CONVERGE_TO_TARGET');
    report.alias_after = liveAfter;
    const verified = await verifyBytesFn(s, baseline.runtimeSha, paths);
    report.verified_public_paths_count = verified.length;
    assert.ok(verified.length > 0, 'BASELINE_BYTES_UNVERIFIED');
    report.status = 'RESTORED_AND_VERIFIED';
    writeResultFn(report);
    return report;
  } catch (err) {
    try { report.alias_after = await currentAppFn(s); } catch (_) { report.alias_after = 'UNREADABLE'; }
    report.status = 'RESTORE_FAILED';
    report.error_message = String(err && err.message ? err.message : err).slice(0, 200);
    writeResultFn(report);
    throw err;
  }
}

if (require.main === module) {
  restoreProtectedBaseline().then((r) => {
    console.log('PROTECTED BASELINE RESTORE PASS: ' + r.alias_before + ' -> ' + r.alias_after + ' (' + r.verified_public_paths_count + ' paths verified)');
  }).catch((e) => {
    console.error('PROTECTED BASELINE RESTORE FAILED: ' + (e && e.message ? e.message : String(e)));
    process.exitCode = 1;
  });
}

module.exports = { latestBaseline, validateIdentity, assertTargetEligible, assertCurrentIsNewerCanonical, baselineSurface, restoreProtectedBaseline };
