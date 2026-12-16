'use strict';
// T906 on the Firestore emulator: real transactions, two ledger instances, and the isolated staging route.
const test = require('node:test');
const assert = require('node:assert/strict');
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Firestore emulator is required');
const admin = require('firebase-admin');
const A = require('../scripts/pilot/authority-grant.cjs');
const S = require('../services/authority-staging/server.cjs');
const F = require('./helpers/t906-authority-fixture');

const PROJECT = process.env.GCLOUD_PROJECT || 'demo-vdsen-shadow';
const app = admin.initializeApp({ projectId: PROJECT }, 't906');
const db = admin.firestore(app);
const { who, grant, request, world, effect, T0 } = F;
const KEY = 'emulator-ledger-key';

async function fresh(collection, over) {
  await db.recursiveDelete(db.collection(collection));
  for (const [k, v] of Object.entries(world(over))) await db.collection(collection).doc(k).set({ v });
  const clock = { at: T0 + 1000 };
  const make = () => A.createLedger({ store: A.firestoreStore(db, collection), clock: () => clock.at, macKey: KEY });
  return { clock, a: make(), b: make(), read: async (k) => (await db.collection(collection).doc(k).get()).data()?.v };
}
test.after(async () => { await app.delete(); });

test('two instances racing on one grant: one reservation, one application, an intact chain', async () => {
  const s = await fresh('t906race');
  const ids = Array.from({ length: 8 }, (_, i) => 'racing-00' + i);
  const reserved = await Promise.all(ids.map((id, i) => (i % 2 ? s.a : s.b).reserve(request({ requestId: id }), who)));
  assert.equal(reserved.filter((d) => d.allow).length, 1);
  const winner = ids[reserved.findIndex((d) => d.allow)];
  const executed = await Promise.all([s.a, s.b, s.a, s.b].map((l) => l.execute(request({ requestId: winner }), who, effect)));
  assert.equal(executed.filter((d) => d.allow).length, 1);
  assert.equal((await s.read('target:synthetic-a')).applications, 1);
  const head = await s.read('head');
  const entries = [];
  for (let i = 1; i <= head.seq; i++) entries.push(await s.read('audit:' + i));
  assert.deepEqual(s.a.verify(entries, head, [await s.b.anchor()]), { ok: true, reason: null });
});

test('a STOP written while requests are executing is honoured: never an application after it is committed', async () => {
  for (let round = 0; round < 5; round++) {
    const s = await fresh('t906stop');
    await s.a.reserve(request(), who);
    const stop = db.collection('t906stop').doc('authority:stop').set({ v: { stopped: true, epoch: 11 } });
    const [out] = await Promise.all([s.a.execute(request(), who, effect), stop]);
    const target = await s.read('target:synthetic-a');
    assert.equal(!!target, out.allow, 'the answer and the effect agree');
    assert.equal((await s.b.execute(request(), who, effect)).allow, false);
    assert.equal((await s.b.reserve(request({ requestId: 'after-stop-01' }), who)).allow, false);
  }
});

test('the staging route is off by default, refuses the production project and evaluates only', async (t) => {
  assert.throws(() => S.configuration({ GCLOUD_PROJECT: 'vdsen-ecosistema', VDSEN_AUTHORITY_STAGING: 'true' }), /NOT_ISOLATED/);
  assert.throws(() => S.configuration({}), /NOT_ISOLATED/);
  const listen = async (env) => {
    const logs = [];
    const server = S.createServer({ env, db, clock: () => T0 + 1000, log: (line) => logs.push(line),
      verifyIdentity: async (h) => (h === 'Bearer synthetic-a' ? who : null) });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port;
    return { logs, post: async (path, body, token) => {
      const r = await fetch(url + path, { method: 'POST', headers: { authorization: token || 'Bearer synthetic-a' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    } };
  };
  const off = await listen({ GCLOUD_PROJECT: PROJECT });
  assert.equal((await off.post('/v1/authority/evaluate', {})).status, 503);
  await db.recursiveDelete(db.collection(S.COLLECTION));
  for (const [k, v] of Object.entries(world({ 'grant:grant-1': grant({ stage: 1, permissions: ['EVALUATE'] }) }))) await db.collection(S.COLLECTION).doc(k).set({ v });
  const on = await listen({ GCLOUD_PROJECT: PROJECT, VDSEN_AUTHORITY_STAGING: 'true', VDSEN_AUTHORITY_LEDGER_KEY: KEY });
  const req = request({ kind: 'EVALUATE', requestId: 'staging-0001' });
  const ok = await on.post('/v1/authority/evaluate', req);
  assert.deepEqual([ok.status, ok.body.allow, ok.body.mode, ok.body.replay], [200, true, 'EVALUATE', false]);
  assert.equal((await on.post('/v1/authority/evaluate', req)).body.replay, true);
  assert.equal((await on.post('/v1/authority/evaluate', req, 'Bearer stranger')).status, 401);
  assert.equal((await on.post('/v1/authority/apply', request())).status, 404);
  assert.equal((await on.post('/v1/authority/evaluate', request())).body.allow, false, 'an application request is not evaluated');
  assert.ok(on.logs.every((l) => !l.includes('synthetic-a')), 'the anchor names nobody');
});
