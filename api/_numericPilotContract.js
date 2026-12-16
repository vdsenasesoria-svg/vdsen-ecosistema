'use strict';

// Independent numeric pilot and multi-cohort contract. This validator grants no authority by itself.
var crypto = require('node:crypto');
var isDeepStrictEqual = require('node:util').isDeepStrictEqual;
var planNormalizer = require('./_vdsen-plan-normalizer.js');
var stopControl = require('./_stopControl.js');
var exerciseTypeOf = planNormalizer.exerciseTypeOf;
var UID = 'z82EDPvsCaabfMN3eGAP3rpxeMt1';
var PLAN = 'yoQVsI7drVJbcHOg4sZQ';
var PID = '506fb437-f151-499a-bbdb-512cd4d0b7c6';
var PILOT_SCHEMA = 'vdsen-numeric-pilot-v1';
var COHORT_SCHEMA = 'vdsen-numeric-cohort-v1';
var COHORT_SCHEMA_V2 = 'vdsen-numeric-cohort-v2';
var COHORT_MAX_CLIENTS = 10;
var PILOT_MAX_TTL_MS = 24 * 3600000;
var COHORT_MAX_TTL_MS = 31 * 24 * 3600000;
var ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
var COHORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var SHA256_RE = /^[a-f0-9]{64}$/;
var ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function timestamp(value) {
  if (typeof value !== 'string' || !ISO.test(value)) return NaN;
  var n = Date.parse(value);
  return Number.isFinite(n) && new Date(n).toISOString() === value.replace('Z', '.000Z') ? n : NaN;
}

function computePidsHash(pids) {
  if (!Array.isArray(pids) || pids.length === 0) return null;
  var valid = pids.every(function(x) { return typeof x === 'string' && ID_RE.test(x) && x !== '*'; });
  if (!valid) return null;
  var sorted = pids.slice().sort();
  if (new Set(sorted).size !== sorted.length) return null;
  return crypto.createHash('sha256').update(sorted.join(',')).digest('hex');
}

// Proposed binding primitive only: callers must still bind this digest to an
// authoritative document version and verify both in their write transaction.
// Firestore-specific values and non-JSON numbers fail closed rather than being
// silently coerced by JSON.stringify.
function computePlanContentHash(plan) {
  function normalize(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || Object.is(value, -0) || (Number.isInteger(value) && !Number.isSafeInteger(value))) throw new Error('INVALID_NUMBER');
      return value;
    }
    if (Array.isArray(value)) {
      return Array.from({ length: value.length }, function(_, i) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) throw new Error('SPARSE_ARRAY');
        return normalize(value[i]);
      });
    }
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('INVALID_VALUE');
    if (Object.getOwnPropertySymbols(value).length) throw new Error('SYMBOL_KEY');
    var normalized = Object.create(null);
    Object.keys(value).sort().forEach(function(key) {
      var descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) throw new Error('ACCESSOR');
      normalized[key] = normalize(descriptor.value);
    });
    return normalized;
  }
  try {
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
    return crypto.createHash('sha256').update(JSON.stringify(normalize(plan)), 'utf8').digest('hex');
  } catch (_) { return null; }
}

// Draft versioned training-only projection. It is not a deployed contract:
// adding/removing fields requires independent compatibility review.
function computeTrainingPrescriptionHash(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || !Array.isArray(plan.days)) return null;
  // Unknown root fields may contain prescription inputs: do not omit them.
  // Nested training data is retained in full in the versioned projection.
  var prescriptiveOptional = ['musclePriorities', 'cardio', 'calentamiento', 'movilidad', 'periodizacion', 'indicaciones', 'notas', 'notes', 'coachNotes'];
  var adminAndNonTraining = ['schema', 'reverse_diet', 'coachId', 'clientId', 'createdAt', 'updatedAt',
    'activatedAt', 'status', 'generatedBy', 'rirByWeekSource', 'supersededAt', 'supersededBy', 'displayName',
    'nutricion', 'nutrition', 'suplementacion', 'supplementation', 'name', 'title', 'clientName',
    'activeActivationId', 'templateId', 'templateName', 'clonedFrom', 'previousPlanId', 'importedAt',
    'approvedAt', 'approvedBy', 'archivedAt', 'aiModel', 'aiGenerated', 'promptVersion'];
  var allowed = new Set(['days', 'weeks', 'daysPerWeek', 'rirByWeek', 'carb_cycling_y3t', 'distribucion_zonas_carga']
    .concat(prescriptiveOptional, adminAndNonTraining));
  if (Object.keys(plan).some(function(key) { return !allowed.has(key); })) return null;
  if (plan.weeks !== undefined && (!Number.isSafeInteger(plan.weeks) || plan.weeks < 1)) return null;
  if (plan.daysPerWeek !== undefined && (!Number.isSafeInteger(plan.daysPerWeek) || plan.daysPerWeek < 1)) return null;
  var result = planNormalizer.normalizeVdsenPlan(plan);
  if (!result.ok) return null;
  var normalized = result.plan;
  var projection = { digestSchema: 'vdsen-training-prescription-sha256-v1',
    weeks: normalized.weeks, daysPerWeek: normalized.daysPerWeek, days: normalized.days };
  ['rirByWeek', 'carb_cycling_y3t', 'distribucion_zonas_carga'].forEach(function(key) {
    if (normalized[key] !== undefined) projection[key] = normalized[key];
  });
  prescriptiveOptional.forEach(function(key) {
    if (plan[key] !== undefined) projection[key] = plan[key];
  });
  return computePlanContentHash(projection);
}

function hasMultiPidBinding(w) {
  return !!(w && typeof w.pidsHash === 'string' && SHA256_RE.test(w.pidsHash) && Number.isInteger(w.pidCount) && w.pidCount >= 1);
}

function snapshotVersion(snapshot) {
  var t = snapshot && snapshot.updateTime;
  if (!t || !Number.isSafeInteger(t.seconds) || !Number.isInteger(t.nanoseconds) || t.nanoseconds < 0 || t.nanoseconds > 999999999) return null;
  return String(t.seconds) + ':' + String(t.nanoseconds).padStart(9, '0');
}

