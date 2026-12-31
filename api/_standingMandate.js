'use strict';
// T1466: STANDING MANDATE. The Coach authorizes ONCE a capped rule for an athlete of theirs; the trusted executor then derives individual permits from it, so there
// is nothing to decide per cycle. T1489 (owner decision 2026-12-30): every athlete of the Coach, not only the Coach's own account; one mandate per athlete, so each one
// can be switched off on its own. It never widens anything: a derived permit is an ordinary individual permit (same structure, same `verifyPermit`, same individual lane),
// never wider than the mandate, and the mandate itself is never wider than HARD_CAPS below, whatever its document says.
//   - Written by the protected lane (issue / restamp). The executor may read it or switch it off (revocation can only reduce authority). Its ONE creation path
//     (T1492, owner decision 2026-12-30) copies the Coach's new-client rule, which only the protected lane writes, for an athlete registered after that rule.
//   - Bound to one STOP epoch, one runtime and the exact magnitude policy bytes: any of them moving disables it until the protected lane restamps or reissues it.
//   - One change (load, reps, sets or rest) per exercise and target week, kept in a ledger outside the permit so that replacing a permit never reopens a week already used.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const permitLib = require('./_individualPermit.js');
const laneLib = require('./_individualLane.js');
const eligibility = require('./_clientEligibility.js');
const loadRules = require('./_loadProgression.js');

const SCHEMA = 'vdsen-standing-mandate-v2';
const RULE_SCHEMA = 'vdsen-new-client-rule-v1';
// Owner decision (T1468): every kind of equipment, progression by load, reps, sets or rest. +10 % load per exposure at most; the step and the absolute cap of each
// kind of equipment live in _loadProgression.js (dumbbells stay at +4 kg, 2 kg steps and 40 kg per hand). Constants, not request fields.
const HARD_CAPS = Object.freeze({ maxLoadPct: loadRules.MAX_LOAD_PCT, maxLoadAbs: 20, maxRepsDelta: 3, maxRestDeltaSeconds: 30 });
const DIMENSIONS = Object.freeze(['LOAD', 'REPS', 'REST', 'SETS']);
const MAX_DERIVED_APPLICATIONS = 40;
const LAST_TARGET_WEEK = 5;   // week 6 is the deload: never a target
const VALIDITY_MS = 14 * 24 * 3600 * 1000;
const POLICY_FILES = ['assets/progression-magnitude-policy.js', 'assets/progression-structural-policy.js', 'api/_loadProgression.js'];
const COHORT_IDS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10'].map((n) => 'cohort-' + n);

const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const snapData = (s) => (s && s.exists === true ? s.data() : null);
const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');

const numericPilot = (db) => db.collection('releaseControl').doc('numericPilot');
const mandateRef = (db, clientId) => numericPilot(db).collection('standingMandates').doc(permitLib.permitId(clientId));
const ledgerRef = (db, clientId) => numericPilot(db).collection('mandateLedger').doc(permitLib.permitId(clientId));
const ruleRef = (db, coachId) => numericPilot(db).collection('newClientRules').doc(permitLib.permitId(coachId));
const changeKey = (planId, exerciseId, week) => 'w_' + sha256(planId + '|' + exerciseId + '|' + week).slice(0, 24);

