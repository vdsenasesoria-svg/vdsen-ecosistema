'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { preflight, PROD } = require('../scripts/staging/preflight.cjs');
const E = require('../scripts/build/vdsen-env.cjs');
const clean = { FIREBASE_PROJECT_ID: 'vdsen-ecosistema-staging', PATH: '/bin' };
const STG_URL = 'https://vdsen-ecosistema-staging-t573.vercel.app';

test('T1238 a clean staging context passes', () => { assert.deepEqual(preflight({ env: clean, baseUrl: STG_URL, gcloudProject: 'vdsen-ecosistema-staging' }), { ok: true, blockers: [] }); });
test('T1238 any operational reference to production blocks the run', () => {
  const cases = [
    [{ FIREBASE_PROJECT_ID: 'vdsen-ecosistema' }, 'NON_STAGING_PROJECT:FIREBASE_PROJECT_ID'],
    [{ GCLOUD_PROJECT: 'vdsen-planes' }, 'NON_STAGING_PROJECT:GCLOUD_PROJECT'],
    [{ VERCEL_PROJECT_ID: PROD.vercelProject }, 'PROD_REF:VERCEL_PROJECT_ID'],
    [{ SOME_URL: 'https://run.googleapis.com/v2/projects/vdsen-ecosistema/locations/x/services/y' }, 'PROD_REF_IN_ENV:SOME_URL'],
    [{ X: 'https://svc-1066774387899.us-central1.run.app' }, 'PROD_REF_IN_ENV:X'],
    [{ VDSEN_EXECUTOR_URL: 'vdsen-ecosistema-exec' }, 'PROD_EXECUTOR_REF:VDSEN_EXECUTOR_URL'],
    [{ GOOGLE_APPLICATION_CREDENTIALS: 'C:/k.json' }, 'PERSISTENT_CREDENTIAL_FILE_PRESENT'],
    [{ FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, 'EMULATOR_AND_HOSTED_MIXED'],
  ];
  for (const [add, code] of cases) { const r = preflight({ env: Object.assign({}, clean, add), baseUrl: STG_URL }); assert.ok(r.blockers.includes(code), code + ' in ' + r.blockers.join()); assert.equal(r.ok, false); }
  assert.ok(preflight({ env: clean, baseUrl: 'https://vdsen-ecosistema.vercel.app' }).blockers.includes('BASE_URL_IS_PRODUCTION'));
  assert.ok(preflight({ env: clean, baseUrl: 'https://example.com' }).blockers.includes('BASE_URL_NOT_STAGING'));
  assert.ok(preflight({ env: clean, gcloudProject: 'vdsen-ecosistema' }).blockers.includes('GCLOUD_DEFAULT_PROJECT_NOT_STAGING'));
});
test('T1238 the check inspects the final artifact: a production artifact is refused, a staging one accepted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1238-'));
  const copy = f => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(__dirname, '..', f), path.join(dir, f)); };
  for (const f of [...E.PAGES, 'sw.js', 'manifest.json', 'vercel.json', 'config/environments.json']) copy(f);
  const walk = d => { for (const e of fs.readdirSync(path.join(__dirname, '..', d), { withFileTypes: true })) { const r = d + '/' + e.name; if (e.isDirectory()) walk(r); else if (/\.(js|css|html|json)$/.test(e.name)) copy(r); } };
  walk('assets');
  assert.ok(preflight({ env: clean, artifactDir: dir }).blockers.some(b => /^ARTIFACT:ENV_FILE_ENV_MISMATCH/.test(b)));
  E.applyEnv('staging', dir);
  assert.deepEqual(preflight({ env: clean, artifactDir: dir }), { ok: true, blockers: [] });
});
test('T1238 reports identifiers only, never credential values', () => {
  const r = preflight({ env: Object.assign({}, clean, { GOOGLE_APPLICATION_CREDENTIALS: 'SUPERSECRET-PATH-VALUE' }) });
  assert.ok(!JSON.stringify(r).includes('SUPERSECRET'));
});
