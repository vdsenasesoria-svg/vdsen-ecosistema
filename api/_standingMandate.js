'use strict';
// T1466: STANDING MANDATE. The Coach authorizes ONCE a capped rule for their OWN athlete account; the trusted executor then derives individual permits from it, so there
// is nothing to decide per cycle. It never widens anything: a derived permit is an ordinary individual permit (same structure, same `verifyPermit`, same individual lane),
// never wider than the mandate, and the mandate itself is never wider than HARD_CAPS below, whatever its document says.
//   - Written ONLY by the protected lane (issue / restamp). The executor may only read it, or switch it off (revocation can only reduce authority).
//   - Bound to one STOP epoch, one runtime and the exact magnitude policy bytes: any of them moving disables it until the protected lane restamps or reissues it.
//   - One load change per exercise and target week, kept in a ledger outside the permit so that replacing a permit never reopens a week already used.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const permitLib = require('./_individualPermit.js');
const laneLib = require('./_individualLane.js');
const eligibility = require('./_clientEligibility.js');

const SCHEMA = 'vdsen-standing-mandate-v1';
// Owner decision: dumbbells, +10 % per exposure, at most +4 kg, 2 kg steps, 40 kg per hand. Constants, not request fields.
const HARD_CAPS = Object.freeze({ maxLoadPct: 10, maxLoadAbs: 4, maxResultingLoad: 40, loadStep: 2 });
const CONTRACT = 'PER_HAND';
const LAST_TARGET_WEEK = 5;   // week 6 is the deload: never a target
const VALIDITY_MS = 14 * 24 * 3600 * 1000;
const POLICY_FILES = ['progression-magnitude-policy.js', 'progression-structural-policy.js'];
const COHORT_IDS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((n) => 'cohort-' + n);

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const snapData = (s) => (s && s.exists === true ? s.data() : null);
const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');

const numericPilot = (db) => db.collection('releaseControl').doc('numericPilot');
const mandateRef = (db, clientId) => numericPilot(db).collection('standingMandates').doc(permitLib.permitId(clientId));
const ledgerRef = (db, clientId) => numericPilot(db).collection('mandateLedger').doc(permitLib.permitId(clientId));
const changeKey = (planId, exerciseId, week) => 'w_' + sha256(planId + '|' + exerciseId + '|' + week).slice(0, 24);

// The methodology the owner authorized is the one in these files. Line endings are normalized so the same commit hashes the same everywhere.
function policyHash() {
  return sha256(POLICY_FILES.map((f) => fs.readFileSync(path.join(__dirname, '..', 'assets', f), 'utf8').replace(/\r\n/g, '\n')).join('\n'));
}

