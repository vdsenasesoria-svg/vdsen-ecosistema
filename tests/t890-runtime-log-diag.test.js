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
  const requestId = 'b47116ec-8ced-4e09-82f8-7fc56e537ab9';
  const trig = JSON.stringify({ event: 'VDSEN_PROGRESSION_TRIGGER', requestId, httpStatus: 500, authentication: 'VERIFIED', processingEnabled: true, numericApplyEnabled: true, outcome: 'PROCESSING_FAILED', created: 0, applied: 0, consumed: 0, errorCategory: 'PROCESSING' });
  const out = D.summarizeRuntimeLogs([
    { requestPath: '/api/autonomous-progression-trigger?x=1', responseStatusCode: 500, message: trig, level: 'info' },
    { requestPath: '/api/plan-activation-sync?private=hidden', responseStatusCode: 409, level: 'info',
      message: JSON.stringify({ event: 'VDSEN_PLAN_ACTIVATION_SYNC', requestId: 'user-supplied-id', httpStatus: 409, errorCategory: 'PERMISSION_DENIED', uid: 'private-client' }) },
    { requestPath: '/other', responseStatusCode: 200, level: 'info',
      message: '{"event":"VDSEN_PROGRESSION_TRIGGER","event":"private-event","httpStatus":500}' },
    { requestPath: '/other', responseStatusCode: 200, level: 'info', message: 'ok' },
    { requestPath: '/z', level: 'error', message: 'TypeError: x at api/a.js:1 mail a@b.com' },
  ]);
  assert.equal(out.length, 3);
  assert.equal(out[0].structuredTrigger.errorCategory, 'PROCESSING');
  assert.equal(out[0].structuredTrigger.requestId, requestId);
  assert.equal(out[1].structuredTrigger.requestId, null);
  assert.equal(out[1].structuredTrigger.errorCategory, 'PERMISSION_DENIED');
  assert.equal(out[1].structuredTrigger.httpStatus, 409);
  assert.ok(!/a@b\.com|x=1|private-client|hidden|user-supplied-id|private-event/.test(JSON.stringify(out)));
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


test('log collector preserves valid failure stages and UUIDs while dropping injected stages', () => {
  const requestId = 'b47116ec-8ced-4e09-82f8-7fc56e537ab9';
  const stages = ['MATERIALIZATION', 'APPLICATION', 'CONSUMPTION', 'constructor', 'private training data'];
  const out = D.summarizeRuntimeLogs(stages.map(failureStage => ({
    requestPath: '/api/autonomous-progression-trigger',
    message: 'function log: ' + JSON.stringify({ event: 'VDSEN_PROGRESSION_TRIGGER', httpStatus: 500,
      requestId, failureStage, errorCategory: 'PERMISSION_DENIED' }),
  })));
  assert.deepEqual(out.map(row => row.structuredTrigger.failureStage), [...stages.slice(0, 3), undefined, undefined]);
  assert.ok(out.every(row => row.structuredTrigger.requestId === requestId));
  assert.doesNotMatch(JSON.stringify(out), /constructor|private training data/);
});
