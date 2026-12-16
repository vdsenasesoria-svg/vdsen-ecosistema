'use strict';
// T911: every engine request ends in one fixed word, on both lines, with no identity in the trace.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { resultClassOf } = require('../api/_progressionDiagnostics.js');

test('OB01 each way a request can end has its own word', () => {
  const cases = [
    [{ outcome: 'WINDOW_CLOSED_BEFORE_COMMIT' }, 'EXPIRED'],
    [{ outcome: 'OUT_OF_ALLOWLIST', httpStatus: 202 }, 'NO_AUTHORITY'],
    [{ outcome: 'DISARMED', httpStatus: 202 }, 'NO_AUTHORITY'],
    [{ outcome: 'AUTH_REJECTED', httpStatus: 401 }, 'REJECTED'],
    [{ outcome: 'REQUEST_REJECTED', httpStatus: 400 }, 'REJECTED'],
    [{ outcome: 'PROCESSING_FAILED', httpStatus: 500 }, 'FAILED_RETRYABLE'],
    [{ outcome: 'PLAN_MISMATCH' }, 'NOT_EVALUABLE'],
    [{ outcome: 'MATERIALIZED', created: 2 }, 'NEW_RECOMMENDATION_PENDING'],
    [{ outcome: 'APPLIED', applied: 1 }, 'PERSISTED'],
    [{ outcome: 'MATERIALIZED' }, 'PERSISTED'],
    [{ outcome: 'NO_CHANGE' }, 'NOTHING_NEW'],
  ];
  for (const [trace, expected] of cases) assert.equal(resultClassOf(trace), expected, JSON.stringify(trace));
});

test('OB02 both lines log the word, and the executor joins them by the request reference only', () => {
  const trigger = fs.readFileSync('api/autonomous-progression-trigger.js', 'utf8');
  assert.match(trigger, /out\.resultClass = resultClassOf\(out\)/);
  const server = fs.readFileSync('services/operational-executor/server.cjs', 'utf8');
  const trace = server.slice(server.indexOf('function executionTrace('), server.indexOf('\n}', server.indexOf('function executionTrace(')));
  assert.match(trace, /requestId: REQUEST_ID\.test/);
  assert.doesNotMatch(trace, /clientId|planId|coachId|actorUid|email|idToken/);
  assert.match(server, /\.\.\.executionTrace\(body, execResult\.result\)/);
});
