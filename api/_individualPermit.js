'use strict';
// T1340–T1344: INDIVIDUAL numeric permit. An additional, independently verifiable requirement ON TOP of every existing gate (cohort window, release, canary, STOP,
// runtime). It never replaces or relaxes one of them: a cohort may evaluate and observe all of its members, but a numeric adjustment is written for a client only
// if that client also holds a permit whose every binding matches the live state at the instant of the write. Staging-gated by the callers.
const crypto = require('node:crypto');

const SCHEMA = 'vdsen-individual-permit-v1';
const POLICY_VERSION = 1;
const DIMENSIONS = ['LOAD', 'REPS', 'REST', 'SETS'];
const PREFIX = 'releaseControl/numericPilot/individualPermits/';

const permitId = (clientId) => 'ip_' + crypto.createHash('sha256').update('individual-permit|' + String(clientId)).digest('hex').slice(0, 32);
const isoMs = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) ? Date.parse(v) : NaN);
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
// T1431b: what the number the athlete logs MEANS (per dumbbell, total, per side...) is a separate, Coach-CONFIRMED fact (coaches/{uid}.loadContracts, same shape as the load-contract inventory).
const loadContractLib = require('../assets/equipment-load-contract.js');

// Shape of a permit the owner issues. Everything that identifies WHAT may be written is a field; nothing is inferred.
function buildPermit(input) {
  if (input.targetRange && input.targetExposure) throw new Error('PERMIT_INVALID:TARGET_RANGE');   // one form only
  const p = {
    schema: SCHEMA, policyVersion: POLICY_VERSION, status: 'APPROVED', revoked: false,
    ownerId: input.ownerId, clientId: input.clientId, planId: input.planId, planRevision: input.planRevision, planContentHash: input.planContentHash,
    pids: [...new Set(input.pids || [])].sort(), adjustmentTypes: [...new Set(input.adjustmentTypes || [])].sort(),
    limits: Object.fromEntries(['maxLoadPct', 'maxLoadAbs', 'maxResultingLoad', 'loadStep', 'maxRepsDelta', 'maxRestDeltaSeconds'].filter((k) => input.limits && input.limits[k] !== undefined).map((k) => [k, input.limits[k]])),   // no undefined: it must be storable as is
    requireRepresentable: input.requireRepresentable !== false, maxApplications: input.maxApplications,
    // Optional binding: LOAD may be applied only when the Coach-confirmed contract of THIS exercise/equipment is exactly this one (e.g. PER_HAND = the logged load is ONE dumbbell).
    ...(input.requiredLoadContract ? { requiredLoadContract: input.requiredLoadContract } : {}),
    // ONE exposure, or (T1373) a bounded RANGE of weeks (any day) for a limited run of applications; never both, never open-ended.
    ...(input.targetRange ? { targetRange: { fromWeek: input.targetRange.fromWeek, toWeek: input.targetRange.toWeek } } : { targetExposure: { week: input.targetExposure && input.targetExposure.week, dayIndex: input.targetExposure && input.targetExposure.dayIndex } }),
    startsAt: input.startsAt, expiresAt: input.expiresAt, runtime: { sha: input.runtime && input.runtime.sha, deploymentId: input.runtime && input.runtime.deploymentId },
    generation: input.generation, stopEpoch: input.stopEpoch, appliedKeys: [], appliedCount: 0,
    ...(input.derivedFrom ? { derivedFrom: { mandateIssuedAt: input.derivedFrom.mandateIssuedAt } } : {}),
  };
  const bad = structuralProblem(p);
  if (bad) throw new Error('PERMIT_INVALID:' + bad);
  return p;
}