// A stored authorization is not current merely because it contains the PID
// being applied. Require the entire live non-cardio prescription to match the
// authorized set; malformed, missing and duplicate IDs fail closed.
function livePlanPidsMatch(windowSpec, plan) {
  if (!hasMultiPidBinding(windowSpec)) return true; // legacy single-PID contract
  if (!plan || !Array.isArray(plan.days) || plan.days.length === 0) return false;
  var pids = [], strengthIds = new Set(), cardioIds = new Set();
  for (var i = 0; i < plan.days.length; i++) {
    var day = plan.days[i];
    if (!day || !Array.isArray(day.exercises)) return false;
    var dayIds = new Set();
    for (var j = 0; j < day.exercises.length; j++) {
      var exercise = day.exercises[j];
      if (!exercise || typeof exercise !== 'object') return false;
      var raw = exercise.prescriptionExerciseId;
      if (raw != null && typeof raw !== 'string') return false;
      if (raw && !ID_RE.test(raw)) return false;
      if (raw && dayIds.has(raw)) return false;
      if (raw) dayIds.add(raw);
      if (exerciseTypeOf(exercise) === 'cardio') { if (raw) cardioIds.add(raw); continue; }
      if (!raw) return false;
      if (!strengthIds.has(raw)) { strengthIds.add(raw); pids.push(raw); }
    }
  }
  if (Array.from(cardioIds).some(function(pid) { return strengthIds.has(pid); })) return false;
  return pids.length === windowSpec.pidCount && computePidsHash(pids) === windowSpec.pidsHash;
}

// Draft producer for an immutable runtime binding. It creates no authorization
// and must be paired with independently attested runtime bytes and a V2 commit.
function buildV2Window(input) {
  input = input || {};
  var snapshot = input.planSnapshot;
  if (!snapshot || snapshot.exists !== true || typeof snapshot.data !== 'function' ||
      !snapshot.ref || snapshot.ref.path !== 'plans/' + input.planId) return null;
  var plan = snapshot.data(), hash = computeTrainingPrescriptionHash(plan);
  var pids = Array.isArray(input.pids) ? input.pids.slice() : null;
  var pidHash = computePidsHash(pids);
  if (!hash || !pidHash || !Number.isSafeInteger(input.fenceGeneration) || input.fenceGeneration < 1 ||
      !ID_RE.test(input.coachId || '') || !ID_RE.test(input.uid || '') || !ID_RE.test(input.planId || '') ||
      !COHORT_ID_RE.test(input.cohortId || '') || !snapshotVersion(input.planSnapshot) ||
      !plan || plan.coachId !== input.coachId || plan.clientId !== input.uid) return null;
  var window = { schema: COHORT_SCHEMA_V2, mode: 'NUMERIC_APPLY', bindingVersion: 2,
    uid: input.uid, coachId: input.coachId, planId: input.planId, cohortId: input.cohortId,
    planVersion: 'training-sha256-v1:' + hash, planContentHash: hash,
    pids: pids, pidsHash: pidHash, pidCount: pids.length, fenceGeneration: input.fenceGeneration,
    operationId: input.operationId, runtimeSha: input.runtimeSha, startsAt: input.startsAt, expiresAt: input.expiresAt };
  return windowValid(window, input.now) && livePlanPidsMatch(window, plan) ? window : null;
}

function normalizeLogMap(v) {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return v;
}

// T891: semantic membership of a plan-bound logbook. An execution record carrying a prescription id that the plan does not
// prescribe belongs to another mesocycle; a structurally perfect mirror of such records must never count as this plan's logbook.
// Records without a prescription id (legacy positional) are not attributable and are not judged here (T553 handles them).
// T894: a substituted set is recorded as executionExerciseId = '<slot pid>:var:<token>' (or ':unauth:') with
// substitutedFrom pointing at that slot, and no prescriptionExerciseId. It belongs to the plan when the slot does and every
// identity in the record agrees. This is MEMBERSHIP only: whether the variant earns progression authority is decided by
// validateExecutionAuthorization in the engine.
var DERIVED_EXECUTION_ID = /^(.+?):(?:var|unauth):[a-z0-9]+(?:-[a-z0-9]+)*$/;

function foreignExecutionRecord(v, allowed) {
  var present = function(x) { return typeof x === 'string' && x !== ''; };
  var pid = v.prescriptionExerciseId;
  var sub = v.substitutedFrom && typeof v.substitutedFrom === 'object' ? (v.substitutedFrom.prescriptionExerciseId || v.substitutedFrom.pid) : null;
  if (present(pid) && !allowed.has(pid)) return true;
  if (present(sub) && (!allowed.has(sub) || (present(pid) && pid !== sub))) return true;
  if (Array.isArray(v.recommendations) && v.recommendations.some(function(r) {
    return r && typeof r === 'object' && present(r.prescriptionExerciseId) && !allowed.has(r.prescriptionExerciseId);
  })) return true;
  var exec = v.executionExerciseId;
  if (!present(exec)) return false;
  var derived = DERIVED_EXECUTION_ID.exec(exec);
  if (!derived) return !allowed.has(exec) || (present(sub) && exec !== sub);
  var slot = derived[1];
  if (!allowed.has(slot)) return true;
  if (present(pid) && pid !== slot) return true;
  if (present(sub) && sub !== slot) return true;
  return !(present(pid) || present(sub)); // an unanchored derived identity proves nothing
}

function foreignExecutionEntries(entries, planPids) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return [];
  var allowed = planPids instanceof Set ? planPids : new Set(Array.isArray(planPids) ? planPids : []);
  return Object.keys(entries).filter(function(k) {
    var v = entries[k];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    return foreignExecutionRecord(v, allowed);
  }).sort();
}

