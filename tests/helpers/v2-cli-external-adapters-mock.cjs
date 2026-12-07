'use strict';
// Emulator-only preload mocking external Vercel, OIDC, and age custody boundaries
// for permanent CLI reproduction of `numeric-cohort-ops.cjs v1-to-v2-transition`.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

assert.ok(
  process.env.FIRESTORE_EMULATOR_HOST && process.env.GCP_PROJECT_ID !== 'vdsen-ecosistema',
  'MOCK_ADAPTERS_EMULATOR_ONLY'
);

const repoRoot = process.cwd();
const A = require(path.join(repoRoot, 'scripts/release/app-live.cjs'));
const RB = require(path.join(repoRoot, 'scripts/release/rollback-readiness.cjs'));
const probeId = require(path.join(repoRoot, 'scripts/pilot/recovery-probe-identity.cjs'));
const custody = require(path.join(repoRoot, 'scripts/pilot/drift-custody.cjs'));
const planSync = require(path.join(repoRoot, 'api/_planActivationSync.js'));

const RUNTIME_SHA = process.env.INPUT_RUNTIME || '94429f0946fa13ab4d5f56362a182ef5068156ca';
const STAGED_HOST = 'vdsen-staged-repro.vercel.app';
const STAGED_DEPLOYMENT_ID = 'dpl_StagedRepro001';
const capturedShardsEnv = {};
const origFetch = globalThis.fetch;
const previousDeployment = 'dpl_PrevProd001';
let alias = previousDeployment;
let job = null;
const state = JSON.parse(fs.readFileSync(path.join(repoRoot, '.release', 'vdsen-client.json'), 'utf8'));

globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.startsWith('https://api.vercel.com/v9/projects/') && s.includes('/env')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        envs: [
          { key: 'AUTONOMOUS_PROGRESSION_ENABLED', value: 'false', type: 'plain', target: ['production'] },
          { key: 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', value: 'false', type: 'plain', target: ['production'] },
        ],
      }),
    };
  }
  if (s.startsWith('https://api.vercel.com/v10/projects/') && s.includes('/promote/')) {
    assert.equal(init.method, 'POST');
    assert.equal(alias, previousDeployment, 'DUPLICATE_PROMOTION');
    job = { jobId: 'synthetic-cli-promote', type: 'promote', fromDeploymentId: alias,
      toDeploymentId: STAGED_DEPLOYMENT_ID, requestedAt: Date.now(), jobStatus: 'succeeded' };
    alias = STAGED_DEPLOYMENT_ID;
    return { ok: true, status: 201 };
  }
  if (s.startsWith('https://api.vercel.com/v13/deployments/')) {
    const id = new URL(s).pathname.split('/').pop();
    return { ok: true, status: 200, json: async () => ({
      id, projectId: state.production_project, teamId: state.vercel_team,
      url: STAGED_HOST, readyState: 'READY', target: 'production', meta: { githubCommitSha: RUNTIME_SHA },
    }) };
  }
  if (s.startsWith('https://api.vercel.com/v4/aliases/')) {
    return { ok: true, status: 200, json: async () => ({ alias: new URL(state.production_origin).hostname, deployment: { id: alias }, projectId: state.production_project }) };
  }
  if (s.includes('/protection-bypass')) {
    return { ok: true, status: 200, json: async () => ({ protectionBypass: {} }) };
  }
  if (s.startsWith('https://api.vercel.com/v9/projects/')) {
    assert.equal(new URL(s).searchParams.get('rollbackInfo'), 'true');
    assert.equal(new URL(s).searchParams.get('teamId'), state.vercel_team);
    return { ok: true, status: 200, json: async () => ({ id: state.production_project,
      accountId: state.vercel_team, lastAliasRequest: job }) };
  }
  if (s.startsWith(`https://${STAGED_HOST}/api/autonomous-progression-trigger`)) {
    const u = new URL(s);
    const cohortId = u.searchParams.get('cohortId');
    const payload = planSync.buildServedCohortProbePayload({
      ...capturedShardsEnv,
      VERCEL_DEPLOYMENT_ID: STAGED_DEPLOYMENT_ID,
      VDSEN_NUMERIC_PILOT_RUNTIME_SHA: RUNTIME_SHA,
    }, cohortId);
    return { ok: true, status: 200, json: async () => payload };
  }
  assert.ok(!s.startsWith('https://api.vercel.com/'), 'UNEXPECTED_VERCEL_ENDPOINT');
  return origFetch(url, init);
};

