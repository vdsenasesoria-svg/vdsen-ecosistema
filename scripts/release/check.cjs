'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { hash, json, git, validate, noSecrets } = require('./lib.cjs');
const { validateBaseline } = require('./baseline.cjs');
const deployedProduct = require('./deployed-product.cjs');
const { LEGACY_ARMED_DEPLOYMENT } = require('../pilot/window-protocol.cjs');
function workflowContract() {
  for (const name of ['vdsen-release-prod', 'vdsen-rollback', 'vdsen-oidc-validate']) {
    const source = fs.readFileSync('.github/workflows/' + name + '.yml', 'utf8');
    assert.ok(source.includes('environment: Production'), 'Canonical Environment required');
    assert.ok(!source.includes('environment: production'), 'Duplicate lowercase Environment forbidden');
    for (const variable of ['GCP_PROJECT_ID', 'GCP_WORKLOAD_IDENTITY_PROVIDER', 'GCP_RELEASE_SERVICE_ACCOUNT', 'VERCEL_PROJECT_ID', 'VERCEL_ORG_ID', 'PRODUCTION_RELEASE_ENABLED']) assert.ok(source.includes('vars.' + variable), 'Missing canonical variable: ' + variable);
    assert.ok(source.includes('secrets.VERCEL_TOKEN'));
    if (name !== 'vdsen-oidc-validate') assert.ok(source.includes('test "$PRODUCTION_RELEASE_ENABLED" = true'));
    const allowed = new Set(['GCP_PROJECT_ID', 'GCP_WORKLOAD_IDENTITY_PROVIDER', 'GCP_RELEASE_SERVICE_ACCOUNT', 'VERCEL_PROJECT_ID', 'VERCEL_ORG_ID', 'PRODUCTION_RELEASE_ENABLED']);
    for (const match of source.matchAll(/vars\.([A-Z_]+)/g)) assert.ok(allowed.has(match[1]), 'Noncanonical variable');
    for (const match of source.matchAll(/secrets\.([A-Z_]+)/g)) assert.equal(match[1], 'VERCEL_TOKEN');
    assert.ok(!source.includes('credentials_json:'));
  }
  const source = fs.readFileSync('.github/workflows/vdsen-release-check.yml', 'utf8');
  assert.ok(!/secrets\.|id-token: write|environment:|live\.cjs|google-github-actions\/auth/.test(source), 'Repo check must not need live credentials');
  // The APP-ONLY lane is separate by contract: its own kill switch, and no path into the
  // Firestore rules lane. It must never consult PRODUCTION_RELEASE_ENABLED.
  const app = fs.readFileSync('.github/workflows/vdsen-app-release-prod.yml', 'utf8');
  assert.ok(app.includes('environment: Production'), 'App lane must use the canonical Environment');
  assert.ok(!app.includes('environment: production'));
  // The lane must enforce its own switch. Accept either the plain test or the explicit
  // negative-guard form, so hardening the message does not silently drop the check.
  assert.ok(app.includes('test "$CLIENT_APP_RELEASE_ENABLED" = true') || app.includes('"$CLIENT_APP_RELEASE_ENABLED" != "true"'),
    'App lane needs its own kill switch');
  assert.ok(/\$CLIENT_APP_RELEASE_ENABLED/.test(app), 'App lane must actually read its kill switch');
  // Check actual USE, not prose: the workflow explains the rule in a comment, so the name may
  // appear as text. What must never appear is a READ of it.
  assert.ok(!/vars\.PRODUCTION_RELEASE_ENABLED/.test(app), 'App lane must not read the rules kill switch');
  assert.ok(app.includes('scripts/release/app-live.cjs'), 'App lane must use the app-only tooling');
  // Exact path, not a substring: 'live.cjs' also matches 'app-live.cjs'.
  assert.ok(!app.includes('scripts/release/live.cjs'), 'App lane must not run the rules release path');
  assert.ok(!app.includes('firestore.rules'), 'App lane must not deploy rules');
  for (const match of app.matchAll(/secrets\.([A-Z_]+)/g)) assert.equal(match[1], 'VERCEL_TOKEN');
  assert.ok(!app.includes('credentials_json:'));
  const appAllowed = new Set(['VERCEL_PROJECT_ID', 'VERCEL_ORG_ID', 'CLIENT_APP_RELEASE_ENABLED']);
  for (const match of app.matchAll(/vars\.([A-Z_]+)/g)) assert.ok(appAllowed.has(match[1]), 'App lane noncanonical variable: ' + match[1]);
  // The app lane releases through a STAGED PRODUCTION deployment, not by promoting an ephemeral
  // Preview: the approved candidate's Preview rotated away once, which made the release impossible
  // through no fault of the code. `vercel deploy --prod --skip-domain` builds a production-target
  // deployment that is NOT yet assigned the production domains, so a failed staging cannot move
  // customer traffic, and the promote step is gated on the staging having actually succeeded.
  assert.ok(app.includes('app-live.cjs stage'), 'App lane must create a staged deployment');
  assert.ok(app.includes('steps.stage.outcome'), 'App lane must gate promotion on the staging outcome');
  assert.ok(/if:.*steps\.stage\.outcome == 'success'/.test(app), 'promotion only runs after a successful stage');
  // and the staging step itself must be gated on a passing preflight
  const stageStep = app.slice(app.indexOf('Create ONE staged production deployment'));
  assert.ok(stageStep.length > 0, 'staging step must exist');
  // The step carries a long explanatory comment, so the window must comfortably cover it.
  assert.ok(/if: steps\.preflight\.outcome == 'success'/.test(stageStep.slice(0, 1200)), 'staging requires a passing preflight');
  // The diagnostics workflow is READ-ONLY by contract: no mutation endpoint, no Firestore,
  // no release kill switch (it never releases). Comments are stripped so prose cannot mask it.
  const diag = fs.readFileSync('.github/workflows/vdsen-app-diagnostics.yml', 'utf8')
    .split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.ok(!/\/promote|\/rollback\/|firebaserules|firestore\.googleapis/.test(diag), 'Diagnostics must not reach a mutation or Firestore endpoint');
  assert.ok(!/CLIENT_APP_RELEASE_ENABLED|PRODUCTION_RELEASE_ENABLED/.test(diag), 'Diagnostics must not consult a release kill switch');
  assert.ok(diag.includes('app-diagnostics.cjs'), 'Diagnostics must use the read-only diagnostic tooling');
  for (const match of diag.matchAll(/secrets\.([A-Z_]+)/g)) assert.equal(match[1], 'VERCEL_TOKEN');
  assert.ok(!diag.includes('credentials_json:'));
  console.log('CLIENT_APP_KILL_SWITCH=' + (process.env.CLIENT_APP_RELEASE_ENABLED === 'true' ? 'true (release lane armed)' : 'false (disabled or unavailable; default false)'));
  console.log('PRODUCTION_KILL_SWITCH=' + (process.env.PRODUCTION_RELEASE_ENABLED === 'true' ? 'true (repo checks only)' : 'false (disabled or unavailable; default false)'));
}
// Cross-field coherence that JSON Schema cannot express conveniently (equalities between sibling
// fields, and ISO-8601 validity). An `app_only` state claims a SPECIFIC release happened, so the
// claim must be internally consistent: the block has to describe the same release the top-level
// fields do, or the state would be describing two different deployments at once.
function assertAppReleaseCoherence(state) {
  if (state.release_mode !== 'app_only') return state;
  const a = state.app_release;
  assert.ok(a, 'release_mode app_only requires app_release');
  assert.equal(a.runtime_sha, state.runtime_sha, 'app_release.runtime_sha must equal runtime_sha');
  assert.equal(a.deployment, state.production_deployment, 'app_release.deployment must equal production_deployment');
  assert.notEqual(state.rollback_deployment, LEGACY_ARMED_DEPLOYMENT, 'rollback_deployment must never point to the retired legacy armed deployment');
  if (a.safe_recovery_deployment !== undefined || a.safe_recovery_runtime_sha !== undefined) {
    assert.ok(typeof a.safe_recovery_deployment === 'string' && a.safe_recovery_deployment.length > 0, 'app_release.safe_recovery_deployment is required when separating previous_deployment from rollback_deployment');
    assert.match(a.safe_recovery_runtime_sha || '', /^[0-9a-f]{40}$/, 'app_release.safe_recovery_runtime_sha must be a 40-char commit SHA');
    assert.equal(a.safe_recovery_deployment, state.rollback_deployment, 'app_release.safe_recovery_deployment must equal rollback_deployment');
    assert.equal(a.safe_recovery_runtime_sha, state.rollback_runtime_sha, 'app_release.safe_recovery_runtime_sha must equal rollback_runtime_sha');
    assert.notEqual(a.safe_recovery_deployment, LEGACY_ARMED_DEPLOYMENT, 'app_release.safe_recovery_deployment must never point to the retired legacy armed deployment');
    assert.notEqual(a.previous_deployment, a.deployment, 'app_release.previous_deployment must be distinct from app_release.deployment');
  } else {
    assert.equal(a.previous_deployment, state.rollback_deployment, 'app_release.previous_deployment must equal rollback_deployment');
    assert.equal(a.previous_runtime_sha, state.rollback_runtime_sha, 'app_release.previous_runtime_sha must equal rollback_runtime_sha');
  }
  assert.match(a.source_release_run, /^[0-9]+$/, 'app_release.source_release_run must be digits only');
  assert.ok(Number.isInteger(a.verified_surfaces) && a.verified_surfaces > 0, 'app_release.verified_surfaces must be a positive integer');
  // ISO-8601 and a real instant: `Date.parse` accepts junk like '2026-13-45', so round-trip the
  // normalised value and require the input to be exactly that.
  assert.match(a.completed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/, 'app_release.completed_at must be an ISO-8601 UTC timestamp');
  assert.ok(!Number.isNaN(Date.parse(a.completed_at)), 'app_release.completed_at must be a real instant');
  assert.equal(new Date(a.completed_at).toISOString().replace(/\.\d+Z$/, 'Z'), a.completed_at.replace(/\.\d+Z$/, 'Z'),
    'app_release.completed_at must survive a round trip');
  return state;
}
// T641: the Rules EFFECTIVELY PUBLISHED are a different fact from the Rules bundled with the pinned runtime. In app_only mode `rules_transition.target_sha256` must equal the hash
// of firestore.rules AT the pinned runtime (that is what the deployed-product manifest proves), so after a Rules release the state could not say "FE151 is live" without making
// the bundled-runtime hash look like the live one. `published_rules` states it separately, bound to the Rules release run that proved it and to the reviewed commit whose
// bytes it hashes. It is never inferred: absent means no Rules release run is recorded. A rules_only package is by definition NOT published yet, so it cannot carry the record.
function assertPublishedRulesCoherence(state) {
  const p = state.published_rules;
  if (p === undefined) return state;
  assert.equal(state.release_mode, 'app_only', 'published_rules is only valid for app_only (a rules_only package is not published yet)');
  assert.match(p.completed_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/, 'published_rules.completed_at must be an ISO-8601 UTC timestamp');
  assert.ok(!Number.isNaN(Date.parse(p.completed_at)) && new Date(p.completed_at).toISOString().replace(/\.\d+Z$/, 'Z') === p.completed_at.replace(/\.\d+Z$/, 'Z'), 'published_rules.completed_at must be a real instant');
  git('cat-file', '-e', p.rules_sha + '^{commit}');
  try { git('merge-base', '--is-ancestor', p.rules_sha, 'HEAD'); }
  catch { assert.fail('published_rules.rules_sha must identify an immutable ancestor of the reviewed package'); }
  // Check committed bytes to avoid Windows checkout line ending conversions.
  assert.equal(hash(git('show', p.rules_sha + ':firestore.rules')), p.sha256, 'published_rules.sha256 must be the hash of firestore.rules at published_rules.rules_sha');
  return state;
}
// A rules-only package keeps the served Client runtime pinned to the production
// artifact, while its reviewed Rules source is pinned separately. The Rules
// source normally lands in the first commit of a reviewed package, while the
// following commit records its immutable SHA in the release state. A package
// merge adds another commit on top. Requiring self-reference to HEAD would
// make that normal Git sequence impossible. Accept only an exact ancestor: no
// branch, tag or unrelated SHA can substitute a Rules source, and the target
// hash below still binds its bytes.
function resolveRulesSha(state, runtime) {
  if (state.release_mode !== 'rules_only') {
    assert.equal(state.rules_sha, undefined, 'rules_sha is only valid for rules_only');
    return runtime;
  }
  assert.match(state.rules_sha || '', /^[0-9a-f]{40}$/, 'rules_only requires a reviewed rules_sha');
  try { git('merge-base', '--is-ancestor', state.rules_sha, 'HEAD'); }
  catch { assert.fail('rules_only rules_sha must identify an immutable ancestor of the reviewed release package'); }
  return state.rules_sha;
}
function check(runtime = process.env.RUNTIME_SHA) {
  const state = validate(json('.release/vdsen-client.json'), json('.release/schema/release-state.schema.json'));
  assertAppReleaseCoherence(state);
  assertPublishedRulesCoherence(state);
  validateBaseline(json('.release/known-baseline-failures.json'));
  workflowContract();
  runtime = resolveRuntime(runtime, state);
  git('cat-file', '-e', runtime + '^{commit}');
  git('merge-base', '--is-ancestor', runtime, 'origin/codex/client-app-next');
  const ref = process.env.GITHUB_REF;
  if (ref && process.env.GITHUB_EVENT_NAME !== 'pull_request') assert.equal(ref, 'refs/heads/codex/client-app-next');
  if (!ref) assert.equal(git('branch', '--show-current').trim(), 'codex/client-app-next');
  // Provenance of the DEPLOYED ARTIFACT is proven by the frozen deployed-product manifest,
  // not by forbidding product work on the branch. `runtime_sha` is the commit of the app
  // that is actually deployed; requiring HEAD to equal it made every product improvement
  // require a production deploy. The manifest pins the served surface at that deployed
  // commit and is re-verified here. The LIVE app is verified against the real deployment
  // inside the release workflow (live.cjs verifyDeployment + smoke), where credentials exist.
  const deployed = json(deployedProduct.MANIFEST);
  assert.equal(deployed.runtime_sha, state.runtime_sha, 'Deployed product manifest does not describe state.runtime_sha');
  deployedProduct.verify(state.runtime_sha, deployedProduct.MANIFEST);
  // The deployed-product manifest always proves the Rules bundled with the
  // served Client runtime.  A rules_only package then supplies its separately
  // reviewed Rules source through rules_sha; app_only retains the runtime pin.
  assert.equal(hash(git('show', runtime + ':firestore.rules')), deployed.files['firestore.rules']);
  const rulesSha = resolveRulesSha(state, runtime);
  git('cat-file', '-e', rulesSha + '^{commit}');
  // For a pull request, the reviewed Rules source can be an earlier commit in
  // that same package and therefore cannot yet be an ancestor of the remote
  // canonical ref. resolveRulesSha already requires that immutable commit to
  // be an ancestor of HEAD; branch refs and unrelated commits remain rejected.
  // On canonical execution HEAD itself is the protected branch, so that same
  // ancestry check continues to bind the source to the reviewed package.
  // Check committed bytes to avoid Windows checkout line ending conversions.
  assert.equal(hash(git('show', rulesSha + ':firestore.rules')), state.rules_transition.target_sha256);
  const indexes = JSON.parse(git('show', runtime + ':firestore.indexes.json'));
  assert.deepEqual(indexes.indexes, [state.required_index]);
  // T1483: only the declared exemptions of the large training maps (they are never queried); anything else is rejected.
  for (const o of indexes.fieldOverrides) {
    assert.ok(/^(mesos\.(progressionApplications|entries|exerciseHistory)|logs\.(entries|exerciseHistory))$/.test(o.collectionGroup + '.' + o.fieldPath), 'Unexpected field override');
    assert.deepEqual(o.indexes, []);
  }
  assert.deepEqual(JSON.parse(git('show', runtime + ':package.json')), json('package.json'));
  for (const module of ['progression-effective-prescription', 'progression-application-consumer', 'progression-auto-apply-shadow', 'progression-magnitude-policy']) {
    assert.equal(require('../../assets/' + module + '.js').NUMERIC_APPLY_ENABLED, false, module);
  }
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  for (const file of files) {
    assert.ok(!/(^|\/)(?:\.env(?:\.local)?|.*\.(?:pem|p12|pfx)|gha-creds-.*\.json)$/.test(file), 'Forbidden credential file: ' + file);
    const bytes = fs.readFileSync(file);
    if (!bytes.includes(0)) noSecrets(bytes.toString('utf8'), file);
  }
  console.log('PASS release state / deployed-product manifest / numeric flag / rules / index / package / tracked secret patterns');
  return state;
}
function resolveRuntime(requested, state) {
  const runtime = requested || state.runtime_sha; // Push/PR use pinned state, never branch HEAD/latest.
  assert.match(runtime, /^[0-9a-f]{40}$/);
  assert.equal(runtime, state.runtime_sha, 'Runtime must be the reviewed state SHA');
  return runtime;
}
if (require.main === module) { try { check(); } catch (e) { console.error(e.message); process.exitCode = 1; } }
module.exports = { check, workflowContract, resolveRuntime, resolveRulesSha, assertAppReleaseCoherence, assertPublishedRulesCoherence };