function stripEntryServerStamps(entries) {
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return entries;
  var out = {};
  var keys = Object.keys(entries);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = entries[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, 'sts')) {
      var copy = {};
      var vKeys = Object.keys(v);
      for (var j = 0; j < vKeys.length; j++) {
        if (vKeys[j] !== 'sts') copy[vKeys[j]] = v[vKeys[j]];
      }
      out[k] = copy;
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Proposed V2 validation primitive. This does not grant authority: callers
// must supply documents and planVersion read in their *write transaction*.
// It intentionally cannot accept legacy windows without the new binding.
function validateFencedBindingV2(input) {
  input = input || {};
  var w = input.window, f = input.fence, r = input.release, op = input.operation;
  var client = input.client, plan = input.plan, root = input.root, meso = input.meso;
  if (!w || !f || !r || !op || !client || !plan || !root || !meso) return { ok: false, reason: 'EVIDENCE_MISSING' };
  if (w.bindingVersion !== 2 || w.schema !== COHORT_SCHEMA_V2 || !windowValid(w, input.now) ||
      !COHORT_ID_RE.test(String(w.cohortId || '')) || !Number.isSafeInteger(w.fenceGeneration) || w.fenceGeneration < 1 ||
      typeof w.coachId !== 'string' || !ID_RE.test(w.coachId) || !ID_RE.test(w.uid || '') || !ID_RE.test(w.planId || '') ||
      !SHA256_RE.test(w.planContentHash || '') || w.planVersion !== 'training-sha256-v1:' + w.planContentHash ||
      !hasMultiPidBinding(w)) return { ok: false, reason: 'BINDING_INVALID' };
  if (client.coachId !== w.coachId || client.activePlanId !== w.planId || plan.clientId !== w.uid || plan.coachId !== w.coachId ||
      typeof input.planVersion !== 'string' || !/^\d+:\d{9}$/.test(input.planVersion) ||
      computeTrainingPrescriptionHash(plan) !== w.planContentHash || !livePlanPidsMatch(w, plan))
    return { ok: false, reason: 'PLAN_BINDING_MISMATCH' };
  if (root.planId !== w.planId || meso.planId !== w.planId || !Number.isSafeInteger(root.currentWeek) || root.currentWeek < 1 ||
      root.currentWeek !== meso.currentWeek || !['entries', 'exerciseHistory', 'exerciseUnits'].every(function(k) {
        var rMap = normalizeLogMap(root[k]);
        var mMap = normalizeLogMap(meso[k]);
        if (!rMap || !mMap) return false;
        return k === 'entries'
          ? isDeepStrictEqual(stripEntryServerStamps(rMap), stripEntryServerStamps(mMap))
          : isDeepStrictEqual(rMap, mMap);
      })) return { ok: false, reason: 'LOG_BINDING_MISMATCH' };
  var fields = ['bindingVersion', 'fenceGeneration', 'coachId', 'uid', 'planId', 'planVersion', 'planContentHash', 'pidsHash', 'pidCount', 'operationId'];
  if (f.enabled !== true || !windowFieldsMatch(f, w) || fields.some(function(k) { return f[k] !== w[k]; }) ||
      r.enabled !== true || r.bindingVersion !== 2 || r.operationId !== w.operationId || r.fenceGeneration !== w.fenceGeneration ||
      r.cohortId !== w.cohortId || r.expiresAt !== w.expiresAt || !Array.isArray(r.clientIds) || r.clientIds.indexOf(w.uid) < 0 ||
      op.schema !== 'vdsen-numeric-operations-ledger-v1' || op.status !== (input.expectedOperationStatus || 'RESERVED') || op.operationId !== w.operationId || op.fenceGeneration !== w.fenceGeneration ||
      op.coachUid !== w.coachId || !op.windows || !Object.prototype.hasOwnProperty.call(op.windows, w.uid) || !op.windows[w.uid] ||
      !windowFieldsMatch(op.windows[w.uid], w) ||
      fields.some(function(k) { return op.windows[w.uid][k] !== w[k]; })) return { ok: false, reason: 'FENCE_BINDING_MISMATCH' };
  // RESERVED is an application state; it is insufficient until the separate
  // renewal/deployment verification has completed.
  if (!input.expectedOperationStatus) {
    if (op.renewalStatus !== 'RENEWED_VERIFIED') return { ok: false, reason: 'RENEWAL_NOT_VERIFIED' };
    if (!runtimeAttestationValid(op.runtimeAttestation, w)) return { ok: false, reason: 'RUNTIME_ATTESTATION_INVALID' };
  }
  return { ok: true };
}

function runtimeAttestationValid(att, w) {
  if (!att || typeof att !== 'object' || Array.isArray(att) || !w) return false;
  if (att.schema !== 'vdsen-v2-runtime-attestation-v1') return false;
  if (typeof att.deploymentId !== 'string' || !/^dpl_[A-Za-z0-9]+$/.test(att.deploymentId)) return false;
  if (att.productionAliasDeploymentId !== att.deploymentId || att.promoted !== true) return false;
  if (!Number.isInteger(att.verifiedPublicPaths) || att.verifiedPublicPaths <= 0) return false;
  if (att.runtimeSha !== w.runtimeSha || att.cohortId !== w.cohortId || att.operationId !== w.operationId) return false;
  if (att.bindingVersion !== 2 || att.fenceGeneration !== w.fenceGeneration || att.v2ContractConsistent !== true) return false;
  if (!SHA256_RE.test(att.v2WindowsDigest || '')) return false;
  return true;
}

// Scoped discovery is not authorization. The caller must first authenticate
// the Coach and read the owned client and active plan; the candidate query is
// bounded by `scope.clientIds array-contains uid`. A projected candidate may
// contain only windows[uid], never windows belonging to other members.
function resolveScopedV2Discovery(input) {
  input = input || {};
  var uid = input.uid, coachId = input.coachId, client = input.client, snap = input.planSnapshot, rows = input.candidates;
  var plan = snap && snap.exists === true && snap.ref && client && snap.ref.path === 'plans/' + client.activePlanId &&
    typeof snap.data === 'function' ? snap.data() : null;
  if (!ID_RE.test(uid || '') || !ID_RE.test(coachId || '') || !client || client.coachId !== coachId ||
      !ID_RE.test(client.activePlanId || '') || !plan || plan.clientId !== uid || plan.coachId !== coachId || !Array.isArray(rows))
    return { ok: false, reason: 'DISCOVERY_SCOPE_INVALID' };
  var eligibility = require('./_clientEligibility.js');
  if (!eligibility.isClientStatusValid(client) || !eligibility.isPlanStatusValid(plan, client))
    return { ok: false, reason: 'DISCOVERY_INACTIVE' };
  if (rows.length > 100) return { ok: false, reason: 'DISCOVERY_INCOMPLETE' };
  var matches = [];
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i], op = row && row.data;
    if (!op || op.coachUid !== coachId || !op.scope || !Array.isArray(op.scope.clientIds) || op.scope.clientIds.indexOf(uid) < 0) continue;
    if (!op.windows || !Object.prototype.hasOwnProperty.call(op.windows, uid) || !op.windows[uid])
      return { ok: false, reason: 'DISCOVERY_INCOMPATIBLE' };
    var w = op.windows[uid];
    if (w.planId !== client.activePlanId) continue;
    if (!row.id || row.id !== op.operationId || !/^[A-Za-z0-9_-]{8,80}$/.test(row.id) || op.bindingVersion !== 2 ||
        op.schema !== 'vdsen-numeric-operations-ledger-v1' || !COHORT_ID_RE.test(op.cohortId || '') ||
        !Number.isSafeInteger(op.fenceGeneration) || op.fenceGeneration < 1 || op.scope.clientIds.length > COHORT_MAX_CLIENTS ||
        !op.scope.clientIds.every(function(id) { return typeof id === 'string' && ID_RE.test(id); }) ||
        new Set(op.scope.clientIds).size !== op.scope.clientIds.length || w.schema !== COHORT_SCHEMA_V2 || w.bindingVersion !== 2 ||
        w.uid !== uid || w.coachId !== coachId || w.cohortId !== op.cohortId || w.operationId !== row.id ||
        !hasMultiPidBinding(w) || !Array.isArray(w.pids) || w.pids.length !== w.pidCount || computePidsHash(w.pids) !== w.pidsHash ||
        w.fenceGeneration !== op.fenceGeneration || !SHA256_RE.test(w.planContentHash || '') || w.planVersion !== 'training-sha256-v1:' + w.planContentHash ||
        computeTrainingPrescriptionHash(plan) !== w.planContentHash || !livePlanPidsMatch(w, plan))
      return { ok: false, reason: 'DISCOVERY_INCOMPATIBLE' };
    if (!windowValid(w, input.now)) return { ok: false, reason: 'DISCOVERY_WINDOW_INVALID' };
    var known = ['REQUESTED', 'QUEUED', 'VALIDATING', 'PREPARING_RUNTIME', 'DEPLOYING', 'VERIFYING_RUNTIME',
      'PROMOTING', 'REARMING', 'RESERVED', 'FAILED', 'ROLLBACK_REQUIRED', 'ROLLED_BACK_VERIFIED'];
    if (known.indexOf(op.status) < 0 || (op.status === 'RESERVED' &&
        op.renewalStatus !== 'REARMED_UNVERIFIED' && op.renewalStatus !== 'RENEWED_VERIFIED'))
      return { ok: false, reason: 'DISCOVERY_STATE_INVALID' };
    matches.push({ operationId: row.id, status: op.status, renewalStatus: op.renewalStatus || null });
  }
  if (matches.length === 0) return { ok: false, reason: 'DISCOVERY_NOT_FOUND' };
  if (matches.length !== 1) return { ok: false, reason: 'DISCOVERY_AMBIGUOUS' };
  // Even RENEWED_VERIFIED in a ledger is not sufficient proof of a usable
  // authorization; a subsequent protected read must verify all live fences.
  return { ok: true, state: 'DISCOVERED_UNVERIFIED', operationId: matches[0].operationId,
    operationStatus: matches[0].status || null, renewalStatus: matches[0].renewalStatus };
}

