'use strict';
// T915: physically committed and usable are different facts. Controlled clock, transactional store, synthetic identities.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');
const { who, grant, request, world, effect, T0, HOUR } = F;
const END = T0 + 2 * HOUR;

function setup(over) {
  const clock = { at: T0 + 1000 };
  const store = F.memoryStore(world(over), () => clock.at);
  const make = () => A.createLedger({ store, clock: () => clock.at, macKey: 'k' });
  const state = () => [...store.docs.entries()];
  return { clock, store, make, ledger: make(), state, target: () => store.docs.get('target:synthetic-a') };
}
async function materialise(s, over) {
  await s.ledger.reserve(request(over), who);
  return s.ledger.execute(request(over), who, effect);
}

test('a commit that lands after the end is void, although it was authorised before', async () => {
  const s = setup();
  s.clock.at = END - 1000;
  await s.ledger.reserve(request(), who);
  s.clock.at = END - 1;
  s.store.faults.commitDelay = 5;
  assert.equal((await s.ledger.execute(request(), who, effect)).allow, true);
  assert.equal(s.target().applications, 1, 'the write physically exists');
  const out = await s.ledger.confirm('request-0001', who);
  assert.deepEqual([out.usable, out.state, out.reasons], [false, 'VOID', ['COMMITTED_OUTSIDE_WINDOW']]);
  s.store.faults.commitDelay = 0;
  assert.deepEqual((await s.ledger.confirm('request-0001', who)).state, 'VOID', 'final');
  assert.equal((await s.ledger.execute(request(), who, effect)).allow, false, 'and it cannot be applied again');
  assert.equal(s.target().applications, 1);
});

test('materialised is not usable until confirmed; a commit inside the window stays valid afterwards', async () => {
  const s = setup();
  await materialise(s);
  assert.equal((await s.ledger.history('request-0001', who)).state, 'APPLIED');
  s.clock.at = END + 6 * HOUR;
  assert.deepEqual(await s.make().confirm('request-0001', who), { usable: true, state: 'CONFIRMED', reasons: [] });
});

test('revocation after materialising voids it', async () => {
  const s = setup();
  await materialise(s);
  s.store.docs.set('grant:grant-1', grant({ revokedAt: s.clock.at }));
  assert.deepEqual((await s.ledger.confirm('request-0001', who)).reasons, ['GRANT_REVOKED']);
});

test('an emergency STOP holds it; the STOP written because the window ended does not', async () => {
  const s = setup();
  await materialise(s);
  s.store.docs.set('authority:stop', { stopped: true, epoch: 11, reason: 'OPERATOR' });
  const held = await s.ledger.confirm('request-0001', who);
  assert.deepEqual([held.usable, held.held, held.state], [false, true, 'APPLIED']);
  s.store.docs.set('authority:stop', { stopped: true, epoch: 12, reason: 'RELEASE_WINDOW_LAPSED' });
  assert.equal((await s.ledger.confirm('request-0001', who)).state, 'CONFIRMED');
});

test('a lost answer or a restart is reconciled once', async () => {
  const s = setup();
  await s.ledger.reserve(request(), who);
  s.store.faults.afterCommit = 1;
  await assert.rejects(s.ledger.execute(request(), who, effect), /LOST_ANSWER/);
  const other = s.make();
  assert.deepEqual(await other.pending(), [{ identityKey: 'synthetic-a', requestId: 'request-0001' }]);
  assert.equal((await other.confirm('request-0001', who)).usable, true);
  assert.deepEqual(await other.pending(), []);
  assert.equal((await other.execute(request(), who, effect)).allow, false);
  assert.equal(s.target().applications, 1);
  const head = s.store.docs.get('head');
  const entries = Array.from({ length: head.seq }, (_, i) => s.store.docs.get('audit:' + (i + 1)));
  assert.deepEqual(other.verify(entries, head, []), { ok: true, reason: null });
});

test('a crash before committing leaves nothing to confirm', async () => {
  const s = setup();
  await s.ledger.reserve(request(), who);
  s.store.faults.beforeCommit = 1;
  await assert.rejects(s.ledger.execute(request(), who, effect), /CRASH_BEFORE_COMMIT/);
  assert.equal((await s.ledger.confirm('request-0001', who)).state, 'RESERVED');
  assert.equal(s.target(), undefined);
});

test('a cohort generation or epoch that changes between reserving and writing aborts, with nothing written', async () => {
  for (const change of [['cohort:cohort-x', { id: 'cohort-x', open: true, generation: 34, members: ['synthetic-a'] }],
    ['authority:stop', { stopped: false, epoch: 11 }]]) {
    const s = setup();
    await s.ledger.reserve(request(), who);
    s.store.docs.set(change[0], change[1]);
    assert.equal((await s.ledger.execute(request(), who, effect)).state, 'ABORTED');
    assert.equal(s.target(), undefined);
  }
});

test('the seal is what the store dates, and a missing one proves nothing', async () => {
  const s = setup();
  await materialise(s);
  const seal = [...s.store.docs.keys()].find((k) => k.startsWith('seal:'));
  s.store.created.delete(seal);
  assert.deepEqual((await s.ledger.confirm('request-0001', who)).reasons, ['COMMIT_UNPROVEN']);
});
