'use strict';
// T904: the authority model, with synthetic identities only. Pure logic and an in-memory store; nothing touches production.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../scripts/pilot/authority-grant.cjs');

const T0 = 1_000_000;
const grant = (over) => Object.assign({ id: 'g1', stage: A.STAGE.SHADOW, subject: { identityKey: 'id-a' }, planRef: { planId: 'p1', revision: 3 },
  window: { from: T0, to: T0 + 120 * 60000 }, runtimeSha: 'rt1', stopEpoch: 10, cohortGeneration: 33, revokedAt: null }, over);
const ctx = (over) => Object.assign({ stop: { stopped: false, epoch: 10 }, runtimeSha: 'rt1', membership: new Set(['id-a']), cohort: { open: true, generation: 33 }, numericApplyGlobal: false }, over);
const req = (over) => Object.assign({ identityKey: 'id-a', planRef: { planId: 'p1', revision: 3 }, kind: A.KINDS.EVALUATE, now: T0 + 1000, requestId: 'r1' }, over);
const store = () => { const m = new Map(); return { m, transact: async (fn) => fn({ get: (k) => m.get(k), set: (k, v) => m.set(k, v) }) }; };

test('AG01 evaluation is allowed in shadow stage without the numeric switch', () => {
  const d = A.decide(grant(), req(), ctx());
  assert.deepEqual([d.allow, d.mode], [true, 'EVALUATE']);
});

test('AG02 applying numbers needs stage >= 2 AND the global switch; the switch alone is not enough', () => {
  const apply = req({ kind: A.KINDS.APPLY_NUMERIC });
  assert.deepEqual(A.decide(grant(), apply, ctx({ numericApplyGlobal: true })).reasons, ['STAGE_TOO_LOW']);
  assert.deepEqual(A.decide(grant({ stage: A.STAGE.APPLY_ONE }), apply, ctx()).reasons, ['NUMERIC_GLOBAL_OFF']);
  const ok = A.decide(grant({ stage: A.STAGE.APPLY_ONE }), apply, ctx({ numericApplyGlobal: true }));
  assert.deepEqual([ok.allow, ok.mode], [true, 'APPLY']);
});

test('AG03 every scope and binding refuses with its own reason', () => {
  const cases = [
    [grant(), req({ identityKey: 'id-b' }), ctx({ membership: new Set(['id-a', 'id-b']) }), 'SCOPE_IDENTITY'],
    [grant(), req({ planRef: { planId: 'p2', revision: 3 } }), ctx(), 'SCOPE_PLAN'],
    [grant(), req({ planRef: { planId: 'p1', revision: 4 } }), ctx(), 'PLAN_REVISION_STALE'],
    [grant(), req({ now: T0 - 1 }), ctx(), 'GRANT_NOT_YET'],
    [grant(), req({ now: T0 + 120 * 60000 }), ctx(), 'GRANT_EXPIRED'],
    [grant({ revokedAt: T0 + 10 }), req(), ctx(), 'GRANT_REVOKED'],
    [grant(), req(), ctx({ stop: { stopped: true, epoch: 10 } }), 'STOP_ACTIVE'],
    [grant(), req(), ctx({ stop: { stopped: false, epoch: 11 } }), 'STOP_EPOCH_MISMATCH'],
    [grant(), req(), ctx({ runtimeSha: 'rt2' }), 'RUNTIME_MISMATCH'],
    [grant(), req(), ctx({ membership: new Set() }), 'NOT_MEMBER'],
    [grant(), req(), ctx({ cohort: { open: false, generation: 33 } }), 'COHORT_CLOSED'],
    [grant(), req(), ctx({ cohort: { open: true, generation: 34 } }), 'COHORT_GENERATION'],
    [null, req(), ctx(), 'GRANT_MISSING'],
  ];
  for (const [g, r, c, reason] of cases) { const d = A.decide(g, r, c); assert.equal(d.allow, false, reason); assert.ok(d.reasons.includes(reason), reason + ' in ' + d.reasons); }
});

test('AG04 a revocation takes effect from its instant and never retroactively', () => {
  const g = grant({ revokedAt: T0 + 5000 });
  assert.equal(A.decide(g, req({ now: T0 + 4999 }), ctx()).allow, true);
  assert.equal(A.decide(g, req({ now: T0 + 5000 }), ctx()).allow, false);
});

test('AG05 the same request id replays the first decision; concurrent duplicates record once', async () => {
  const s = store(), ledger = A.createLedger(s);
  const out = await Promise.all(Array.from({ length: 8 }, () => ledger.decideAndRecord(grant(), req(), ctx())));
  assert.equal(out.filter((d) => !d.replay).length, 1);
  assert.equal([...s.m.keys()].filter((k) => k.startsWith('audit:')).length, 1);
  const changed = await ledger.decideAndRecord(grant(), req(), ctx({ stop: { stopped: true, epoch: 10 } }));
  assert.equal(changed.allow, true, 'a replay keeps the first decision');
});

test('AG06 a stage 2 grant applies once; a second request is refused and recorded', async () => {
  const s = store(), ledger = A.createLedger(s), g = grant({ stage: A.STAGE.APPLY_ONE }), c = ctx({ numericApplyGlobal: true });
  const first = await ledger.decideAndRecord(g, req({ kind: A.KINDS.APPLY_NUMERIC, requestId: 'a1' }), c);
  const second = await ledger.decideAndRecord(g, req({ kind: A.KINDS.APPLY_NUMERIC, requestId: 'a2' }), c);
  assert.equal(first.allow, true);
  assert.deepEqual([second.allow, second.reasons], [false, ['GRANT_ALREADY_APPLIED']]);
  const eval1 = await ledger.decideAndRecord(g, req({ requestId: 'e1' }), c);
  assert.equal(eval1.allow, true, 'evaluation stays available after the one application');
});

test('AG07 the audit chain verifies, and any edit, removal or reordering is detected', async () => {
  const s = store(), ledger = A.createLedger(s);
  for (let i = 0; i < 5; i++) await ledger.decideAndRecord(grant(), req({ requestId: 'r' + i }), ctx(i === 3 ? { stop: { stopped: true, epoch: 10 } } : {}));
  const entries = [...s.m.entries()].filter(([k]) => k.startsWith('audit:')).map(([, v]) => v).sort((a, b) => a.seq - b.seq);
  assert.equal(ledger.verify(entries), true);
  const edited = entries.map((e) => JSON.parse(JSON.stringify(e))); edited[3].decision.allow = true;
  assert.equal(ledger.verify(edited), false);
  assert.equal(ledger.verify(entries.filter((e) => e.seq !== 2)), false);
  assert.equal(ledger.verify([entries[1], entries[0], ...entries.slice(2)]), false);
});

test('AG08 nothing in the model grants authority from classification, activation or a saved plan', () => {
  const d = A.decide(null, req({ classification: 'active', activated: true, planSaved: true }), ctx());
  assert.deepEqual([d.allow, d.reasons], [false, ['GRANT_MISSING']]);
  assert.ok(!/require\(['"][^'"]*(firebase|firestore|googleapis)/.test(require('fs').readFileSync(require.resolve('../scripts/pilot/authority-grant.cjs'), 'utf8')), 'the model has no database dependency');
});