function windowValid(w, now) {
  if (!w || (w.schema !== PILOT_SCHEMA && w.schema !== COHORT_SCHEMA && w.schema !== COHORT_SCHEMA_V2) || w.mode !== 'NUMERIC_APPLY' ||
      (w.schema === COHORT_SCHEMA_V2 ? w.bindingVersion !== 2 : w.bindingVersion !== undefined) ||
      !w.uid || !w.planId ||
      !/^[a-f0-9]{40}$/.test(w.runtimeSha || '') || !/^[A-Za-z0-9-]{8,80}$/.test(w.operationId || '')) return false;
  if (w.schema === PILOT_SCHEMA) {
    if (!w.pid || w.uid !== UID || w.planId !== PLAN || w.pid !== PID) return false;
  } else {
    if (!ID_RE.test(w.uid) || !ID_RE.test(w.planId)) return false;
    if (w.cohortId !== undefined && !COHORT_ID_RE.test(String(w.cohortId || ''))) return false;
    var singlePidOk = typeof w.pid === 'string' && ID_RE.test(w.pid) && w.pid !== '*';
    var multiPidOk = hasMultiPidBinding(w);
    if (!singlePidOk && !multiPidOk) return false;
    if (multiPidOk && w.pids !== undefined) {
      if (!Array.isArray(w.pids) || w.pids.length !== w.pidCount || computePidsHash(w.pids) !== w.pidsHash) return false;
    }
  }
  var start = timestamp(w.startsAt), end = timestamp(w.expiresAt), t = typeof now === 'number' ? now : Date.parse(now);
  var maxTtl = w.schema === COHORT_SCHEMA || w.schema === COHORT_SCHEMA_V2 ? COHORT_MAX_TTL_MS : PILOT_MAX_TTL_MS;
  return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(t) && start <= t && t < end && end > start && end - start <= maxTtl;
}

function pidAuthorized(windowSpec, fenceForClient, pid) {
  if (!windowSpec || typeof pid !== 'string' || !ID_RE.test(pid) || pid === '*') return false;
  if (hasMultiPidBinding(windowSpec)) {
    var list = (fenceForClient && Array.isArray(fenceForClient.pids) ? fenceForClient.pids : null) ||
      (Array.isArray(windowSpec.pids) ? windowSpec.pids : null);
    if (!list || list.length !== windowSpec.pidCount) return false;
    if (computePidsHash(list) !== windowSpec.pidsHash) return false;
    return list.indexOf(pid) >= 0;
  }
  if (windowSpec.pid !== pid) return false;
  if (fenceForClient && fenceForClient.pid !== pid) return false;
  return true;
}

function scopeValid(scope, uid, pid, plan, opts) {
  if (!scope || scope.enabled !== true || !plan || !Array.isArray(plan.days)) return false;
  var isCohort = !!((opts && opts.cohort === true) || scope.cohort === true || scope.schema === 'vdsen-canary-cohort-v1');
  if (!isCohort) {
    if (uid !== UID || pid !== PID ||
        !Array.isArray(scope.clientIds) || scope.clientIds.length !== 1 || scope.clientIds[0] !== UID ||
        !Array.isArray(scope.prescriptionExerciseIds) || scope.prescriptionExerciseIds.length !== 1 || scope.prescriptionExerciseIds[0] !== PID) return false;
  } else {
    var targetScope = scope;
    if (opts && opts.cohortId && scope.cohorts && typeof scope.cohorts === 'object') {
      targetScope = scope.cohorts[opts.cohortId];
      if (!targetScope || targetScope.enabled !== true) return false;
    }
    if (!Array.isArray(targetScope.clientIds) || targetScope.clientIds.length < 1 || targetScope.clientIds.length > COHORT_MAX_CLIENTS ||
        targetScope.clientIds.indexOf(uid) < 0 || new Set(targetScope.clientIds).size !== targetScope.clientIds.length ||
        !Array.isArray(targetScope.prescriptionExerciseIds) || targetScope.prescriptionExerciseIds.length < 1 ||
        targetScope.prescriptionExerciseIds.indexOf(pid) < 0 || new Set(targetScope.prescriptionExerciseIds).size !== targetScope.prescriptionExerciseIds.length) return false;
  }
  return plan.days.some(function(day) {
    return day && Array.isArray(day.exercises) && day.exercises.some(function(ex) { return ex && ex.prescriptionExerciseId === pid; });
  });
}

function _matchCohortList(rawJson, env, now, clientId) {
  if (!rawJson) return null;
  try {
    var cohortList = JSON.parse(rawJson);
    var arr = Array.isArray(cohortList) ? cohortList : Object.values(cohortList);
    for (var i = 0; i < arr.length; i++) {
      var cw = arr[i];
      if (windowValid(cw, now) && (!clientId || cw.uid === clientId)) {
        if (env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA === cw.runtimeSha) return cw;
      }
    }
    return null;
  } catch (_) { return null; }
}

