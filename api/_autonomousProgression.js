'use strict';

// Trusted progression executor.  It is deliberately server-only: it accepts
// only a verified uid, re-reads the client/plan/log documents inside each
// transaction, and never treats request payload as training evidence.
var shadow = require('../assets/progression-auto-apply-shadow.js');
var consumer = require('../assets/progression-application-consumer.js');
var equipment = require('../assets/progression-equipment-resolver.js');
var sra = require('../assets/sra-context.js');
var equipmentContext = require('../assets/equipment-context.js');
var visualCatalog = require('../assets/exercise-visual-catalog.js');
// The consumer loads this module through an injected require (_req), which Vercel's file tracer cannot follow: without this literal
// require it is absent from the deployed function and applyPending throws MODULE_NOT_FOUND (hosted-only; see _functionBundleTrace.test.js).
var effective = require('../assets/progression-effective-prescription.js');
var eligibility = require('./_clientEligibility.js');
var evidenceEvaluator = require('./_evidenceEvaluator.js');
var numericPilot = require('./_numericPilotContract.js');
var individualPermit = require('./_individualPermit.js');
var individualLane = require('./_individualLane.js');
var standingMandate = require('./_standingMandate.js');
var loadRules = require('./_loadProgression.js');

// T1468: the prescribed exercise, its equipment and the KIND that picks the load step and cap.
function _exerciseEquipment(planDoc, coachDoc, clientId, pid) {
  var pex = null;
  ((planDoc && planDoc.days) || []).forEach(function(d) { (d.exercises || []).forEach(function(e) { if (!pex && e.prescriptionExerciseId === pid) pex = e; }); });
  var links = coachDoc && coachDoc.exerciseLinks && typeof coachDoc.exerciseLinks === 'object' ? coachDoc.exerciseLinks : null;
  var linkedId = pex ? (pex.exerciseId || (links && typeof links[pex.prescriptionExerciseId] === 'string' ? links[pex.prescriptionExerciseId] : null)) : null;
  var ref = linkedId ? equipmentContext.equipmentRefForExercise({ catalog: visualCatalog, exerciseId: linkedId, config: coachDoc && coachDoc.equipmentIncrements }) : null;
  var contract = individualPermit.loadContractFor({ coachDoc: coachDoc, exerciseId: linkedId, equipmentId: ref && ref.equipmentId || null, clientId: clientId, recordedUnit: null }).contract;
  return { pex: pex, linkedId: linkedId, ref: ref, kind: loadRules.kindOf({ ref: ref, name: pex && pex.exerciseName, contract: contract }) };
}

function _planMandateLoad(eq, magnitude) {
  var c = (magnitude.candidates || []).find(function(x) { return x && x.dimension === 'LOAD'; });
  return loadRules.planLoad({ ref: eq.ref, kind: eq.kind, unit: magnitude.evidence && magnitude.evidence.unit, current: Number(c && c.previousValue), raw: Number(c && c.rawCandidate), direction: magnitude.direction });
}
var stopControl = require('./_stopControl.js');
var { PROGRESSION_STAGES } = require('./_progressionDiagnostics');
// T586: same reason for the structural / fatigue rules (loaded lazily by the magnitude policy through a literal require).
require('../assets/progression-structural-policy.js');

// T582 (owner decision): equipment data is OPTIONAL. LOAD no longer blocks for lack of equipment identity / increments: it falls back to an advisory target
// (see resolveAdvisoryLoad). These reasons remain only as classifications for a consumer that is handed an explicit equipment resolution, and
// ADVISORY_LOAD_UNAVAILABLE (unknown unit / no usable executed load) is the only LOAD data block left. REPS / REST never depend on equipment.
var EQUIPMENT_BLOCKERS = ['UNRESOLVED_EQUIPMENT_INCREMENT', 'EQUIPMENT_IDENTITY_UNRESOLVED', 'EQUIPMENT_RESOLUTION_MISMATCH', 'UNIT_MISMATCH',
  'EQUIPMENT_OUT_OF_RANGE', 'EQUIPMENT_INPUT_INVALID', 'DIRECTION_NOT_REALIZABLE'];

// Second canary fence, owned by the RELEASE system (not the Coach): releaseControl/autonomousProgression, writable only with Admin
// credentials (no Firestore rule matches it, so every client/Coach access is denied). Re-read INSIDE every canonical transaction.
// Missing / disabled / malformed / oversized / wildcard / not listing the athlete => closed. Both fences must be open.
var RELEASE_SCHEMA = 'vdsen-autonomous-release-v1', RELEASE_MAX_CLIENTS = 10;
// T657: the release fence EXPIRES. `expiresAt` is a strict UTC ISO-8601 string written only by Admin; the executor compares it with its own clock inside every
// transaction (no CRON involved). Absent / malformed / not-in-the-future / more than RELEASE_MAX_TTL_MS ahead => closed. The window cap bounds a hand-written doc.
var RELEASE_MAX_TTL_MS = 31 * 24 * 3600 * 1000, ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
function _releaseUnexpired(expiresAt, nowIso) {
  if (typeof expiresAt !== 'string' || !ISO_UTC.test(expiresAt)) return false;
  var exp = Date.parse(expiresAt), now = Date.parse(nowIso);
  return isFinite(exp) && isFinite(now) && exp > now && exp - now <= RELEASE_MAX_TTL_MS;
}
function _releaseFenceRef(db, cohortId) {
  return db.collection('releaseControl').doc(cohortId ? ('autonomousProgression_cohort_' + cohortId) : 'autonomousProgression');
}
function _numericFenceRef(db, cohortId) {
  return db.collection('releaseControl').doc(cohortId ? ('numericPilot_cohort_' + cohortId) : 'numericPilot');
}
async function _releaseGate(db, tx, clientId, clock, cohortId, bounds) {
  var d = _data(await tx.get(_releaseFenceRef(db, cohortId)));
  if (!d || d.schema !== RELEASE_SCHEMA || d.enabled !== true || !Array.isArray(d.clientIds)) return false;
  if (!_releaseUnexpired(d.expiresAt, _now(clock))) return false;
  var ids = d.clientIds;
  if (!ids.length || ids.length > RELEASE_MAX_CLIENTS || ids.some(function(x) { return typeof x !== 'string' || !x || x === '*'; })) return false;
  var listed = typeof clientId === 'string' && clientId !== '' && ids.indexOf(clientId) >= 0;
  if (listed && bounds) bounds.push(d.expiresAt);
  return listed;
}

// T926: what a recommendation was written under, plus the instant the database assigns to the commit that wrote it.
// The window end is the earliest of every authority that covered the write; the commit guard margin is not part of it.
function _confirmationOf(input) {
  var earliest = null, latestStart = null;
  input.ends.forEach(function(v) { var t = Date.parse(v); if (isFinite(t) && (earliest === null || t < earliest)) earliest = t; });
  input.starts.forEach(function(v) { var t = Date.parse(v); if (isFinite(t) && (latestStart === null || t > latestStart)) latestStart = t; });
  var w = input.window || {}, release = input.release || {};
  return { schema: shadow.CONFIRMATION_SCHEMA, committedAt: input.stamp,
    windowStartsAt: latestStart === null ? null : new Date(latestStart).toISOString(),
    windowEndsAt: earliest === null ? null : new Date(earliest).toISOString(),
    cohortId: w.cohortId || null, generation: Number.isSafeInteger(w.fenceGeneration) ? w.fenceGeneration : null,
    stopEpoch: Number.isSafeInteger(release.stopEpoch) ? release.stopEpoch : null,
    windowOperationId: release.windowOperationId || null, operationId: w.operationId || null,
    runtimeSha: input.runtimeSha || null };
}
function _serverStamp() { return require('firebase-admin/firestore').FieldValue.serverTimestamp(); }

function _data(snap) { return snap && snap.exists === true ? snap.data() : null; }
function _now(clock) { return (clock || function() { return new Date().toISOString(); })(); }

// T1485: every record lives inside the mesocycle document, which has a hard size limit. Nothing is deleted: the heavy parts that no
// longer drive a decision move to logs/{uid}/mesos/{plan}/motorArchive/{key}, in the same transaction.
var SETTLED_STATES = ['STALE', 'CONSUMED', 'OVERRIDDEN', 'REVERTED'];   // these never go back to a decision
function slimRecords(records, created) {
  var out = {}, archive = {};
  Object.keys(records || {}).forEach(function(key) {
    var record = records[key]; out[key] = record;
    if (!record || (created || []).indexOf(key) >= 0) return;   // what was just decided stays whole
    var slim = Object.assign({}, record), parts = {};
    var move = function(field) { if (slim[field] !== undefined) { parts[field] = slim[field]; delete slim[field]; } };
    move('sraTrace');   // provenance only: nothing reads it back
    if (SETTLED_STATES.indexOf(record.state) >= 0) {
      move('evaluator');
      if (slim.magnitude) {
        var magnitude = Object.assign({}, slim.magnitude), moved = {};
        ['evidence', 'comparableExposures', 'activationBlockers'].forEach(function(f) { if (magnitude[f] !== undefined) { moved[f] = magnitude[f]; delete magnitude[f]; } });
        if (Object.keys(moved).length) { slim.magnitude = magnitude; parts.magnitude = moved; }
      }
    }
    if (Object.keys(parts).length) { out[key] = slim; archive[key] = parts; }
  });
  return { records: out, archive: archive };
}

