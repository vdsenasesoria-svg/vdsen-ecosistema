'use strict';
// T899: one random request id joins the diagnostic log line, the response and the recommendation the request creates.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const handlerModule = require('../api/autonomous-progression-trigger.js');

test('CT01 the executor receives as cause the same id that is logged and returned, and nothing personal is logged', async () => {
  const sent = [], lines = [], headers = {};
  const handler = handlerModule.makeHandler({ enabled: true, numericApplyEnabled: false, log: (l) => lines.push(l),
    verifyIdToken: async () => ({ uid: 'synthetic-athlete' }), db: {},
    operationalExecutorClient: { execute: async (r) => { sent.push(r); return { ok: true, confirmed: true, result: { status: 'NO_CHANGE', created: [] } }; } } });
  const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, status: () => ({ json: () => null }) };
  await handler({ method: 'POST', headers: { authorization: 'Bearer synthetic' }, body: { planId: 'synthetic-plan' }, query: {} }, res);
  const id = headers['x-vdsen-progression-request-id'];
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(sent[0].verb, 'materialize-progression');
  assert.equal(sent[0].payload.causeRef, id);
  assert.equal(JSON.parse(lines[0]).requestId, id);
  assert.doesNotMatch(lines.join(), /synthetic-athlete|synthetic-plan/);
});

test('CT02 the protected executor hands the cause to materialization, which accepts only a request id', () => {
  assert.match(fs.readFileSync('scripts/pilot/isolated-operational-executor.cjs', 'utf8'), /causeRef: request\.causeRef,/);
  const engine = fs.readFileSync('api/_autonomousProgression.js', 'utf8');
  const pattern = new RegExp(/opts\.causeRef === 'string' && \/(.+?)\/\.test/.exec(engine)[1]);
  assert.ok(pattern.test('11111111-2222-4333-8444-555555555555'));
  for (const bad of ['synthetic-athlete', 'a@example.com', '11111111-2222-4333-8444-555555555555x', '']) assert.ok(!pattern.test(bad), bad);
});