function runtimeAuthorization(env, now, clientId) {
  if (env.AUTONOMOUS_PROGRESSION_ENABLED !== 'true' || env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED !== 'true' ||
      env.VDSEN_NUMERIC_PILOT_ENABLED !== 'true' || env.CRON_SECRET) return null;
  // Sharded per-cohort env vars (VDSEN_NUMERIC_COHORT_1 .. VDSEN_NUMERIC_COHORT_20), each <= 10 clients
  for (var s = 1; s <= 20; s++) {
    var shardKey = 'VDSEN_NUMERIC_COHORT_' + s;
    if (env[shardKey]) {
      var hit = _matchCohortList(env[shardKey], env, now, clientId);
      if (hit) return hit;
    }
  }
  // Plural cohort windows support
  if (env.VDSEN_NUMERIC_COHORT_WINDOWS) {
    return _matchCohortList(env.VDSEN_NUMERIC_COHORT_WINDOWS, env, now, clientId);
  }
  // Single or array window in VDSEN_NUMERIC_PILOT_WINDOW
  try {
    var raw = JSON.parse(env.VDSEN_NUMERIC_PILOT_WINDOW);
    if (Array.isArray(raw)) {
      for (var j = 0; j < raw.length; j++) {
        var item = raw[j];
        if (windowValid(item, now) && (!clientId || item.uid === clientId)) {
          if (env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA === item.runtimeSha) return item;
        }
      }
      return null;
    }
    var w = raw;
    if (!windowValid(w, now) || env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA !== w.runtimeSha) return null;
    if (clientId && w.uid !== clientId) return null;
    return w;
  } catch (_) { return null; }
}

function windowFieldsMatch(a, b) {
  if (!a || !b) return false;
  var baseKeys = ['schema', 'mode', 'uid', 'planId', 'runtimeSha', 'operationId', 'startsAt', 'expiresAt'];
  if (baseKeys.some(function(k) { return a[k] !== b[k]; })) return false;
  if (a.cohortId !== b.cohortId) return false;
  if (a.bindingVersion !== undefined || b.bindingVersion !== undefined) {
    var bindingKeys = ['bindingVersion', 'fenceGeneration', 'coachId', 'planVersion', 'planContentHash'];
    if (a.bindingVersion !== 2 || b.bindingVersion !== 2 || bindingKeys.some(function(k) { return a[k] !== b[k]; })) return false;
  }
  if (hasMultiPidBinding(a) || hasMultiPidBinding(b)) {
    return a.pidsHash === b.pidsHash && a.pidCount === b.pidCount;
  }
  return a.pid === b.pid;
}

function ledgerValid(ledgerDoc, current, recordKey, targetPid) {
  if (!ledgerDoc || typeof ledgerDoc !== 'object') return false;
  if (ledgerDoc.schema !== 'vdsen-numeric-operations-ledger-v1' || ledgerDoc.status !== 'RESERVED') return false;
  if (current && current.schema === COHORT_SCHEMA_V2) {
    if (ledgerDoc.renewalStatus !== 'RENEWED_VERIFIED') return false;
    if (!runtimeAttestationValid(ledgerDoc.runtimeAttestation, current)) return false;
  }
  if (ledgerDoc.operationId !== current.operationId || ledgerDoc.runtimeSha !== current.runtimeSha) return false;
  if (current.schema === PILOT_SCHEMA) {
    if (ledgerDoc.uid !== current.uid || ledgerDoc.planId !== current.planId || ledgerDoc.pid !== current.pid) return false;
    if (!windowFieldsMatch(ledgerDoc.window, current)) return false;
    if (!ledgerDoc.scope || ledgerDoc.scope.enabled !== true ||
        !Array.isArray(ledgerDoc.scope.clientIds) || ledgerDoc.scope.clientIds.length !== 1 || ledgerDoc.scope.clientIds[0] !== current.uid ||
        !Array.isArray(ledgerDoc.scope.prescriptionExerciseIds) || ledgerDoc.scope.prescriptionExerciseIds.length !== 1 || ledgerDoc.scope.prescriptionExerciseIds[0] !== current.pid) return false;
  } else {
    var ledgerWindow = (ledgerDoc.windows && ledgerDoc.windows[current.uid]) || ledgerDoc.window;
    if (!windowFieldsMatch(ledgerWindow, current)) return false;
    var checkPid = targetPid || current.pid;
    if (!ledgerDoc.scope || ledgerDoc.scope.enabled !== true ||
        !Array.isArray(ledgerDoc.scope.clientIds) || ledgerDoc.scope.clientIds.length < 1 || ledgerDoc.scope.clientIds.length > COHORT_MAX_CLIENTS ||
        ledgerDoc.scope.clientIds.indexOf(current.uid) < 0 ||
        !Array.isArray(ledgerDoc.scope.prescriptionExerciseIds) ||
        (checkPid && ledgerDoc.scope.prescriptionExerciseIds.indexOf(checkPid) < 0)) return false;
  }
  if (recordKey && Array.isArray(ledgerDoc.appliedRecordKeys) && ledgerDoc.appliedRecordKeys.indexOf(recordKey) >= 0) return false;
  return true;
}

function transactionAllowed(original, current, fence, release, scope, uid, record, plan, ledgerDoc, recordKey) {
  if (!current || typeof current !== 'object') return false;
  if (current.schema === COHORT_SCHEMA_V2 && ledgerDoc === undefined) return false;
  var isCohort = current.schema === COHORT_SCHEMA || current.schema === COHORT_SCHEMA_V2;
  var releaseOk = release && Array.isArray(release.clientIds) &&
    (isCohort
      ? (release.clientIds.length >= 1 && release.clientIds.length <= COHORT_MAX_CLIENTS && release.clientIds.indexOf(current.uid) >= 0)
      : (release.clientIds.length === 1 && release.clientIds[0] === current.uid));
  var recPid = record && record.prescriptionExerciseId;
  var base = !!(JSON.stringify(current) === JSON.stringify(original) && fence && fence.enabled === true &&
    releaseOk && release.expiresAt === current.expiresAt &&
    windowFieldsMatch(fence, current) &&
    record && record.state === 'PENDING' && pidAuthorized(current, fence, recPid) && livePlanPidsMatch(current, plan) &&
    scopeValid(scope, uid, recPid, plan, { cohort: isCohort, cohortId: current.cohortId }));
  if (!base) return false;
  if (ledgerDoc !== undefined) {
    return ledgerValid(ledgerDoc, current, recordKey, recPid);
  }
  return true;
}

