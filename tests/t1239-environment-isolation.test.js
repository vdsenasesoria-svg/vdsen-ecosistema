'use strict';
// T1239–T1242 — the client environment is decided by the BUILD and verified on the final artifact; nothing the browser can change selects the project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const E = require('../scripts/build/vdsen-env.cjs');
const REPO = path.join(__dirname, '..');

// A throwaway copy of exactly the files the verifier looks at.
function artifact(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1239-'));
  const copy = f => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(REPO, f), path.join(dir, f)); };
  for (const f of [...E.PAGES, 'sw.js', 'manifest.json', 'vercel.json', 'config/environments.json']) copy(f);
  const walk = d => { for (const e of fs.readdirSync(path.join(REPO, d), { withFileTypes: true })) { const r = d + '/' + e.name; if (e.isDirectory()) walk(r); else if (/\.(js|css|html|json)$/.test(e.name)) copy(r); } };
  walk('assets');
  E.applyEnv(env, dir);
  return dir;
}
const mut = (dir, f, fn) => { const p = path.join(dir, f); fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8'))); };
function runEnvFile(text, doc) {
  const ctx = { self: null, document: doc || { addEventListener() {}, documentElement: {}, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} }, title: 'T' } };
  ctx.self = ctx; vm.runInNewContext(text, ctx);
  return ctx;
}

