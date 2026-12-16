'use strict';
// T917: the outside witness. A restored older history is refused, and a witness that cannot be read refuses too.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLoggingWitness } = require('../scripts/pilot/authority-witness-logging.cjs');
const A = require('../scripts/pilot/authority-grant.cjs');
const F = require('./helpers/t906-authority-fixture');

function fakeLogging() {
  const entries = [];
  const state = { down: false, entries };
  state.fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    if (state.down) return { ok: false, status: 503, json: async () => ({}) };
    if (url.endsWith(':write')) { entries.push(...body.entries); return { ok: true, json: async () => ({}) }; }
    const chain = /jsonPayload\.chainId="([^"]+)"/.exec(body.filter)[1];
    return { ok: true, json: async () => ({ entries: entries.filter((e) => e.jsonPayload.chainId === chain).reverse() }) };
  };
  return state;
}

test('the furthest head of this chain wins, and only of this chain', async () => {
  const log = fakeLogging();
  const witness = createLoggingWitness({ project: 'demo', token: 't', chainId: 'chain-a', fetcher: log.fetcher });
  assert.equal(await witness.latest(), null);
  await witness.publish({ seq: 3, hash: 'h3', mac: 'm3' });
  await witness.publish({ seq: 2, hash: 'h2', mac: 'm2' });
  await createLoggingWitness({ project: 'demo', token: 't', chainId: 'chain-b', fetcher: log.fetcher }).publish({ seq: 9, hash: 'h9', mac: 'm9' });
  assert.deepEqual(await witness.latest(), { seq: 3, hash: 'h3', mac: 'm3' });
});

test('a history restored to an older copy is refused, and so is an unreadable witness', async () => {
  const log = fakeLogging();
  const witness = createLoggingWitness({ project: 'demo', token: 't', chainId: 'chain-a', fetcher: log.fetcher });
  const store = F.memoryStore(F.world(), () => F.T0);
  const ledger = A.createLedger({ store, clock: () => F.T0 + 1000, macKey: 'k', trustedAnchor: witness.latest });
  const ev = (id) => F.request({ kind: 'EVALUATE', requestId: id });
  await ledger.evaluate(ev('request-0001'), F.who);
  const old = [...store.docs.entries()];
  await ledger.evaluate(ev('request-0002'), F.who);
  await witness.publish(await ledger.anchor());
  store.docs.clear();
  old.forEach(([k, v]) => store.docs.set(k, v));
  await assert.rejects(ledger.evaluate(ev('request-0003'), F.who), /LEDGER_COMPROMISED/);
  log.down = true;
  await assert.rejects(ledger.evaluate(ev('request-0004'), F.who), /WITNESS_UNAVAILABLE/);
});