function _refs(db, clientId, planId, coachId) {
  return {
    motorArchive: function(key) { return db.collection('logs').doc(clientId).collection('mesos').doc(planId).collection('motorArchive').doc(key); },
    client: db.collection('clients').doc(clientId),
    plan: db.collection('plans').doc(planId),
    meso: db.collection('logs').doc(clientId).collection('mesos').doc(planId),
    root: db.collection('logs').doc(clientId),
    coach: coachId ? db.collection('coaches').doc(coachId) : null,
    // T603: database-stamped records (their `at` is forced to request.time by firestore.rules): exposure start markers and Coach decision records.
    start: function(pid, week, dayIndex, exIdx) { return db.collection('logs').doc(clientId).collection('starts').doc(pid + '_' + week + '_' + dayIndex + '_' + exIdx); },
    decision: function(id) { return db.collection('clients').doc(clientId).collection('decisions').doc(id); },
    // T689: authoritative plan activation record
    activation: function(targetPlanId) { return db.collection('clients').doc(clientId).collection('plan_activations').doc(targetPlanId); }
  };
}

function _webTx(tx) {
  return { get: async function(ref) { var s = await tx.get(ref); return { exists: function() { return s.exists === true; }, data: function() { return s.data(); },
    // T602: the document's commit time on the SERVER clock (Admin snapshot updateTime), for temporal authority decisions.
    updateTime: function() { var t = s.updateTime; return t && typeof t.toMillis === 'function' ? t.toMillis() : null; } }; },
    set: function(ref, data, opts) { return opts ? tx.set(ref, data, opts) : tx.set(ref, data); } };
}

function _isContentionError(err) {
  if (!err) return false;
  var code = err.code;
  if (code === 10 || code === 'aborted') return true;
  var msg = err.message ? String(err.message) : '';
  // T894: under lock contention Firestore can close a transaction and answer INVALID_ARGUMENT, which the SDK does not retry.
  // A closed transaction committed nothing, and every transaction body here is idempotent.
  if ((code === 3 || code === 'invalid-argument') && /transaction is invalid or closed/i.test(msg)) return true;
  return /\bABORTED\b|contention/i.test(msg);
}

async function _runTx(db, fn) {
  var maxOuter = 4;
  for (var attempt = 0; attempt < maxOuter; attempt++) {
    try {
      return await db.runTransaction(fn);
    } catch (err) {
      if (!_isContentionError(err) || attempt + 1 >= maxOuter) throw err;
      await new Promise(function(resolve) { setTimeout(resolve, 25 + Math.floor(Math.random() * 70)); });
    }
  }
}

function operationalRehearsalAllowed(db, rehearsal) {
  return /^[a-f0-9]{40}$/.test(rehearsal?.runtime?.sha || '') &&
    /^dpl_[A-Za-z0-9]+$/.test(rehearsal?.runtime?.deploymentId || '') &&
    /^127\.0\.0\.1:[0-9]{1,5}$/.test(process.env.FIRESTORE_EMULATOR_HOST || '') &&
    /^demo-[a-z0-9-]+$/.test(db?.projectId || '');
}

function operationalAuthorityOptions(env) {
  env = env || {};
  if (env.VDSEN_OPERATIONAL_AUTHORITY_ENABLED !== 'true') return null;
  var sha = env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA || env.VERCEL_GIT_COMMIT_SHA || '';
  var deploymentId = env.VERCEL_DEPLOYMENT_ID || '';
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^dpl_[A-Za-z0-9]+$/.test(deploymentId)) return null;
  return { enabled: true, runtime: { sha: sha, deploymentId: deploymentId } };
}

function operationalAuthorityAllowed(db, authority) {
  return authority?.enabled === true &&
    /^[a-f0-9]{40}$/.test(authority?.runtime?.sha || '') &&
    /^dpl_[A-Za-z0-9]+$/.test(authority?.runtime?.deploymentId || '') &&
    Boolean(db && typeof db.runTransaction === 'function');
}

function resolveDynamicLane(db, opts) {
  if (!opts) return null;
  if (opts.operationalRehearsal) {
    return operationalRehearsalAllowed(db, opts.operationalRehearsal)
      ? { mode: 'rehearsal', runtime: opts.operationalRehearsal.runtime }
      : { invalid: true };
  }
  if (opts.operationalAuthority) {
    return operationalAuthorityAllowed(db, opts.operationalAuthority)
      ? { mode: 'authority', runtime: opts.operationalAuthority.runtime }
      : { invalid: true };
  }
  // T1451: the INDIVIDUAL lane is built only by the trusted executor (never from a request). It authorizes exactly one client, through that client's permit.
  if (opts.individualLane) {
    return operationalAuthorityAllowed(db, opts.individualLane)
      ? { mode: 'individual', runtime: opts.individualLane.runtime }
      : { invalid: true };
  }
  return null;
}

function resolveLaneInput(db, rehearsalOrOpts) {
  if (!rehearsalOrOpts) return null;
  if (Object.hasOwn(rehearsalOrOpts, 'operationalRehearsal') || Object.hasOwn(rehearsalOrOpts, 'operationalAuthority') || Object.hasOwn(rehearsalOrOpts, 'individualLane')) {
    return resolveDynamicLane(db, rehearsalOrOpts);
  }
  return resolveDynamicLane(db, { operationalRehearsal: rehearsalOrOpts });
}

async function evaluateOperationalWriteAuthority(db, tx, clientId, planId, clock, laneOrRehearsal, pid) {
  var lane = laneOrRehearsal && laneOrRehearsal.mode
    ? laneOrRehearsal
    : (operationalRehearsalAllowed(db, laneOrRehearsal) ? { mode: 'rehearsal', runtime: laneOrRehearsal.runtime } : null);
  if (!lane || lane.invalid) return null;
  if (lane.mode === 'individual') {
    return individualLane.readAuthority(db, tx, { clientId: clientId, planId: planId, pid: pid, clock: function() { return Date.parse(_now(clock)); }, runtime: lane.runtime });
  }
  var reader = lane.mode === 'authority'
    ? numericPilot.readOperationalAuthority
    : numericPilot.readOperationalRehearsalAuthority;
  return reader(db, tx, {
    clientId, planId, pid, clock: () => Date.parse(_now(clock)), runtime: lane.runtime, legacyEnv: {},
  });
}

async function readOperationalWriteAuthority(db, tx, clientId, planId, clock, laneOrRehearsal, pid) {
  var result = await evaluateOperationalWriteAuthority(db, tx, clientId, planId, clock, laneOrRehearsal, pid);
  return result && result.dynamic === 'ELIGIBLE' ? result : null;
}

// One transaction whose writes are refused once any window bound collected during it has been reached.
async function _runGuardedTx(db, clock, body) {
  try {
    return await _runTx(db, function(tx) {
      var bounds = [];
      return body(stopControl.guardTransaction(tx, bounds, function() { return _now(clock); }), bounds);
    });
  } catch (err) {
    if (err && err.code === stopControl.WINDOW_CLOSED) return { written: false, reason: stopControl.WINDOW_CLOSED };
    throw err;
  }
}