function structuralProblem(p) {
  if (!p || p.schema !== SCHEMA) return 'SCHEMA';
  if (p.policyVersion !== POLICY_VERSION) return 'POLICY_VERSION';
  for (const f of ['ownerId', 'clientId', 'planId', 'planRevision', 'planContentHash']) if (typeof p[f] !== 'string' || !p[f]) return 'FIELD_' + f;
  if (!Array.isArray(p.pids) || !p.pids.length || p.pids.some((x) => typeof x !== 'string' || !x)) return 'PIDS';
  if (!Array.isArray(p.adjustmentTypes) || !p.adjustmentTypes.length || p.adjustmentTypes.some((t) => !DIMENSIONS.includes(t))) return 'ADJUSTMENT_TYPES';
  if (p.adjustmentTypes.includes('LOAD') && !(Number.isFinite(p.limits && p.limits.maxLoadPct) && p.limits.maxLoadPct > 0 && p.limits.maxLoadPct <= 20)) return 'LIMIT_LOAD_PCT';
  if (p.adjustmentTypes.includes('LOAD') && !(p.limits.maxLoadAbs === undefined || (Number.isFinite(p.limits.maxLoadAbs) && p.limits.maxLoadAbs > 0))) return 'LIMIT_LOAD_ABS';
  for (const k of ['maxResultingLoad', 'loadStep']) if (p.limits && p.limits[k] !== undefined && !(Number.isFinite(p.limits[k]) && p.limits[k] > 0)) return 'LIMIT_' + k;
  if (p.adjustmentTypes.includes('REPS') && !(Number.isSafeInteger(p.limits && p.limits.maxRepsDelta) && p.limits.maxRepsDelta > 0 && p.limits.maxRepsDelta <= 3)) return 'LIMIT_REPS';
  if (p.adjustmentTypes.includes('REST') && !(Number.isFinite(p.limits && p.limits.maxRestDeltaSeconds) && p.limits.maxRestDeltaSeconds > 0 && p.limits.maxRestDeltaSeconds <= 60)) return 'LIMIT_REST';
  // T1468: a permit derived from a standing mandate covers a whole plan (still one change per exercise and week); a hand-issued one stays at 5.
  if (!posInt(p.maxApplications) || p.maxApplications > (p.derivedFrom ? 40 : 5)) return 'MAX_APPLICATIONS';
  if (p.requiredLoadContract !== undefined && !Object.prototype.hasOwnProperty.call(loadContractLib.CONTRACTS, p.requiredLoadContract)) return 'LOAD_CONTRACT';
  if (p.targetRange !== undefined) {
    const r = p.targetRange;
    if (p.targetExposure !== undefined || !r || !Number.isSafeInteger(r.fromWeek) || !Number.isSafeInteger(r.toWeek) || r.fromWeek < 1 || r.toWeek < r.fromWeek || r.toWeek - r.fromWeek > 5) return 'TARGET_RANGE';
  } else if (!p.targetExposure || !Number.isSafeInteger(p.targetExposure.week) || p.targetExposure.week < 1 || !Number.isSafeInteger(p.targetExposure.dayIndex) || p.targetExposure.dayIndex < 0) return 'TARGET_EXPOSURE';
  const a = isoMs(p.startsAt), b = isoMs(p.expiresAt);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a || b - a > 14 * 86400000) return 'VALIDITY';
  if (!p.runtime || typeof p.runtime.sha !== 'string' || !p.runtime.sha || typeof p.runtime.deploymentId !== 'string' || !p.runtime.deploymentId) return 'RUNTIME';
  if (!posInt(p.generation) || !Number.isSafeInteger(p.stopEpoch) || p.stopEpoch < 0) return 'GENERATION_OR_EPOCH';
  return null;
}

