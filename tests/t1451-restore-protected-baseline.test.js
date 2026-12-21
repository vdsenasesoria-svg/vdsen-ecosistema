'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  latestBaseline, validateIdentity, assertTargetEligible, assertCurrentIsNewerCanonical, restoreProtectedBaseline,
} = require('../scripts/release/restore-protected-baseline.cjs');
const evidence = require('../scripts/pilot/closed-v2-recovery-evidence.cjs');

const BASE = latestBaseline();
const LIVE = 'dpl_D1NPiZFpGN8iDQpyHwrRQhqDbBZN';
const LIVE_SHA = '525b87f8aabc4e9f6c19c8e643d9b7027d693da2';
const PROJECT = 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN';
const TEAM = 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8';

const state = (o = {}) => ({ production_project: PROJECT, vercel_team: TEAM, production_origin: 'https://vdsen-ecosistema.vercel.app', numeric_apply_enabled: false, ...o });
const target = (o = {}) => ({ id: BASE.deployment, projectId: PROJECT, teamId: TEAM, readyState: 'READY', target: 'production', createdAt: 1000, meta: { githubCommitSha: BASE.runtimeSha }, ...o });
const live = (o = {}) => ({ id: LIVE, projectId: PROJECT, teamId: TEAM, readyState: 'READY', target: 'production', createdAt: 2000, source: 'redeploy',
  meta: { githubCommitSha: LIVE_SHA, githubCommitRef: 'codex/client-app-next', githubCommitOrg: 'vdsenasesoria-svg', githubRepo: 'vdsen-ecosistema' }, ...o });
// Ancestry oracle: baseline -> live commit -> HEAD.
const lineage = (a, d) => (a === BASE.runtimeSha && d === LIVE_SHA) || (a === LIVE_SHA && d === 'HEAD');
const env = (o = {}) => ({ CLIENT_APP_RELEASE_ENABLED: 'true', TARGET_DEPLOYMENT: BASE.deployment, EXPECTED_CURRENT_DEPLOYMENT: LIVE, GITHUB_RUN_ID: '1', ...o });

function harness(over = {}) {
  const h = { alias: LIVE, reverted: null, written: null, bytesFor: null };
  h.opts = {
    state: state(), env: env(), isAncestor: lineage,
    currentApp: async () => h.alias,
    deployment: async (_s, id) => (id === LIVE ? live() : target()),
    revertApp: async (_s, id) => { h.reverted = id; h.alias = id; },
    surface: () => ['vdsen-cliente.html', 'vdsen-coach.html'],
    verifyPublicBytes: async (_s, sha, paths) => { h.bytesFor = sha; return paths; },
    writeResult: (r) => { h.written = r; },
    ...over,
  };
  return h;
}

test('T1451.R1 target is the latest protected recovery baseline only', () => {
  const list = evidence.PROTECTED_RECOVERY_BASELINES;
  assert.equal(BASE, list[list.length - 1]);
  assert.equal(BASE.rollbackSafe, true);
});

test('T1451.R2 restores the alias to the baseline and verifies bytes at the baseline commit', async () => {
  const h = harness();
  const r = await restoreProtectedBaseline(h.opts);
  assert.equal(h.reverted, BASE.deployment);
  assert.equal(h.bytesFor, BASE.runtimeSha);
  assert.equal(r.status, 'RESTORED_AND_VERIFIED');
  assert.equal(r.alias_before, LIVE);
  assert.equal(r.alias_after, BASE.deployment);
  assert.equal(r.verified_public_paths_count, 2);
  assert.equal(r.firestore_mutated, false);
  assert.equal(r.numeric_apply_enabled, false);
  assert.equal(r.new_deployment_created, false);
  assert.equal(h.written.status, 'RESTORED_AND_VERIFIED');
});

test('T1451.R3 refuses any target that is not the latest protected baseline', async () => {
  for (const t of ['dpl_8A6T9EkMNThqwjYeLZGt2xcetoK8', 'dpl_SomethingElse123', '']) {
    const h = harness({ env: env({ TARGET_DEPLOYMENT: t }) });
    await assert.rejects(() => restoreProtectedBaseline(h.opts), /TARGET_INPUT_MISMATCH/);
    assert.equal(h.reverted, null);
  }
});

test('T1451.R4 refuses when the alias is already on the target or the expected current is invalid', async () => {
  let h = harness({ env: env({ EXPECTED_CURRENT_DEPLOYMENT: BASE.deployment }) });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /ALIAS_ALREADY_ON_TARGET/);
  h = harness({ env: env({ EXPECTED_CURRENT_DEPLOYMENT: 'not-a-deployment' }) });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /EXPECTED_CURRENT_INPUT_INVALID/);
  assert.equal(h.reverted, null);
});

test('T1451.R5 refuses when the live alias is not the expected deployment or changes concurrently', async () => {
  let h = harness({ currentApp: async () => 'dpl_OtherLive123' });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /LIVE_ALIAS_MISMATCH_BEFORE/);
  let calls = 0;
  h = harness({ currentApp: async () => (++calls <= 1 ? LIVE : 'dpl_Concurrent123') });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /CONCURRENT_ALIAS_CHANGE/);
  assert.equal(h.reverted, null);
});