async function materialize(db, clientId, requestedPlanId, clock, opts) {
  opts = opts || {};
  var lane = resolveDynamicLane(db, opts);
  if (lane && lane.invalid) return { status: 'OUT_OF_NUMERIC_PILOT' };
  var isRehearsal = Boolean(lane && lane.mode === 'rehearsal');
  var isAuthority = Boolean(lane && lane.mode === 'authority');
  var isIndividual = Boolean(lane && lane.mode === 'individual');   // T1451: one named client, authorized only by that client's permit
  // A configured numeric lane never falls back to the general/shadow scope.
  var hasCohortShard = false;
  for (var cs = 1; cs <= 20; cs++) { if (process.env['VDSEN_NUMERIC_COHORT_' + cs] !== undefined) { hasCohortShard = true; break; } }
  var numericMode = hasCohortShard || process.env.VDSEN_NUMERIC_COHORT_WINDOWS !== undefined ||
    process.env.VDSEN_NUMERIC_PILOT_WINDOW !== undefined || process.env.VDSEN_NUMERIC_PILOT_ENABLED === 'true' ||
    process.env.AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED === 'true';
  var legacyWindow = numericMode && !isRehearsal ? numericPilot.runtimeAuthorization(process.env, Date.now(), clientId) : null;
  if (!isRehearsal && !isAuthority && !isIndividual && numericMode && (!legacyWindow || clientId !== legacyWindow.uid || requestedPlanId !== legacyWindow.planId)) return { status: 'OUT_OF_NUMERIC_PILOT' };
  var prefetchedCoachExercises = null;
  if (opts.serverEvaluation === true) {
    var preClient = _data(await db.collection('clients').doc(clientId).get());
    prefetchedCoachExercises = await evidenceEvaluator.loadCoachExercises(db, preClient && preClient.coachId);
  }
  return _runTx(db, async function(tx) {
    var clientRef = db.collection('clients').doc(clientId);
    var clientSnap = await tx.get(clientRef), client = _data(clientSnap);
    // The authenticated athlete is the sole tenant selector. A plan id from
    // the browser is only an equality assertion against the canonical client.
    if (!client || !client.activePlanId || client.activePlanId !== requestedPlanId || !eligibility.isClientStatusValid(client)) return { status: 'PLAN_MISMATCH' };
    var evalDyn = lane ? await evaluateOperationalWriteAuthority(db, tx, clientId, requestedPlanId, clock, lane) : null;
    // T931: why authority was or was not found, as one fixed word, for the caller's diagnostic line only.
    if (typeof opts.onAuthority === 'function') opts.onAuthority(evalDyn && typeof evalDyn.dynamic === 'string' ? evalDyn.dynamic : null);
    if (isRehearsal && (!evalDyn || evalDyn.dynamic !== 'ELIGIBLE')) return { status: 'OUT_OF_NUMERIC_PILOT' };
    if (isIndividual && (!evalDyn || evalDyn.dynamic !== 'ELIGIBLE')) return { status: 'OUT_OF_NUMERIC_PILOT' };
    if (isAuthority && evalDyn && evalDyn.dynamic !== 'ELIGIBLE' && evalDyn.dynamic !== 'DYNAMIC_SOURCE_ABSENT') return { status: 'OUT_OF_NUMERIC_PILOT' };
    var dynamic = evalDyn && evalDyn.dynamic === 'ELIGIBLE' ? evalDyn : null;
    if (isAuthority && !dynamic && numericMode && (!legacyWindow || clientId !== legacyWindow.uid || requestedPlanId !== legacyWindow.planId)) return { status: 'OUT_OF_NUMERIC_PILOT' };
    var numericWindow = dynamic?.window || legacyWindow;
    var cohortId = numericWindow?.cohortId || null;
    var refs = _refs(db, clientId, requestedPlanId, client.coachId);
    // Release-controlled canary: re-read INSIDE this transaction, before any read of evidence or any write.
    // No canary document / disabled / athlete not listed => zero writes of any kind.
    var bounds = [numericWindow?.expiresAt, dynamic?.releaseDeadline];
    if (!(dynamic && dynamic.individual) && !(await _releaseGate(db, tx, clientId, clock, cohortId, bounds))) return { status: 'OUT_OF_ALLOWLIST' };
    var coachData = refs.coach ? _data(await tx.get(refs.coach)) : null;
    // T1451: in the individual lane the scope is exactly this client and the permit's PIDs; the Coach's cohort canary is neither read nor needed.
    var laneCanary = dynamic && dynamic.individual ? dynamic.canaryScope : (coachData && coachData.autoApplyCanary);
    var scope = consumer.normalizeCanaryScope(laneCanary);
    if (!scope.enabled || scope.clientIds.indexOf(clientId) < 0) return { status: 'OUT_OF_CANARY' };
    var snaps = await Promise.all([tx.get(refs.plan), tx.get(refs.meso), tx.get(refs.root)]);
    var plan = _data(snaps[0]), meso = _data(snaps[1]), root = _data(snaps[2]);
    if (meso === null && root && typeof root.planId === 'string' && root.planId !== requestedPlanId) {
      return { status: 'UNSTARTED_MESOCYCLE', reason: 'MESOCYCLE_NOT_INITIALIZED', created: [], applied: [], consumed: [], written: false };
    }
    if (!plan || !root || !eligibility.isPlanStatusValid(plan, client) || (plan.clientId && plan.clientId !== clientId) || root.planId !== requestedPlanId || (meso && meso.planId !== requestedPlanId)) return { status: 'SOURCE_INVALID' };
    var activeFenceForClient = dynamic?.window || null;
    if (numericMode && !dynamic) {
      var freshWindow = numericPilot.runtimeAuthorization(process.env, Date.now(), clientId);
      var numericFence = _data(await tx.get(_numericFenceRef(db, cohortId)));
      var releaseFence = _data(await tx.get(_releaseFenceRef(db, cohortId)));
      var fenceForClient = (numericFence && numericFence.windows && numericFence.windows[clientId]) || numericFence;
      if ((numericFence && numericFence.bindingVersion !== undefined) || (freshWindow && freshWindow.bindingVersion !== undefined)) {
        if (!numericFence || !freshWindow || numericFence.bindingVersion !== 2 || freshWindow.bindingVersion !== 2 ||
            numericFence.fenceGeneration !== freshWindow.fenceGeneration) return { status: 'OUT_OF_NUMERIC_PILOT' };
      }
      activeFenceForClient = fenceForClient;
      var isCohort = freshWindow && (freshWindow.schema === numericPilot.COHORT_SCHEMA || freshWindow.schema === numericPilot.COHORT_SCHEMA_V2);
      var releaseAllowed = releaseFence && Array.isArray(releaseFence.clientIds) &&
        (isCohort
          ? (releaseFence.clientIds.length >= 1 && releaseFence.clientIds.length <= 10 && releaseFence.clientIds.indexOf(clientId) >= 0)
          : (releaseFence.clientIds.length === 1 && releaseFence.clientIds[0] === clientId));
      var scopeCheckPid = freshWindow && (freshWindow.pid || (fenceForClient && Array.isArray(fenceForClient.pids) && fenceForClient.pids[0])) || null;
      if (!freshWindow || JSON.stringify(freshWindow) !== JSON.stringify(numericWindow) || !numericFence || numericFence.enabled !== true ||
          !fenceForClient || fenceForClient.enabled !== true ||
          !releaseAllowed || releaseFence.expiresAt !== freshWindow.expiresAt ||
          !numericPilot.windowFieldsMatch(fenceForClient, freshWindow) || !numericPilot.livePlanPidsMatch(freshWindow, plan) ||
          !numericPilot.pidAuthorized(freshWindow, fenceForClient, scopeCheckPid) ||
          !numericPilot.scopeValid(coachData && coachData.autoApplyCanary, clientId, scopeCheckPid, plan, { cohort: isCohort, cohortId: cohortId })) return { status: 'OUT_OF_NUMERIC_PILOT' };
      if (freshWindow.bindingVersion === 2) {
        var v2Op = _data(await tx.get(db.collection('releaseControl').doc('numericPilot').collection('operations').doc(freshWindow.operationId)));
        var v2 = numericPilot.validateFencedBindingV2({ now: Date.now(), window: freshWindow, fence: fenceForClient,
          release: releaseFence, operation: v2Op, client: client, plan: plan, planVersion: numericPilot.snapshotVersion(snaps[0]), root: root, meso: meso });
        if (!v2.ok) return { status: 'OUT_OF_NUMERIC_PILOT' };
      }
    }
    var authority = shadow.selectLogAuthority(meso, root, requestedPlanId);
    if (!authority) return { status: 'SOURCE_INVALID' };
    var cleanEntries = eligibility.sanitizeClientEntries(authority.entries || {}, plan, requestedPlanId);
    // T1283 (staging-gated by the caller): sessions CLOSED with confirmed evidence but without a browser progrec are evaluated here, in memory, by the client's own engine.
    var derivedMeta = null, derivedKeys = {};
    if (opts.serverEvaluation === true) {
      var ev = evidenceEvaluator.deriveMissingProgrecs({ plan: plan, planId: requestedPlanId, uid: clientId, entries: cleanEntries,
        exerciseUnits: (authority && authority.exerciseUnits) || null, coachExercises: prefetchedCoachExercises, now: _now(clock) });
      derivedMeta = ev.outcomes; derivedKeys = ev.entries;
      cleanEntries = Object.assign({}, cleanEntries, ev.entries);
    }

    // Enforce full client eligibility evaluation when requested (sweep and individual trigger)
    if (opts.enforceActiveEligibility === true) {
      var starts = (opts.starts && typeof opts.starts === 'object') ? opts.starts : {};
      if (Object.keys(starts).length === 0) {
        try {
          var startsCol = db.collection('logs').doc(clientId).collection('starts');
          var sq = startsCol.orderBy('at', 'desc').limit(50);
          var startsSnap = await tx.get(sq);
          if (startsSnap && Array.isArray(startsSnap.docs)) {
            startsSnap.docs.forEach(function(d) {
              starts[d.id] = typeof d.data === 'function' ? d.data() : d.data;
            });
          }
        } catch (readErr) {
          return {
            status: 'READ_FAILED',
            eligible: false,
            reason: 'STARTS_READ_FAILED',
            error: readErr && readErr.message,
            created: [],
            applied: [],
            consumed: []
          };
        }
      }

      var clientEval = eligibility.evaluateClientEligibility({
        clientId: clientId,
        client: client,
        clientCreateTime: clientSnap && clientSnap.createTime,
        plan: plan,
        requestedPlanId: requestedPlanId,
        meso: meso,
        root: root,
        entries: cleanEntries,
        starts: starts,
        receipts: (meso && meso.consumptionReceipts) || null,
        releaseDoc: { schema: RELEASE_SCHEMA, enabled: true, expiresAt: _now(clock) },
        coachDoc: coachData,
        now: _now(clock)
      });
      if (!clientEval.eligible) {
        var ineligStatus = clientEval.reason === 'PLAN_SUSPENDED_OR_REVOKED' || clientEval.reason === 'NEEDS_PLAN_PREP'
          ? 'SOURCE_INVALID'
          : (clientEval.reason || 'NOT_ELIGIBLE');
        return { status: ineligStatus, eligible: false, reason: clientEval.reason, created: [], applied: [], consumed: [] };
      }
    }

    var existingRecords = (meso && meso.progressionApplications) || {};
    var hasWork = Object.keys(cleanEntries).some(function(k) { return /^progrec_\d+_\d+$/.test(k); }) || Object.keys(existingRecords).length > 0;
    var decisionTimes = {};
    if (hasWork) {
      for (var di = 0, ivs = (Array.isArray(client.coachInterventions) ? client.coachInterventions : []).filter(function(iv) { return iv && iv.id && iv.targetType === 'EXERCISE'; }).slice(-200); di < ivs.length; di++) {
        var dd = _data(await tx.get(refs.decision(String(ivs[di].id)))); if (dd && dd.at && dd.id === ivs[di].id) decisionTimes[ivs[di].id] = dd.at;
      }
    }
    var verifiedInterventions = effective.withServerDecisionTimes(client.coachInterventions, decisionTimes);
    // T1468: read before any write. Only a permit derived from a standing mandate changes how a new load decision is turned into a record.
    var derivedPermit = null;
    if (dynamic && dynamic.individual) {
      var dp = _data(await tx.get(db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(individualPermit.permitId(clientId))));
      derivedPermit = dp && dp.derivedFrom ? dp : null;
    }
    var out = shadow.materializeRecords({
      clientId: clientId, planId: requestedPlanId, activePlanId: client.activePlanId,
      plan: plan, interventions: verifiedInterventions, entries: cleanEntries,
      records: existingRecords, overlays: (meso && meso.nextExposureOverlays) || {}, structural: true, at: _now(clock), isStarted: consumer.targetStarted
    });
    // SRA is attached as a read-only provenance trace, not a second decision
    // engine and never a gate for an otherwise valid progression candidate.
    // PID-level scope: neither numericMode nor canaryMode may create or alter lifecycle records (including staled) for PIDs outside scope.
    var pidInWindow = function(p) { return dynamic && dynamic.individual ? dynamic.window.pids.indexOf(p) >= 0 : (!(numericMode || dynamic) || numericPilot.pidAuthorized(numericWindow, activeFenceForClient, p)); };
    out.created = out.created.filter(function(key) {
      var pid = out.records[key].prescriptionExerciseId;
      var inScope = consumer.inCanaryScope(laneCanary, clientId, pid) && pidInWindow(pid);
      if (!inScope) delete out.records[key];
      return inScope;
    });
    out.staled = out.staled.filter(function(key) {
      var prior = existingRecords[key];
      var priorPid = prior && prior.prescriptionExerciseId;
      var inScope = prior && consumer.inCanaryScope(laneCanary, clientId, priorPid) && pidInWindow(priorPid);
      if (!inScope) {
        if (prior !== undefined) out.records[key] = prior;
        else delete out.records[key];
        return false;
      }
      return true;
    });
    out.changed = out.created.length > 0 || out.staled.length > 0;
    // T1468: a load that this equipment cannot reach inside the caps is progressed by reps, then sets, instead of being lost.
    if (derivedPermit) out.created.forEach(function(key) {
      var record = out.records[key], mag = record.magnitude;
      if (!mag || mag.direction !== 'UP' || record.state !== shadow.STATES.PENDING || !(mag.candidates || []).some(function(c) { return c && c.dimension === 'LOAD'; })) return;
      var eq = _exerciseEquipment(plan, coachData, clientId, record.prescriptionExerciseId), planned = _planMandateLoad(eq, mag);
      if (planned.ok) return;
      var next = loadRules.fallbackRecord({ record: record, reason: planned.reason, prescription: eq.pex, plan: plan, entries: cleanEntries });
      if (next) out.records[key] = next;
    });
    var sessionMonitoring = out.created.length ? sra.sessionMonitoring({ clientId: clientId, planDoc: Object.assign({}, plan, { days: effective.sessionDays(plan) }), entries: cleanEntries }) : null;
    // T899: the request that created a recommendation is kept beside it, so the diagnostic log line and the stored
    // record are joined by cause and not by timestamps. A random request id: no person, plan or session data.
    var cause = typeof opts.causeRef === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(opts.causeRef) ? { causeRef: opts.causeRef } : null;
    var confirmation = out.created.length ? _confirmationOf({
      // An in-memory database used by tests supplies its own commit instant; Firestore uses its server timestamp.
      stamp: typeof db.serverTimestamp === 'function' ? db.serverTimestamp(_now(clock)) : _serverStamp(), window: numericWindow, release: dynamic && dynamic.release,
      runtimeSha: lane && lane.runtime && lane.runtime.sha,
      // bounds[1] is the pre-commit cut-off, earlier than the real end of the release; the rest are real ends.
      ends: bounds.filter(function(_, i) { return i !== 1; }).concat(dynamic && dynamic.release ? [dynamic.release.expiresAt] : []),
      starts: [numericWindow && numericWindow.startsAt, dynamic && dynamic.release && dynamic.release.startsAt],
    }) : null;
    out.created.forEach(function(key) {
      var record = out.records[key];
      var fromServer = derivedKeys['progrec_' + record.source.week + '_' + record.source.dayIndex];
      out.records[key] = Object.assign({}, record, cause, fromServer ? { evidenceSource: evidenceEvaluator.SOURCE, evaluator: fromServer.evaluator } : null, { confirmation: confirmation, sraTrace: sra.buildContext({ clientId: clientId, prescriptionExerciseId: record.prescriptionExerciseId,
        planDoc: plan, entries: cleanEntries, recommendation: record.action || 'MONITOR', sessionMonitoring: sessionMonitoring }) });
    });
    var summary = shadow.summarize(out.records, requestedPlanId);
    if (out.changed) {
      // Verify the source in the write transaction. A duplicate or empty event
      // with no planned writes does not need to discover cohort sources.
      if (!dynamic && await numericPilot.legacySourceBlocked(db, tx, clientId, cohortId, coachData?.autoApplyCanary)) return { status: 'OUT_OF_NUMERIC_PILOT' };
      // T909: the deciding instant. Every read is behind; the window must still leave room for this commit.
      if (!stopControl.canCommit(bounds, _now(clock))) return { status: stopControl.WINDOW_CLOSED, created: [], applied: [], consumed: [] };
      // Never write entries, plan, client, or any user-supplied value.
      tx.set(refs.meso, { planId: requestedPlanId, progressionApplications: out.records, progressionApplicationSummary: summary }, { merge: true });
      tx.set(refs.root, { progressionApplicationSummary: summary }, { merge: true });
      var slim = slimRecords(out.records, out.created), archived = Object.keys(slim.archive);
      if (archived.length) {
        // merge: a record slimmed twice (pending first, settled later) keeps what the first pass moved
        archived.forEach(function(key) { tx.set(refs.motorArchive(key), slim.archive[key], { merge: true }); });
        tx.update(refs.meso, { progressionApplications: slim.records });   // replaces the map: a merge would leave the moved fields behind
      }
    }
    return { status: out.changed ? 'MATERIALIZED' : 'NO_CHANGE', created: out.created, summary: summary, coachId: client.coachId || null, evaluation: derivedMeta };
  });
}