// ctx = the live state read INSIDE the writing transaction. Returns { ok, reason } with the FIRST failing binding (closed by default: anything missing denies).
function verifyPermit(permit, ctx) {
  const deny = (reason) => ({ ok: false, reason });
  if (!permit) return deny('PERMIT_ABSENT');
  const bad = structuralProblem(permit);
  if (bad) return deny('PERMIT_MALFORMED_' + bad);
  if (permit.status !== 'APPROVED' || permit.revoked !== false) return deny('PERMIT_REVOKED');
  if (!ctx || !Number.isFinite(ctx.nowMs)) return deny('CLOCK_UNAVAILABLE');
  if (ctx.nowMs < isoMs(permit.startsAt)) return deny('PERMIT_NOT_STARTED');
  if (ctx.nowMs >= isoMs(permit.expiresAt)) return deny('PERMIT_EXPIRED');
  if (permit.ownerId !== ctx.ownerId) return deny('OWNER_MISMATCH');
  if (permit.clientId !== ctx.clientId) return deny('CLIENT_MISMATCH');
  if (permit.planId !== ctx.planId) return deny('PLAN_MISMATCH');
  if (permit.planRevision !== ctx.planRevision) return deny('PLAN_REVISION_MISMATCH');
  if (permit.planContentHash !== ctx.planContentHash) return deny('PLAN_HASH_MISMATCH');
  if (!permit.pids.includes(ctx.pid)) return deny('PID_NOT_AUTHORIZED');
  if (!permit.adjustmentTypes.includes(ctx.dimension)) return deny('ADJUSTMENT_TYPE_NOT_AUTHORIZED');
  if (permit.targetRange) {
    if (!ctx.target || !Number.isSafeInteger(ctx.target.week) || ctx.target.week < permit.targetRange.fromWeek || ctx.target.week > permit.targetRange.toWeek) return deny('TARGET_EXPOSURE_MISMATCH');
  } else if (!ctx.target || ctx.target.week !== permit.targetExposure.week || ctx.target.dayIndex !== permit.targetExposure.dayIndex) return deny('TARGET_EXPOSURE_MISMATCH');
  if (!permit.runtime || permit.runtime.sha !== (ctx.runtime && ctx.runtime.sha) || permit.runtime.deploymentId !== (ctx.runtime && ctx.runtime.deploymentId)) return deny('RUNTIME_MISMATCH');
  if (permit.generation !== ctx.generation) return deny('GENERATION_MISMATCH');
  if (permit.stopEpoch !== ctx.stopEpoch) return deny('STOP_EPOCH_MISMATCH');
  // T1423: a decision may rest only on a COMPLETE exercise exposure. A partially performed exercise (fewer confirmed sets than prescribed) is never evidence for a numeric change.
  if (ctx.evidence && Number.isFinite(ctx.evidence.plannedSets) && ctx.evidence.plannedSets > 0 && !(ctx.evidence.loggedSets >= ctx.evidence.plannedSets)) return deny('EVIDENCE_PARTIAL');
  if (permit.appliedKeys.includes(ctx.key)) return deny('ALREADY_APPLIED');
  if (permit.appliedCount >= permit.maxApplications) return deny('MAX_APPLICATIONS_REACHED');
  const prev = ctx.previous, next = ctx.applied;
  if (!Number.isFinite(prev) || !Number.isFinite(next)) return deny('MAGNITUDE_UNKNOWN');
  if (next === prev) return deny('NO_CHANGE');
  if (ctx.dimension === 'LOAD') {
    if (prev <= 0) return deny('LOAD_BASE_INVALID');
    if (Math.abs(next - prev) / prev * 100 > permit.limits.maxLoadPct + 1e-9) return deny('LOAD_PCT_LIMIT');
    if (permit.limits.maxLoadAbs !== undefined && Math.abs(next - prev) > permit.limits.maxLoadAbs + 1e-9) return deny('LOAD_ABS_LIMIT');
    // T1466: absolute ceiling and step of the resulting load (set by permits derived from a standing mandate; absent on hand-issued ones).
    if (permit.limits.maxResultingLoad !== undefined && next > permit.limits.maxResultingLoad + 1e-9) return deny('LOAD_CEILING');
    if (permit.limits.loadStep !== undefined && Math.abs(next / permit.limits.loadStep - Math.round(next / permit.limits.loadStep)) > 1e-9) return deny('LOAD_STEP');
    if (permit.requiredLoadContract) {   // the meaning of the logged number must be confirmed by the Coach and be the one this permit was issued for; nothing is inferred from the equipment type
      const lc = ctx.loadContract;
      if (!lc || !lc.contract) return deny((lc && lc.reason) || 'LOAD_CONTRACT_UNCONFIRMED');
      if (lc.contract !== permit.requiredLoadContract) return deny('LOAD_CONTRACT_MISMATCH');
    }
    if (permit.requireRepresentable && ctx.representable !== true) return deny('LOAD_NOT_REPRESENTABLE');
  } else if (ctx.dimension === 'REPS') {
    if (Math.abs(next - prev) > permit.limits.maxRepsDelta) return deny('REPS_LIMIT');
  } else if (ctx.dimension === 'SETS') {
    if (Math.abs(next - prev) > 1) return deny('SETS_LIMIT');
  } else if (ctx.dimension === 'REST') {
    if (Math.abs(next - prev) > permit.limits.maxRestDeltaSeconds) return deny('REST_LIMIT');
  }
  return { ok: true, reason: null };
}

