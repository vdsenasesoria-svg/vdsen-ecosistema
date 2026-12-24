'use strict';
// T1451: INDIVIDUAL LANE. A single named athlete may be evaluated and written by the trusted executor under an owner-issued individual permit, WITHOUT any cohort
// window, release fence, Coach canary, ledger operation or STOP release. The global STOP stays engaged and no cohort is read or touched: this lane cannot
// authorize anybody except the one client its permit names. Every binding is read INSIDE the writing transaction; anything absent or different denies.
//
// Authority = permit (APPROVED, not revoked, inside its validity) + lane state (written with the permit by the protected lane, same transaction)
//           + operational runtime approval equal to the executor's runtime + the SAME STOP epoch in permit, lane state and control document.
// The lane never replaces `verifyPermit`: applyPending still verifies every permit binding (plan hash/revision, pid, exposure, magnitude, contract, evidence).
const crypto = require('node:crypto');
const permitLib = require('./_individualPermit.js');
const stopControl = require('./_stopControl.js');

const SCHEMA = 'vdsen-individual-lane-v1';
const LANE_COLLECTION = 'individualLane';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MAX_LANE_MS = 14 * 24 * 3600 * 1000;

const laneRef = (db, clientId) => db.collection('releaseControl').doc('numericPilot').collection(LANE_COLLECTION).doc(permitLib.permitId(clientId));
const permitRef = (db, clientId) => db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(permitLib.permitId(clientId));
const snapData = (s) => (s && s.exists === true ? s.data() : null);

// The record the protected lane writes beside the permit. Strings and integers only.
function buildLaneState({ permitId, clientId, startsAt, expiresAt, runtime, stopEpoch, issuedAt }) {
  const state = { schema: SCHEMA, enabled: true, permitId, clientHash: crypto.createHash('sha256').update('individual-lane|' + String(clientId)).digest('hex').slice(0, 32),
    startsAt, expiresAt, stopEpoch, runtimeSha: runtime && runtime.sha, deploymentId: runtime && runtime.deploymentId, issuedAt };
  const problem = laneStateProblem(state);
  if (problem) throw new Error('LANE_STATE_INVALID:' + problem);
  return state;
}

function laneStateProblem(s) {
  if (!s || s.schema !== SCHEMA) return 'SCHEMA';
  if (s.enabled !== true) return 'DISABLED';
  if (typeof s.permitId !== 'string' || !/^ip_[a-f0-9]{32}$/.test(s.permitId)) return 'PERMIT_ID';
  if (!ISO_UTC.test(s.startsAt || '') || !ISO_UTC.test(s.expiresAt || '')) return 'WINDOW';
  const a = Date.parse(s.startsAt), b = Date.parse(s.expiresAt);
  if (!(b > a) || b - a > MAX_LANE_MS) return 'WINDOW_LENGTH';
  if (!Number.isSafeInteger(s.stopEpoch) || s.stopEpoch < 0) return 'EPOCH';
  if (!/^[a-f0-9]{40}$/.test(s.runtimeSha || '') || !/^dpl_[A-Za-z0-9]+$/.test(s.deploymentId || '')) return 'RUNTIME';
  return null;
}

// The synthetic canary scope the consumer and the engine compare against: exactly this client and exactly the permit's PIDs.
function scopeFor(clientId, pids) { return { enabled: true, clientIds: [clientId], prescriptionExerciseIds: pids.slice() }; }

// True when a lane state exists for this client (cheap, outside any transaction): it only chooses WHICH lane the executor tries. The transaction re-verifies everything.
async function hasLane(db, clientId, nowMs) {
  if (typeof clientId !== 'string' || !ID_RE.test(clientId)) return false;
  let s = null;
  try { const ref = laneRef(db, clientId); const snap = ref && typeof ref.get === 'function' ? await ref.get() : null; s = snap && snap.exists === true ? snap.data() : null; } catch (_) { return false; }   // unreadable = no lane (fail closed: the cohort lane then decides, as before)
  // A revoked or lapsed lane no longer selects itself: the client is then evaluated by the cohort lane as before (which denies anyone without a window).
  return !!(s && s.enabled === true && ISO_UTC.test(s.expiresAt || '') && Number.isFinite(nowMs) && nowMs < Date.parse(s.expiresAt));
}

