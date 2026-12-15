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

// The CLI accepts only a roster that matches the committed pin: the reproduction pins the synthetic one, which the
// test seeds as the private copy.
const COMMITTED_PIN = path.join(repoRoot, '.release', 'commercial-roster.pin.json');
const { membershipDigest, PIN_SCHEMA } = require(path.join(repoRoot, 'api/_commercialRosterSource.js'));
const synthetic = require(path.join(repoRoot, 'tests', 'fixtures', 't876-commercial-roster-synthetic.json'));
const syntheticPin = JSON.stringify({ schema: PIN_SCHEMA, firebaseProject: synthetic.firebaseProject,
  activeCount: synthetic.activeUids.length, inactiveCount: synthetic.inactiveUids.length, membershipDigest: membershipDigest(synthetic) });
const readFileSync = fs.readFileSync;
fs.readFileSync = (file, ...rest) => (typeof file === 'string' && path.resolve(file) === COMMITTED_PIN
  ? syntheticPin : readFileSync.call(fs, file, ...rest));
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
  if (s.startsWith('https://api.vercel.com/v13/deployments/')) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        id: STAGED_DEPLOYMENT_ID,
        url: STAGED_HOST,
        readyState: 'READY',
        target: 'production',
        meta: { githubCommitSha: RUNTIME_SHA },
      }),
    };
  }
  if (s.startsWith('https://api.vercel.com/v9/projects/') || s.includes('/protection-bypass')) {
    return { ok: true, status: 200, json: async () => ({ protectionBypass: {} }) };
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
  return origFetch(url, init);
};

A.currentApp = async () => 'dpl_PrevProd001';
A.deployment = async (_s, id) => ({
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
A.promote = async () => { A.currentApp = async () => STAGED_DEPLOYMENT_ID; };
A.verifyPublicBytes = async () => new Array(46).fill('ok');
A.revertApp = async (_s, target) => { A.currentApp = async () => target; return target; };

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
