'use strict';
// T910: the authority model against the real transactional database of the staging project, from several processes at
// once. Synthetic identities only, its own collection, removed at the end. It refuses any project that is not staging.
//   VDSEN_STAGING_ACCESS_TOKEN=<gcloud auth print-access-token> node scripts/pilot/authority-staging-acceptance.cjs <projectId>
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const crypto = require('node:crypto');
const A = require('./authority-grant.cjs');
const { configuration } = require('../../services/authority-staging/server.cjs');
const F = require('../../tests/helpers/t906-authority-fixture');
const J = require('./authority-staging-journey.cjs');
const { createLoggingWitness } = require('./authority-witness-logging.cjs');

const WORKERS = 4;

function database(project) {
  configuration({ GCLOUD_PROJECT: project }); // throws for production or anything that is not staging
  const { Firestore } = require('@google-cloud/firestore');
  // The auth library the Firestore transport itself uses: a different major hands it headers it cannot read.
  const { OAuth2Client } = require(require.resolve('google-auth-library', { paths: [require.resolve('google-gax')] }));
  const token = process.env.VDSEN_STAGING_ACCESS_TOKEN;
  assert.ok(token, 'STAGING_ACCESS_TOKEN_REQUIRED');
  const authClient = new OAuth2Client();
  authClient.setCredentials({ access_token: token });
  return new Firestore({ projectId: project, authClient });
}

const ledgerFor = (db, run, now, anchor) => A.createLedger({ store: A.firestoreStore(db, run.collection), clock: () => now,
  macKey: run.key, trustedAnchor: anchor ? async () => anchor : undefined });

// One process, one instance of the executor: it does exactly one call and reports it.
async function worker() {
  process.once('message', async (job) => {
    const db = database(job.project);
    try {
      const ledger = ledgerFor(db, job.run, job.now);
      const out = await ledger[job.method](job.request, job.principal, F.effect);
      process.send({ out }, () => process.exit(0));
    } catch (e) { process.send({ error: String(e && e.message) }, () => process.exit(0)); }
  });
}

function instance(job) {
  return new Promise((resolve, reject) => {
    const child = fork(__filename, ['--worker'], { env: process.env });
    child.once('message', (m) => (m.error ? reject(new Error(m.error)) : resolve(Object.assign(m.out, { pid: child.pid }))));
    child.once('error', reject);
    child.send(job);
  });
}

