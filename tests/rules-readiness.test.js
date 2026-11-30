'use strict';
const fs = require('node:fs');
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../scripts/release/lib.cjs');
const { readonlyInvocation, testPermissions, inspectRulesReadiness, REQUIRED_PERMISSIONS } = require('../scripts/release/rules-readiness.cjs');
// Exercise the immutable reviewed rules-only package even after the live manifest moves to app_only.
const RULES_PACKAGE = '15fdb59058bef9d006960a7d87368b6406ef4e95';
const state = JSON.parse(L.git('show', RULES_PACKAGE + ':.release/vdsen-client.json'));

test('permission readiness queries only the fixed project without changing an IAM policy', async () => {
  let called = false;
  const result = await testPermissions(state, 'private-test-credential', async (url, options) => {
    called = true;
    assert.equal(url, 'https://cloudresourcemanager.googleapis.com/v1/projects/vdsen-ecosistema:testIamPermissions');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { permissions: [...REQUIRED_PERMISSIONS] });
    return { ok: true, status: 200, json: async () => ({ permissions: [...REQUIRED_PERMISSIONS] }) };
  });
  assert.equal(called, true);
  assert.equal(result.status, 'PASS');
  assert.ok(!JSON.stringify(result).includes('private-test-credential'));
});

test('missing write permission, malformed response and wrong project all prevent readiness', async () => {
  await assert.rejects(testPermissions(state, 'private-test-credential', async () => ({ ok: true,
    json: async () => ({ permissions: REQUIRED_PERMISSIONS.filter(p => p !== 'firebaserules.releases.update') }) })),
  error => { assert.deepEqual(error.missingPermissions, ['firebaserules.releases.update']); return true; });
  for (const permissions of ['invalid', ['unexpected.permission']]) {
    await assert.rejects(testPermissions(state, 'private-test-credential', async () => ({ ok: true,
      json: async () => ({ permissions }) })), /RESPONSE_INVALID/);
  }
  await assert.rejects(testPermissions({ ...state, firebase_project: 'other-project' }, 'private-test-credential',
    async () => assert.fail('wrong project must fail before any request')), /PROJECT_MISMATCH/);
});

test('permission-query HTTP errors never consume private response bodies', async () => {
  let read = false;
  await assert.rejects(testPermissions(state, 'private-test-credential', async () => ({ ok: false, status: 403,
    json: async () => { read = true; return { private: 'private-response' }; } })), /PERMISSION_QUERY_FAILED/);
  assert.equal(read, false);
});

function fixtures() {
  const content = fs.readFileSync(state.rules_transition.rollback_source_path, 'utf8');
  const current = { ruleset: 'projects/vdsen-ecosistema/rulesets/fictitious-unit-fixture',
    sha256: L.hash(content), source: { files: [{ name: 'firestore.rules', content }] } };
  return { current, deps: { packageSha: RULES_PACKAGE, testPermissions: async () => ({ status: 'PASS', granted: [...REQUIRED_PERMISSIONS] }),
    verifyIndex: async () => 'READY', liveRules: async () => current } };
}

test('readiness captures compatible live rollback source and exact target without any release call', async () => {
  const f = fixtures();
  const result = await inspectRulesReadiness(state, 'private-test-credential', f.deps);
  assert.equal(result.status, 'PASS');
  assert.equal(result.index_status, 'READY');
  assert.equal(result.captured_rollback_rules.sha256, state.rules_transition.rollback_sha256);
  assert.equal(result.target_sha256, state.rules_transition.target_sha256);
  assert.equal(result.package_sha, RULES_PACKAGE);
  assert.ok(!JSON.stringify(result).includes('private-test-credential'));
});

test('permission and index failures stop before subsequent reads', async () => {
  const f = fixtures();
  await assert.rejects(inspectRulesReadiness(state, '', { ...f.deps,
    testPermissions: async () => { throw new Error('denied'); },
    verifyIndex: async () => assert.fail('must stop before index') }), error => error.readinessStage === 'PERMISSIONS');
  await assert.rejects(inspectRulesReadiness(state, '', { ...f.deps,
    verifyIndex: async () => 'BUILDING', liveRules: async () => assert.fail('must stop before rules') }),
  error => error.readinessStage === 'INDEX');
});

test('live rollback drift and a wrong target hash cannot produce PASS', async () => {
  const f = fixtures();
  await assert.rejects(inspectRulesReadiness(state, '', { ...f.deps,
    liveRules: async () => ({ ...f.current, sha256: 'b'.repeat(64) }) }), error => error.readinessStage === 'ROLLBACK_SOURCE');
  await assert.rejects(inspectRulesReadiness({ ...state, rules_transition: {
    ...state.rules_transition, target_sha256: 'b'.repeat(64) } }, '', f.deps), error => error.readinessStage === 'TARGET_RULES');
});

test('the readiness CLI is restricted to the official canonical workflow_dispatch context', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next' };
  readonlyInvocation(env);
  for (const change of [{ GITHUB_ACTIONS: '' }, { GITHUB_EVENT_NAME: 'pull_request' },
    { GITHUB_REPOSITORY: 'other/repo' }, { GITHUB_REF: 'refs/heads/main' }]) {
    assert.throws(() => readonlyInvocation({ ...env, ...change }));
  }
});

test('inspect_only cannot reach the release job or weaken its original unit/emulator gates', () => {
  const source = fs.readFileSync('.github/workflows/vdsen-release-prod.yml', 'utf8');
  const gates = source.slice(source.indexOf('  gates:'), source.indexOf('  readiness:'));
  const readiness = source.slice(source.indexOf('  readiness:'), source.indexOf('  release:'));
  const release = source.slice(source.indexOf('  release:'));
  assert.match(gates, /inputs\.inspect_only != true/);
  assert.match(gates, /baseline\.cjs unit/);
  assert.match(gates, /baseline\.cjs emulator/);
  assert.match(release, /needs: \[gates, readiness\]/);
  assert.match(release, /inputs\.inspect_only != true/);
  assert.match(release, /node scripts\/release\/live\.cjs apply/);
  assert.match(readiness, /environment: Production/);
  assert.match(readiness, /contents: read/);
  assert.match(readiness, /create_credentials_file: false/);
  assert.match(readiness, /rules-readiness\.cjs/);
  assert.ok(!/VERCEL_TOKEN|live\.cjs apply|setIamPolicy|firebase deploy|contents: write|actions: write/.test(readiness));
});

test('app_only cannot use Rules readiness or reach permission queries', async () => {
  await assert.rejects(inspectRulesReadiness({ ...state, release_mode: 'app_only' }, '', {
    testPermissions: async () => assert.fail('app_only must stop before credential use'),
  }), error => error.readinessStage === 'CONFIGURATION');
});