// Per-cohort source selection is independent of observation and can only veto
// the legacy writer. Any present marker (including an unknown version) fences it.
var OPERATIONAL_SOURCE = 'vdsen-operational-source-v1';
var OPERATIONAL_RENEWAL = 'FIRESTORE_OPERATIONAL_V1';
var OPERATIONAL_EVIDENCE = 'vdsen-operational-evidence-v1';
var OPERATIONAL_RUNTIME = 'vdsen-operational-runtime-v1';
var COHORT_IDS = Array.from({ length: 10 }, (_, i) => 'cohort-' + String(i + 1).padStart(2, '0'));
var own = (value, key) => value != null && Object.hasOwn(value, key);
var snapData = snap => snap?.exists === true ? snap.data() : null;

async function readCohortSources(db, tx, uid, legacyCohort, coachScope) {
  var ids = COHORT_IDS.includes(legacyCohort) || !COHORT_ID_RE.test(legacyCohort || '')
    ? COHORT_IDS : [...COHORT_IDS, legacyCohort];
  var collection = db.collection('releaseControl');
  var refs = ids.map(id => collection.doc('numericPilot_cohort_' + id));
  var docs = typeof tx.getAll === 'function' ? await tx.getAll(...refs) : await Promise.all(refs.map(ref => tx.get(ref)));
  var cohorts = ids.map((id, i) => ({ id, fence: snapData(docs[i]) }));
  var memberships = cohorts.filter(({ fence }) => own(fence?.windows, uid) ||
    [fence?.clientIds, fence?.windowInventory?.windowIds].some(list => Array.isArray(list) && list.includes(uid)));
  var possibleSources = cohorts.filter(({ fence }) => own(fence, 'operationalSource'));
  var bindings = await Promise.all(possibleSources.map(async row => {
    if (memberships.includes(row)) return { row, belongs: true };
    var coachCohort = own(coachScope?.cohorts, row.id) ? coachScope.cohorts[row.id] : null;
    var release = snapData(await tx.get(collection.doc('autonomousProgression_cohort_' + row.id)));
    var windows = row.fence.windows;
    var windowIds = windows && typeof windows === 'object' && !Array.isArray(windows) ? Object.keys(windows) : [];
    var rosters = [windowIds, row.fence.clientIds, row.fence.windowInventory?.windowIds,
      coachCohort?.clientIds, release?.clientIds].filter(Array.isArray);
    return { row, belongs: rosters.some(ids => ids.includes(uid)),
      unknown: !rosters.some(ids => ids.some(id => typeof id === 'string' && ID_RE.test(id))) };
  }));
  var marked = bindings.filter(b => b.belongs || b.row.id === legacyCohort).map(b => b.row);
  var unknown = bindings.some(b => b.unknown);
  memberships = [...new Set([...memberships, ...bindings.filter(b => b.belongs).map(b => b.row)])];
  return { memberships, marked, cohorts, unknown };
}

async function legacySourceBlocked(db, tx, uid, legacyCohort, coachScope) {
  var sources = await readCohortSources(db, tx, uid, legacyCohort, coachScope);
  // With an explicit marker and no remaining identity evidence, no legacy
  // lane can establish that its athlete lies outside the marked cohort.
  return sources.unknown || sources.marked.length > 0;
}

function operationalReservationHeld(lock) {
  return lock?.renewalSource === OPERATIONAL_RENEWAL && Boolean(lock.activeOperationId);
}

function sameMembers(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every(id => actual.includes(id));
}

function sameOperationalGeneration(value, window) {
  return value?.bindingVersion === 2 && value.cohortId === window.cohortId &&
    value.operationId === window.operationId && value.fenceGeneration === window.fenceGeneration;
}

// Public diagnostics always receive enum results. Only the server rehearsal
// obtains the binding, and it uses it inside the same Firestore transaction.
async function readOperationalShadow(db, tx, input) {
  return readOperationalSource(db, tx, input, false);
}

async function readOperationalRehearsalAuthority(db, tx, input) {
  return readOperationalSource(db, tx, input, true);
}

async function readOperationalAuthority(db, tx, input) {
  return readOperationalSource(db, tx, input, true);
}