// The fields the same transaction writes back so the permit can never be used twice for one key or beyond its count.
function consume(permit, key, nowIso, extra) {
  return Object.assign({ appliedKeys: [...permit.appliedKeys, key], appliedCount: permit.appliedCount + 1, lastAppliedAt: nowIso }, extra && extra.loadContract ? { lastLoadContract: extra.loadContract } : {});
}


// T1457: what an earlier permit for the same athlete means for a NEW issue. A permit that is still unrevoked, unexpired and unused blocks the new one, EXCEPT when it is
// provably stale: it was issued under another STOP epoch or another runtime than the ones being issued now. A stale permit can apply nothing (verifyPermit and the lane
// deny every binding that moved), so replacing it grants no capability that did not exist; the owner no longer has to revoke it by hand after every release.
// Closed by default: a prior permit whose epoch/runtime cannot be read, one owned by somebody else, or one that still matches the live epoch+runtime keeps blocking.
function priorPermitDecision(old, { coachId, stopEpoch, runtime, nowMs }) {
  if (!old) return { block: false, supersedes: null };
  const open = old.revoked === false && Date.parse(old.expiresAt) > nowMs && old.appliedCount < old.maxApplications;
  if (!open) return { block: false, supersedes: null };
  const readable = old.ownerId === coachId && Number.isSafeInteger(old.stopEpoch) && old.runtime && typeof old.runtime.sha === 'string' && typeof old.runtime.deploymentId === 'string';
  const stale = readable && (old.stopEpoch !== stopEpoch || old.runtime.sha !== (runtime && runtime.sha) || old.runtime.deploymentId !== (runtime && runtime.deploymentId));
  if (!stale) return { block: true, supersedes: null };
  return { block: false, supersedes: { stopEpoch: old.stopEpoch, runtimeSha: old.runtime.sha, deploymentId: old.runtime.deploymentId, issuedAt: old.issuedAt || null, startsAt: old.startsAt, expiresAt: old.expiresAt, appliedCount: old.appliedCount, maxApplications: old.maxApplications } };
}

module.exports = { SCHEMA, POLICY_VERSION, PREFIX, permitId, buildPermit, verifyPermit, consume, structuralProblem, priorPermitDecision };

