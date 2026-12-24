'use strict';
// T1457: issuing a new individual permit replaces ONLY a provably stale prior one (other STOP epoch or other runtime), keeps a trace, and fails closed in every other case.
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const P = require(path.join(__dirname, '..', 'api', '_individualPermit.js'));

const NOW = Date.UTC(2026, 11, 24);   // injected instant: nothing reads the wall clock
const iso = (ms) => new Date(ms).toISOString(), DAY = 86400000;
const LIVE = { coachId: 'coach-1', stopEpoch: 29, runtime: { sha: 'b'.repeat(40), deploymentId: 'dpl_NEW' }, nowMs: NOW };
const old = (over) => Object.assign({ ownerId: 'coach-1', revoked: false, status: 'APPROVED', startsAt: iso(NOW + DAY), expiresAt: iso(NOW + 15 * DAY), issuedAt: iso(NOW - 2 * DAY),
  appliedCount: 0, maxApplications: 1, stopEpoch: 28, runtime: { sha: 'a'.repeat(40), deploymentId: 'dpl_OLD' } }, over || {});

test('T1457.a no prior permit, or one that is already closed (revoked, expired, used): nothing blocks and nothing is "superseded"', () => {
  assert.deepEqual(P.priorPermitDecision(null, LIVE), { block: false, supersedes: null });
  for (const o of [{ revoked: true }, { expiresAt: iso(NOW - DAY) }, { appliedCount: 1 }]) assert.deepEqual(P.priorPermitDecision(old(o), LIVE), { block: false, supersedes: null }, JSON.stringify(o));
});

test('T1457.b stale by epoch, by runtime sha or by deployment id: replaced, with a trace that carries no identity', () => {
  for (const o of [{ stopEpoch: 28 }, { runtime: { sha: 'a'.repeat(40), deploymentId: 'dpl_NEW' } }, { stopEpoch: 29, runtime: { sha: 'b'.repeat(40), deploymentId: 'dpl_OLD' } }]) {
    const d = P.priorPermitDecision(old(o), LIVE);
    assert.equal(d.block, false, JSON.stringify(o)); assert.ok(d.supersedes);
    assert.deepEqual(Object.keys(d.supersedes).sort(), ['appliedCount', 'deploymentId', 'expiresAt', 'issuedAt', 'maxApplications', 'runtimeSha', 'startsAt', 'stopEpoch']);
  }
});

test('T1457.c a permit that still matches the live epoch AND runtime keeps blocking', () => {
  assert.deepEqual(P.priorPermitDecision(old({ stopEpoch: 29, runtime: { sha: 'b'.repeat(40), deploymentId: 'dpl_NEW' } }), LIVE), { block: true, supersedes: null });
});

test('T1457.d fails closed: another owner, unreadable epoch, missing runtime', () => {
  for (const o of [{ ownerId: 'coach-2' }, { stopEpoch: undefined }, { stopEpoch: '28' }, { runtime: undefined }, { runtime: { sha: 'a'.repeat(40) } }]) assert.equal(P.priorPermitDecision(old(o), LIVE).block, true, JSON.stringify(o));
});

test('T1457.e both issue paths use the decision (source guard) and neither reintroduces the unconditional refusal', () => {
  const fs = require('node:fs');
  for (const f of ['_individualPermit.js', '_individualLane.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'api', f), 'utf8');
    assert.match(src, /priorPermitDecision\(/, f);
    assert.ok(!/old && old\.revoked === false && Date\.parse|prior && prior\.revoked === false && Date\.parse/.test(src), f + ' must not refuse on "unrevoked" alone');
  }
});