// Synthetic provider capability used only inside the emulator subprocess.
const promotion = require(path.join(repoRoot, 'scripts/pilot/renewal-promotion.cjs'));
const createHttpProvider = promotion.createVercelRenewalProvider;
promotion.createVercelRenewalProvider = (...args) => {
  const adapter = createHttpProvider(...args);
  return {
    ...adapter,
    async post(type, deploymentId) {
      const response = await adapter.post(type, deploymentId);
      return { ...response, jobId: job.jobId };
    },
    async readJobById(jobId) {
      if (process.env.REPRO_INTERRUPT_AFTER_ALIAS) {
        fs.writeFileSync(process.env.REPRO_INTERRUPT_AFTER_ALIAS, JSON.stringify({ alias, job }));
        process.exit(93);
      }
      return job?.jobId === jobId ? job : null;
    },
  };
};

A.currentApp = async () => alias;
A.deployment = async (s, id) => ({
  projectId: s.production_project,
  teamId: s.vercel_team,
  id: id === STAGED_HOST ? STAGED_DEPLOYMENT_ID : id,
  url: STAGED_HOST,
  readyState: 'READY',
  target: 'production',
  meta: { githubCommitSha: RUNTIME_SHA },
});
A.exportCandidateTree = () => {};
A.verifyExportedTree = () => {};
A.runVercelCli = async (args) => {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-e' && typeof args[i + 1] === 'string') {
      const eq = args[i + 1].indexOf('=');
      if (eq > 0) {
        const k = args[i + 1].slice(0, eq);
        const v = args[i + 1].slice(eq + 1);
        capturedShardsEnv[k] = v;
        if (k.startsWith('VDSEN_NUMERIC_COHORT_')) {
          const bytes = Buffer.byteLength(v, 'utf8');
          assert.ok(bytes < 3900, `${k} exceeded 3900B (${bytes})`);
        }
      }
    }
  }
  if (process.env.REPRO_META_OUT) {
    const shardBytes = Object.entries(capturedShardsEnv)
      .filter(([k]) => k.startsWith('VDSEN_NUMERIC_COHORT_'))
      .map(([k, v]) => ({ name: k, bytes: Buffer.byteLength(v, 'utf8') }));
    fs.writeFileSync(process.env.REPRO_META_OUT, JSON.stringify({ shardBytes, capturedShardsEnv }, null, 2));
  }
  return { code: 0, out: `https://${STAGED_HOST}\n`, err: '' };
};
A.promote = async () => { assert.fail('Legacy promotion path must not be used'); };
A.verifyPublicBytes = async () => new Array(46).fill('ok');
A.revertApp = async (_s, target) => { alias = target; return target; };

RB.verifyReviewedRollback = async () => ({ status: 'PASS', deployment: 'dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP' });
probeId.acquireRecoveryProbeIdentity = async () => 'mock-oidc-jwt-token';
custody.encryptReport = (report, opts) => {
  fs.mkdirSync(opts.directory, { recursive: true });
  const bytes = Buffer.from('MOCK-AGE:' + report.windowsDigest, 'utf8');
  fs.writeFileSync(path.join(opts.directory, 'scoped-plan-drift.json.age'), bytes);
  const ev = {
    schema: 'vdsen-drift-custody-v1',
    status: 'ENCRYPTED',
    coverage: report.coverageStatus,
    recipientSha256: custody.FINGERPRINT,
    ciphertextSha256: createHash('sha256').update(bytes).digest('hex'),
    runId: opts.runId,
    codeSha: opts.codeSha,
  };
  fs.writeFileSync(path.join(opts.directory, 'custody-evidence.json'), JSON.stringify(ev, null, 2));
  return ev;
};
