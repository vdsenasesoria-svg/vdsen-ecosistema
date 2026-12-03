'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { probe, collectDriftAndProjectEvidence, state } = require('../scripts/release/app-diagnostics.cjs');

test('an HTTP diagnostic error cannot consume or emit private response data', async () => {
  const original = global.fetch;
  let read = false;
  global.fetch = async () => ({ ok: false, status: 404,
    text: async () => { read = true; return 'private-response'; } });
  try {
    const result = await probe('reviewed rollback', 'https://example.invalid/private-resource', 'private-credential');
    assert.equal(result.status, 404);
    assert.equal(result.detail, 'error-body-withheld');
    assert.equal(read, false);
    for (const privateText of ['private-response', 'private-resource', 'private-credential']) {
      assert.ok(!JSON.stringify(result).includes(privateText));
    }
  } finally { global.fetch = original; }
});

test('a diagnostic transport exception cannot emit request or credential material', async () => {
  const original = global.fetch;
  global.fetch = async () => { throw new Error('private-credential at https://example.invalid/private-resource'); };
  try {
    const result = await probe('reviewed rollback', 'https://example.invalid/private-resource', 'private-credential');
    assert.equal(result.status, 'NETWORK');
    assert.equal(result.detail, 'transport-error');
    assert.ok(!JSON.stringify(result).includes('private-credential'));
    assert.ok(!JSON.stringify(result).includes('private-resource'));
  } finally { global.fetch = original; }
});

test('collectDriftAndProjectEvidence builds valid /v7/deployments query with &teamId= and returns live_production_deployments', async () => {
  const s = state();
  const seenUrls = [];
  const fakeFetch = async (url) => {
    seenUrls.push(url);
    if (url.includes('/v4/aliases/')) return { status: 200, json: async () => ({ alias: 'vdsen-ecosistema.vercel.app', projectId: s.production_project, deployment: { id: s.production_deployment } }) };
    if (url.includes('/v13/deployments/')) return { status: 200, json: async () => ({ id: s.production_deployment, projectId: s.production_project, readyState: 'READY', target: 'production', meta: { githubCommitSha: s.runtime_sha } }) };
    if (url.includes('/v7/deployments')) return { status: 200, json: async () => ({ deployments: [{ id: s.production_deployment, readyState: 'READY', target: 'production', meta: { githubCommitSha: s.runtime_sha }, createdAt: 1796000000000 }] }) };
    if (url.includes('/v9/projects/')) return { status: 200, json: async () => ({ id: s.production_project, accountId: s.vercel_team }) };
    return { status: 404 };
  };
  const out = await collectDriftAndProjectEvidence(s, 'private-credential', { fetch: fakeFetch });
  const v7Url = seenUrls.find(u => u.includes('/v7/deployments'));
  assert.ok(v7Url, 'must call /v7/deployments');
  assert.equal((v7Url.match(/\?/g) || []).length, 1, 'v7 URL must contain exactly one ?');
  assert.ok(v7Url.includes('&teamId=' + encodeURIComponent(s.vercel_team)), 'v7 URL must append &teamId=');
  assert.ok(Array.isArray(out.live_production_deployments) && out.live_production_deployments.length === 1);
  assert.equal(out.live_production_deployments[0].id, s.production_deployment);
});