async function readOperationalSource(db, tx, input, effective) {
  var { clientId: uid, planId, pid, clock, runtime, legacyEnv } = input;
  if (typeof uid !== 'string' || !ID_RE.test(uid)) return shadowComparison('CLIENT_IDENTITY_INVALID', 'CLIENT_IDENTITY_INVALID');
  var now = clock();
  var legacyWindow = runtimeAuthorization(legacyEnv, now, uid);
  var sources = db.collection('releaseControl');
  var client = snapData(await tx.get(db.collection('clients').doc(uid)));
  var eligibility = require('./_clientEligibility.js');
  if (!eligibility.isClientStatusValid(client) || !ID_RE.test(client.coachId || '') ||
      (input.coachId !== undefined && input.coachId !== client.coachId)) {
    return shadowComparison('CLIENT_IDENTITY_INVALID', 'CLIENT_IDENTITY_INVALID');
  }
  if (typeof planId !== 'string' || !ID_RE.test(planId) || client.activePlanId !== planId) return shadowComparison('PLAN_REPLACED', 'PLAN_REPLACED');
  var log = db.collection('logs').doc(uid);
  var [planSnap, coachSnap, rootSnap, mesoSnap] = await Promise.all([
    tx.get(db.collection('plans').doc(planId)), tx.get(db.collection('coaches').doc(client.coachId)),
    tx.get(log), tx.get(log.collection('mesos').doc(planId))
  ]);
  var plan = snapData(planSnap);
  if (!eligibility.isPlanStatusValid(plan, client) || plan.clientId !== uid || plan.coachId !== client.coachId) {
    return shadowComparison('PLAN_IDENTITY_INVALID', 'PLAN_IDENTITY_INVALID');
  }
  var shared = { client, plan, planVersion: snapshotVersion(planSnap), root: snapData(rootSnap),
    meso: snapData(mesoSnap), coach: snapData(coachSnap), pid };
  var { memberships, marked, cohorts, unknown } = await readCohortSources(db, tx, uid, legacyWindow?.cohortId,
    shared.coach?.autoApplyCanary);
  // Share the same Firestore snapshot across both diagnostics. This is the
  // hypothetical legacy V2 decision before the independent source veto.
  var readBinding = async (id, fence, window, dynamic = false) => {
    var release = snapData(await tx.get(sources.doc('autonomousProgression_cohort_' + id)));
    var pilot = sources.doc('numericPilot');
    var op = windowValid(window, now) ? snapData(await tx.get(pilot.collection('operations').doc(window.operationId))) : null;
    var policy, grant;
    var standing = own(op, 'operationalCoverage') || own(op, 'operationalActivation');
    if (dynamic && (standing || effective)) {
      var reads = await Promise.all([
        standing ? tx.get(pilot.collection('operationalPolicies').doc(client.coachId)) : null,
        tx.get(pilot.collection('operationalAuthorizations').doc(window.operationId))
      ]);
      policy = reads[0];
      grant = snapData(reads[1]);
    }
    return { ...shared, now: clock(), id, fence, window, release, op, policy, grant };
  };
  var legacy = 'NO_LEGACY_WINDOW';
  if (legacyWindow && legacyWindow.planId !== planId) legacy = 'PLAN_REPLACED';
  else if (legacyWindow?.bindingVersion === 2) {
    var legacyFence = cohorts.find(c => c.id === legacyWindow.cohortId)?.fence;
    legacy = checkShadowBinding(await readBinding(legacyWindow.cohortId, legacyFence, legacyWindow), false);
  } else if (legacyWindow) legacy = 'LEGACY_UNSUPPORTED';

  var finish = (reason, window) => shadowComparison(legacy, reason,
    windowFieldsMatch(legacyWindow, window));
  if (memberships.length > 1 || marked.length > 1) return finish('MEMBERSHIP_AMBIGUOUS');
  if (unknown) return finish('DYNAMIC_MEMBERSHIP_UNVERIFIABLE');
  if (marked.length !== 1) return finish('DYNAMIC_SOURCE_ABSENT');
  var { id, fence } = marked[0];
  var source = fence.operationalSource;
  if (!COHORT_IDS.includes(id) || source?.schema !== OPERATIONAL_SOURCE || source.readerVersion !== 1) {
    return finish('DYNAMIC_SOURCE_INCOMPATIBLE');
  }
  var [runtimeSnap, stopSnap] = await Promise.all([
    tx.get(sources.doc('numericOperationalRuntime')), tx.get(sources.doc('autoCohortRenewalControl'))
  ]);
  var approval = snapData(runtimeSnap), stop = snapData(stopSnap);
  // Require explicit open, both to distinguish a missing control and to make
  // STOP a dependency of the same snapshot a future writer must validate.
  if (!stopControl.stopOpen(stop, now, id, runtime)) return finish('STOP_OR_CONTROL_MISSING');
  if (effective) {
    var windowState = snapData(await tx.get(sources.doc('numericPilot').collection('cohortWindows').doc(id)));
    if (!stopControl.temporaryWindowBound(stop, windowState, id)) return finish('STOP_OR_CONTROL_MISSING');
  }
  if (approval?.schema !== OPERATIONAL_RUNTIME || approval.readerVersion !== 1 || approval.enabled !== true ||
      !/^[a-f0-9]{40}$/.test(runtime?.sha || '') || !/^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || '') ||
      approval.runtimeSha !== runtime.sha || approval.deploymentId !== runtime.deploymentId) {
    return finish('RUNTIME_INCOMPATIBLE');
  }
  var window = own(fence.windows, uid) ? fence.windows[uid] : null;
  if (window?.planId !== planId) return finish(window ? 'PLAN_REPLACED' : 'WINDOW_MISSING');
  var verified = await readBinding(id, fence, window, true);
  var decision = checkShadowBinding(verified, true);
  if (effective && decision === 'ELIGIBLE') {
    var op = verified.op, grant = verified.grant;
    var member = own(grant?.members, uid) ? grant.members[uid] : null;
    if (op.renewalSource !== OPERATIONAL_RENEWAL || !op.operationalReceipt ||
        grant?.schema !== 'vdsen-operational-authorization-v1' || grant.status !== 'CONSUMED' ||
        grant.revoked !== false || !sameOperationalGeneration(grant, window) || grant.coachId !== client.coachId ||
        grant.requesterUid !== client.coachId || grant.runtimeSha !== window.runtimeSha ||
        !(Date.parse(grant.startsAt) <= Date.parse(window.startsAt) && Date.parse(grant.expiresAt) >= Date.parse(window.expiresAt)) ||
        member?.planId !== planId || member.planRevision !== verified.planVersion || member.planContentHash !== window.planContentHash ||
        member.pidsHash !== window.pidsHash || !isDeepStrictEqual(grant.receipt, op.operationalReceipt))
      return finish('FENCE_CLOSED_OR_REVOKED');
    var scope = stop.releaseScope;
    return { dynamic: 'ELIGIBLE', window, operation: op, releaseDeadline: stopControl.releaseDeadline(stop),
      release: { stopEpoch: stop.stopEpoch, startsAt: scope ? scope.startsAt : null, expiresAt: scope ? scope.expiresAt : null,
        windowOperationId: scope ? scope.windowOperationId || null : null } };
  }
  return finish(decision, window);
}