// ---- issuing and revoking (staging route; the actor is ALWAYS the verified Coach uid, and every identity/binding value is read from the live documents, never from the body) ----
async function issuePermit({ db, coachId, cohortId, request, runtime, clock = Date.now }) {
  const numeric = require('./_numericPilotContract.js');
  const fail = (code) => { throw new Error(code); };
  if (!/^cohort-\d{2}$/.test(String(cohortId || ''))) fail('COHORT_INVALID');
  if (!request || typeof request.clientId !== 'string' || !request.clientId) fail('CLIENT_REQUIRED');
  const clientRef = db.collection('clients').doc(request.clientId);
  return db.runTransaction(async (tx) => {
    const clientSnap = await tx.get(clientRef), client = clientSnap.exists ? clientSnap.data() : null;
    if (!client || client.coachId !== coachId) fail('NOT_YOUR_CLIENT');
    const coach = await tx.get(db.collection('coaches').doc(coachId)); if (!coach.exists || (coach.data() || {}).role !== 'coach') fail('NOT_A_COACH');
    const planRef = db.collection('plans').doc(String(client.activePlanId || '_')), planSnap = await tx.get(planRef), plan = planSnap.exists ? planSnap.data() : null;
    if (!plan || plan.clientId !== request.clientId || plan.coachId !== coachId) fail('PLAN_NOT_ACTIVE');
    const control = await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')), ctl = control.exists ? control.data() : null;
    const cohort = await tx.get(db.collection('releaseControl').doc('numericPilot_cohort_' + cohortId)), co = cohort.exists ? cohort.data() : null;
    if (!ctl || !Number.isSafeInteger(ctl.stopEpoch)) fail('STOP_EPOCH_UNKNOWN');
    if (!co || !Number.isSafeInteger(co.fenceGeneration)) fail('GENERATION_UNKNOWN');
    const livePids = new Set(); ((plan.days) || []).forEach((d) => (d.exercises || []).forEach((e) => { if (e.prescriptionExerciseId) livePids.add(e.prescriptionExerciseId); }));
    const pids = (request.pids || []); if (!pids.length || pids.some((p) => !livePids.has(p))) fail('PID_NOT_IN_PLAN');
    const permit = buildPermit({
      ownerId: coachId, clientId: request.clientId, planId: client.activePlanId, planRevision: numeric.snapshotVersion(planSnap), planContentHash: numeric.computeTrainingPrescriptionHash(plan),
      pids, adjustmentTypes: request.adjustmentTypes, requiredLoadContract: request.requiredLoadContract, limits: request.limits, requireRepresentable: request.requireRepresentable, maxApplications: request.maxApplications, targetExposure: request.targetExposure, targetRange: request.targetRange,
      startsAt: request.startsAt, expiresAt: request.expiresAt, runtime: { sha: runtime && runtime.sha, deploymentId: runtime && runtime.deploymentId }, generation: co.fenceGeneration, stopEpoch: ctl.stopEpoch });
    const ref = db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(permitId(request.clientId));
    const prior = await tx.get(ref), old = prior.exists ? prior.data() : null;
    const prev = priorPermitDecision(old, { coachId, stopEpoch: ctl.stopEpoch, runtime, nowMs: clock() });
    if (prev.block) fail('PERMIT_ALREADY_ACTIVE');
    permit.issuedAt = new Date(clock()).toISOString(); permit.cohortId = cohortId;
    if (prev.supersedes) permit.supersedes = prev.supersedes;   // T1457: trace of the stale permit this one replaces
    tx.set(ref, permit);
    return { status: 'ISSUED', permitId: permitId(request.clientId) };
  });
}

async function revokePermit({ db, coachId, clientId, clock = Date.now }) {
  const ref = db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(permitId(clientId));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    // T1466: the same single switch also turns off the standing mandate, so nothing is derived again after a revocation.
    const mRef = db.collection('releaseControl').doc('numericPilot').collection('standingMandates').doc(permitId(clientId)), mSnap = await tx.get(mRef);
    const mandate = mSnap && mSnap.exists === true ? mSnap.data() : null;
    // T1492: a new athlete covered by the Coach's rule can be switched off before its mandate exists; the switch is then recorded as a revoked mandate.
    const standing = require('./_standingMandate.js');
    const rule = !snap.exists && !mandate ? await standing.coveringRule({ db, read: (r) => tx.get(r), clientId }) : null;
    if (rule && rule.ownerId !== coachId) throw new Error('NOT_YOUR_PERMIT');
    if (!snap.exists && !mandate && !rule) throw new Error('PERMIT_ABSENT');
    if ((snap.exists && snap.data().ownerId !== coachId) || (mandate && mandate.ownerId !== coachId)) throw new Error('NOT_YOUR_PERMIT');
    // T1451: the individual lane's state (if any) is closed in the same transaction, so a revoked permit can never leave an open lane behind.
    const laneDoc = db.collection('releaseControl').doc('numericPilot').collection('individualLane').doc(permitId(clientId)), laneSnap = await tx.get(laneDoc);
    const at = new Date(clock()).toISOString();
    if (snap.exists) tx.set(ref, { revoked: true, status: 'REVOKED', revokedAt: at, revokedBy: coachId }, { merge: true });
    if (mandate) tx.set(mRef, { enabled: false, revokedAt: at, revokedBy: coachId }, { merge: true });
    if (rule) tx.set(mRef, Object.assign(standing.mandateFromRule(rule, clientId, at), { enabled: false, revokedAt: at, revokedBy: coachId }));
    if (laneSnap.exists) tx.set(laneDoc, { enabled: false, revokedAt: at, revokedBy: coachId }, { merge: true });   // T1431: the audit trail names the verified actor (the owner, checked above)
    return { status: 'REVOKED' };
  });
}
module.exports.issuePermit = issuePermit; module.exports.revokePermit = revokePermit;

