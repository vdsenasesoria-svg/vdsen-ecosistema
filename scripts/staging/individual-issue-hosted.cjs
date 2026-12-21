#!/usr/bin/env node
'use strict';
// T1451: HOSTED STAGING evidence of the production ISSUING path: the protected lane's REST driver (access token, real Firestore transactions) issues ONE individual permit +
// lane state against the STAGING project, with synthetic identities only. It then reads everything back, proves a second issue is refused, revokes through the permit library
// the way the executor does, and finally RESTORES every shared control document and deletes every synthetic document it created. Refuses any project other than staging.
// Usage: node scripts/staging/individual-issue-hosted.cjs <evidence-out.json>
const fs = require('node:fs'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const A = require('./admin-rest.cjs');
const OUT = process.argv[2];
if (!OUT) { console.error('usage: individual-issue-hosted.cjs <out.json>'); process.exit(2); }
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const ecx = require('../../assets/equipment-context.js'), eqr = require('../../assets/progression-equipment-resolver.js');
const Permit = require('../../api/_individualPermit.js');
const ops = require('../pilot/individual-permit-ops.cjs');
const rest = require('../pilot/firestore-rest-protected-db.cjs');

(async () => {
  const admin = A.createAdmin(), token = A.adminToken();
  assert.equal(admin.project, 'vdsen-ecosistema-staging');
  const tag = crypto.randomBytes(3).toString('hex'), owner = 't1451-owner-' + tag, other = 't1451-other-' + tag, planId = 't1451-plan-' + tag;
  const SHA = 'c'.repeat(40), DPL = 'dpl_T1451Hosted', NOW = Date.now();
  const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');
  const shared = ['releaseControl/autoCohortRenewalControl', 'releaseControl/numericOperationalRuntime'];
  const before = {}; for (const p of shared) before[p] = await admin.get(p);
  const created = [];
  const put = async (p, d) => { await admin.set(p, d); created.push(p); };
  const evidence = { tag: 'T1451-HOSTED-ISSUE', startedAt: new Date().toISOString(), project: admin.project, steps: [] };
  try {
    const sc = FX.scenarios.A, plan = JSON.parse(JSON.stringify(sc.plan));
    Object.assign(plan, { clientId: owner, coachId: owner, status: 'active', schema: 'vdsen-plan-v2' }); plan.days[0].exercises[0].exerciseId = 'sf-sd-dumbbells';
    const pid = plan.days[0].exercises[0].prescriptionExerciseId;
    const meta = ecx.stampProvenance(eqr.normalizeLoadIncrementInput({ kind: 'AVAILABLE_LOADS', unit: 'KG', loads: Array.from({ length: 20 }, (_, i) => 2 * (i + 1)).join(' ') }), { scope: 'SHARED', now: iso(NOW) });
    await put('coaches/' + owner, { role: 'coach', displayName: 'Synthetic', equipmentIncrements: { shared: { 'functional-dumbbells': meta }, gyms: {} } });
    await put('plans/' + planId, plan);
    await put('clients/' + owner, { coachId: owner, role: 'client', status: 'active', activePlanId: planId });
    await put('clients/' + other, { coachId: owner, role: 'client', status: 'active', activePlanId: 'x' });
    await admin.set(shared[0], { schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true, stopEpoch: 24, updatedAt: iso(NOW) });
    await admin.set(shared[1], { schema: 'vdsen-operational-runtime-v1', readerVersion: 1, enabled: true, runtimeSha: SHA, deploymentId: DPL });
    evidence.steps.push({ step: 'SEEDED_SYNTHETIC', stopEpochSeeded: 24, stopped: true });

    const env = { GOOGLE_ACCESS_TOKEN: token, GCP_PROJECT_ID: 'vdsen-ecosistema-staging', VDSEN_PERMIT_CHANNEL: 'protected-lane', GITHUB_ACTIONS: 'true', PERMIT_COACH_ID: owner, VDSEN_NUMERIC_PILOT_RUNTIME_SHA: SHA, VERCEL_DEPLOYMENT_ID: DPL,
      PERMIT_REQUEST_JSON: JSON.stringify({ clientId: owner, pids: [pid], adjustmentTypes: ['LOAD'], limits: { maxLoadPct: 10, maxLoadAbs: 4 }, requiredLoadContract: 'PER_HAND', requireRepresentable: true, maxApplications: 1,
        targetExposure: { week: 2, dayIndex: 0 }, startsAt: iso(NOW - 60000), expiresAt: iso(NOW + 3 * 3600000) }) };
    const db = rest.create(env);
    const receipt = await ops.issue({ db, env });
    assert.equal(receipt.status, 'ISSUED'); assert.equal(receipt.lane, 'INDIVIDUAL'); assert.equal(receipt.stopEpoch, 24);
    evidence.steps.push({ step: 'ISSUED_VIA_REST_DRIVER', receipt });
    const pId = Permit.permitId(owner);
    created.push('releaseControl/numericPilot/individualPermits/' + pId, 'releaseControl/numericPilot/individualLane/' + pId);
    const permit = (await admin.get('releaseControl/numericPilot/individualPermits/' + pId)), lane = (await admin.get('releaseControl/numericPilot/individualLane/' + pId));
    assert.ok(permit.exists && lane.exists, 'both documents exist'); assert.equal(permit.data.revoked, false); assert.equal(permit.data.lane, 'INDIVIDUAL'); assert.equal(lane.data.enabled, true); assert.equal(lane.data.stopEpoch, 24);
    evidence.steps.push({ step: 'READ_BACK', permit: { state: 'APPROVED', revoked: false, maxApplications: permit.data.maxApplications, adjustmentTypes: permit.data.adjustmentTypes, contract: permit.data.requiredLoadContract, generation: permit.data.generation }, lane: { enabled: lane.data.enabled, stopEpoch: lane.data.stopEpoch } });
    // the planRevision the REST driver wrote equals the live document version the engine will compare against
    const planLive = await admin.get('plans/' + planId);
    assert.equal(permit.data.planRevision, require('../../api/_numericPilotContract.js').snapshotVersion({ updateTime: A.timestampOf(planLive.updateTime) }), 'planRevision == live plan version');
    evidence.steps.push({ step: 'PLAN_REVISION_MATCHES_LIVE', ok: true });
    // control plane untouched by issuing
    const ctl = (await admin.get(shared[0])).data; assert.equal(ctl.stopped, true); assert.equal(ctl.enabled, false); assert.equal(ctl.stopEpoch, 24);
    evidence.steps.push({ step: 'CONTROL_PLANE_UNCHANGED', stopped: ctl.stopped, enabled: ctl.enabled, stopEpoch: ctl.stopEpoch });
    // a second issue for the same athlete is refused; another athlete's documents were never created
    await assert.rejects(() => ops.issue({ db, env }), /PERMIT_ALREADY_ACTIVE/);
    assert.equal((await admin.get('releaseControl/numericPilot/individualPermits/' + Permit.permitId(other))).exists, false);
    evidence.steps.push({ step: 'SECOND_ISSUE_REFUSED_AND_OTHER_ATHLETE_UNTOUCHED', ok: true });
    // revocation (the same library call the executor's verb makes) closes permit AND lane in one transaction
    const rv = await Permit.revokePermit({ db, coachId: owner, clientId: owner, clock: Date.now });
    assert.equal(rv.status, 'REVOKED');
    const lane2 = (await admin.get('releaseControl/numericPilot/individualLane/' + pId)).data, permit2 = (await admin.get('releaseControl/numericPilot/individualPermits/' + pId)).data;
    assert.equal(lane2.enabled, false); assert.equal(permit2.revoked, true);
    evidence.steps.push({ step: 'REVOKED_ATOMICALLY', permitRevoked: true, laneEnabled: false });
    evidence.result = 'PASS';
  } catch (e) { evidence.result = 'FAIL'; evidence.error = String(e && e.message || e).split('\n')[0].slice(0, 200); }
  finally {
    for (const p of created) { try { await admin.delete(p); } catch (_) { /* best effort */ } }
    for (const p of shared) { try { if (before[p].exists) await admin.set(p, before[p].data); else await admin.delete(p); } catch (_) { /* best effort */ } }
    evidence.cleanup = { deleted: created.length, restoredControlDocs: shared.length };
    evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify({ result: evidence.result, error: evidence.error || null, steps: evidence.steps.length, cleanup: evidence.cleanup }));
    process.exit(evidence.result === 'PASS' ? 0 : 1);
  }
})();