function checkShadowBinding(input, dynamic) {
  var { window, fence, release, op, coach, client, plan, root, meso, planVersion, now, pid, id } = input;
  if (!windowValid(window, now)) return 'WINDOW_INVALID_OR_EXPIRED';
  if (window.cohortId !== id || fence?.bindingVersion !== 2 || fence.fenceGeneration !== window.fenceGeneration ||
      op?.runtimeSha !== window.runtimeSha || !sameOperationalGeneration(release, window) ||
      !sameOperationalGeneration(op, window)) return 'GENERATION_MISMATCH';
  var member = own(fence.windows, window.uid) ? fence.windows[window.uid] : null;
  var scope = coach?.autoApplyCanary;
  var cohortScope = own(scope?.cohorts, id) ? scope.cohorts[id] : null;
  if (fence.enabled !== true || release.enabled !== true || release.schema !== 'vdsen-autonomous-release-v1' ||
      member?.enabled !== true || scope?.enabled !== true || op.status !== 'RESERVED' ||
      op.scope?.enabled !== true || op.renewalStatus !== 'RENEWED_VERIFIED') return 'FENCE_CLOSED_OR_REVOKED';
  if (dynamic) {
    if (fence.schema !== COHORT_SCHEMA_V2 || fence.mode !== 'NUMERIC_APPLY' ||
        !sameOperationalGeneration(fence, window) || !sameOperationalGeneration(cohortScope, window)) return 'GENERATION_MISMATCH';
    if (member.revokedAt || member.revoked === true || op.revokedAt ||
        cohortScope.enabled !== true) return 'FENCE_CLOSED_OR_REVOKED';
  }
  var authorizedPids = pid === undefined ? member.pids : [pid];
  if (!Array.isArray(authorizedPids) || authorizedPids.length === 0 ||
      !authorizedPids.every(value => pidAuthorized(window, member, value) &&
        Array.isArray(op.scope.prescriptionExerciseIds) && op.scope.prescriptionExerciseIds.includes(value) &&
        scopeValid(scope, window.uid, value, plan, { cohort: true, cohortId: id }))) return 'PID_NOT_AUTHORIZED';

  if (dynamic) {
    var evidence = op.operationalEvidence, inventory = fence.windowInventory;
    var ids = Object.keys(fence.windows);
    if (evidence?.schema !== OPERATIONAL_EVIDENCE || !sameOperationalGeneration(evidence, window) ||
        evidence.coachId !== window.coachId ||
        !own(evidence.planRevisions, window.uid) || evidence.planRevisions[window.uid] !== planVersion ||
        !/^\d+:\d{9}$/.test(planVersion || '')) return 'OPERATIONAL_EVIDENCE_OR_REVISION_INVALID';
    if (fence.runtimeSha !== window.runtimeSha || [fence, release, cohortScope].some(doc =>
          doc.startsAt !== window.startsAt || doc.expiresAt !== window.expiresAt)) return 'WINDOW_BINDING_MISMATCH';
    var coverage = op.operationalCoverage;
    if (own(op, 'operationalCoverage') || own(op, 'operationalActivation')) {
      var { policy, grant } = input;
      if (!coverage || !op.operationalReceipt || grant?.schema !== 'vdsen-operational-authorization-v1' ||
          grant.status !== 'CONSUMED' || grant.revoked !== false || !sameOperationalGeneration(grant, window) ||
          grant.coachId !== window.coachId || grant.runtimeSha !== window.runtimeSha ||
          grant.policyRevision !== coverage.policyRevision || snapshotVersion(policy) !== coverage.policyRevision ||
          !isDeepStrictEqual(grant.receipt, op.operationalReceipt)) return 'FENCE_CLOSED_OR_REVOKED';
      var { assertOperationalPolicy } = require('../scripts/pilot/operational-authorization.cjs');
      try {
        assertOperationalPolicy(policy, { coachId: window.coachId, cohortId: id, approvedBy: grant.approvedBy,
          windows: Object.values(op.windows || {}), now, newcomer: op.operationalEnrollment });
      } catch (_) { return 'FENCE_CLOSED_OR_REVOKED'; }
    }
    var verifiedCoverage = coverage ? coverage.schema === 'vdsen-operational-coverage-v1' &&
      coverage.source === 'FIRESTORE_TRANSACTION_MAP_KEYS' && coverage.sourceRevision === op.coverageVerifiedFromVersion &&
      SHA256_RE.test(coverage.sourceInventoryDigest || '') && ID_RE.test(coverage.predecessorOperationId || '') &&
      /^\d+:\d{9}$/.test(coverage.policyRevision || '') && coverage.inventoryDigest === evidence.inventoryDigest &&
      coverage.enrolledClientId === op.operationalEnrollment :
      SHA256_RE.test(op.coverageCustodyDigest || '');
    if (op.coverageStatus !== 'EXACT' || op.exactCoverageVerified !== true ||
        !/^\d+:\d{9}$/.test(op.coverageVerifiedFromVersion || '') ||
        !verifiedCoverage || inventory?.schema !== 'vdsen-window-inventory-v1' ||
        !sameOperationalGeneration(inventory, window) || inventory.coachId !== window.coachId ||
        ids.length < 1 || ids.length > COHORT_MAX_CLIENTS || !ids.every(value => ID_RE.test(value)) ||
        ![inventory.windowIds, release.clientIds, cohortScope.clientIds, op.scope.clientIds,
          Object.keys(op.windows || {}), Object.keys(evidence.planRevisions || {})].every(list => sameMembers(list, ids)) ||
        !ids.every(uid => sameOperationalGeneration(fence.windows[uid], window) &&
          fence.windows[uid].uid === uid && fence.windows[uid].coachId === window.coachId &&
          windowFieldsMatch(fence.windows[uid], op.windows[uid]))) return 'COVERAGE_NOT_EXACT';
    var { proposeInventory } = require('../scripts/pilot/window-inventory-proposal.cjs');
    var digest = proposeInventory(inventory, ids).digest;
    var { computeServedCohortDigestV2 } = require('./_planActivationSync.js');
    if (inventory.digest !== digest || op.coverageWindowsDigest !== digest ||
        evidence.inventoryDigest !== digest ||
        evidence.windowsDigest !== computeServedCohortDigestV2(ids.map(uid => fence.windows[uid]))) return 'COVERAGE_NOT_EXACT';
  } else if (!ledgerValid(op, window, null, pid)) return 'LEGACY_ATTESTATION_INVALID';

  var result = validateFencedBindingV2({ now, window, fence: member, release, operation: op,
    client, plan, planVersion, root, meso, ...(dynamic ? { expectedOperationStatus: 'RESERVED' } : {}) });
  return result.ok ? 'ELIGIBLE' : result.reason;
}

function shadowComparison(legacy, dynamic, sameBinding) {
  var legacyEligible = legacy === 'ELIGIBLE', dynamicEligible = dynamic === 'ELIGIBLE';
  var comparison = 'MATCH_DENIED';
  if (legacy === 'LEGACY_UNSUPPORTED') comparison = 'NOT_COMPARABLE';
  else if (legacyEligible !== dynamicEligible) comparison = 'DIFFERENT_DECISION';
  else if (legacyEligible) comparison = sameBinding ? 'MATCH_ELIGIBLE' : 'DIFFERENT_BINDING';
  return { comparison, legacy, dynamic };
}

module.exports = {
  OPERATIONAL_RENEWAL: OPERATIONAL_RENEWAL,
  operationalReservationHeld: operationalReservationHeld,
  legacySourceBlocked: legacySourceBlocked,
  readOperationalShadow: readOperationalShadow,
  readOperationalRehearsalAuthority: readOperationalRehearsalAuthority,
  readOperationalAuthority: readOperationalAuthority,
  windowValid: windowValid,
  scopeValid: scopeValid,
  runtimeAuthorization: runtimeAuthorization,
  transactionAllowed: transactionAllowed,
  ledgerValid: ledgerValid,
  computePidsHash: computePidsHash,
  computePlanContentHash: computePlanContentHash,
  computeTrainingPrescriptionHash: computeTrainingPrescriptionHash,
  snapshotVersion: snapshotVersion,
  livePlanPidsMatch: livePlanPidsMatch,
  normalizeLogMap: normalizeLogMap,
  stripEntryServerStamps: stripEntryServerStamps,
  foreignExecutionEntries: foreignExecutionEntries,
  validateFencedBindingV2: validateFencedBindingV2,
  resolveScopedV2Discovery: resolveScopedV2Discovery,
  buildV2Window: buildV2Window,
  pidAuthorized: pidAuthorized,
  windowFieldsMatch: windowFieldsMatch,
  UID: UID,
  PLAN: PLAN,
  PID: PID,
  PILOT_SCHEMA: PILOT_SCHEMA,
  COHORT_SCHEMA: COHORT_SCHEMA,
  COHORT_SCHEMA_V2: COHORT_SCHEMA_V2,
  COHORT_MAX_CLIENTS: COHORT_MAX_CLIENTS
};
