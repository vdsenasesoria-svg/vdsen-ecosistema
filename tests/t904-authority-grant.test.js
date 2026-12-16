'use strict';
// T904/T906: the authority model, synthetic identities only. Nothing here touches a database or production.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');

const { T0, HOUR, who, grant, request, world, effect } = F;
function setup(over) {
  const clock = { at: T0 + 1000 }, store = F.memoryStore(world(over));
  return { clock, store, ledger: A.createLedger({ store, clock: () => clock.at, macKey: 'test-key-not-in-store' }) };
}
const evalReq = (over) => request(Object.assign({ kind: 'EVALUATE', requestId: 'evaluate-0001' }, over));
const audits = (store) => [...store.docs.entries()].filter(([k]) => k.startsWith('audit:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
// Every way authority can be lost after something was decided or reserved.
const LOSSES = {
  STOP_ACTIVE: (s) => s.docs.set('authority:stop', { stopped: true, epoch: 10 }),
  STOP_EPOCH_MISMATCH: (s) => s.docs.set('authority:stop', { stopped: false, epoch: 11 }),
  GRANT_REVOKED: (s) => s.docs.set('grant:grant-1', grant({ revokedAt: T0 })),
  GRANT_EXPIRED: (s, c) => { c.at = T0 + 2 * HOUR; },
  RUNTIME_MISMATCH: (s) => s.docs.set('authority:global', { runtimeSha: 'b'.repeat(40), numericApply: true }),
  COHORT_GENERATION: (s) => s.docs.set('cohort:cohort-x', { id: 'cohort-x', open: true, generation: 34, members: ['synthetic-a'] }),
  COHORT_CLOSED: (s) => s.docs.set('cohort:cohort-x', { id: 'cohort-x', open: false, generation: 33, members: ['synthetic-a'] }),
  NOT_COHORT_MEMBER: (s) => s.docs.set('cohort:cohort-x', { id: 'cohort-x', open: true, generation: 33, members: [] }),
  NOT_MEMBER: (s) => s.docs.set('authority:membership', { members: [] }),
  PLAN_REVISION_STALE: (s) => s.docs.set('plan:synthetic-a', { planId: 'plan-1', revision: 4 }),
  NUMERIC_GLOBAL_OFF: (s) => s.docs.set('authority:global', { runtimeSha: F.RT, numericApply: false }),
};

test('AG01 evaluation is allowed in shadow stage without the numeric switch', async () => {
  const { ledger } = setup({ 'grant:grant-1': grant({ stage: 1, permissions: ['EVALUATE'] }), 'authority:global': { runtimeSha: F.RT, numericApply: false } });
  const d = await ledger.evaluate(evalReq(), who);
  assert.deepEqual([d.allow, d.mode, d.reasons], [true, 'EVALUATE', []]);
});

test('AG02 applying needs the permission, stage >= 2 and the global switch', async () => {
  const cases = [[grant({ permissions: ['EVALUATE'] }), true, 'PERMISSION_MISSING'], [grant({ stage: 1 }), true, 'STAGE_TOO_LOW'], [grant(), false, 'NUMERIC_GLOBAL_OFF']];
  for (const [g, numericApply, reason] of cases) {
    const { ledger } = setup({ 'grant:grant-1': g, 'authority:global': { runtimeSha: F.RT, numericApply } });
    const d = await ledger.reserve(request(), who);
    assert.deepEqual([d.allow, d.reasons], [false, [reason]]);
  }
});

test('AG03 every loss of authority refuses with its own reason', async () => {
  for (const [reason, lose] of Object.entries(LOSSES)) {
    const { ledger, store, clock } = setup();
    lose(store, clock);
    const d = await ledger.reserve(request(), who);
    assert.equal(d.allow, false, reason);
    assert.ok(d.reasons.includes(reason), reason + ' in ' + d.reasons);
  }
  // Another identity, even with a plan of the same name, is out of the grant's scope.
  const { ledger } = setup({ 'plan:synthetic-b': { planId: 'plan-1', revision: 3 } });
  assert.ok((await ledger.reserve(request(), { identityKey: 'synthetic-b' })).reasons.includes('SCOPE_IDENTITY'));
  assert.ok((await ledger.reserve(request({ grantId: 'grant-9' }), who)).reasons.includes('GRANT_MISSING'));
  assert.ok((await ledger.reserve(request({ requestId: 'request-0002', planRef: { planId: 'plan-2', revision: 3 } }), who)).reasons.includes('SCOPE_PLAN'));
});

test('AG04 a favourable decision in history never authorises after authority is lost', async () => {
  for (const [reason, lose] of Object.entries(LOSSES)) {
    if (reason === 'NUMERIC_GLOBAL_OFF') continue;
    const { ledger, store, clock } = setup();
    assert.equal((await ledger.evaluate(evalReq(), who)).allow, true);
    lose(store, clock);
    const again = await ledger.evaluate(evalReq(), who);
    assert.deepEqual([again.replay, again.allow, again.mode], [true, false, 'NONE'], reason);
    assert.equal(again.historical.allow, true, 'the history is kept as it was');
    const past = await ledger.history('evaluate-0001', who);
    assert.deepEqual([past.authoritative, past.first.allow], [false, true]);
  }
});

test('AG05 authority lost between reservation and execution applies nothing, for every cause', async () => {
  for (const [reason, lose] of Object.entries(LOSSES)) {
    const { ledger, store, clock } = setup();
    assert.equal((await ledger.reserve(request(), who)).state, 'RESERVED', reason);
    lose(store, clock);
    const d = await ledger.execute(request(), who, effect);
    assert.deepEqual([d.allow, d.state], [false, 'ABORTED'], reason);
    assert.equal(store.docs.has('target:synthetic-a'), false, reason);
    assert.equal(store.docs.has('consumed:grant-1'), false, 'an aborted operation consumes nothing');
  }
});

test('AG06 one idempotency key cannot stand for two operations, and ids are scoped per identity', async () => {
  const { ledger } = setup();
  await ledger.reserve(request(), who);
  for (const changed of [{ operation: { week: 2, day: 0, changes: [{ pid: 'pid-1', load: 90 }] } }, { operation: { week: 3, day: 0, changes: [{ pid: 'pid-1', load: 62.5 }] } },
    { planRef: { planId: 'plan-1', revision: 4 } }, { grantId: 'grant-2' }]) {
    assert.deepEqual((await ledger.reserve(request(changed), who)).reasons, ['IDEMPOTENCY_CONFLICT']);
    assert.deepEqual((await ledger.execute(request(changed), who, effect)).reasons, ['IDEMPOTENCY_CONFLICT']);
  }
  assert.equal(await ledger.history('request-0001', { identityKey: 'synthetic-b' }), null);
});

test('AG07 the window is judged with the server clock at its exact edges; the caller cannot send a time', async () => {
  for (const [at, allow] of [[T0 - 1, false], [T0, true], [T0 + 2 * HOUR - 1, true], [T0 + 2 * HOUR, false]]) {
    const { ledger, clock } = setup();
    clock.at = at;
    assert.equal((await ledger.evaluate(evalReq(), who)).allow, allow, String(at - T0));
  }
  const { ledger, clock } = setup();
  clock.at = T0 + 2 * HOUR + 5000;
  assert.deepEqual((await ledger.evaluate(evalReq({ now: T0 + 10 }), who)).reasons, ['REQUEST_SHAPE']);
  clock.at = T0 + 10;
  await ledger.reserve(request(), who);
  clock.at = T0 + 2 * HOUR;
  const late = await ledger.execute(request(), who, effect);
  assert.ok(late.reasons.includes('GRANT_EXPIRED'));
});

test('AG08 applied once: crash before commit, lost answer, retries and a second request', async () => {
  const { ledger, store } = setup();
  await ledger.reserve(request(), who);
  store.faults.beforeCommit = 1;
  await assert.rejects(ledger.execute(request(), who, effect), /CRASH_BEFORE_COMMIT/);
  assert.equal(store.docs.has('target:synthetic-a'), false);
  assert.equal(store.docs.has('consumed:grant-1'), false);
  store.faults.afterCommit = 1;
  await assert.rejects(ledger.execute(request(), who, effect), /LOST_ANSWER/);
  const retry = await ledger.execute(request(), who, effect);
  assert.deepEqual([retry.allow, retry.state, retry.reasons, retry.confirmation.summary], [false, 'APPLIED', ['ALREADY_APPLIED'], { applications: 1 }]);
  assert.equal((await ledger.reserve(request(), who)).state, 'APPLIED');
  assert.deepEqual((await ledger.reserve(request({ requestId: 'request-0002' }), who)).reasons, ['GRANT_CONSUMED']);
  assert.equal(store.docs.get('target:synthetic-a').applications, 1);
});

test('AG09 a failing effect changes nothing and the operation can be retried', async () => {
  const { ledger, store } = setup();
  await ledger.reserve(request(), who);
  const broken = { read: effect.read, write: (tx, data, r, p) => { effect.write(tx, data, r, p); throw new Error('EFFECT_FAILED'); } };
  await assert.rejects(ledger.execute(request(), who, broken), /EFFECT_FAILED/);
  assert.equal(store.docs.has('target:synthetic-a'), false);
  assert.equal((await ledger.execute(request(), who, effect)).state, 'APPLIED');
});

test('AG10 concurrent requests apply once; an abandoned reservation is recovered only after its lease', async () => {
  const { ledger, store } = setup();
  const reserved = await Promise.all(Array.from({ length: 6 }, (_, i) => ledger.reserve(request({ requestId: 'parallel-000' + i }), who)));
  assert.equal(reserved.filter((d) => d.allow).length, 1);
  const executed = await Promise.all(Array.from({ length: 6 }, (_, i) => ledger.execute(request({ requestId: 'parallel-000' + i }), who, effect)));
  assert.equal(executed.filter((d) => d.allow).length, 1);
  assert.equal(store.docs.get('target:synthetic-a').applications, 1);

  const b = setup();
  await b.ledger.reserve(request(), who);
  const other = request({ requestId: 'request-0002' });
  assert.deepEqual((await b.ledger.reserve(other, who)).reasons, ['GRANT_RESERVED']);
  b.clock.at += A.LEASE_MS;
  assert.equal((await b.ledger.reserve(other, who)).state, 'RESERVED');
  const stale = await b.ledger.execute(request(), who, effect);
  assert.deepEqual([stale.allow, stale.reasons.includes('RESERVATION_LOST')], [false, true]);
  assert.equal((await b.ledger.execute(other, who, effect)).state, 'APPLIED');
  assert.equal(b.store.docs.get('target:synthetic-a').applications, 1);
});

test('AG11 strict schemas refuse missing, extra, mistyped and inconsistent fields', async () => {
  const badGrants = [{ stage: 0 }, { stage: 5 }, { stage: '2' }, { permissions: [] }, { permissions: ['ADMIN'] }, { permissions: ['toString'] }, { subject: {} },
    { planRef: { planId: 'plan-1', revision: '3' } }, { window: { from: T0 + 10, to: T0 } }, { window: { from: T0, to: T0 + 25 * HOUR } },
    { runtimeSha: 'short' }, { stopEpoch: -1 }, { cohortGeneration: 0 }, { revokedAt: 'never' }, { extra: true }];
  for (const over of badGrants) {
    const { ledger } = setup({ 'grant:grant-1': grant(over) });
    assert.equal((await ledger.reserve(request(), who)).allow, false, JSON.stringify(over));
  }
  const badRequests = [{ requestId: 'x' }, { kind: 'DELETE' }, { planRef: { planId: 'plan-1' } }, { operation: { week: 0, day: 0, changes: [{}] } },
    { operation: { week: 1, day: 0, changes: [] } }, { operation: null }, { identity: 'synthetic-b' }];
  for (const over of badRequests) {
    const { ledger } = setup();
    assert.equal((await ledger.reserve(request(over), who)).allow, false, JSON.stringify(over));
  }
  for (const key of ['authority:stop', 'authority:global', 'authority:membership', 'cohort:cohort-x', 'plan:synthetic-a']) {
    const { ledger, store } = setup();
    store.docs.delete(key);
    assert.deepEqual((await ledger.reserve(request(), who)).reasons, ['CONTEXT_INVALID'], key);
  }
  const { ledger } = setup({ 'grant:grant-1': grant({ cohortId: 'cohort-y' }) });
  assert.equal((await ledger.reserve(request(), who)).allow, false, 'global membership does not replace the cohort');
});

test('AG12 the ledger detects edits, truncation, loss, reordering and a full rewrite', async () => {
  const { ledger, store } = setup();
  for (let i = 0; i < 4; i++) await ledger.evaluate(evalReq({ requestId: 'evaluate-000' + i }), who);
  const anchor = await ledger.anchor(), entries = audits(store), head = store.docs.get('head');
  assert.deepEqual(ledger.verify(entries, head, [anchor]), { ok: true, reason: null });
  const edited = JSON.parse(JSON.stringify(entries)); edited[1].record.allow = false;
  assert.equal(ledger.verify(edited, head, []).reason, 'CHAIN');
  assert.equal(ledger.verify([entries[1], entries[0], entries[2], entries[3]], head, []).reason, 'CHAIN');
  assert.equal(ledger.verify([entries[0], entries[2], entries[3]], head, []).reason, 'CHAIN');
  assert.equal(ledger.verify(entries.slice(0, 3), head, []).reason, 'HEAD');
  // A writer of the store rebuilds a shorter, self consistent chain: without the key the head is not authentic, and
  // with it the external anchor still tells.
  const cut = entries.slice(0, 2);
  assert.equal(ledger.verify(cut, { seq: 2, hash: cut[1].hash, mac: head.mac }, []).reason, 'HEAD_MAC');
  const insider = A.createLedger({ store: F.memoryStore(world()), clock: () => T0 + 1000, macKey: 'test-key-not-in-store' });
  await insider.evaluate(evalReq({ requestId: 'forged-000001' }), who);
  const forged = await insider.anchor();
  assert.notEqual(forged.hash, anchor.hash);
  assert.equal(ledger.verify(cut, { seq: 2, hash: cut[1].hash, mac: require('node:crypto').createHmac('sha256', 'test-key-not-in-store').update('2|' + cut[1].hash).digest('hex') }, [anchor]).reason, 'TRUNCATED');
  // Appending to a cut or edited chain is refused.
  store.docs.delete('audit:4');
  await assert.rejects(ledger.evaluate(evalReq({ requestId: 'evaluate-0009' }), who), /LEDGER_COMPROMISED/);
  store.docs.delete('head');
  await assert.rejects(ledger.anchor(), /LEDGER_COMPROMISED/);
});

test('AG13 the model reaches no database by itself and classification or activation grant nothing', () => {
  const d = A.decide(null, request(), { classification: 'active', activated: true });
  assert.deepEqual([d.allow, d.reasons], [false, ['GRANT_MISSING']]);
  assert.ok(!/require\(['"][^'"]*(firebase|firestore|googleapis)/.test(fs.readFileSync(require.resolve('../scripts/pilot/authority-grant.cjs'), 'utf8')));
  assert.throws(() => A.createLedger({ store: F.memoryStore({}) }), /LEDGER_CONFIGURATION/, 'no ledger without a key');
});