async function applyPending(db, clientId, planId, clock, rehearsalOrOpts) {
  var lane = resolveLaneInput(db, rehearsalOrOpts);
  if (lane && lane.invalid) return [];
  var isRehearsal = Boolean(lane && lane.mode === 'rehearsal');
  var isAuthority = Boolean(lane && lane.mode === 'authority');
  var isIndividual = Boolean(lane && lane.mode === 'individual');   // T1451
  // T1340: where the staging gate is open an individual permit is REQUIRED in addition to every other authority (never instead of one).
  var requireIndividualPermit = isIndividual || Boolean(rehearsalOrOpts && rehearsalOrOpts.individualPermit === true);
  // A direct call must not bypass the independently authorized numeric lane.
  var authorizedWindow = (isRehearsal || isAuthority || isIndividual) ? null : numericPilot.runtimeAuthorization(process.env, Date.now(), clientId);
  if (!isRehearsal && !isAuthority && !isIndividual && (!authorizedWindow || clientId !== authorizedWindow.uid || planId !== authorizedWindow.planId)) return [];
  var cohortId = authorizedWindow?.cohortId || null;
  var snap = await db.collection('logs').doc(clientId).collection('mesos').doc(planId).get();
  var meso = _data(snap);
  var clientDoc = _data(await db.collection('clients').doc(clientId).get());
  if (!clientDoc || clientDoc.activePlanId !== planId || !eligibility.isClientStatusValid(clientDoc)) return [];
  var coachDoc = clientDoc && clientDoc.coachId ? _data(await db.collection('coaches').doc(clientDoc.coachId).get()) : null;
  var canary = isIndividual ? { enabled: true, clientIds: [clientId] } : (coachDoc && coachDoc.autoApplyCanary);   // T1451: the pre-filter only names the client; the PID scope is re-verified inside the transaction
  // Cheap pre-filter only; the authoritative scope check is repeated inside each transaction by the consumer.
  var keys = Object.keys((meso && meso.progressionApplications) || {}).filter(function(key) {
    var r = meso.progressionApplications[key];
    return r && r.state === shadow.STATES.PENDING && consumer.inCanaryScope(canary, clientId, r.prescriptionExerciseId);
  });
  var results = [];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var r = await _runGuardedTx(db, clock, async function(tx, bounds) {
      var clientSnap = await tx.get(db.collection('clients').doc(clientId)), client = _data(clientSnap);
      if (!client || client.activePlanId !== planId || !eligibility.isClientStatusValid(client)) return { written: false, reason: 'PLAN_MISMATCH' };
      var refs = _refs(db, clientId, planId, client.coachId);
      var planSnap = await tx.get(refs.plan), planDoc = _data(planSnap);
      if (!planDoc || (planDoc.clientId && planDoc.clientId !== clientId) || (planDoc.coachId && planDoc.coachId !== client.coachId)) {
        return { written: false, reason: 'PLAN_MISMATCH' };
      }
      if (!eligibility.isPlanStatusValid(planDoc, client)) return { written: false, reason: 'PLAN_MISMATCH' };
      var coachDoc = refs.coach ? _data(await tx.get(refs.coach)) : null;
      // T582: a verified equipment increment is used when available; otherwise the LOAD target is advisory (never a guessed machine increment).
      var equipmentResolution = null, loadContractCtx = null;
      var pre = _data(await tx.get(refs.meso)), precord = pre && pre.progressionApplications && pre.progressionApplications[key];
      var evalApp = lane ? await evaluateOperationalWriteAuthority(db, tx, clientId, planId, clock, lane, precord && precord.prescriptionExerciseId) : null;
      var useDynamic = Boolean(evalApp && evalApp.dynamic === 'ELIGIBLE');
      if (useDynamic) bounds.push(evalApp.window.expiresAt, evalApp.releaseDeadline);
      if (isRehearsal && !useDynamic) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      if (isIndividual && !useDynamic) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      // T926: late or undatable decisions are refused in every lane; under a release bound to a temporary window only
      // a decision the database confirmed inside its own window may be applied.
      var standing = precord ? shadow.decisionStanding(precord) : 'UNBOUND';
      if (standing === 'LATE' || standing === 'UNPROVEN' || (useDynamic && evalApp.releaseDeadline !== undefined && standing !== 'CONFIRMED'))
        return { written: false, reason: 'DECISION_NOT_CONFIRMED' };
      if (isAuthority && !useDynamic && evalApp && evalApp.dynamic !== 'DYNAMIC_SOURCE_ABSENT') return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      var opRef, opDoc;
      if (useDynamic) {
        if (precord?.state !== shadow.STATES.PENDING || typeof precord.prescriptionExerciseId !== 'string')
          return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        if (evalApp.individual) {
          // T1451: the individual lane has no operation ledger; the permit itself records the single application (appliedKeys/appliedCount, checked by verifyPermit below).
          opRef = null;
          opDoc = { fenceGeneration: evalApp.window.fenceGeneration, appliedRecordKeys: [], history: [] };
        } else {
          opRef = db.collection('releaseControl').doc('numericPilot').collection('operations').doc(evalApp.window.operationId);
          opDoc = evalApp.operation;
          if (Array.isArray(opDoc.appliedRecordKeys) && opDoc.appliedRecordKeys.includes(key))
            return { written: false, reason: 'ALREADY_APPLIED_FOR_OPERATION' };
        }
      } else {
        var nw = numericPilot.runtimeAuthorization(process.env, Date.now(), clientId);
        var applyCohortId = nw?.cohortId || cohortId;
        if (!nw || clientId !== nw.uid || planId !== nw.planId) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        bounds.push(nw.expiresAt);
        if (!(await _releaseGate(db, tx, clientId, clock, applyCohortId, bounds))) return { written: false, reason: 'OUT_OF_ALLOWLIST' };
        if (await numericPilot.legacySourceBlocked(db, tx, clientId, applyCohortId, coachDoc?.autoApplyCanary)) {
          return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        }
        // Re-read both fences and the canonical record in the same transaction as the write.
        var numericFence = _data(await tx.get(_numericFenceRef(db, applyCohortId)));
        var releaseFence = _data(await tx.get(_releaseFenceRef(db, applyCohortId)));
        var fenceForClient = (numericFence && numericFence.windows && numericFence.windows[clientId]) || numericFence;
        if ((numericFence && numericFence.bindingVersion !== undefined) || (nw && nw.bindingVersion !== undefined)) {
          if (!numericFence || !nw || numericFence.bindingVersion !== 2 || nw.bindingVersion !== 2 ||
              numericFence.fenceGeneration !== nw.fenceGeneration) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        }
        opRef = db.collection('releaseControl').doc('numericPilot').collection('operations').doc(nw.operationId);
        opDoc = _data(await tx.get(opRef));
        if (!opDoc) {
          return { written: false, reason: 'NUMERIC_LEDGER_MISSING' };
        }
        if (opDoc.status !== 'RESERVED') {
          return { written: false, reason: 'NUMERIC_LEDGER_NOT_RESERVED' };
        }
        if (Array.isArray(opDoc.appliedRecordKeys) && opDoc.appliedRecordKeys.indexOf(key) >= 0) {
          return { written: false, reason: 'ALREADY_APPLIED_FOR_OPERATION' };
        }
        if (!numericPilot.ledgerValid(opDoc, nw, key, precord && precord.prescriptionExerciseId)) {
          return { written: false, reason: 'NUMERIC_LEDGER_INVALID' };
        }
        if (precord && !consumer.inCanaryScope(coachDoc && coachDoc.autoApplyCanary, clientId, precord.prescriptionExerciseId)) {
          return { written: false, reason: 'OUT_OF_CANARY_SCOPE' };
        }
        if (!numericPilot.transactionAllowed(nw, nw, fenceForClient, releaseFence,
            coachDoc && coachDoc.autoApplyCanary, clientId, precord, planDoc, opDoc, key)) {
          return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        }
        if (nw.bindingVersion === 2) {
          var v2Root = _data(await tx.get(refs.root));
          var v2Binding = numericPilot.validateFencedBindingV2({ now: Date.now(), window: nw, fence: fenceForClient,
            release: releaseFence, operation: opDoc, client: client, plan: planDoc,
            planVersion: numericPilot.snapshotVersion(planSnap), root: v2Root, meso: pre });
          if (!v2Binding.ok) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        }
      }
      var vi = require('../assets/progression-variant-identity.js');
      if (precord && precord.executionExerciseId && precord.executionExerciseId !== precord.prescriptionExerciseId) {
        var auth = vi.validateExecutionAuthorization(planDoc, precord.prescriptionExerciseId, precord.executionExerciseId);
        if (!auth.ok) return { written: false, reason: 'UNAUTHORIZED_ALTERNATIVE' };
      }
      if (precord && precord.magnitude && (precord.magnitude.candidates || []).some(function(c) { return c && c.dimension === 'LOAD'; })) {
        // Increments come only from verified, already-configured sources (coach equipmentIncrements config + the catalog's canonical equipment
        // identity). Nothing is inferred from the equipment type or the exercise name; no data => BLOCKED_EQUIPMENT_DATA for LOAD only.
        var pex = null;
        ((planDoc && planDoc.days) || []).forEach(function(d) { (d.exercises || []).forEach(function(e) { if (!pex && e.prescriptionExerciseId === precord.prescriptionExerciseId) pex = e; }); });
        // Identity of the prescribed exercise: the plan's own exerciseId, else the Coach's EXPLICIT link for this exact prescriptionExerciseId
        // (coaches/{uid}.exerciseLinks, written by that Coach only). Never inferred from the exercise name or position; an unknown id stays unresolved.
        var links = coachDoc && coachDoc.exerciseLinks && typeof coachDoc.exerciseLinks === 'object' ? coachDoc.exerciseLinks : null;
        var linkedId = pex ? (pex.exerciseId || (links && typeof links[pex.prescriptionExerciseId] === 'string' ? links[pex.prescriptionExerciseId] : null)) : null;
        var ref = linkedId ? equipmentContext.equipmentRefForExercise({ catalog: visualCatalog, exerciseId: linkedId, config: coachDoc && coachDoc.equipmentIncrements }) : null;
        equipmentResolution = ref ? equipment.resolveForCandidate({ magnitude: precord.magnitude, equipment: ref,
          roundingMode: individualPermit.loadRoundingModeFor({ individual: requireIndividualPermit, loadIncrement: ref.loadIncrement, direction: precord.magnitude.direction }) }) : null;
        // T1431b: the Coach-confirmed meaning of the logged number (per dumbbell, total, ...). Read-only here; consulted only by an individual permit that requires it.
        loadContractCtx = individualPermit.loadContractFor({ coachDoc: coachDoc, exerciseId: linkedId, equipmentId: ref && ref.equipmentId || null, clientId: clientId,
          recordedUnit: precord.magnitude && precord.magnitude.evidence && precord.magnitude.evidence.unit || null });
        // T582: verified equipment, when it fully resolves, still gives the machine-exact load. Anything else (no id, no increment, a tie, a configured limit,
        // a unit mismatch) is NOT a reason to withhold the progression: the athlete gets an advisory target and records the load they really use.
        if (!equipmentResolution || equipmentResolution.resolutionState !== 'RESOLVED') equipmentResolution = equipment.resolveAdvisoryLoad({ magnitude: precord.magnitude });
        // T1468: under a standing mandate the load comes only from the mandate's own step and caps; with none reachable nothing is written.
        if (requireIndividualPermit) {
          var derivedDoc = _data(await tx.get(db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(individualPermit.permitId(clientId))));
          if (derivedDoc && derivedDoc.derivedFrom) {
            var planned = _planMandateLoad(_exerciseEquipment(planDoc, coachDoc, clientId, precord.prescriptionExerciseId), precord.magnitude);
            if (!planned.ok) return { written: false, reason: 'INDIVIDUAL_PERMIT_' + planned.reason };
            equipmentResolution = planned.resolution;
          }
        }
      }
      var permitRef = null, permitDoc = null, ledger = null;
      if (requireIndividualPermit) {
        // T1340: every binding is re-read INSIDE this transaction; anything absent or different writes nothing. The reads precede the first write of the transaction.
        permitRef = db.collection('releaseControl').doc('numericPilot').collection('individualPermits').doc(individualPermit.permitId(clientId));
        permitDoc = _data(await tx.get(permitRef));
        var controlDoc = _data(await tx.get(db.collection('releaseControl').doc('autoCohortRenewalControl')));
        var cand = precord && precord.magnitude && (precord.magnitude.candidates || []).find(function(c) { return c && c.dimension; });
        var pdim = cand ? cand.dimension : null, pprev = cand ? cand.previousValue : NaN, papplied = NaN, repr = false;
        if (pdim === 'LOAD') {
          papplied = equipmentResolution && Number.isFinite(equipmentResolution.realizableLoad) ? equipmentResolution.realizableLoad : NaN;
          repr = !!equipmentResolution && equipmentResolution.resolutionState === 'RESOLVED';
        } else if (cand) papplied = cand.finalCandidate;
        var evid = (function() {
          var src = (precord && precord.source) || {}, ents = (pre && pre.entries) || {}, planned = 0, ei = -1;
          effective.sessionDays(planDoc).forEach(function(d) { if (d && d.dayIndex === src.dayIndex) (d.exercises || []).forEach(function(e, i) { if (ei < 0 && e && e.prescriptionExerciseId === (precord && precord.prescriptionExerciseId)) { ei = i; planned = (e.sets || []).length; } }); });
          if (ei < 0) return { plannedSets: 0, loggedSets: 0 };
          var logged = Object.keys(ents).filter(function(k) { var m = /^log_(\d+)_(\d+)_(\d+)_s\d+$/.exec(k); return m && Number(m[1]) === src.week && Number(m[2]) === src.dayIndex && Number(m[3]) === ei && ents[k] && ents[k].done === true; }).length;
          return { plannedSets: planned, loggedSets: logged };
        })();
        var verdict = individualPermit.verifyPermit(permitDoc, {
          nowMs: Date.parse(_now(clock)), ownerId: client.coachId, clientId: clientId, planId: planId, planRevision: numericPilot.snapshotVersion(planSnap),
          planContentHash: numericPilot.computeTrainingPrescriptionHash(planDoc), pid: precord && precord.prescriptionExerciseId, dimension: pdim,
          target: precord && precord.nextExposure ? { week: precord.nextExposure.week, dayIndex: precord.nextExposure.dayIndex } : null,
          runtime: lane && lane.runtime, generation: opDoc && opDoc.fenceGeneration, stopEpoch: controlDoc && controlDoc.stopEpoch, key: key,
          previous: pprev, applied: papplied, representable: repr, evidence: evid, loadContract: loadContractCtx });
        if (!verdict.ok) return { written: false, reason: 'INDIVIDUAL_PERMIT_' + verdict.reason };
        // T1466/T1468: one change per exercise and target week in the individual lane. A permit derived from a standing mandate is refused a second one, whichever permit made the first.
        if (useDynamic && evalApp.individual) {
          var lex = _exerciseEquipment(planDoc, coachDoc, clientId, precord.prescriptionExerciseId);
          var ledgerDocRef = standingMandate.ledgerRef(db, clientId), ledgerDoc = _data(await tx.get(ledgerDocRef));
          var changeId = standingMandate.changeKey(planId, lex.linkedId || precord.prescriptionExerciseId, precord.nextExposure.week);
          if (permitDoc.derivedFrom && ledgerDoc && ledgerDoc.changes && ledgerDoc.changes[changeId]) return { written: false, reason: 'INDIVIDUAL_PERMIT_ALREADY_CHANGED_THIS_WEEK' };
          ledger = { ref: ledgerDocRef, id: changeId, entry: { exerciseName: lex.pex && lex.pex.exerciseName || null, dimension: pdim, week: precord.nextExposure.week, dayIndex: precord.nextExposure.dayIndex,
            from: pprev, to: papplied, recordKey: key, rule: cand.ruleId || precord.magnitude.ruleId || null, evidence: precord.magnitude.evidence || null, derived: Boolean(permitDoc.derivedFrom) } };
        }
      }
      // The consumer was written against the web SDK, where `snap.exists` is a
      // function; Admin snapshots expose a boolean. Adapt rather than touch the module.
      var webTx = _webTx(tx);
      // T1451: in the individual lane the Coach's cohort canary is not consulted (refs.coach absent => the caller's scope is used): exactly this client and the permit's PIDs.
      var applyRefs = useDynamic && evalApp.individual ? Object.assign({}, refs, { coach: null }) : refs;
      var appRes = await consumer.applyOverlayTransaction(webTx, applyRefs, { recordKey: key, actorId: 'trusted-progressor', now: _now(clock), context: Object.assign({
        clientId: clientId, planId: planId, equipmentResolution: equipmentResolution
      }, useDynamic && evalApp.individual ? { canaryScope: evalApp.canaryScope } : {}) }, { isCurrent: function() { return true; }, trustedServerNumericApply: true });
      if (appRes && appRes.written === true) {
        if (permitRef) tx.set(permitRef, individualPermit.consume(permitDoc, key, _now(clock), { loadContract: loadContractCtx && loadContractCtx.contract ? { contract: loadContractCtx.contract, scope: loadContractCtx.scope } : null }), { merge: true });
        if (ledger) tx.set(ledger.ref, { changes: { [ledger.id]: Object.assign({ at: _now(clock) }, ledger.entry) } }, { merge: true });
        var appliedKeys = Array.isArray(opDoc.appliedRecordKeys) ? opDoc.appliedRecordKeys.slice() : [];
        if (appliedKeys.indexOf(key) < 0) appliedKeys.push(key);
        var hist = Array.isArray(opDoc.history) ? opDoc.history.slice() : [];
        hist.push({
          sequence: hist.length + 1,
          action: 'RECORD_APPLIED',
          recordKey: key,
          at: _now(clock),
          actor: 'trusted-progressor'
        });
        if (!opRef) {
          // T1451: nothing to update; the permit (consumed above, same transaction) is this lane's ledger.
        } else if (typeof tx.update === 'function') {
          tx.update(opRef, {
            appliedRecordKeys: appliedKeys,
            history: hist
          });
        } else {
          tx.set(opRef, {
            appliedRecordKeys: appliedKeys,
            history: hist
          }, { merge: true });
        }
      }
      return appRes;
    });
    var reason = r && r.reason || null;
    results.push({ recordKey: key, written: r && r.written === true, reason: reason, blocked: reason && EQUIPMENT_BLOCKERS.indexOf(reason) >= 0 ? 'BLOCKED_EQUIPMENT_DATA' : (reason === 'ADVISORY_LOAD_UNAVAILABLE' ? 'BLOCKED_LOAD_DATA' : null) });
  }
  return results;
}

