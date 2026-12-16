'use strict';
// T910: an older copy of the whole ledger passes its own checks. A head witnessed outside the store does not let it.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');

const ask = (ledger, id) => ledger.evaluate(F.request({ requestId: id, kind: 'EVALUATE' }), F.who);
async function world(witnessed) {
  const store = F.memoryStore(F.world());
  let anchor = null;
  const ledger = A.createLedger({ store, clock: () => F.T0 + 1000, macKey: 'synthetic-key', trustedAnchor: witnessed ? async () => anchor : undefined });
  await ask(ledger, 'request-0001');
  const old = new Map(store.docs);
  await ask(ledger, 'request-0002');
  await ask(ledger, 'request-0003');
  anchor = await ledger.anchor();
  const restore = () => { store.docs.clear(); for (const [k, v] of old) store.docs.set(k, v); };
  return { store, ledger, restore, anchor: () => anchor, set: (value) => { anchor = value; } };
}

test('RB01 without a witness a restored older history is accepted: the gap the witness closes', async () => {
  const w = await world(false);
  w.restore();
  assert.equal((await ask(w.ledger, 'request-0004')).allow, true);
});

test('RB02 with a witness the restored history is refused and nothing is appended', async () => {
  const w = await world(true);
  w.restore();
  const before = JSON.stringify([...w.store.docs]);
  await assert.rejects(ask(w.ledger, 'request-0004'), /LEDGER_COMPROMISED/);
  assert.equal(JSON.stringify([...w.store.docs]), before);
});

test('RB03 the store may be ahead of the witness, never behind, rewritten or emptied', async () => {
  const w = await world(true);
  assert.equal((await ask(w.ledger, 'request-0004')).allow, true);
  assert.equal((await ask(w.ledger, 'request-0005')).allow, true, 'ahead of the last witness');
  w.store.docs.delete('head');
  for (const k of [...w.store.docs.keys()]) if (/^(audit:|op:)/.test(k)) w.store.docs.delete(k);
  await assert.rejects(ask(w.ledger, 'request-0006'), /LEDGER_COMPROMISED/, 'emptied');
});

test('RB04 a witness that was not signed with the ledger key stops the ledger rather than being ignored', async () => {
  const w = await world(true);
  w.set({ seq: 2, hash: w.anchor().hash, mac: 'forged' });
  await assert.rejects(ask(w.ledger, 'request-0004'), /LEDGER_COMPROMISED/);
});