test('T1451.R6 refuses to overwrite a deployment that is not a newer canonical one', () => {
  const t = assertTargetEligible(target(), BASE, state());
  const run = (dep, anc = lineage) => assertCurrentIsNewerCanonical(dep, LIVE, BASE, t, state(), anc);
  assert.equal(run(live()).githubCommitSha, LIVE_SHA);
  assert.throws(() => run(live({ meta: { ...live().meta, githubCommitRef: 'main' } })), /REFUSING_OVERWRITE_NON_CANONICAL_DEPLOYMENT/);
  assert.throws(() => run(live({ meta: { ...live().meta, githubCommitRef: undefined } })), /REFUSING_OVERWRITE_NON_CANONICAL_DEPLOYMENT/);
  assert.throws(() => run(live(), () => false), /REFUSING_OVERWRITE_NOT_NEWER_THAN_BASELINE/);
  assert.throws(() => run(live(), (a, d) => a === BASE.runtimeSha && d === LIVE_SHA), /REFUSING_OVERWRITE_COMMIT_NOT_IN_CANONICAL/);
  assert.throws(() => run(live({ createdAt: 500 })), /CURRENT_MUST_POSTDATE_BASELINE/);
  assert.throws(() => run(live({ meta: { ...live().meta, githubCommitSha: BASE.runtimeSha } })), /CURRENT_ALREADY_BASELINE_COMMIT/);
  assert.throws(() => run(live({ readyState: 'ERROR' })), /CURRENT_DEPLOYMENT_NOT_READY/);
  assert.throws(() => run(live({ target: 'preview' })), /CURRENT_DEPLOYMENT_NOT_PRODUCTION/);
  assert.throws(() => run(live({ projectId: 'prj_other' })), /CURRENT_PROJECT_MISMATCH/);
  assert.throws(() => run(live({ meta: { ...live().meta, githubCommitSha: 'zz' } })), /CURRENT_COMMIT_SHA_INVALID/);
});

test('T1451.R7 refuses an ineligible target deployment', () => {
  assert.throws(() => assertTargetEligible(target({ readyState: 'ERROR' }), BASE, state()), /TARGET_NOT_READY/);
  assert.throws(() => assertTargetEligible(target({ meta: { githubCommitSha: '0'.repeat(40) } }), BASE, state()), /TARGET_RUNTIME_SHA_MISMATCH/);
  assert.throws(() => assertTargetEligible(target({ id: 'dpl_Other' }), BASE, state()), /TARGET_DEPLOYMENT_ID_MISMATCH/);
  assert.throws(() => assertTargetEligible(target({ target: 'preview' }), BASE, state()), /TARGET_NOT_PRODUCTION/);
});

test('T1451.R8 refuses wrong identity, Numeric Apply on, and a disabled release switch', async () => {
  assert.throws(() => validateIdentity(state({ production_project: 'prj_other' })), /PROJECT_IDENTITY_MISMATCH/);
  assert.throws(() => validateIdentity(state({ vercel_team: 'team_other' })), /TEAM_IDENTITY_MISMATCH/);
  assert.throws(() => validateIdentity(state({ numeric_apply_enabled: true })), /NUMERIC_APPLY_MUST_BE_FALSE/);
  const h = harness({ env: env({ CLIENT_APP_RELEASE_ENABLED: 'false' }) });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /CLIENT_APP_RELEASE_ENABLED_NOT_TRUE/);
  assert.equal(h.reverted, null);
});

test('T1451.R9 reports failure (and keeps the evidence) when the alias does not converge or bytes are unverified', async () => {
  let h = harness({ revertApp: async () => { /* alias stays on LIVE */ } });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /ALIAS_DID_NOT_CONVERGE_TO_TARGET/);
  assert.equal(h.written.status, 'RESTORE_FAILED');
  assert.equal(h.written.mutation_attempted, true);
  h = harness({ verifyPublicBytes: async () => [] });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /BASELINE_BYTES_UNVERIFIED/);
  assert.equal(h.written.status, 'RESTORE_FAILED');
  h = harness({ surface: () => [] });
  await assert.rejects(() => restoreProtectedBaseline(h.opts), /BASELINE_SURFACE_EMPTY/);
  assert.equal(h.reverted, null);
});

test('T1451.R10 workflow wiring: mode input, protected-baseline step, no Firestore or Google credentials', () => {
  const yml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'vdsen-alias-restore.yml'), 'utf8');
  assert.match(yml, /mode:\n\s+description: 'Restoration mode'\n\s+required: false\n\s+default: 't782-off-baseline'\n\s+type: choice/);
  assert.match(yml, /- t782-off-baseline\n\s+- protected-baseline/);
  assert.match(yml, /if: inputs\.mode != 'protected-baseline'\n\s+run: node scripts\/release\/restore-prod-alias\.cjs/);
  assert.match(yml, /if: inputs\.mode == 'protected-baseline'\n\s+run: node scripts\/release\/restore-protected-baseline\.cjs/);
  assert.match(yml, /github\.ref == 'refs\/heads\/codex\/client-app-next'/);
  assert.match(yml, /environment: Production/);
  assert.match(yml, /fetch-depth: 0/);
  assert.doesNotMatch(yml.replace(/^\s*#.*$/gm, ''), /GOOGLE_ACCESS_TOKEN|id-token|google-github-actions|GCP_|FIRESTORE/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'release', 'restore-protected-baseline.cjs'), 'utf8');
  assert.doesNotMatch(src, /firestore\.googleapis|firebase-admin|GOOGLE_ACCESS_TOKEN/i);
});
