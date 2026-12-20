'use strict';
// T1238 — mandatory preflight for ANY synthetic hosted/staging run. It refuses when something operational points at production.
// Pure function over (env, baseUrl, artifact dir); prints only identifiers, never values of credentials.
const fs = require('node:fs');
const path = require('node:path');
const E = require('../build/vdsen-env.cjs');
const PROD = {
  project: 'vdsen-ecosistema', number: '1066774387899', vercelProject: 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN',
  hosts: ['vdsen-ecosistema.vercel.app', 'vdsen-ecosistema.firebaseapp.com', 'vdsen-ecosistema.web.app'],
};
const STAGING = { project: 'vdsen-ecosistema-staging', number: '436059785391', vercelProject: E.STAGING_VERCEL_PROJECT_ID, hostRx: /^vdsen-ecosistema-staging-t573(?:-[a-z0-9-]+)?\.vercel\.app$|^localhost$|^127\.0\.0\.1$/ };
const PROJECT_VARS = ['FIREBASE_PROJECT_ID', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCP_PROJECT', 'CLOUDSDK_CORE_PROJECT', 'VERCEL_PROJECT_ID'];
const bareProd = new RegExp('(?<![\\w-])' + PROD.project + '(?![\\w-])');

function preflight({ env = process.env, baseUrl, artifactDir, gcloudProject } = {}) {
  const blockers = [];
  for (const k of PROJECT_VARS) {
    const v = env[k]; if (!v) continue;
    if (k === 'VERCEL_PROJECT_ID') { if (v === PROD.vercelProject) blockers.push('PROD_REF:' + k); continue; }
    if (v !== STAGING.project) blockers.push('NON_STAGING_PROJECT:' + k);
  }
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string' || !v) continue;
    if (v.includes(PROD.number) || v.includes(PROD.vercelProject) || PROD.hosts.some(h => v.includes(h))) blockers.push('PROD_REF_IN_ENV:' + k);
    else if (/^(?:https?:\/\/|projects\/)/.test(v) && bareProd.test(v)) blockers.push('PROD_REF_IN_ENV:' + k);
    if (/^(?:VDSEN_.*(?:EXECUTOR|URL|PROJECT)|.*_EXECUTOR_.*)$/.test(k) && v.includes(PROD.project) && !v.includes(STAGING.project)) blockers.push('PROD_EXECUTOR_REF:' + k);
  }
  const gac = env.GOOGLE_APPLICATION_CREDENTIALS;
  if (gac) blockers.push('PERSISTENT_CREDENTIAL_FILE_PRESENT'); // staging uses short-lived federation; a key file is never expected
  if (env.FIRESTORE_EMULATOR_HOST && baseUrl) blockers.push('EMULATOR_AND_HOSTED_MIXED');
  if (gcloudProject && gcloudProject !== STAGING.project) blockers.push('GCLOUD_DEFAULT_PROJECT_NOT_STAGING');
  if (baseUrl) {
    let host = null; try { host = new URL(baseUrl).hostname; } catch (_) { blockers.push('BASE_URL_INVALID'); }
    if (host && PROD.hosts.includes(host)) blockers.push('BASE_URL_IS_PRODUCTION');
    else if (host && !STAGING.hostRx.test(host)) blockers.push('BASE_URL_NOT_STAGING');
  }
  if (artifactDir) for (const p of E.verifyArtifact('staging', artifactDir)) blockers.push('ARTIFACT:' + p);
  return { ok: blockers.length === 0, blockers: [...new Set(blockers)] };
}
module.exports = { preflight, PROD, STAGING };
if (require.main === module) {
  const args = process.argv.slice(2), get = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const r = preflight({ baseUrl: get('--base-url'), artifactDir: get('--artifact'), gcloudProject: get('--gcloud-project') });
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 1);
}