async function main(project) {
  const db = database(project);
  const run = { collection: 'authorityStaging_' + Date.now().toString(36), key: crypto.randomBytes(32).toString('hex') };
  const now = F.T0 + 1000;
  const results = [];
  let winner;
  const check = async (name, fn) => { await fn(); results.push(name); console.log('PASS ' + name); };
  const col = () => db.collection(run.collection);
  const put = (k, v) => col().doc(k).set({ v });
  const read = async (k) => (await col().doc(k).get()).data()?.v;
  const ledger = (at = now, anchor) => ledgerFor(db, run, at, anchor);
  const seed = async (over) => { for (const d of (await col().get()).docs) await d.ref.delete(); for (const [k, v] of Object.entries(F.world(over))) await put(k, v); };
  const ev = (over) => F.request(Object.assign({ kind: 'EVALUATE' }, over));
  try {
    await seed();
    await check('grant evaluated for its identity, plan, cohort, generation, runtime and epoch', async () => {
      const first = await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who);
      assert.equal(first.allow, true, first.reasons && first.reasons.join());
      assert.equal((await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who)).replay, true, 'retry');
      assert.equal((await ledger().evaluate(ev({ requestId: 'request-0002' }), { identityKey: 'synthetic-b' })).allow, false, 'another identity');
      assert.equal((await ledger().evaluate(ev({ requestId: 'request-0003', planRef: { planId: 'plan-1', revision: 4 } }), F.who)).allow, false, 'revision');
    });
    for (const [name, key, value] of [
      ['STOP engaged', 'authority:stop', { stopped: true, epoch: 10 }], ['a later STOP epoch', 'authority:stop', { stopped: false, epoch: 11 }],
      ['another runtime', 'authority:global', { runtimeSha: 'b'.repeat(40), numericApply: true }],
      ['another cohort generation', 'cohort:cohort-x', { id: 'cohort-x', open: true, generation: 34, members: ['synthetic-a'] }],
      ['a revoked grant', 'grant:grant-1', F.grant({ revokedAt: now - 1 })],
    ]) {
      await check('refused under ' + name + ', and an earlier yes does not survive it', async () => {
        await seed();
        assert.equal((await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who)).allow, true);
        await put(key, value);
        assert.equal((await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who)).allow, false);
        assert.equal((await ledger().evaluate(ev({ requestId: 'request-0009' }), F.who)).allow, false);
      });
    }
    await check('expired at its end by the clock alone', async () => {
      await seed();
      assert.equal((await ledger(F.T0 + 2 * F.HOUR).evaluate(ev({ requestId: 'request-0001' }), F.who)).allow, false);
    });
    await check('single use across ' + WORKERS + ' processes: one reservation, one persisted application', async () => {
      await seed();
      const jobs = (method, ids) => ids.map((id) => instance({ project, run, now, method, principal: F.who, request: F.request({ requestId: id }) }));
      const ids = Array.from({ length: WORKERS }, (_, i) => 'racing-00' + i);
      const reserved = await Promise.all(jobs('reserve', ids));
      assert.equal(new Set(reserved.map((r) => r.pid)).size, WORKERS);
      assert.equal(reserved.filter((r) => r.allow).length, 1);
      assert.equal((await read('target:synthetic-a')), undefined, 'authorised is not yet persisted');
      winner = ids[reserved.findIndex((r) => r.allow)];
      const executed = await Promise.all(jobs('execute', Array(WORKERS).fill(winner)));
      assert.equal(executed.filter((r) => r.allow).length, 1);
      assert.equal((await read('target:synthetic-a')).applications, 1);
    });
    await check('a lost answer is recovered from the ledger without applying again', async () => {
      const head = await read('head');
      assert.ok((await read('consumed:grant-1')).opKey, 'the grant is consumed');
      const again = await ledger().execute(F.request({ requestId: winner }), F.who, F.effect);
      assert.deepEqual([again.allow, again.state], [false, 'APPLIED']);
      assert.equal((await read('target:synthetic-a')).applications, 1);
      assert.ok((await read('head')).seq >= head.seq);
    });
    await check('the chain verifies against the witness, and a restored older history is refused', async () => {
      await seed();
      await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who);
      const old = (await col().get()).docs.map((d) => [d.id, d.data()]);
      await ledger().evaluate(ev({ requestId: 'request-0002' }), F.who);
      const anchor = await ledger().anchor();
      const head = await read('head'), entries = [];
      for (let i = 1; i <= head.seq; i++) entries.push(await read('audit:' + i));
      assert.deepEqual(ledger().verify(entries, head, [anchor]), { ok: true, reason: null });
      for (const d of (await col().get()).docs) await d.ref.delete();
      for (const [id, data] of old) await col().doc(id).set(data);
      await assert.rejects(ledger(now, anchor).evaluate(ev({ requestId: 'request-0003' }), F.who), /LEDGER_COMPROMISED/);
    });

    // T915/T917 on the real database, with the real clock.
    const live = () => A.createLedger({ store: A.firestoreStore(db, run.collection), clock: Date.now, macKey: run.key });
    const window = (ms) => F.grant({ window: { from: Date.now() - 60000, to: Date.now() + ms }, permissions: ['EVALUATE', 'MATERIALIZE', 'APPLY_NUMERIC'] });
    await check('a transaction authorised before the end and committed after it is void', async () => {
      await seed();
      await put('grant:grant-1', window(6000));
      assert.equal((await live().reserve(F.request(), F.who)).allow, true);
      const slow = { read: async (tx, r, p) => { const data = await F.effect.read(tx, r, p); await new Promise((done) => setTimeout(done, 7000)); return data; }, write: F.effect.write };
      assert.equal((await live().execute(F.request(), F.who, slow)).allow, true);
      const judged = await live().confirm('request-0001', F.who);
      assert.deepEqual([judged.usable, judged.reasons], [false, ['COMMITTED_OUTSIDE_WINDOW']]);
    });
    await check('event to confirmed recommendation and synthetic application on the real database', async () => {
      await seed(J.syntheticWorld('synthetic-a', 'plan-1', Date.now()));
      await put('grant:grant-1', window(10 * 60000));
      const path = await J.runJourney({ ledger: live(), principal: F.who, grantId: 'grant-1', planRef: { planId: 'plan-1', revision: 3 }, now: Date.now });
      assert.equal(path.ok, true, JSON.stringify(path.steps));
      const key = Object.keys((await read('meso:synthetic-a')).progressionApplications)[0];
      assert.ok(await path.apply(key), JSON.stringify(path.steps));
      assert.equal((await read('meso:synthetic-a')).progressionApplications[key].state, 'APPLIED');
    });
    await check('an outside witness in Cloud Logging refuses a restored older history', async () => {
      await seed();
      const witness = createLoggingWitness({ project, token: process.env.VDSEN_STAGING_ACCESS_TOKEN, chainId: run.collection });
      await ledger().evaluate(ev({ requestId: 'request-0001' }), F.who);
      const old = (await col().get()).docs.map((d) => [d.id, d.data()]);
      await ledger().evaluate(ev({ requestId: 'request-0002' }), F.who);
      const anchor = await ledger().anchor();
      await witness.publish(anchor);
      let seen = null;
      for (let i = 0; i < 30 && !(seen && seen.seq === anchor.seq); i++) { await new Promise((done) => setTimeout(done, 4000)); seen = await witness.latest(); }
      assert.equal(seen && seen.seq, anchor.seq, 'the witness is readable');
      for (const d of (await col().get()).docs) await d.ref.delete();
      for (const [id, data] of old) await col().doc(id).set(data);
      const guarded = A.createLedger({ store: A.firestoreStore(db, run.collection), clock: () => now, macKey: run.key, trustedAnchor: witness.latest });
      await assert.rejects(guarded.evaluate(ev({ requestId: 'request-0003' }), F.who), /LEDGER_COMPROMISED/);
    });
  } finally {
    const rest = (await col().get()).docs;
    for (const d of rest) await d.ref.delete();
    console.log('CLEANUP ' + run.collection + ' removed=' + rest.length + ' left=' + (await col().get()).size);
    await db.terminate();
  }
  console.log('STAGING_ACCEPTANCE_OK ' + results.length + ' checks on ' + project);
}

if (process.argv[2] === '--worker') worker();
else main(process.argv[2]).catch((e) => { console.error('STAGING_ACCEPTANCE_FAILED ' + (e && e.message)); process.exit(1); });