function mandateProblem(m) {
  if (!m || m.schema !== SCHEMA) return 'SCHEMA';
  if (typeof m.ownerId !== 'string' || !m.ownerId || m.clientId !== m.ownerId) return 'OWNER_ONLY';   // the Coach's own athlete account, never a client
  const l = m.limits || {};
  for (const k of ['maxLoadPct', 'maxLoadAbs', 'maxResultingLoad']) if (!(Number.isFinite(l[k]) && l[k] > 0 && l[k] <= HARD_CAPS[k])) return 'LIMIT_' + k;
  if (l.loadStep !== HARD_CAPS.loadStep) return 'LIMIT_loadStep';
  if (!Array.isArray(m.adjustmentTypes) || m.adjustmentTypes.length !== 1 || m.adjustmentTypes[0] !== 'LOAD') return 'LOAD_ONLY';
  if (m.requiredLoadContract !== CONTRACT || m.requireRepresentable !== true) return 'CONTRACT';
  if (!Number.isSafeInteger(m.approvedStopEpoch) || m.approvedStopEpoch < 0) return 'EPOCH';
  if (!m.approvedRuntime || !/^[a-f0-9]{40}$/.test(m.approvedRuntime.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(m.approvedRuntime.deploymentId || '')) return 'RUNTIME';
  if (typeof m.policyHash !== 'string' || !/^[a-f0-9]{64}$/.test(m.policyHash)) return 'POLICY';
  if (!Number.isFinite(Date.parse(m.issuedAt))) return 'ISSUED_AT';
  return null;
}
const revoked = (m) => m.enabled !== true || (m.revokedAt !== null && m.revokedAt !== undefined);

// Exercises of the live plan that the mandate covers: linked, with a KG list of available loads and a Coach-CONFIRMED per-hand contract. Nothing is inferred.
function eligiblePids({ plan, coach, clientId }) {
  const equipmentContext = require('../assets/equipment-context.js');
  const visualCatalog = require('../assets/exercise-visual-catalog.js');
  const links = coach && coach.exerciseLinks && typeof coach.exerciseLinks === 'object' ? coach.exerciseLinks : {};
  const out = [];
  for (const d of (plan.days || [])) for (const e of (d.exercises || [])) {
    const pid = e.prescriptionExerciseId; if (!pid) continue;
    const exerciseId = e.exerciseId || (typeof links[pid] === 'string' ? links[pid] : null); if (!exerciseId) continue;
    let ref = null; try { ref = equipmentContext.equipmentRefForExercise({ catalog: visualCatalog, exerciseId, config: coach.equipmentIncrements }); } catch (_) { ref = null; }
    const inc = ref && ref.loadIncrement;
    if (!inc || inc.kind !== 'AVAILABLE_LOADS' || inc.unit !== 'KG') continue;
    if (permitLib.loadContractFor({ coachDoc: coach, exerciseId, equipmentId: ref.equipmentId || null, clientId, recordedUnit: null }).contract !== CONTRACT) continue;
    out.push(pid);
  }
  return [...new Set(out)].sort();
}

// From the week after the last one with a finished session, up to week 5 (or the plan's own length).
function targetRangeFor({ entries, plan }) {
  let done = 1;
  for (const k of Object.keys(entries || {})) { const m = /^done_(\d+)_\d+$/.exec(k); if (m && entries[k]) done = Math.max(done, Number(m[1])); }
  const weeks = Number(plan && plan.weeks);
  const last = Number.isSafeInteger(weeks) && weeks > 0 ? Math.min(LAST_TARGET_WEEK, weeks) : LAST_TARGET_WEEK;
  return done + 1 > last ? null : { fromWeek: done + 1, toWeek: last };
}

// Called by the trusted executor BEFORE it evaluates. -> { status }: DERIVED (permit + lane written in this transaction), CURRENT, or a fixed reason word. Closed by default.
async function deriveFromMandate({ db, clientId, planId, runtime, clock = Date.now }) {
  const none = (status) => ({ status });
  const peek = snapData(await mandateRef(db, clientId).get());
  if (!peek) return none('NO_MANDATE');   // everyone else: one read, nothing changes
  const numeric = require('./_numericPilotContract.js');
  const shadow = require('../assets/progression-auto-apply-shadow.js');
  const liveHash = policyHash();
  return db.runTransaction(async (tx) => {
    const m = snapData(await tx.get(mandateRef(db, clientId)));
    if (!m) return none('NO_MANDATE');
    const bad = mandateProblem(m); if (bad) return none('MANDATE_MALFORMED_' + bad);
    if (revoked(m)) return none('MANDATE_REVOKED');
    if (m.clientId !== clientId) return none('CLIENT_MISMATCH');
    const control = snapData(await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')));
    if (!control || control.stopEpoch !== m.approvedStopEpoch) return none('STOP_EPOCH_CHANGED');
    if (!runtime || runtime.sha !== m.approvedRuntime.sha || runtime.deploymentId !== m.approvedRuntime.deploymentId) return none('RUNTIME_MISMATCH');
    const approval = snapData(await tx.get(db.collection('releaseControl').doc('numericOperationalRuntime')));
    if (!approval || approval.enabled !== true || approval.runtimeSha !== runtime.sha || approval.deploymentId !== runtime.deploymentId) return none('RUNTIME_NOT_APPROVED');
    if (m.policyHash !== liveHash) return none('POLICY_CHANGED');
    const client = snapData(await tx.get(db.collection('clients').doc(clientId)));
    if (!client || client.coachId !== m.ownerId || client.activePlanId !== planId || !eligibility.isClientStatusValid(client)) return none('PLAN_MISMATCH');
    const coach = snapData(await tx.get(db.collection('coaches').doc(m.ownerId)));
    if (!coach || coach.role !== 'coach') return none('NOT_A_COACH');
    const planSnap = await tx.get(db.collection('plans').doc(planId)), plan = snapData(planSnap);
    if (!plan || plan.clientId !== clientId || plan.coachId !== m.ownerId || !eligibility.isPlanStatusValid(plan, client)) return none('PLAN_MISMATCH');
    for (const id of COHORT_IDS) {
      const fence = snapData(await tx.get(db.collection('releaseControl').doc('numericPilot_cohort_' + id)));
      const w = fence && fence.windows && Object.prototype.hasOwnProperty.call(fence.windows, clientId) ? fence.windows[clientId] : null;
      if (w && w.enabled === true && Date.parse(w.expiresAt) > clock()) return none('COHORT_WINDOW_OPEN');
    }
    const pRef = laneLib.permitRef(db, clientId), lRef = laneLib.laneRef(db, clientId);
    const old = snapData(await tx.get(pRef)), lane = snapData(await tx.get(lRef));
    const meso = snapData(await tx.get(db.collection('logs').doc(clientId).collection('mesos').doc(planId)));
    const root = snapData(await tx.get(db.collection('logs').doc(clientId)));
    // A revocation made after this mandate was issued stays: deriving never undoes the owner's switch.
    const since = Date.parse(m.issuedAt), standsAfter = (at) => !(Date.parse(at) < since);
    if (old && old.revoked !== false && standsAfter(old.revokedAt)) return none('PERMIT_REVOKED_BY_OWNER');
    if (lane && lane.enabled === false && standsAfter(lane.revokedAt)) return none('LANE_DISABLED');
    const nowMs = clock();
    const prior = permitLib.priorPermitDecision(old, { coachId: m.ownerId, stopEpoch: control.stopEpoch, runtime, nowMs });
    if (prior.block && !old.derivedFrom) return none('MANUAL_PERMIT_ACTIVE');   // a permit issued by hand is never replaced while it can still be used
    const pids = eligiblePids({ plan, coach, clientId });
    if (!pids.length) return none('NO_ELIGIBLE_EXERCISE');
    const authoritative = shadow.selectLogAuthority(meso, root, planId);
    const range = targetRangeFor({ entries: authoritative && authoritative.entries, plan });
    if (!range) return none('NO_TARGET_WEEK');
    const planRevision = numeric.snapshotVersion(planSnap), planContentHash = numeric.computeTrainingPrescriptionHash(plan);
    if (prior.block && old.derivedFrom.mandateIssuedAt === m.issuedAt && old.planId === planId && old.planRevision === planRevision && old.planContentHash === planContentHash
      && old.pids.join() === pids.join() && old.targetRange && old.targetRange.toWeek === range.toWeek && !permitLib.structuralProblem(old) && lane && !laneLib.laneStateProblem(lane)) return none('CURRENT');
    const startsAt = isoSeconds(nowMs - 1000), expiresAt = isoSeconds(nowMs - 1000 + VALIDITY_MS);
    const permit = permitLib.buildPermit({
      ownerId: m.ownerId, clientId, planId, planRevision, planContentHash, pids, adjustmentTypes: ['LOAD'], limits: m.limits, requiredLoadContract: CONTRACT, requireRepresentable: true,
      maxApplications: Math.min(5, pids.length * (range.toWeek - range.fromWeek + 1)), targetRange: range, startsAt, expiresAt,
      runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId }, generation: 1, stopEpoch: control.stopEpoch });
    permit.issuedAt = new Date(nowMs).toISOString(); permit.lane = 'INDIVIDUAL';
    permit.derivedFrom = { mandateIssuedAt: m.issuedAt };
    tx.set(pRef, permit);
    tx.set(lRef, laneLib.buildLaneState({ permitId: permitLib.permitId(clientId), clientId, startsAt, expiresAt, runtime, stopEpoch: control.stopEpoch, issuedAt: permit.issuedAt }));
    return none('DERIVED');
  });
}

// ---- protected lane only (scripts/pilot/individual-permit-ops.cjs). Never reachable from a web route or an executor verb. ----
async function liveBindings(db, tx, coachId, runtime) {
  const fail = (code) => { throw new Error(code); };
  if (!runtime || !/^[a-f0-9]{40}$/.test(runtime.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(runtime.deploymentId || '')) fail('RUNTIME_UNBOUND');
  const coach = snapData(await tx.get(db.collection('coaches').doc(coachId)));
  if (!coach || coach.role !== 'coach') fail('NOT_A_COACH');
  const control = snapData(await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')));
  if (!control || !Number.isSafeInteger(control.stopEpoch)) fail('STOP_EPOCH_UNKNOWN');
  const approval = snapData(await tx.get(db.collection('releaseControl').doc('numericOperationalRuntime')));
  if (!approval || approval.enabled !== true || approval.runtimeSha !== runtime.sha || approval.deploymentId !== runtime.deploymentId) fail('RUNTIME_NOT_APPROVED');
  return { approvedStopEpoch: control.stopEpoch, approvedRuntime: { sha: runtime.sha, deploymentId: runtime.deploymentId } };
}

async function issueMandate({ db, coachId, clientId, runtime, clock = Date.now }) {
  if (!clientId || clientId !== coachId) throw new Error('MANDATE_OWNER_ONLY');
  return db.runTransaction(async (tx) => {
    const client = snapData(await tx.get(db.collection('clients').doc(clientId)));
    if (!client || client.coachId !== coachId) throw new Error('NOT_YOUR_CLIENT');
    const bound = await liveBindings(db, tx, coachId, runtime);
    const at = new Date(clock()).toISOString();
    const mandate = Object.assign({ schema: SCHEMA, enabled: true, revokedAt: null, ownerId: coachId, clientId, limits: Object.assign({}, HARD_CAPS), adjustmentTypes: ['LOAD'],
      requiredLoadContract: CONTRACT, requireRepresentable: true, policyHash: policyHash(), issuedAt: at, stampedAt: at }, bound);
    const bad = mandateProblem(mandate); if (bad) throw new Error('MANDATE_INVALID:' + bad);
    tx.set(mandateRef(db, clientId), mandate);
    return { status: 'MANDATE_ISSUED', stopEpoch: bound.approvedStopEpoch };
  });
}

// Last step of a release: the same authorization is bound to the new STOP epoch and runtime. A revoked mandate, or a changed methodology, is never restamped.
async function restampMandate({ db, coachId, clientId, runtime, clock = Date.now }) {
  return db.runTransaction(async (tx) => {
    const m = snapData(await tx.get(mandateRef(db, clientId)));
    if (!m || mandateProblem(m) || m.ownerId !== coachId) throw new Error('MANDATE_ABSENT');
    if (revoked(m)) throw new Error('MANDATE_REVOKED');
    if (m.policyHash !== policyHash()) throw new Error('MANDATE_POLICY_CHANGED');
    const bound = await liveBindings(db, tx, coachId, runtime);
    tx.set(mandateRef(db, clientId), Object.assign({}, m, bound, { stampedAt: new Date(clock()).toISOString() }));
    return { status: 'MANDATE_RESTAMPED', stopEpoch: bound.approvedStopEpoch };
  });
}

// Read-only, for the Coach's supervision panel.
async function mandateStatus({ db, coachId, clientId }) {
  const snap = await mandateRef(db, clientId).get(), m = snapData(snap);
  if (!m || m.ownerId !== coachId) return null;
  const ctl = snapData(await db.collection('releaseControl').doc('autoCohortRenewalControl').get());
  let state = 'ACTIVE';
  if (revoked(m)) state = 'REVOKED';
  else if (mandateProblem(m) || !ctl || ctl.stopEpoch !== m.approvedStopEpoch) state = 'STOPPED';
  const ledger = snapData(await ledgerRef(db, clientId).get());
  const changes = Object.values((ledger && ledger.changes) || {}).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);
  return { state, limits: m.limits, changes };
}

module.exports = { SCHEMA, HARD_CAPS, mandateRef, ledgerRef, changeKey, policyHash, mandateProblem, eligiblePids, targetRangeFor, deriveFromMandate, issueMandate, restampMandate, mandateStatus };