// The methodology the owner authorized is the one in these files. Line endings are normalized so the same commit hashes the same everywhere.
function policyHash() {
  return sha256(POLICY_FILES.map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n')).join('\n'));
}

function mandateProblem(m) {
  if (!m || m.schema !== SCHEMA) return 'SCHEMA';
  // Whose athlete it is is proven against the live client document (coachId) when the mandate is issued and every time it is used.
  if (typeof m.ownerId !== 'string' || !m.ownerId || typeof m.clientId !== 'string' || !m.clientId) return 'BINDING';
  const l = m.limits || {};
  for (const k of Object.keys(HARD_CAPS)) if (!(Number.isFinite(l[k]) && l[k] > 0 && l[k] <= HARD_CAPS[k])) return 'LIMIT_' + k;
  if (!Array.isArray(m.adjustmentTypes) || !m.adjustmentTypes.length || m.adjustmentTypes.some((t) => !DIMENSIONS.includes(t))) return 'ADJUSTMENT_TYPES';
  if (!Number.isSafeInteger(m.approvedStopEpoch) || m.approvedStopEpoch < 0) return 'EPOCH';
  if (!m.approvedRuntime || !/^[a-f0-9]{40}$/.test(m.approvedRuntime.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(m.approvedRuntime.deploymentId || '')) return 'RUNTIME';
  if (typeof m.policyHash !== 'string' || !/^[a-f0-9]{64}$/.test(m.policyHash)) return 'POLICY';
  if (!Number.isFinite(Date.parse(m.issuedAt))) return 'ISSUED_AT';
  return null;
}
const revoked = (m) => m.enabled !== true || (m.revokedAt !== null && m.revokedAt !== undefined);
const ruleProblem = (r) => (!r || r.schema !== RULE_SCHEMA ? 'SCHEMA' : mandateProblem(Object.assign({}, r, { schema: SCHEMA, clientId: r.ownerId })));

// The registration instant is the database's own creation time of clients/{id}: no field that an app writes can make an old athlete look new.
function createdMs(snap) {
  const t = snap && snap.createTime;
  if (!t) return NaN;
  return typeof t.toMillis === 'function' ? t.toMillis() : Date.parse(t);
}

// The Coach's new-client rule, only if it covers THIS athlete: registered after the rule was turned on, of that Coach, and not suspended or marked inactive.
async function coveringRule({ db, read, clientId }) {
  const cSnap = await read(db.collection('clients').doc(clientId)), client = snapData(cSnap);
  if (!client || typeof client.coachId !== 'string' || !client.coachId || !eligibility.isClientStatusValid(client)) return null;
  const rule = snapData(await read(ruleRef(db, client.coachId)));
  if (!rule || ruleProblem(rule) || revoked(rule) || rule.ownerId !== client.coachId) return null;
  if (!(createdMs(cSnap) > Date.parse(rule.issuedAt))) return null;
  const advisory = snapData(await read(db.collection('advisory').doc(clientId)));
  return advisory && advisory.coachId === client.coachId && advisory.status === 'INACTIVO' ? null : rule;
}

function mandateFromRule(rule, clientId, at) {
  return { schema: SCHEMA, enabled: true, revokedAt: null, ownerId: rule.ownerId, clientId, limits: Object.assign({}, rule.limits), adjustmentTypes: rule.adjustmentTypes.slice(),
    policyHash: rule.policyHash, approvedStopEpoch: rule.approvedStopEpoch, approvedRuntime: Object.assign({}, rule.approvedRuntime), issuedAt: at, stampedAt: at, enrolledByRule: rule.issuedAt };
}

// Executor side of the rule: writes the mandate of ONE covered athlete that has none. It never replaces a mandate (a switched-off one stays off) and never undoes a
// revocation made by hand. Closed unless the rule is bound to the live STOP epoch, runtime and methodology.
async function enrolFromRule({ db, clientId, runtime, clock = Date.now }) {
  const liveHash = policyHash();
  return db.runTransaction(async (tx) => {
    if (snapData(await tx.get(mandateRef(db, clientId)))) return true;
    const rule = await coveringRule({ db, read: (r) => tx.get(r), clientId });
    if (!rule || rule.policyHash !== liveHash) return false;
    const control = snapData(await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')));
    if (!control || control.stopEpoch !== rule.approvedStopEpoch) return false;
    if (!runtime || runtime.sha !== rule.approvedRuntime.sha || runtime.deploymentId !== rule.approvedRuntime.deploymentId) return false;
    const coach = snapData(await tx.get(db.collection('coaches').doc(rule.ownerId)));
    if (!coach || coach.role !== 'coach') return false;
    const old = snapData(await tx.get(laneLib.permitRef(db, clientId))), lane = snapData(await tx.get(laneLib.laneRef(db, clientId)));
    const since = Date.parse(rule.issuedAt), standsAfter = (at) => !(Date.parse(at) < since);
    if (old && old.revoked === true && standsAfter(old.revokedAt)) return false;
    if (lane && lane.enabled === false && lane.revokedAt && standsAfter(lane.revokedAt)) return false;
    tx.set(mandateRef(db, clientId), mandateFromRule(rule, clientId, new Date(clock()).toISOString()));
    return true;
  });
}

// Every prescribed exercise of the live plan except cardio. Equipment only chooses the load step and cap, so an unidentified machine is covered too.
function eligiblePids({ plan }) {
  const out = [];
  for (const d of (plan.days || [])) for (const e of (d.exercises || [])) if (e.prescriptionExerciseId && e.exerciseType !== 'cardio') out.push(e.prescriptionExerciseId);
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
  if (!peek && !(await enrolFromRule({ db, clientId, runtime, clock }))) return none('NO_MANDATE');   // everyone else: nothing is written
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
    const pids = eligiblePids({ plan });
    if (!pids.length) return none('NO_ELIGIBLE_EXERCISE');
    const authoritative = shadow.selectLogAuthority(meso, root, planId);
    const range = targetRangeFor({ entries: authoritative && authoritative.entries, plan });
    if (!range) return none('NO_TARGET_WEEK');
    const planRevision = numeric.snapshotVersion(planSnap), planContentHash = numeric.computeTrainingPrescriptionHash(plan);
    if (prior.block && old.derivedFrom.mandateIssuedAt === m.issuedAt && old.planId === planId && old.planRevision === planRevision && old.planContentHash === planContentHash
      && old.pids.join() === pids.join() && old.targetRange && old.targetRange.toWeek === range.toWeek && !permitLib.structuralProblem(old) && lane && !laneLib.laneStateProblem(lane)) return none('CURRENT');
    const startsAt = isoSeconds(nowMs - 1000), expiresAt = isoSeconds(nowMs - 1000 + VALIDITY_MS);
    const permit = permitLib.buildPermit({
      ownerId: m.ownerId, clientId, planId, planRevision, planContentHash, pids, adjustmentTypes: m.adjustmentTypes, limits: m.limits, requireRepresentable: false,
      maxApplications: Math.min(MAX_DERIVED_APPLICATIONS, pids.length * (range.toWeek - range.fromWeek + 1)), targetRange: range, startsAt, expiresAt, derivedFrom: { mandateIssuedAt: m.issuedAt },
      runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId }, generation: 1, stopEpoch: control.stopEpoch });
    permit.issuedAt = new Date(nowMs).toISOString(); permit.lane = 'INDIVIDUAL';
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

async function issueMandate({ db, coachId, clientId, runtime, keepRevoked = false, clock = Date.now }) {
  if (!coachId || !clientId) throw new Error('CLIENT_REQUIRED');
  return db.runTransaction(async (tx) => {
    const client = snapData(await tx.get(db.collection('clients').doc(clientId)));
    if (!client || client.coachId !== coachId) throw new Error('NOT_YOUR_CLIENT');
    if (keepRevoked) { const prior = snapData(await tx.get(mandateRef(db, clientId))); if (prior && revoked(prior)) return { status: 'MANDATE_KEPT_REVOKED' }; }
    const bound = await liveBindings(db, tx, coachId, runtime);
    const at = new Date(clock()).toISOString();
    const mandate = Object.assign({ schema: SCHEMA, enabled: true, revokedAt: null, ownerId: coachId, clientId, limits: Object.assign({}, HARD_CAPS), adjustmentTypes: DIMENSIONS.slice(),
      policyHash: policyHash(), issuedAt: at, stampedAt: at }, bound);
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

// T1489: the same authorization for the whole roster of ONE coach, one transaction per athlete. It never turns a switched-off mandate back on and skips athletes who
// are suspended or marked inactive by the coach. restampOnly is the step after a release: existing mandates are bound again and nobody new is enrolled.
async function rosterMandates({ db, coachId, runtime, restampOnly = false, clock = Date.now }) {
  if (!coachId) throw new Error('COACH_REQUIRED');
  const roster = await db.collection('clients').where('coachId', '==', coachId).get();
  const count = { total: 0, issued: 0, restamped: 0, revoked: 0, inactive: 0, absent: 0, outdated: 0 };
  for (const doc of roster.docs) {
    const clientId = doc.id, input = { db, coachId, clientId, runtime, clock };
    count.total++;
    const m = snapData(await mandateRef(db, clientId).get());
    if (m && revoked(m)) { count.revoked++; continue; }
    const advisory = snapData(await db.collection('advisory').doc(clientId).get());
    if (!eligibility.isClientStatusValid(doc.data()) || (advisory && advisory.coachId === coachId && advisory.status === 'INACTIVO')) { count.inactive++; continue; }
    if (m && !mandateProblem(m) && m.ownerId === coachId && m.policyHash === policyHash()) { await restampMandate(input); count.restamped++; }
    else if (restampOnly) count[m ? 'outdated' : 'absent']++;
    else if ((await issueMandate(Object.assign({ keepRevoked: true }, input))).status === 'MANDATE_ISSUED') count.issued++;
    else count.revoked++;
  }
  if (restampOnly) await restampNewClientRule({ db, coachId, runtime, clock });
  // A restamp that leaves an authorized athlete behind (changed methodology) must fail loudly: that needs a new issue, not a silent re-authorization.
  if (restampOnly && count.outdated) throw new Error('MANDATE_POLICY_CHANGED');
  return Object.assign({ status: restampOnly ? 'MANDATE_ROSTER_RESTAMPED' : 'MANDATE_ROSTER_ISSUED' }, count);
}

// ---- protected lane only: the Coach's switch for athletes registered from now on. ----
// Turning it on again keeps the original instant, so athletes registered in between stay covered; after an off, only athletes registered later are.
async function setNewClientRule({ db, coachId, runtime, on, clock = Date.now }) {
  if (!coachId) throw new Error('COACH_REQUIRED');
  return db.runTransaction(async (tx) => {
    const ref = ruleRef(db, coachId), old = snapData(await tx.get(ref));
    const at = new Date(clock()).toISOString();
    if (!on) {
      if (old) tx.set(ref, { enabled: false, revokedAt: at }, { merge: true });
      return { status: 'NEW_CLIENT_RULE_OFF' };
    }
    const bound = await liveBindings(db, tx, coachId, runtime);
    const standing = old && !ruleProblem(old) && !revoked(old) && old.ownerId === coachId;
    const rule = Object.assign({ schema: RULE_SCHEMA, enabled: true, revokedAt: null, ownerId: coachId, limits: Object.assign({}, HARD_CAPS), adjustmentTypes: DIMENSIONS.slice(),
      policyHash: policyHash(), issuedAt: standing ? old.issuedAt : at, stampedAt: at }, bound);
    const bad = ruleProblem(rule); if (bad) throw new Error('MANDATE_INVALID:' + bad);
    tx.set(ref, rule);
    return { status: 'NEW_CLIENT_RULE_ON' };
  });
}

// Part of the release step: a rule that is on is bound to the new STOP epoch and runtime; its instant never moves.
async function restampNewClientRule({ db, coachId, runtime, clock = Date.now }) {
  return db.runTransaction(async (tx) => {
    const ref = ruleRef(db, coachId), old = snapData(await tx.get(ref));
    if (!old || ruleProblem(old) || revoked(old) || old.ownerId !== coachId) return false;
    if (old.policyHash !== policyHash()) throw new Error('MANDATE_POLICY_CHANGED');
    const bound = await liveBindings(db, tx, coachId, runtime);
    tx.set(ref, Object.assign({}, old, bound, { stampedAt: new Date(clock()).toISOString() }));
    return true;
  });
}

// Read-only, for the Coach's supervision panel.
async function mandateStatus({ db, coachId, clientId }) {
  const snap = await mandateRef(db, clientId).get();
  // A new athlete covered by the rule shows as on before the first session creates the mandate, so the Coach can also switch it off right away.
  const m = snapData(snap) || await coveringRule({ db, read: (r) => r.get(), clientId });
  if (!m || m.ownerId !== coachId) return null;
  const ctl = snapData(await db.collection('releaseControl').doc('autoCohortRenewalControl').get());
  let state = 'ACTIVE';
  if (revoked(m)) state = 'REVOKED';
  else if ((m.schema === RULE_SCHEMA ? ruleProblem(m) : mandateProblem(m)) || !ctl || ctl.stopEpoch !== m.approvedStopEpoch) state = 'STOPPED';
  const ledger = snapData(await ledgerRef(db, clientId).get());
  const changes = Object.values((ledger && ledger.changes) || {}).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);
  return { state, limits: m.limits, changes };
}

module.exports = { SCHEMA, HARD_CAPS, mandateRef, ledgerRef, changeKey, policyHash, mandateProblem, eligiblePids, targetRangeFor, deriveFromMandate, issueMandate, restampMandate, rosterMandates, mandateStatus,
  ruleRef, coveringRule, mandateFromRule, enrolFromRule, setNewClientRule };