// The Coach-confirmed contract for ONE exercise on the live coach document. -> { contract, scope, reason } (contract null when unconfirmed/invalid: the permit then denies, it never defaults).
function loadContractFor({ coachDoc, exerciseId, equipmentId, clientId, recordedUnit }) {
  const g = loadContractLib.gateLoad({ inventory: coachDoc && coachDoc.loadContracts, exerciseId, equipmentId, clientId, recordedUnit, direction: 'UP' });
  return g.allowed ? { contract: g.contract, scope: g.scope, reason: null } : { contract: null, scope: g.scope || null, reason: g.reason };
}
module.exports.loadContractFor = loadContractFor;

// T1451 (owner decision 2026-12-21): in the individual lane, an UPWARD load move on a list of available loads (dumbbells, fixed implements) rounds UP to the
// next available step instead of to the nearest one, so a small rule step (e.g. 2.5 % of 20 kg) is not swallowed by 2-kg steps. The permit's own limits
// (maxLoadPct / maxLoadAbs, checked by verifyPermit) still bound the move: a step above them is DENIED, never replaced by a lower one; the list's maximum is
// the per-hand ceiling (above it the resolver answers OUT_OF_RANGE). Every other case returns undefined, i.e. the resolver's unchanged default (NEAREST).
function loadRoundingModeFor({ individual, loadIncrement, direction }) {
  return individual === true && direction === 'UP' && loadIncrement && loadIncrement.kind === 'AVAILABLE_LOADS' ? 'CEIL' : undefined;
}
module.exports.loadRoundingModeFor = loadRoundingModeFor;

// T1367: read-only supervision summary for the Coach (never a write). Enumerated states and counts only; the permit's own bindings are shown, nothing is inferred.
async function supervisionStatus({ db, coachId, clientId, clock = Date.now }) {
  const clientSnap = await db.collection('clients').doc(clientId).get();
  if (!clientSnap.exists || (clientSnap.data() || {}).coachId !== coachId) throw new Error('NOT_YOUR_CLIENT');
  const snap = await db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(permitId(clientId)).get();
  const ctl = await db.collection('releaseControl').doc('autoCohortRenewalControl').get(), c = ctl.exists ? ctl.data() : null;
  const engine = { stopped: !(c && c.enabled === true && c.stopped === false), stopEpoch: c && Number.isSafeInteger(c.stopEpoch) ? c.stopEpoch : null };
  const mandate = await require('./_standingMandate.js').mandateStatus({ db, coachId, clientId });   // T1466
  const extra = mandate ? { mandate } : {};
  if (!snap.exists) return { permit: { state: 'ABSENT' }, engine, ...extra };
  const p = snap.data(), now = clock();
  let state = 'ACTIVE';
  if (p.revoked === true) state = 'REVOKED';
  else if (Date.parse(p.expiresAt) <= now) state = 'EXPIRED';
  else if (Date.parse(p.startsAt) > now) state = 'NOT_STARTED';
  else if ((p.appliedCount || 0) >= (p.maxApplications || 1)) state = 'USED';
  return { permit: { state, pids: p.pids, adjustmentTypes: p.adjustmentTypes, limits: p.limits, targetExposure: p.targetExposure || null, targetRange: p.targetRange || null, requireRepresentable: p.requireRepresentable,
    appliedCount: p.appliedCount || 0, maxApplications: p.maxApplications, startsAt: p.startsAt, expiresAt: p.expiresAt, revokedAt: p.revokedAt || null }, engine, ...extra };
}
module.exports.supervisionStatus = supervisionStatus;
