'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../scripts/release/vercel-runtime-log-diag.cjs');

test('env-key summary never exposes values', () => {
  const envs = [
    { key: 'VDSEN_SINGLE_COACH_DYNAMIC_COHORTS', value: 'SECRET-VALUE-1', type: 'plain', target: ['production'] },
    { key: 'FIREBASE_PRIVATE_KEY', value: 'PRIVATE-KEY-VALUE', type: 'encrypted', target: ['production'] },
    { key: 'CRON_SECRET', value: 'cron-val', type: 'encrypted', target: ['preview'] },
  ];
  const r = D.summarizeProjectEnvKeys(envs, { project: 'p', team: 't' });
  const s = JSON.stringify(r);
  assert.ok(!/SECRET-VALUE-1|PRIVATE-KEY-VALUE|cron-val/.test(s));
  assert.deepEqual(r.keys.VDSEN_SINGLE_COACH_DYNAMIC_COHORTS, { presentInProduction: true, type: 'plain' });
  assert.deepEqual(r.keys.FIREBASE_PRIVATE_KEY, { presentInProduction: true, type: 'encrypted' });
  assert.deepEqual(r.keys.CRON_SECRET, { presentInProduction: false, type: null });
});

test('redaction scrubs tokens, jwt, email, phone, query and ids but keeps error classes', () => {
  const raw = 'Bearer abc.def GET /x?uid=Zabcdefghijklmnopqrst123 user a@b.com +52 221 712 2098 eyJabc.def.ghi uid Zabcdefghijklmnopqrst123 FUNCTION_INVOCATION_FAILED at api/_autonomousProgression.js:123';
  const r = D.redactLogLine(raw);
  assert.ok(!/abc\.def|a@b\.com|712 2098|eyJabc|Zabcdefghijklmnopqrst123|uid=/.test(r), r);
  assert.match(r, /FUNCTION_INVOCATION_FAILED/);
  assert.match(r, /api\/_autonomousProgression\.js:123/);
});

test('log summary keeps structured trigger fields and filters unrelated entries', () => {
  const trig = JSON.stringify({ event: 'VDSEN_PROGRESSION_TRIGGER', requestId: 'r1', httpStatus: 500, authentication: 'VERIFIED', processingEnabled: true, numericApplyEnabled: true, outcome: 'PROCESSING_FAILED', created: 0, applied: 0, consumed: 0, errorCategory: 'PROCESSING' });
  const out = D.summarizeRuntimeLogs([
    { requestPath: '/api/autonomous-progression-trigger?x=1', responseStatusCode: 500, message: trig, level: 'info' },
    { requestPath: '/other', responseStatusCode: 200, level: 'info', message: 'ok' },
    { requestPath: '/z', level: 'error', message: 'TypeError: x at api/a.js:1 mail a@b.com' },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].structuredTrigger.errorCategory, 'PROCESSING');
  assert.ok(!('requestId' in out[0].structuredTrigger));
  assert.ok(!/a@b\.com|x=1/.test(JSON.stringify(out)));
});

test('collect rejects invalid deployment id and tolerates aborted stream', async () => {
  await assert.rejects(D.collectRuntimeLogDiagnostics({ token: 't', projectId: 'p', teamId: 't', deploymentId: 'bad', fetcher: async () => ({}) }), /DIAG_DEPLOYMENT_ID_INVALID/);
  const ndjson = JSON.stringify({ requestPath: '/api/autonomous-progression-trigger', responseStatusCode: 500, level: 'error', message: 'boom' }) + '\n{"partial';
  const fetcher = async (url) => {
    if (url.includes('/v9/projects')) return { status: 200, json: async () => ({ envs: [] }) };
    if (url.includes('/v13/deployments')) return { status: 200, json: async () => ({ id: 'dpl_x', readyState: 'READY', target: 'production', meta: { githubCommitSha: 'a' } }) };
    return { status: 200, body: (async function* () { yield ndjson; })() };
  };
  const r = await D.collectRuntimeLogDiagnostics({ token: 't', projectId: 'p', teamId: 't', deploymentId: 'dpl_x1', fetcher, timeoutMs: 200 });
  assert.equal(r.logsHttpStatus, 200);
  assert.equal(r.matchedCount, 1);
  assert.equal(r.deployment.readyState, 'READY');
});