// -> { dynamic: 'ELIGIBLE', individual: true, window, operation: null, releaseDeadline, release, canaryScope, permit } | { dynamic: '<REASON>' }
async function readAuthority(db, tx, input) {
  const { clientId, planId, pid, clock, runtime } = input;
  const deny = (reason) => ({ dynamic: 'INDIVIDUAL_' + reason });
  if (typeof clientId !== 'string' || !ID_RE.test(clientId)) return deny('CLIENT_INVALID');
  if (!runtime || !/^[a-f0-9]{40}$/.test(runtime.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(runtime.deploymentId || '')) return deny('RUNTIME_INVALID');
  const nowMs = typeof clock === 'function' ? clock() : NaN;
  if (!Number.isFinite(nowMs)) return deny('CLOCK_UNAVAILABLE');
  const reads = await Promise.all([tx.get(permitRef(db, clientId)), tx.get(laneRef(db, clientId)),
    tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')), tx.get(db.collection('releaseControl').doc('numericOperationalRuntime'))]);
  const permit = snapData(reads[0]), lane = snapData(reads[1]), control = snapData(reads[2]), approval = snapData(reads[3]);
  if (!permit) return deny('PERMIT_ABSENT');
  if (permitLib.structuralProblem(permit)) return deny('PERMIT_MALFORMED');
  if (permit.status !== 'APPROVED' || permit.revoked !== false) return deny('PERMIT_REVOKED');
  if (permit.clientId !== clientId) return deny('CLIENT_MISMATCH');
  if (typeof planId !== 'string' || permit.planId !== planId) return deny('PLAN_MISMATCH');
  if (pid !== undefined && !permit.pids.includes(pid)) return deny('PID_NOT_AUTHORIZED');
  if (laneStateProblem(lane)) return deny('LANE_STATE_' + laneStateProblem(lane));
  if (lane.permitId !== permitLib.permitId(clientId)) return deny('LANE_PERMIT_MISMATCH');
  if (lane.startsAt !== permit.startsAt || lane.expiresAt !== permit.expiresAt) return deny('LANE_WINDOW_MISMATCH');
  if (nowMs < Date.parse(lane.startsAt)) return deny('NOT_STARTED');
  if (nowMs >= Date.parse(lane.expiresAt)) return deny('EXPIRED');
  if (!control || !Number.isSafeInteger(control.stopEpoch)) return deny('STOP_EPOCH_UNKNOWN');
  if (control.stopEpoch !== lane.stopEpoch || control.stopEpoch !== permit.stopEpoch) return deny('STOP_EPOCH_CHANGED');
  if (lane.runtimeSha !== runtime.sha || lane.deploymentId !== runtime.deploymentId) return deny('RUNTIME_MISMATCH');
  if (permit.runtime.sha !== runtime.sha || permit.runtime.deploymentId !== runtime.deploymentId) return deny('PERMIT_RUNTIME_MISMATCH');
  if (!approval || approval.enabled !== true || approval.runtimeSha !== runtime.sha || approval.deploymentId !== runtime.deploymentId) return deny('RUNTIME_NOT_APPROVED');
  const deadline = new Date(Date.parse(lane.expiresAt) - stopControl.COMMIT_GUARD_MS).toISOString();
  return { dynamic: 'ELIGIBLE', individual: true, permit, operation: null, releaseDeadline: deadline,
    window: { uid: clientId, planId, cohortId: null, startsAt: lane.startsAt, expiresAt: lane.expiresAt, operationId: null, fenceGeneration: permit.generation, pids: permit.pids.slice() },
    release: { stopEpoch: control.stopEpoch, startsAt: lane.startsAt, expiresAt: lane.expiresAt, windowOperationId: null },
    canaryScope: scopeFor(clientId, permit.pids) };
}

// Disables the lane without touching the permit's own history (the protected lane or the executor's revoke verb).
function revokedLaneFields(nowIso, actor) { return { enabled: false, revokedAt: nowIso, revokedBy: actor }; }

module.exports = { SCHEMA, LANE_COLLECTION, laneRef, permitRef, buildLaneState, laneStateProblem, scopeFor, hasLane, readAuthority, revokedLaneFields };

// ---- issuing (protected lane only: scripts/pilot/individual-permit-ops.cjs). Never reachable from a web route or an executor verb. ----
const COHORT_IDS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((n) => 'cohort-' + n);
async function issueIndividual({ db, coachId, request, runtime, clock = Date.now }) {
  const numeric = require('./_numericPilotContract.js');
  const equipmentContext = require('../assets/equipment-context.js');
  const visualCatalog = require('../assets/exercise-visual-catalog.js');
  const fail = (code) => { throw new Error(code); };
  if (!request || typeof request.clientId !== 'string' || !ID_RE.test(request.clientId)) fail('CLIENT_REQUIRED');
  if (!runtime || !/^[a-f0-9]{40}$/.test(runtime.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(runtime.deploymentId || '')) fail('RUNTIME_UNBOUND');
  const clientId = request.clientId;
  return db.runTransaction(async (tx) => {
    const clientSnap = await tx.get(db.collection('clients').doc(clientId)), client = snapData(clientSnap);
    if (!client || client.coachId !== coachId) fail('NOT_YOUR_CLIENT');
    const coach = snapData(await tx.get(db.collection('coaches').doc(coachId)));
    if (!coach || coach.role !== 'coach') fail('NOT_A_COACH');
    const planSnap = await tx.get(db.collection('plans').doc(String(client.activePlanId || '_'))), plan = snapData(planSnap);
    if (!plan || plan.clientId !== clientId || plan.coachId !== coachId) fail('PLAN_NOT_ACTIVE');
    const control = snapData(await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')));
    if (!control || !Number.isSafeInteger(control.stopEpoch)) fail('STOP_EPOCH_UNKNOWN');
    const approval = snapData(await tx.get(db.collection('releaseControl').doc('numericOperationalRuntime')));
    if (!approval || approval.enabled !== true || approval.runtimeSha !== runtime.sha || approval.deploymentId !== runtime.deploymentId) fail('RUNTIME_NOT_APPROVED');
    // One authority per athlete: a client inside an OPEN cohort window is never given the individual lane as well.
    for (const id of COHORT_IDS) {
      const fence = snapData(await tx.get(db.collection('releaseControl').doc('numericPilot_cohort_' + id)));
      const w = fence && fence.windows && Object.prototype.hasOwnProperty.call(fence.windows, clientId) ? fence.windows[clientId] : null;
      if (w && w.enabled === true && Date.parse(w.expiresAt) > clock()) fail('COHORT_WINDOW_OPEN');
    }
    const live = new Map(); (plan.days || []).forEach((d) => (d.exercises || []).forEach((e) => { if (e.prescriptionExerciseId) live.set(e.prescriptionExerciseId, e); }));
    const pids = request.pids || []; if (!pids.length || pids.some((p) => !live.has(p))) fail('PID_NOT_IN_PLAN');
    // Issue-time pre-check (T1451): the same facts the writing transaction will need. A permit that could never apply is refused now, with the reason, instead of at the first session.
    if ((request.adjustmentTypes || []).includes('LOAD')) {
      for (const pid of pids) {
        const e = live.get(pid), links = coach.exerciseLinks && typeof coach.exerciseLinks === 'object' ? coach.exerciseLinks : {};
        const exerciseId = e.exerciseId || (typeof links[pid] === 'string' ? links[pid] : null);
        if (!exerciseId) fail('PRECHECK_EXERCISE_NOT_LINKED');
        let ref = null; try { ref = equipmentContext.equipmentRefForExercise({ catalog: visualCatalog, exerciseId, config: coach.equipmentIncrements }); } catch (_) { ref = null; }
        if (!ref || !ref.loadIncrement) fail('PRECHECK_NO_LOAD_INCREMENTS');
        if (request.requiredLoadContract) {
          const lc = permitLib.loadContractFor({ coachDoc: coach, exerciseId, equipmentId: ref.equipmentId || null, clientId, recordedUnit: null });
          if (!lc.contract) fail('PRECHECK_CONTRACT_UNCONFIRMED');
          if (lc.contract !== request.requiredLoadContract) fail('PRECHECK_CONTRACT_MISMATCH');
        }
      }
    }
    const permit = permitLib.buildPermit({
      ownerId: coachId, clientId, planId: client.activePlanId, planRevision: numeric.snapshotVersion(planSnap), planContentHash: numeric.computeTrainingPrescriptionHash(plan),
      pids, adjustmentTypes: request.adjustmentTypes, requiredLoadContract: request.requiredLoadContract, limits: request.limits, requireRepresentable: request.requireRepresentable,
      maxApplications: request.maxApplications, targetExposure: request.targetExposure, targetRange: request.targetRange, startsAt: request.startsAt, expiresAt: request.expiresAt,
      runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId }, generation: 1, stopEpoch: control.stopEpoch });
    const pRef = permitRef(db, clientId), lRef = laneRef(db, clientId);
    const prior = snapData(await tx.get(pRef));
    const prev = permitLib.priorPermitDecision(prior, { coachId, stopEpoch: control.stopEpoch, runtime, nowMs: clock() });
    if (prev.block) fail('PERMIT_ALREADY_ACTIVE');
    const issuedAt = new Date(clock()).toISOString();
    permit.issuedAt = issuedAt; permit.lane = 'INDIVIDUAL';
    if (prev.supersedes) permit.supersedes = prev.supersedes;   // T1457: trace of the stale permit this one replaces (its lane state is overwritten by the new one in the same transaction)
    tx.set(pRef, permit);
    tx.set(lRef, buildLaneState({ permitId: permitLib.permitId(clientId), clientId, startsAt: permit.startsAt, expiresAt: permit.expiresAt, runtime, stopEpoch: control.stopEpoch, issuedAt }));
    return { status: 'ISSUED', permitId: permitLib.permitId(clientId), stopEpoch: control.stopEpoch };
  });
}
module.exports.issueIndividual = issueIndividual;
