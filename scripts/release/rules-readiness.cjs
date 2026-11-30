'use strict';
// Readiness only: testIamPermissions is a non-mutating permission query. All Rules/index calls are GETs.
// Never calls apply, restore, IAM policy changes, document writes, Auth or Vercel operations.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const L = require('./lib.cjs');
const live = require('./live.cjs');
const { check } = require('./check.cjs');
const REQUIRED_PERMISSIONS = Object.freeze([
  'firebaserules.releases.get', 'firebaserules.releases.update',
  'firebaserules.rulesets.create', 'firebaserules.rulesets.get',
]);

function readonlyInvocation(env) {
  assert.equal(env.GITHUB_ACTIONS, 'true', 'READINESS_REQUIRES_ACTIONS');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'READINESS_REQUIRES_DISPATCH');
  assert.equal(env.GITHUB_REPOSITORY, 'vdsenasesoria-svg/vdsen-ecosistema', 'READINESS_REPOSITORY_MISMATCH');
  assert.equal(env.GITHUB_REF, 'refs/heads/codex/client-app-next', 'READINESS_REF_MISMATCH');
}

async function testPermissions(s, token, fetcher = global.fetch) {
  assert.equal(s.firebase_project, 'vdsen-ecosistema', 'READINESS_PROJECT_MISMATCH');
  assert.ok(token, 'READINESS_CREDENTIAL_MISSING');
  const response = await fetcher('https://cloudresourcemanager.googleapis.com/v1/projects/' +
    s.firebase_project + ':testIamPermissions', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ permissions: REQUIRED_PERMISSIONS }),
    redirect: 'error', signal: AbortSignal.timeout(30000),
  });
  assert.ok(response.ok, 'READINESS_PERMISSION_QUERY_FAILED');
  const body = await response.json();
  const granted = body.permissions || [];
  assert.ok(Array.isArray(granted) && granted.every(p => REQUIRED_PERMISSIONS.includes(p)), 'READINESS_PERMISSION_RESPONSE_INVALID');
  const missing = REQUIRED_PERMISSIONS.filter(p => !granted.includes(p));
  if (missing.length) {
    const error = new Error('READINESS_REQUIRED_PERMISSIONS_MISSING');
    error.missingPermissions = missing;
    throw error;
  }
  return { status: 'PASS', required: [...REQUIRED_PERMISSIONS], granted: [...granted].sort() };
}

async function inspectRulesReadiness(s, token, deps = {}) {
  let stage = 'CONFIGURATION';
  try {
    L.assertReleaseMode(s, 'rules_only', 'Rules readiness');
    stage = 'PERMISSIONS';
    const permissions = await (deps.testPermissions || testPermissions)(s, token);
    stage = 'INDEX';
    const index = await (deps.verifyIndex || live.verifyIndex)(s);
    assert.equal(index, 'READY', 'READINESS_INDEX_NOT_READY');
    stage = 'CURRENT_RULES';
    const current = await (deps.liveRules || live.liveRules)(s);
    stage = 'ROLLBACK_SOURCE';
    const packageSha = deps.packageSha || L.git('rev-parse', 'HEAD').trim();
    const snapshot = { package_sha: packageSha, state: s, old_rules: current };
    live.rollbackRulesProvenance(snapshot);
    stage = 'TARGET_RULES';
    const target = L.hash(L.git('show', s.rules_sha + ':firestore.rules'));
    assert.equal(target, s.rules_transition.target_sha256, 'READINESS_TARGET_HASH_MISMATCH');
    return { schema: 'vdsen-rules-readiness-v1', status: 'PASS', package_sha: packageSha,
      checked_at: new Date().toISOString(), permissions, index_status: index,
      target_sha256: target, rules_sha: s.rules_sha,
      rollback_source_path: s.rules_transition.rollback_source_path,
      captured_rollback_rules: current };
  } catch (error) {
    error.readinessStage = stage;
    throw error;
  }
}

async function main() {
  const out = 'release-output/rules-readiness.json';
  let report;
  try {
    readonlyInvocation(process.env);
    const s = check(process.env.RUNTIME_SHA);
    L.environmentContract(s);
    report = await inspectRulesReadiness(s, process.env.GOOGLE_ACCESS_TOKEN);
    console.log('RULES_READINESS=PASS INDEX=READY CURRENT_RULES=' + report.captured_rollback_rules.sha256 +
      ' TARGET_RULES=' + report.target_sha256);
  } catch (error) {
    report = { schema: 'vdsen-rules-readiness-v1', status: 'FAIL',
      checked_at: new Date().toISOString(), code: 'RULES_READINESS_' +
        (['PERMISSIONS', 'INDEX', 'CURRENT_RULES', 'ROLLBACK_SOURCE', 'TARGET_RULES'].includes(error.readinessStage) ?
          error.readinessStage : 'CONFIGURATION') + '_UNVERIFIED' };
    if (error.message === 'READINESS_REQUIRED_PERMISSIONS_MISSING') {
      report.code = error.message;
      report.missing_permissions = error.missingPermissions;
    }
    console.error('RULES_READINESS=' + report.status + ' CODE=' + report.code);
    process.exitCode = 1;
  }
  fs.mkdirSync('release-output', { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
}

if (require.main === module) main().catch(() => { console.error('RULES_READINESS_UNVERIFIED'); process.exitCode = 1; });
module.exports = { readonlyInvocation, testPermissions, inspectRulesReadiness, REQUIRED_PERMISSIONS };
