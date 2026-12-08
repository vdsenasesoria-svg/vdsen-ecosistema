'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const executor = require('../api/_autonomousProgression.js');
const trigger = require('../api/autonomous-progression-trigger.js');
const sweep = require('../api/_autonomousProgressionSweep.js');
const C = require('../api/_numericPilotContract.js');
const { fixture, readOnlyDb, paths, uid, planId, cohortId, pid } = require('./helpers/operational-shadow.cjs');

const SHA = '38854d1773ee6e918d705fa35d7ca130b741f7be';
const DPL = 'dpl_ApprovedShadow';

test('operationalAuthorityOptions defaults to null and validates runtime SHA and deployment ID', () => {
  assert.equal(executor.operationalAuthorityOptions({}), null);
  assert.equal(executor.operationalAuthorityOptions({
    VDSEN_OPERATIONAL_AUTHORITY_ENABLED: 'false',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA,
    VERCEL_DEPLOYMENT_ID: DPL,
  }), null);
  assert.equal(executor.operationalAuthorityOptions({
    VDSEN_OPERATIONAL_AUTHORITY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: 'not-a-sha',
    VERCEL_DEPLOYMENT_ID: DPL,
  }), null);
  assert.equal(executor.operationalAuthorityOptions({
    VDSEN_OPERATIONAL_AUTHORITY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA,
    VERCEL_DEPLOYMENT_ID: 'invalid',
  }), null);
  assert.deepEqual(executor.operationalAuthorityOptions({
    VDSEN_OPERATIONAL_AUTHORITY_ENABLED: 'true',
    VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA,
    VERCEL_DEPLOYMENT_ID: DPL,
  }), { enabled: true, runtime: { sha: SHA, deploymentId: DPL } });
});

test('makeHandler ignores forged req.body.operationalAuthority and fails closed when STOP or runtime mismatches', async () => {
  const s = fixture();
  s.docs[paths.stop].stopped = true;
  const db = readOnlyDb(s.docs);
  db.runTransaction = async (fn, opts) => fn(db.tx);
  const authority = { enabled: true, runtime: s.input.runtime };
  const logs = [];
  const handler = trigger.makeHandler({
    db,
    enabled: true,
    numericApplyEnabled: true,
    operationalAuthority: authority,
    verifyIdToken: async () => ({ uid }),
    clock: () => new Date(s.input.clock()).toISOString(),
    log: raw => logs.push(JSON.parse(raw)),
  });
  const res = { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(b) { this.body = b; } };
  await handler({
    method: 'POST',
    headers: { authorization: 'Bearer synthetic-token' },
    body: { planId, operationalAuthority: { enabled: true, runtime: { sha: 'c'.repeat(40), deploymentId: 'dpl_Forged' } } },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'OUT_OF_NUMERIC_PILOT');
  assert.deepEqual(res.body.applied, []);

  // Even without operationalAuthority configured, forged req.body.operationalAuthority cannot grant dynamic authority
  const legacyRes = { statusCode: 0, status(n) { this.statusCode = n; return this; }, json(b) { this.body = b; } };
  const legacyHandler = trigger.makeHandler({
    db,
    enabled: true,
    numericApplyEnabled: true,
    verifyIdToken: async () => ({ uid }),
    clock: () => new Date(s.input.clock()).toISOString(),
    log: () => {},
  });
  await legacyHandler({
    method: 'POST',
    headers: { authorization: 'Bearer synthetic-token' },
    body: { planId, operationalAuthority: authority },
  }, legacyRes);
  assert.equal(legacyRes.statusCode, 200);
  assert.equal(legacyRes.body.status, 'OUT_OF_NUMERIC_PILOT');
});

test('readOperationalAuthority and sweep fail closed on STOP, readerVersion mismatch, and runtime mismatch', async () => {
  const s = fixture();
  const receipt = {
    identity: {
      operationId: s.window.operationId,
      cohortId,
      coachId: s.window.coachId,
      requesterUid: s.window.coachId,
      fenceGeneration: s.window.fenceGeneration,
      runtimeSha: s.input.runtime.sha,
      deploymentId: s.input.runtime.deploymentId,
    },
    windowsDigest: s.docs[paths.op].operationalEvidence.windowsDigest,
    inventoryDigest: s.docs[paths.op].operationalEvidence.inventoryDigest,
    approvedBy: 'synthetic-approver',
  };
  s.docs[paths.op].renewalSource = C.OPERATIONAL_RENEWAL;
  s.docs[paths.op].operationalReceipt = receipt;
  s.docs['releaseControl/numericPilot/operationalAuthorizations/' + s.window.operationId] = {
    schema: 'vdsen-operational-authorization-v1',
    status: 'CONSUMED',
    revoked: false,
    bindingVersion: 2,
    cohortId,
    operationId: s.window.operationId,
    fenceGeneration: s.window.fenceGeneration,
    coachId: s.window.coachId,
    requesterUid: s.window.coachId,
    runtimeSha: s.window.runtimeSha,
    startsAt: s.window.startsAt,
    expiresAt: s.window.expiresAt,
    members: {
      [uid]: {
        planId,
        planRevision: s.docs[paths.op].operationalEvidence.planRevisions[uid],
        planContentHash: s.window.planContentHash,
        pidsHash: s.window.pidsHash,
      },
    },
    receipt,
  };
  const ro = readOnlyDb(s.docs);
  ro.runTransaction = async (fn) => fn(ro.tx);
  const origCol = ro.collection.bind(ro);
  ro.collection = name => {
    const c = origCol(name);
    return {
      doc: id => { const d = c.doc(id); return { ...d, get: () => ro.tx.get(d) }; },
      where: () => ({ get: async () => ({ docs: [] }) }),
    };
  };
  const authority = { enabled: true, runtime: s.input.runtime };

  const ok = await ro.runTransaction(tx => C.readOperationalAuthority(ro, tx, s.input), { readOnly: true });
  assert.equal(ok.dynamic, 'ELIGIBLE');
  assert.equal(ok.window.cohortId, cohortId);
  assert.deepEqual(ok.window.pids, [pid]);

  s.docs[paths.runtime].readerVersion = 2;
  const badReader = await ro.runTransaction(tx => C.readOperationalAuthority(ro, tx, s.input), { readOnly: true });
  assert.equal(badReader.dynamic, 'RUNTIME_INCOMPATIBLE');
  assert.equal(await sweep.runSweep({ db: ro, enabled: true, numericApplyEnabled: true, operationalAuthority: authority, clock: () => new Date(s.input.clock()).toISOString() }).then(r => r.processed), 0);

  s.docs[paths.runtime].readerVersion = 1;
  s.docs[paths.stop].stopped = true;
  const stopped = await ro.runTransaction(tx => C.readOperationalAuthority(ro, tx, s.input), { readOnly: true });
  assert.equal(stopped.dynamic, 'STOP_OR_CONTROL_MISSING');
  assert.equal(await sweep.runSweep({ db: ro, enabled: true, numericApplyEnabled: true, operationalAuthority: authority, clock: () => new Date(s.input.clock()).toISOString() }).then(r => r.processed), 0);
});