// APPLIED -> CONSUMED. The athlete only appends a receipt; the server validates it against the canonical record, overlay, PID, plan,
// exposure and the PERSISTED first working set (all re-read inside the transaction by the consumer) and performs the transition.
// It never changes the prescription and never runs without both canary fences.
async function consumePending(db, clientId, planId, clock, rehearsalOrOpts) {
  var lane = resolveLaneInput(db, rehearsalOrOpts);
  if (lane && lane.invalid) return [];
  var isRehearsal = Boolean(lane && lane.mode === 'rehearsal');
  var isAuthority = Boolean(lane && lane.mode === 'authority');
  var isIndividual = Boolean(lane && lane.mode === 'individual');   // T1451
  var meso = _data(await db.collection('logs').doc(clientId).collection('mesos').doc(planId).get());
  var keys = Object.keys((meso && meso.consumptionReceipts) || {}).filter(function(key) {
    var r = meso.progressionApplications && meso.progressionApplications[key];
    return r && r.state === shadow.STATES.APPLIED;
  });
  var results = [];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var r = await _runGuardedTx(db, clock, async function(tx, bounds) {
      var clientSnap = await tx.get(db.collection('clients').doc(clientId)), client = _data(clientSnap);
      if (!client || !eligibility.isClientStatusValid(client)) return { written: false, reason: 'PLAN_MISMATCH' };
      var refs = _refs(db, clientId, planId, client.coachId);
      var planDoc = _data(await tx.get(refs.plan));
      if (!planDoc || (planDoc.clientId && planDoc.clientId !== clientId) || (planDoc.coachId && planDoc.coachId !== client.coachId)) {
        return { written: false, reason: 'PLAN_MISMATCH' };
      }
      if (eligibility.isPlanSuspendedOrRevoked(planDoc)) {
        return { written: false, reason: 'PLAN_MISMATCH' };
      }
      var coachData = refs.coach ? _data(await tx.get(refs.coach)) : null;
      var m = _data(await tx.get(refs.meso)), rec = m && m.progressionApplications && m.progressionApplications[key];
      if (!rec) return { written: false, reason: 'OUT_OF_CANARY_SCOPE' };
      var evalCons = lane ? await evaluateOperationalWriteAuthority(db, tx, clientId, planId, clock, lane, rec.prescriptionExerciseId) : null;
      // T1451: the individual lane's scope is the permit's (exactly this client and PID); otherwise the Coach's canary, as before.
      if (!consumer.inCanaryScope(isIndividual ? (evalCons && evalCons.canaryScope) : (coachData && coachData.autoApplyCanary), clientId, rec.prescriptionExerciseId)) return { written: false, reason: 'OUT_OF_CANARY_SCOPE' };
      var useDynamicCons = Boolean(evalCons && evalCons.dynamic === 'ELIGIBLE');
      if (useDynamicCons) bounds.push(evalCons.window.expiresAt, evalCons.releaseDeadline);
      if (isRehearsal && !useDynamicCons) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      if (isIndividual && !useDynamicCons) return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      if (isAuthority && !useDynamicCons && evalCons && evalCons.dynamic !== 'DYNAMIC_SOURCE_ABSENT') return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
      if (!useDynamicCons) {
        var nwConsume = numericPilot.runtimeAuthorization(process.env, Date.now(), clientId);
        var consumeCohortId = nwConsume && nwConsume.cohortId || null;
        bounds.push(nwConsume?.expiresAt);
        if (!(await _releaseGate(db, tx, clientId, clock, consumeCohortId, bounds))) return { written: false, reason: 'OUT_OF_ALLOWLIST' };
        if (await numericPilot.legacySourceBlocked(db, tx, clientId, consumeCohortId, coachData?.autoApplyCanary)) {
          return { written: false, reason: 'NUMERIC_PILOT_NOT_AUTHORIZED' };
        }
      }
      var vi = require('../assets/progression-variant-identity.js');
      if (rec && rec.executionExerciseId && rec.executionExerciseId !== rec.prescriptionExerciseId) {
        var auth = vi.validateExecutionAuthorization(planDoc, rec.prescriptionExerciseId, rec.executionExerciseId);
        if (!auth.ok) return { written: false, reason: 'UNAUTHORIZED_ALTERNATIVE' };
      }
      var rootDoc = refs.root ? _data(await tx.get(refs.root)) : null;
      var authDoc = shadow.selectLogAuthority ? shadow.selectLogAuthority(m, rootDoc, planId) : m;
      var entries = (authDoc && authDoc.entries) || (m && m.entries) || {};
      var tgt = rec.nextExposure || {};
      if (client.activePlanId !== planId) {
        // T532 test 7 / T686.1 / T687: For a replaced plan, consumption is only allowed if there is CANONICAL
        // temporal evidence that the exposure started before the plan substitution occurred.
        // A simple device-level entry with `done: true` does NOT constitute chronological proof.
        var tday = effective.sessionDays(planDoc).filter(function(d) { return d.dayIndex === tgt.dayIndex; })[0];
        var exIdx = ((tday && tday.exercises) || []).map(function(e) { return e.prescriptionExerciseId; }).indexOf(rec.prescriptionExerciseId);
        var startMarkerSnap = (exIdx >= 0 && typeof refs.start === 'function') ? await tx.get(refs.start(planId, tgt.week, tgt.dayIndex, exIdx)) : null;
        var startMarker = _data(startMarkerSnap);
        // T687: Support Firestore Timestamp, objects with toMillis(), seconds/nanoseconds, ISO strings, and numbers via parseWallClockMs.
        var startAtMs = startMarker ? eligibility.parseWallClockMs(startMarker.at) : null;
        if (!Number.isFinite(startAtMs)) {
          // Without an immutable start marker (where rules force request.time), we have no canonical server timestamp.
          // Device-level done: true entries fail closed.
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        // Marker structural consistency: verify planId, week, dayIndex, exerciseIndex match target
        if (startMarker.planId !== planId || Number(startMarker.week) !== tgt.week || Number(startMarker.dayIndex) !== tgt.dayIndex || Number(startMarker.exerciseIndex) !== exIdx) {
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        if (!effective.pidExposureStarted(entries, rec.prescriptionExerciseId, tgt.week, tgt.dayIndex, rec.executionExerciseId)) {
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        // T688 / T689: Look for plan replacement timestamp.
        // An authoritative plan replacement timestamp marks when the new plan was ACTIVATED
        // (or the old plan SUPERSEDED), never when the new plan document was originally drafted/created.
        // Equating creation (createTime / createdAt) to activation is false: a plan created earlier can
        // legitimately be activated after an exposure has already started under the previous plan.
        var newPlanSnap = await tx.get(db.collection('plans').doc(client.activePlanId));
        if (!newPlanSnap || !newPlanSnap.exists) {
          // T689: Missing new plan in Firestore fails closed, even if the client retains an activePlanActivatedAt.
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        var newPlanDoc = _data(newPlanSnap);
        if (!newPlanDoc || typeof newPlanDoc !== 'object') {
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        // T689: Check authorization and tenant consistency
        if ((newPlanDoc.clientId && newPlanDoc.clientId !== clientId) ||
            (newPlanDoc.coachId && client.coachId && newPlanDoc.coachId !== client.coachId) ||
            newPlanDoc.status === 'revoked' || newPlanDoc.active === false) {
          return { written: false, reason: 'PLAN_MISMATCH' };
        }

        // T689 / T692 / T693: Authoritative immutable plan activation record verification
        var replacementMs = null;
        var actDoc = null;

        // 1. Direct authoritative lookup via pinned activeActivationId (eliminates loose newPlanId query)
        if (client.activeActivationId && db && typeof db.collection === 'function') {
          var actRef = db.collection('clients').doc(clientId).collection('plan_activations').doc(client.activeActivationId);
          var actSnap = await tx.get(actRef).catch(function() { return null; });
          if (!actSnap || !actSnap.exists) {
            // Contradictory: activeActivationId is pinned on client but record is missing -> fail closed
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          var parsedAct = _data(actSnap);
          // T694: Detect obsolete/stale activeActivationId from a prior plan assignment if mode changed to legacy
          if (parsedAct && parsedAct.newPlanId === client.activePlanId) {
            actDoc = parsedAct;
          }
        } else if (typeof refs.activation === 'function') {
          // 2. Compatibility fallback: keyed by planId
          var actSnapLegacy = await tx.get(refs.activation(client.activePlanId)).catch(function() { return null; });
          if (actSnapLegacy && actSnapLegacy.exists) {
            actDoc = _data(actSnapLegacy);
          }
        }

        // 3. Strict validation of authoritative activation record
        if (actDoc) {
          if (!actDoc || typeof actDoc !== 'object') {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          if (actDoc.clientId && actDoc.clientId !== clientId) {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          if (actDoc.coachId && client.coachId && actDoc.coachId !== client.coachId) {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          if (actDoc.newPlanId && actDoc.newPlanId !== client.activePlanId) {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          if (actDoc.previousPlanId !== undefined && actDoc.previousPlanId !== planId) {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          // Verify active/valid state of the new plan
          var newPlanRef = db.collection('plans').doc(client.activePlanId);
          var newPlanSnap = await tx.get(newPlanRef).catch(function() { return null; });
          if (!newPlanSnap || !newPlanSnap.exists) {
            return { written: false, reason: 'PLAN_MISMATCH' };
          }
          var newPlanData = _data(newPlanSnap);
          if (!newPlanData || (newPlanData.status !== 'active' && newPlanData.status !== 'draft_approved')) {
            return { written: false, reason: 'PLAN_NOT_ACTIVE' };
          }
          // Verify authoritative temporal provenance
          replacementMs = eligibility.parseWallClockMs(actDoc.at);
          if (replacementMs === null || isNaN(replacementMs) || replacementMs <= 0) {
            return { written: false, reason: 'ACTIVATION_TIMESTAMP_INVALID' };
          }
        }

        // 4. Fallback for un-migrated legacy clients without plan_activations
        if (replacementMs === null) {
          var candidateVal = client.activePlanActivatedAt ||
                             client.planActivatedAt ||
                             (newPlanDoc && newPlanDoc.activatedAt) ||
                             (planDoc && planDoc.supersededAt) ||
                             client.activePlanUpdatedAt ||
                             client.planChangedAt || null;
          replacementMs = eligibility.parseWallClockMs(candidateVal);
        }
        // If there is no reliable replacement timestamp, we cannot establish chronology; fail closed without guessing dates.
        if (!Number.isFinite(replacementMs)) {
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
        if (startAtMs > replacementMs) {
          // Canonical proof demonstrates the exposure started AFTER the plan was activated/substituted.
          return { written: false, reason: 'PLAN_MISMATCH' };
        }
      } else {
        if (!eligibility.isPlanStatusValid(planDoc, client)) return { written: false, reason: 'PLAN_MISMATCH' };
      }
      return consumer.consumeOverlayTransaction(_webTx(tx), refs, { recordKey: key, clientId: clientId, actorId: 'trusted-progressor', now: _now(clock) },
        { isCurrent: function() { return true; }, trustedServerNumericApply: true });
    });
    results.push({ recordKey: key, written: r && r.written === true, reason: r && r.reason || null });
  }
  return results;
}

function operationalShadowOptions(env, log = console.info) {
  if (env.VDSEN_OPERATIONAL_SHADOW_ENABLED !== 'true') return null;
  return { runtime: { sha: env.VERCEL_GIT_COMMIT_SHA, deploymentId: env.VERCEL_DEPLOYMENT_ID },
    legacyEnv: env, log };
}

async function observeOperationalShadow(input) {
  var options = input.operationalShadow;
  if (!options) return;
  var timer, result;
  try {
    var read = input.db.runTransaction(tx => numericPilot.readOperationalShadow(input.db, tx, {
      clientId: input.clientId, planId: input.planId, runtime: options.runtime, legacyEnv: options.legacyEnv,
      clock: () => _now(input.clock)
    }), { readOnly: true });
    var budget = new Promise(resolve => {
      timer = setTimeout(() => resolve({ comparison: 'TIME_BUDGET_EXCEEDED', legacy: 'UNEVALUATED', dynamic: 'UNEVALUATED' }), 500);
    });
    result = await Promise.race([read, budget]);
  } catch (_) {
    result = { comparison: 'UNAVAILABLE', legacy: 'UNEVALUATED', dynamic: 'UNEVALUATED' };
  } finally {
    clearTimeout(timer);
  }
  try {
    options.log(JSON.stringify({ event: 'VDSEN_OPERATIONAL_SHADOW', ...result }));
  } catch (_) { /* Observability never changes the effective decision. */ }
}

// `enabled` and `numericApplyEnabled` are supplied only by the Vercel route.
// Both default false: importing this module cannot enable a production write.
async function processProgression(input) {
  input = input || {};
  try {
    return await runProgression(input);
  } finally {
    // Diagnostic latency cannot change the clock or ordering of effective work.
    await observeOperationalShadow(input);
  }
}

async function runProgression(input) {
  if (!input.enabled) return { status: 'DISARMED', writes: 0 };
  var stage = PROGRESSION_STAGES.MATERIALIZATION;
  try {
    var m = await materialize(input.db, input.clientId, input.planId, input.clock, input);
    var terminalStatuses = [
      'PLAN_MISMATCH', 'SOURCE_INVALID', 'OUT_OF_CANARY', 'OUT_OF_ALLOWLIST',
      'INACTIVE_CLIENT', 'NO_VERIFIABLE_APP_USAGE', 'AWAITING_FIRST_ACTIVITY',
      'NEW_CLIENT_AWAITING_FIRST_ACTIVITY', 'NEEDS_VERIFIED_ACTIVITY',
      'NO_TEMPORAL_EVIDENCE', 'SAFETY_HOLD', 'NOT_ELIGIBLE',
      'READ_FAILED', 'STARTS_READ_FAILED', 'OUT_OF_NUMERIC_PILOT', stopControl.WINDOW_CLOSED
    ];
    if (terminalStatuses.indexOf(m.status) >= 0 || !input.numericApplyEnabled) return Object.assign({}, m, { applied: [], consumed: [] });
    var hasPending = !(m.summary && m.summary.counts && m.summary.counts.PENDING === 0);
    stage = PROGRESSION_STAGES.APPLICATION;
    var laneOpts = input.operationalRehearsal || input.operationalAuthority
      ? { operationalRehearsal: input.operationalRehearsal, operationalAuthority: input.operationalAuthority, individualPermit: input.individualPermit === true }
      : null;
    var applied = hasPending ? await applyPending(input.db, input.clientId, input.planId, input.clock, laneOpts) : [];
    var hasApplied = !(m.summary && m.summary.counts && m.summary.counts.APPLIED === 0) || applied.some(function(a) { return a && a.written; });
    stage = PROGRESSION_STAGES.CONSUMPTION;
    return Object.assign({}, m, { applied: applied, consumed: hasApplied ? await consumePending(input.db, input.clientId, input.planId, input.clock, laneOpts) : [] });
  } catch (err) {
    if (typeof input.onStageFailure === 'function') {
      try { input.onStageFailure(stage); } catch (_) { /* Diagnostics must preserve the original failure. */ }
    }
    throw err;
  }
}

module.exports = { slimRecords: slimRecords, materialize: materialize, applyPending: applyPending, consumePending: consumePending, releaseGate: _releaseGate, releaseUnexpired: _releaseUnexpired, processProgression: processProgression, operationalShadowOptions: operationalShadowOptions, operationalRehearsalAllowed: operationalRehearsalAllowed, operationalAuthorityOptions: operationalAuthorityOptions, operationalAuthorityAllowed: operationalAuthorityAllowed, eligibility: eligibility, isContentionError: _isContentionError };