test('T1239.1 the committed tree is a consistent PRODUCTION artifact and keeps its authorized config', () => {
  assert.deepEqual(E.verifyArtifact('production', REPO), []);
  assert.equal(E.readEnvFile(REPO).cfg.firebase.projectId, 'vdsen-ecosistema');
});
test('T1239.2 a staging build artifact is consistent, uses only staging identifiers and shows the test-environment marker', () => {
  const dir = artifact('staging');
  assert.deepEqual(E.verifyArtifact('staging', dir), []);
  const txt = fs.readFileSync(path.join(dir, E.ENV_FILE), 'utf8');
  assert.ok(txt.includes('vdsen-ecosistema-staging') && !txt.includes('1066774387899') && txt.includes('ENTORNO DE PRUEBAS'));
  for (const p of E.PAGES) { const s = fs.readFileSync(path.join(dir, p), 'utf8'); assert.ok(!s.includes('1066774387899') && !/projectId:\s*"vdsen-ecosistema"/.test(s), p); }
});
test('T1239.3 missing, incomplete, wrong-project and contradictory configuration are refused', () => {
  const dir = artifact('staging');
  const envs = JSON.parse(fs.readFileSync(path.join(dir, 'config/environments.json'), 'utf8'));
  // absent file
  fs.unlinkSync(path.join(dir, E.ENV_FILE)); assert.ok(E.verifyArtifact('staging', dir).includes('ENV_FILE_ABSENT'));
  // incomplete catalog entry
  const inc = JSON.parse(JSON.stringify(envs)); delete inc.staging.firebase.apiKey;
  assert.throws(() => { fs.writeFileSync(path.join(dir, 'config/environments.json'), JSON.stringify(inc)); E.applyEnv('staging', dir); }, /ENV_CONFIG_INVALID.*CONFIG_INCOMPLETE:apiKey/);
  // wrong project under the staging name
  const wrong = JSON.parse(JSON.stringify(envs)); wrong.staging.firebase = Object.assign({}, envs.production.firebase);
  fs.writeFileSync(path.join(dir, 'config/environments.json'), JSON.stringify(wrong));
  assert.throws(() => E.applyEnv('staging', dir), /PROJECT_MISMATCH:staging/);
  // contradictory: authDomain of the other project
  const contra = JSON.parse(JSON.stringify(envs)); contra.staging.firebase.authDomain = envs.production.firebase.authDomain;
  fs.writeFileSync(path.join(dir, 'config/environments.json'), JSON.stringify(contra));
  assert.throws(() => E.applyEnv('staging', dir), /AUTH_DOMAIN_MISMATCH/);
  assert.throws(() => E.applyEnv('qa', dir), /UNKNOWN_ENV/);
});
test('T1239.4 mixed artifacts are caught: production file with staging claim, staging file with a production page, literal config, missing precache', () => {
  const prod = artifact('production');
  assert.ok(E.verifyArtifact('staging', prod).some(p => /ENV_FILE_ENV_MISMATCH/.test(p)), 'production artifact cannot pass as staging');
  const stg = artifact('staging');
  assert.ok(E.verifyArtifact('production', stg).some(p => /ENV_FILE_ENV_MISMATCH/.test(p)), 'staging artifact cannot pass as production');
  mut(stg, 'vdsen-cliente.html', s => s.replace('window.VDSEN_ENV.firebase;', '{ apiKey: "AIzaSyBlOmyQEDjjpCxkm7UBqnMJDyqV3NLnCNI", projectId: "vdsen-ecosistema" };'));
  const p = E.verifyArtifact('staging', stg);
  assert.ok(p.some(x => /LITERAL_FIREBASE_CONFIG:vdsen-cliente/.test(x)) && p.some(x => /OTHER_ENV_REFERENCE:vdsen-cliente/.test(x)) && p.some(x => /PAGE_DOES_NOT_USE_ENV:vdsen-cliente/.test(x)), p.join(' '));
  const noPre = artifact('staging'); mut(noPre, 'sw.js', s => s.replace("  '/assets/vdsen-env.js',\n", ''));
  assert.ok(E.verifyArtifact('staging', noPre).includes('ENV_NOT_IN_PRECACHE'));
  const late = artifact('staging'); mut(late, 'ficha-publica.html', s => s.replace('<script src="/assets/vdsen-env.js"></script>\n', '').replace('<script type="module">', '<script type="module">\n').replace(/$/, '<script src="/assets/vdsen-env.js"></script>'));
  assert.ok(E.verifyArtifact('staging', late).some(x => /ENV_SCRIPT_(AFTER_MODULE|MISSING):ficha-publica/.test(x)));
});
test('T1239.5 a staging route/flag accidentally present in a production artifact is caught', () => {
  const dir = artifact('production');
  mut(dir, 'vercel.json', s => s.replace('{', '{ "env": { "VDSEN_STAGING_AUTHORITY_ROUTES": "true" },'));
  assert.ok(E.verifyArtifact('production', dir).includes('STAGING_FLAG_IN_PRODUCTION_VERCEL_JSON'));
});
test('T1239.6 the staging build command refuses to run outside the isolated staging Vercel project or with contradictory variables', () => {
  const dir = artifact('production');
  assert.throws(() => E.stagingBuild({}, dir), /VDSEN_TARGET_ENV/);
  assert.throws(() => E.stagingBuild({ VDSEN_TARGET_ENV: 'staging', VERCEL_PROJECT_ID: 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN' }, dir), /isolated staging/);
  assert.throws(() => E.stagingBuild({ VDSEN_TARGET_ENV: 'staging', VERCEL_PROJECT_ID: E.STAGING_VERCEL_PROJECT_ID, FIREBASE_PROJECT_ID: 'vdsen-ecosistema' }, dir), /FIREBASE_PROJECT_ID/);
  assert.deepEqual(E.stagingBuild({ VDSEN_TARGET_ENV: 'staging', VERCEL_PROJECT_ID: E.STAGING_VERCEL_PROJECT_ID }, dir), { env: 'staging', project: 'vdsen-ecosistema-staging' });
  assert.equal(E.readEnvFile(dir).cfg.env, 'staging');
});
test('T1239.7 at runtime the env file stops the app on tampering and never falls back to production; the config is read-only', () => {
  const good = E.renderEnvFile('staging', REPO);
  const ctx = runEnvFile(good);
  assert.equal(ctx.VDSEN_ENV.env, 'staging');
  assert.equal(Object.isFrozen(ctx.VDSEN_ENV.firebase), true);
  assert.throws(() => { 'use strict'; ctx.VDSEN_ENV = { env: 'production' }; }, TypeError); assert.equal(ctx.VDSEN_ENV.env, 'staging', 'cannot be reassigned by page code');
  // project swapped inside a staging-labelled file
  const swapped = good.replace(/"projectId":"vdsen-ecosistema-staging"/, '"projectId":"vdsen-ecosistema"');
  assert.throws(() => runEnvFile(swapped), /VDSEN_ENV_PROJECT_MISMATCH/);
  const noCfg = good.replace(/\/\*ENV-JSON-START\*\/.*\/\*ENV-JSON-END\*\//, 'null');
  assert.throws(() => runEnvFile(noCfg), /VDSEN_ENV_CONFIG_ABSENT/);
  // nothing in the file reads hostname, URL parameters or storage
  assert.ok(!/location|localStorage|sessionStorage|URLSearchParams|hostname/.test(good));
});
test('T1239.8 old PWA / cache: the env file is network-first (never pinned by an old cache while online) and the service worker deletes other-build caches on activation', () => {
  const sw = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
  assert.ok(sw.includes("'/assets/vdsen-env.js'"));
  assert.match(sw, /keys\.filter\(k => k !== CACHE\)\.map\(k => caches\.delete\(k\)\)/);
  assert.match(sw, /HTML propio → network-first/);
});
