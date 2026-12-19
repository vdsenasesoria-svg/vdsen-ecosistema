'use strict';
// T875 — Multi-Cohort General Numeric Activation Coordinator.
// Strictly preserves <= 10 clients per independent cohort, explicit per-client/plan/PID
// authorization (cryptographically bound via pidsHash), atomic ledger reservation,
// per-cohort preflight GO gating, independent STOP/RESTORE, and OFF project Numeric Guard.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { RosterSet } = require('../../api/_rosterIds.js');
const rosterSource = require('../../api/_commercialRosterSource.js');
const { exerciseTypeOf } = require('../../api/_vdsen-plan-normalizer.js');
const A = require('../release/app-live.cjs');
const G = require('../release/numeric-guard.cjs');

const DEFAULT_PROJECT_ID = 'prj_ZHTPi2U4f8cgpL9YpAi86bVX3FRN';
const DEFAULT_TEAM_ID = 'team_VZc5H7Q1DBIJ3g0mwrSBz1o8';
const EXPECTED_ALIAS = 'vdsen-ecosistema.vercel.app';
const MAX_COHORT_CLIENTS = C.COHORT_MAX_CLIENTS || 10;

function fromFsValue(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFsValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = fromFsValue(val);
    return out;
  }
  return null;
}

function toFsValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFsValue) } };
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) fields[k] = toFsValue(v);
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFsDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, val] of Object.entries(doc.fields)) out[k] = fromFsValue(val);
  out._id = doc.name ? doc.name.split('/').pop() : null;
  return out;
}

function toFsFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) fields[k] = toFsValue(v);
  return fields;
}

function extractPlanPids(plan) {
  const pidSet = new Set();
  const cardioPids = new Set();
  let totalExercises = 0;
  let missingPidExercises = 0;
  let duplicatePidExercises = 0;
  for (const d of Array.isArray(plan && plan.days) ? plan.days : []) {
    const dayPids = new Set();
    for (const ex of Array.isArray(d && d.exercises) ? d.exercises : []) {
      if (!ex) continue;
      const rawPid = typeof ex.prescriptionExerciseId === 'string' ? ex.prescriptionExerciseId : '';
      if (ex.prescriptionExerciseId != null && typeof ex.prescriptionExerciseId !== 'string') { missingPidExercises++; continue; }
      if (rawPid && !/^[A-Za-z0-9_-]{1,128}$/.test(rawPid)) { missingPidExercises++; continue; }
      if (rawPid && dayPids.has(rawPid)) duplicatePidExercises++;
      if (rawPid) dayPids.add(rawPid);
      if (exerciseTypeOf(ex) === 'cardio') { if (rawPid) cardioPids.add(rawPid); continue; }
      totalExercises++;
      if (typeof ex.prescriptionExerciseId === 'string' && ex.prescriptionExerciseId.trim()) {
        pidSet.add(ex.prescriptionExerciseId.trim());
      } else {
        missingPidExercises++;
      }
    }
  }
  for (const pid of cardioPids) if (pidSet.has(pid)) duplicatePidExercises++;
  return { pids: [...pidSet].sort(), totalExercises, missingPidExercises, duplicatePidExercises };
}

const COMMERCIAL_ROSTER_PIN_PATH = path.resolve(__dirname, '../../.release/commercial-roster.pin.json');

// The operational roster is the private copy, accepted only when it matches the reviewed pin. A file or an object is
// read only when a caller names it (tests and local reproductions); no command of this tool does.
async function resolveCommercialRoster({ read, commercialRosterPath, commercialRegistry, pin } = {}) {
  if (commercialRegistry !== undefined) return commercialRegistry;
  if (commercialRosterPath !== undefined) return loadCommercialRoster(commercialRosterPath);
  assert.equal(typeof read, 'function', 'COMMERCIAL_ROSTER_UNAVAILABLE');
  let stored;
  try { stored = await read(rosterSource.DOCUMENT_PATH); }
  catch (_) { throw new Error('COMMERCIAL_ROSTER_UNAVAILABLE'); }
  assert.ok(stored, 'COMMERCIAL_ROSTER_MISSING');
  const registry = parseCommercialRoster(stored);
  rosterSource.assertPinned(stored, pin || JSON.parse(fs.readFileSync(COMMERCIAL_ROSTER_PIN_PATH, 'utf8')));
  return registry;
}

function loadCommercialRoster(filePath) {
  assert.ok(typeof filePath === 'string' && filePath.trim(), 'COMMERCIAL_ROSTER_PATH_INVALID');
  assert.ok(fs.existsSync(filePath), 'COMMERCIAL_ROSTER_MISSING: ' + filePath);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error('COMMERCIAL_ROSTER_INVALID_JSON: ' + (err && err.message ? err.message : String(err)));
  }
  return parseCommercialRoster(raw);
}

// Errors name the position of a bad entry, never the entry: these messages reach public workflow logs.
function parseCommercialRoster(raw) {
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw), 'COMMERCIAL_ROSTER_INVALID_OBJECT');
  assert.equal(raw.schema, 'vdsen-commercial-roster-v1', 'COMMERCIAL_ROSTER_INVALID_SCHEMA');
  assert.equal(raw.firebaseProject, 'vdsen-ecosistema', 'COMMERCIAL_ROSTER_PROJECT_MISMATCH');
  assert.equal(raw.confirmedBy, 'owner', 'COMMERCIAL_ROSTER_UNAPPROVED');
  assert.ok(typeof raw.confirmedAt === 'string' && Number.isFinite(Date.parse(raw.confirmedAt)), 'COMMERCIAL_ROSTER_INVALID_CONFIRMED_AT');
  assert.ok(Array.isArray(raw.activeUids) && raw.activeUids.length >= 1, 'COMMERCIAL_ROSTER_EMPTY_ACTIVE_UIDS');
  assert.ok(Array.isArray(raw.inactiveUids), 'COMMERCIAL_ROSTER_INVALID_INACTIVE_UIDS');

  const activeSet = new RosterSet();
  for (const [i, uid] of raw.activeUids.entries()) {
    assert.ok(typeof uid === 'string' && uid.trim().length >= 8 && uid === uid.trim(), 'COMMERCIAL_ROSTER_INVALID_ACTIVE_UID_' + i);
    assert.ok(!activeSet.hasEntry(uid), 'COMMERCIAL_ROSTER_DUPLICATE_ACTIVE_UID_' + i);
    activeSet.add(uid);
  }
  const inactiveSet = new RosterSet();
  for (const [i, uid] of raw.inactiveUids.entries()) {
    assert.ok(typeof uid === 'string' && uid.trim().length >= 8 && uid === uid.trim(), 'COMMERCIAL_ROSTER_INVALID_INACTIVE_UID_' + i);
    assert.ok(!inactiveSet.hasEntry(uid), 'COMMERCIAL_ROSTER_DUPLICATE_INACTIVE_UID_' + i);
    assert.ok(!activeSet.hasEntry(uid), 'COMMERCIAL_ROSTER_OVERLAP_' + i);
    inactiveSet.add(uid);
  }
  return {
    schema: raw.schema,
    task: raw.task || null,
    firebaseProject: raw.firebaseProject,
    confirmedAt: raw.confirmedAt,
    confirmedBy: raw.confirmedBy,
    activeSet,
    inactiveSet,
  };
}

/**
 * Pure, deterministic cohort builder: classifies eligible vs excluded clients and partitions
 * eligible clients into isolated cohorts of <= 10 clients each.
 * Separates commercialStatus (ACTIVE|INACTIVE|UNCONFIRMED), planStatus (VALID|PENDING_FINALIZATION|INVALID),
 * numericStatus (ACTIVE|AUTHORIZED_PENDING|EXCLUDED), and cohortId.
 */
function buildCohortsFromRoster(clients, plansById, opts = {}) {
  const runtimeSha = opts.runtimeSha || '';
  const baseOpId = opts.operationId || 'T875-FLEET-OP';
  const startsAt = opts.startsAt || '';
  const expiresAt = opts.expiresAt || '';
  const reg = opts.commercialRegistry || null;
  const activeSet = reg ? (reg.activeSet || new RosterSet(reg.activeUids || [])) : null;
  const inactiveSet = reg ? (reg.inactiveSet || new RosterSet(reg.inactiveUids || [])) : null;
  const eligible = [];
  const excluded = [];
  const classifications = [];

  const sortedClients = (Array.isArray(clients) ? clients : []).slice().sort((a, b) => String(a._id || a.uid || '').localeCompare(String(b._id || b.uid || '')));
  for (const c of sortedClients) {
    const uid = c._id || c.uid;
    if (!uid) continue;
    const commercialStatus = reg
      ? (activeSet.has(uid) ? 'ACTIVE' : inactiveSet.has(uid) ? 'INACTIVE' : 'UNCONFIRMED')
      : 'UNCONFIRMED';
    const plan = c.activePlanId && plansById ? plansById[c.activePlanId] : null;
    const extracted = plan ? extractPlanPids(plan) : { pids: [], totalExercises: 0, missingPidExercises: 0 };
    const hasValidUpdatedAt = typeof (plan && plan.updatedAt) === 'string' && Number.isFinite(Date.parse(plan.updatedAt));
    const planValidStructure = !!(
      c.activePlanId && plan &&
      eligibility.isPlanStatusValid(plan, c) &&
      (!plan.clientId || plan.clientId === uid) &&
      extracted.pids.length > 0 && !extracted.missingPidExercises && !extracted.duplicatePidExercises
    );
    const planStatus = !planValidStructure ? 'INVALID' : (hasValidUpdatedAt ? 'VALID' : 'PENDING_FINALIZATION');

    if (reg && commercialStatus === 'INACTIVE') {
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId || null, commercialStatus, planStatus, reason: 'COMMERCIAL_INACTIVE' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId || null, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: extracted.pids.length });
      continue;
    }
    if (reg && commercialStatus === 'UNCONFIRMED') {
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId || null, commercialStatus, planStatus, reason: 'COMMERCIAL_UNCONFIRMED' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId || null, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: extracted.pids.length });
      continue;
    }
    if (!eligibility.isClientStatusValid(c)) {
      excluded.push({ uid, coachId: c.coachId || null, commercialStatus, planStatus, reason: 'CLIENT_INACTIVE_OR_SUSPENDED' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId || null, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    if (!c.activePlanId) {
      excluded.push({ uid, coachId: c.coachId || null, commercialStatus, planStatus, reason: 'NO_ACTIVE_PLAN_ID' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: null, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    if (!plan) {
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, reason: 'ACTIVE_PLAN_NOT_FOUND' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    if (!eligibility.isPlanStatusValid(plan, c)) {
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, reason: 'PLAN_STATUS_INVALID' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    if (plan.clientId && plan.clientId !== uid) {
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, reason: 'PLAN_CLIENT_MISMATCH' });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    const { pids, totalExercises, missingPidExercises } = extracted;
    if (pids.length === 0 || missingPidExercises > 0 || extracted.duplicatePidExercises > 0) {
      const reason = pids.length === 0 ? 'NO_PRESCRIPTION_EXERCISE_IDS' : 'INVALID_PRESCRIPTION_EXERCISE_IDS';
      excluded.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, totalExercises, missingPidExercises, commercialStatus, planStatus, reason });
      classifications.push({ uid, coachId: c.coachId || null, activePlanId: c.activePlanId, commercialStatus, planStatus, numericStatus: 'EXCLUDED', cohortId: null, pidCount: 0 });
      continue;
    }
    const pidsHash = C.computePidsHash(pids);
    assert.ok(pidsHash, 'INVALID_PIDS_HASH_FOR_' + uid);
    eligible.push({
      uid,
      coachId: c.coachId || null,
      planId: c.activePlanId,
      createdAt: plan.createdAt || null,
      updatedAt: plan.updatedAt || null,
      commercialStatus,
      planStatus,
      pids,
      pidCount: pids.length,
      pidsHash,
      ...(opts.includePlanContentHash ? { planContentHash: C.computeTrainingPrescriptionHash(plan) } : {}),
    });
  }

  const cohorts = [];
  const ENV_SHARD_MAX_CLIENTS = 5;
  let nextShardIdx = 1;
  for (let i = 0; i < eligible.length; i += MAX_COHORT_CLIENTS) {
    const idx = Math.floor(i / MAX_COHORT_CLIENTS) + 1;
    const cohortId = 'cohort-' + String(idx).padStart(2, '0');
    const slice = eligible.slice(i, i + MAX_COHORT_CLIENTS);
    assert.ok(slice.length >= 1 && slice.length <= MAX_COHORT_CLIENTS, 'COHORT_CAP_VIOLATED');
    for (const x of slice) {
      classifications.push({
        uid: x.uid,
        coachId: x.coachId,
        activePlanId: x.planId,
        commercialStatus: x.commercialStatus,
        planStatus: x.planStatus,
        numericStatus: x.planStatus === 'VALID' ? 'ACTIVE' : 'AUTHORIZED_PENDING',
        cohortId,
        pidCount: x.pidCount,
      });
    }
    const cohortOpId = (baseOpId + '-' + cohortId).slice(0, 80);
    const allPids = [...new Set(slice.flatMap(x => x.pids))].sort();
    const coachIds = [...new Set(slice.map(x => x.coachId).filter(Boolean))].sort();
    const compactWindows = slice.map(x => ({
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      cohortId,
      uid: x.uid,
      planId: x.planId,
      pidsHash: x.pidsHash,
      pidCount: x.pidCount,
      runtimeSha,
      operationId: cohortOpId,
      startsAt,
      expiresAt,
    }));
    const envShards = [];
    for (let j = 0; j < compactWindows.length; j += ENV_SHARD_MAX_CLIENTS) {
      assert.ok(nextShardIdx <= 20, 'COHORT_ENV_SHARD_CAP_EXCEEDED_20');
      const shardName = 'VDSEN_NUMERIC_COHORT_' + nextShardIdx++;
      const shardWindows = compactWindows.slice(j, j + ENV_SHARD_MAX_CLIENTS);
      const shardJson = JSON.stringify(shardWindows);
      const shardBytes = Buffer.byteLength(shardJson, 'utf8');
      assert.ok(shardBytes < 4000, 'COHORT_ENV_SHARD_EXCEEDS_4KB: ' + shardName + ' (' + shardBytes + 'B)');
      envShards.push({ name: shardName, bytes: shardBytes, windows: shardWindows });
    }
    const envVarName = envShards[0].name;
    const envVarNames = envShards.map(sh => sh.name);
    cohorts.push({
      index: idx,
      cohortId,
      envVarName,
      envVarNames,
      envShards,
      envVarBytes: envShards.reduce((s, sh) => s + sh.bytes, 0),
      operationId: cohortOpId,
      coachIds,
      clientIds: slice.map(x => x.uid),
      clientCount: slice.length,
      pidCount: allPids.length,
      allPids,
      clients: slice,
      compactWindows,
    });
  }

  const excludedByReason = {};
  excluded.forEach(x => { excludedByReason[x.reason] = (excludedByReason[x.reason] || 0) + 1; });

  return {
    schema: 'vdsen-fleet-cohort-manifest-v1',
    totalClients: sortedClients.length,
    eligibleCount: eligible.length,
    eligibleWithUpdatedAt: eligible.filter(x => !!x.updatedAt).length,
    eligibleMissingUpdatedAt: eligible.filter(x => !x.updatedAt).length,
    eligibleWithCanonicalTimestamp: eligible.filter(x => x.planStatus === 'VALID').length,
    eligibleMissingCanonicalTimestamp: eligible.filter(x => x.planStatus !== 'VALID').length,
    excludedCount: excluded.length,
    excludedByReason,
    totalEligiblePids: eligible.reduce((s, x) => s + x.pidCount, 0),
    cohortCount: cohorts.length,
    maxClientsPerCohort: MAX_COHORT_CLIENTS,
    cohorts,
    excluded,
    classifications,
  };
}

// ── Firestore REST helpers (WIF GOOGLE_ACCESS_TOKEN) ─────────────────────────────────────────
function fsBase(projectId) {
  return 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents';
}

async function fsList(projectId, token, col, fetcher = globalThis.fetch) {
  const docs = [];
  let pageToken = '';
  while (true) {
    const url = fsBase(projectId) + '/' + col + '?pageSize=300' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const res = await fetcher(url, { headers: { authorization: 'Bearer ' + token } });
    assert.equal(res.status, 200, 'FS_LIST_FAILED_' + col + '_' + res.status);
    const data = await res.json();
    if (Array.isArray(data.documents)) docs.push(...data.documents.map(fromFsDoc));
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return docs;
}

async function fsGetRaw(projectId, token, docPath, fetcher = globalThis.fetch) {
  const res = await fetcher(fsBase(projectId) + '/' + docPath, { headers: { authorization: 'Bearer ' + token } });
  if (res.status === 404) return null;
  assert.equal(res.status, 200, 'FS_GET_FAILED_' + docPath + '_' + res.status);
  return res.json();
}

async function fsGet(projectId, token, docPath, fetcher = globalThis.fetch) {
  const raw = await fsGetRaw(projectId, token, docPath, fetcher);
  return raw ? fromFsDoc(raw) : null;
}

async function fsCommit(projectId, token, writes, fetcher = globalThis.fetch) {
  const url = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents:commit';
  const res = await fetcher(url, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ writes }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status !== 200) {
    throw new Error('FS_COMMIT_FAILED_' + res.status + ': ' + JSON.stringify(body).slice(0, 400));
  }
  return body;
}

function docName(projectId, docPath) {
  return 'projects/' + projectId + '/databases/(default)/documents/' + docPath;
}

async function loadLiveRoster(projectId, token, opts = {}) {
  const fetcher = opts.fetcher || globalThis.fetch;
  // Fail-closed: real operational paths always enforce the owner-confirmed commercial roster.
  const commercialRegistry = await resolveCommercialRoster({
    read: (docPath) => fsGet(projectId, token, docPath, fetcher),
    commercialRosterPath: opts.commercialRosterPath,
    commercialRegistry: opts.commercialRegistry,
  });
  assert.ok(
    commercialRegistry && commercialRegistry.activeSet instanceof Set && commercialRegistry.activeSet.size >= 1,
    'COMMERCIAL_ROSTER_REQUIRED'
  );
  const clients = await fsList(projectId, token, 'clients', fetcher);
  const plansById = {};
  const planIds = [...new Set(clients.map(c => c.activePlanId).filter(Boolean))];
  for (const pid of planIds) {
    const p = await fsGet(projectId, token, 'plans/' + pid, fetcher);
    if (p) {
      const { _id, ...plan } = p; // REST document identity is outside the prescription hash.
      plansById[pid] = plan;
    }
  }
  return buildCohortsFromRoster(clients, plansById, Object.assign({}, opts, { commercialRegistry }));
}

async function fetchCohortFences(projectId, token, cohortId, coachId, fetcher = globalThis.fetch) {
  const relDoc = await fsGet(projectId, token, 'releaseControl/autonomousProgression_cohort_' + cohortId, fetcher);
  const numDoc = await fsGet(projectId, token, 'releaseControl/numericPilot_cohort_' + cohortId, fetcher);
  const coachDoc = coachId ? await fsGet(projectId, token, 'coaches/' + coachId, fetcher) : null;
  const canaryCohort = coachDoc && coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts && coachDoc.autoApplyCanary.cohorts[cohortId] || null;
  return { releaseFence: relDoc, numericFence: numDoc, coachCanaryCohort: canaryCohort, coachCanaryEnabled: !!(coachDoc && coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.enabled === true) };
}

async function vget(vercelToken, p, fetcher = globalThis.fetch) {
  const url = 'https://api.vercel.com' + p + (p.includes('?') ? '&' : '?') + 'teamId=' + DEFAULT_TEAM_ID;
  const r = await fetcher(url, { headers: { authorization: 'Bearer ' + vercelToken }, redirect: 'error', signal: AbortSignal.timeout(30000) });
  assert.equal(r.status, 200, 'VERCEL_GET_FAILED_' + r.status + '_' + p);
  return r.json();
}

async function readVercelAutomationBypass(vercelToken, fetcher = globalThis.fetch) {
  const envSecret = typeof process.env.VERCEL_AUTOMATION_BYPASS_SECRET === 'string' &&
    /^\S+$/.test(process.env.VERCEL_AUTOMATION_BYPASS_SECRET.trim())
    ? process.env.VERCEL_AUTOMATION_BYPASS_SECRET.trim()
    : null;
  try {
    const project = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID, fetcher);
    const ssoProtectionType = project && project.ssoProtection && project.ssoProtection.deploymentType
      ? String(project.ssoProtection.deploymentType)
      : null;
    let secret = envSecret;
    if (!secret && project && project.protectionBypass && typeof project.protectionBypass === 'object') {
      for (const [key, meta] of Object.entries(project.protectionBypass)) {
        if (meta && meta.scope === 'automation-bypass' && typeof key === 'string' && /^\S+$/.test(key)) {
          secret = key;
          break;
        }
      }
    }
    return { secret: secret || null, ssoProtectionType, hasAutomationBypass: !!secret };
  } catch {
    return { secret: envSecret, ssoProtectionType: null, hasAutomationBypass: !!envSecret };
  }
}

function summarizeOidcClaimsRedacted(idToken, nowSec = Math.floor(Date.now() / 1000)) {
  try {
    if (typeof idToken !== 'string') return null;
    const parts = idToken.split('.');
    if (parts.length !== 3) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return {
      iss: payload.iss || null,
      aud: payload.aud || null,
      sub: payload.sub || null,
      repository: payload.repository || null,
      ref: payload.ref || null,
      event_name: payload.event_name || null,
      environment: payload.environment || null,
      workflow_ref: payload.workflow_ref || null,
      run_attempt: payload.run_attempt !== undefined ? String(payload.run_attempt) : null,
      iat: typeof payload.iat === 'number' ? payload.iat : null,
      exp: typeof payload.exp === 'number' ? payload.exp : null,
      nowSkewSec: typeof payload.iat === 'number' ? nowSec - payload.iat : null,
    };
  } catch {
    return null;
  }
}

async function attestRecoveryShards(deployment, expectedShards, runtimeSha, idToken, fetcher, opts = {}) {
  assert.ok(typeof idToken === 'string' && /^\S+$/.test(idToken), 'RECOVERY_PROBE_AUTH_UNAVAILABLE');
  assert.ok(/^[a-z0-9-]+\.vercel\.app$/i.test(deployment.url || '') &&
    deployment.url.toLowerCase() !== EXPECTED_ALIAS, 'RECOVERY_PROBE_DEPLOYMENT_HOST_INVALID');
  const { computeServedCohortDigest, computeServedCohortDigestV2, computeServedShardSetDigest } = require('../../api/_planActivationSync.js');
  const pinnedCohorts = Array.isArray(opts.expectedAttestedCohorts) && opts.expectedAttestedCohorts.length > 0
    ? opts.expectedAttestedCohorts
    : null;
  const computedShardSetDigest = !pinnedCohorts && opts.requireClosedRuntime
    ? computeServedShardSetDigest(Object.fromEntries(expectedShards.map(shard => [shard.name, JSON.stringify(shard.windows)])))
    : null;
  const windows = pinnedCohorts ? [] : expectedShards.flatMap(shard => shard.windows);
  const cohortTargets = pinnedCohorts
    ? pinnedCohorts.map(entry => ({
        cohortId: entry.cohortId,
        expected: null,
        expectedWindowCount: entry.windowCount,
        expectedDigest: entry.windowsDigest,
        shardSetDigest: entry.shardSetDigest || null,
      }))
    : [...new Set(windows.map(window => window.cohortId))].map(cohortId => {
        const expected = windows.filter(window => window.cohortId === cohortId);
        return {
          cohortId,
          expected,
          expectedWindowCount: expected.length,
          expectedDigest: computeServedCohortDigest(expected),
          shardSetDigest: computedShardSetDigest,
        };
      });
  const headers = { authorization: 'Bearer ' + idToken };
  if (opts && typeof opts.protectionBypassSecret === 'string' && /^\S+$/.test(opts.protectionBypassSecret)) {
    headers['x-vercel-protection-bypass'] = opts.protectionBypassSecret;
  }
  const attestedCohorts = [];
  for (const targetCohort of cohortTargets) {
    const { cohortId, expected, expectedWindowCount, expectedDigest, shardSetDigest } = targetCohort;
    const url = new URL('https://' + deployment.url + '/api/autonomous-progression-trigger');
    url.search = new URLSearchParams({check:'cohort-shard', auth:'workflow-oidc', cohortId});
    const diag = {
      cohortId,
      deploymentId: deployment.id || deployment.uid || null,
      deploymentHost: deployment.url || null,
      expectedRuntimeSha: runtimeSha,
      expectedWindowCount,
      automationBypassUsed: Boolean(opts && opts.protectionBypassSecret),
      ssoProtectionType: (opts && opts.ssoProtectionType) || null,
      oidcClaims: summarizeOidcClaimsRedacted(idToken),
      httpStatus: null,
      contentType: null,
      apiError: null,
      vercelProtectionDetected: false,
      actualSchema: null,
      actualDeploymentId: null,
      actualCohortId: null,
      actualRuntimeSha: null,
      actualWindowCount: null,
      digestMatched: null,
    };
    const fail = (code) => {
      const err = new Error(code);
      err.diagnostic = diag;
      if (opts && typeof opts.onDiagnostic === 'function') opts.onDiagnostic(code, diag);
      throw err;
    };
    let response;
    try {
      response = await fetcher(url.toString(), {
        headers,
        redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
      });
    } catch (err) {
      if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        fail('RECOVERY_PROBE_TIMEOUT');
      }
      const msg = String((err && ((err.cause && err.cause.message) || err.message)) || '');
      if (/redirect/i.test(msg)) {
        diag.vercelProtectionDetected = true;
        fail('RECOVERY_PROBE_DEPLOYMENT_PROTECTION');
      }
      fail('RECOVERY_PROBE_TRANSPORT_ERROR');
    }
    if (!response) fail('RECOVERY_PROBE_TRANSPORT_ERROR');
    diag.httpStatus = typeof response.status === 'number' ? response.status : null;
    const getHeader = (name) => (response.headers && typeof response.headers.get === 'function')
      ? response.headers.get(name)
      : null;
    const contentType = getHeader('content-type') || null;
    diag.contentType = contentType;
    if (diag.httpStatus >= 300 && diag.httpStatus < 400) {
      diag.vercelProtectionDetected = true;
      fail('RECOVERY_PROBE_DEPLOYMENT_PROTECTION');
    }
    let bodyText = '';
    let parsed = null;
    if (typeof response.text === 'function') {
      try {
        bodyText = await response.text();
      } catch {
        bodyText = '';
      }
      try {
        parsed = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        parsed = null;
      }
    } else if (typeof response.json === 'function') {
      try {
        parsed = await response.json();
        bodyText = parsed === undefined ? '' : JSON.stringify(parsed);
      } catch {
        parsed = null;
      }
    }
    if (diag.httpStatus !== 200) {
      if (parsed && typeof parsed.error === 'string') {
        diag.apiError = parsed.error;
        if ([401, 403, 503].includes(diag.httpStatus) &&
          /^(AUTH_|OIDC_|DEPLOYMENT_ID_UNAVAILABLE|RUNTIME_NOT_CONFIGURED)/.test(parsed.error)) {
          fail('RECOVERY_PROBE_OIDC_ERROR:' + parsed.error);
        }
      }
      if ([401, 403].includes(diag.httpStatus) && (
        !parsed ||
        /text\/html/i.test(contentType || '') ||
        getHeader('x-vercel-mitigated') ||
        /vercel|sso/i.test(bodyText.slice(0, 400))
      )) {
        diag.vercelProtectionDetected = true;
        fail('RECOVERY_PROBE_DEPLOYMENT_PROTECTION');
      }
      fail('RECOVERY_PROBE_HTTP_' + diag.httpStatus);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('RECOVERY_PROBE_INVALID_JSON');
    }
    diag.actualSchema = parsed.schema || null;
    diag.actualDeploymentId = parsed.deploymentId || null;
    diag.actualCohortId = parsed.cohortId || null;
    diag.actualRuntimeSha = parsed.runtimeSha || null;
    diag.actualWindowCount = parsed.windowCount !== undefined ? parsed.windowCount : null;
    diag.digestMatched = parsed.windowsDigest === expectedDigest;
    if (parsed.schema !== 'vdsen-served-cohort-probe-v1') fail('RECOVERY_PROBE_SCHEMA_MISMATCH');
    if (parsed.deploymentId !== (deployment.id || deployment.uid)) fail('RECOVERY_PROBE_DEPLOYMENT_ID_MISMATCH');
    if (parsed.cohortId !== cohortId) fail('RECOVERY_PROBE_COHORT_ID_MISMATCH');
    if (parsed.runtimeSha !== runtimeSha) fail('RECOVERY_PROBE_RUNTIME_SHA_MISMATCH');
    if (parsed.windowCount !== expectedWindowCount) fail('RECOVERY_PROBE_WINDOW_COUNT_MISMATCH');
    if (parsed.windowsDigest !== expectedDigest) fail('RECOVERY_PROBE_DIGEST_MISMATCH');
    if (expected && expected.some(window => window.schema === C.COHORT_SCHEMA_V2) &&
        (parsed.bindingVersion !== 2 || parsed.v2ContractConsistent !== true ||
         parsed.v2WindowsDigest !== computeServedCohortDigestV2(expected))) fail('RECOVERY_PROBE_V2_DIGEST_MISMATCH');
    if (!expected && opts.requireClosedRuntime &&
        (parsed.bindingVersion !== 2 || parsed.v2ContractConsistent !== true ||
         !/^[a-f0-9]{64}$/.test(parsed.v2WindowsDigest || ''))) fail('RECOVERY_PROBE_V2_DIGEST_MISMATCH');
    if (opts.requireClosedRuntime && (parsed.numericRuntimeOff !== true || parsed.automaticRenewalOff !== true)) fail('RECOVERY_PROBE_RUNTIME_NOT_OFF');
    if (shardSetDigest && parsed.shardSetDigest !== shardSetDigest) fail('RECOVERY_PROBE_SHARD_SET_DIGEST_MISMATCH');
    attestedCohorts.push({
      cohortId,
      windowCount: parsed.windowCount,
      windowsDigest: parsed.windowsDigest,
      ...(shardSetDigest ? { shardSetDigest } : {}),
    });
  }
  return attestedCohorts;
}

async function verifyFleetDeploymentLive(vercelToken, deploymentId, expectedSha, expectedCohortEnvName, fetcher = globalThis.fetch, stagedSeal = null, expectedShards = null, probeIdToken = null, probeOpts = null) {
  const d = await vget(vercelToken, '/v13/deployments/' + encodeURIComponent(deploymentId), fetcher);
  assert.equal(d.id || d.uid, deploymentId, 'DEPLOYMENT_ID_MISMATCH');
  assert.equal(d.projectId, DEFAULT_PROJECT_ID, 'PROJECT_ID_MISMATCH');
  assert.equal(d.teamId || d.ownerId, DEFAULT_TEAM_ID, 'TEAM_ID_MISMATCH');
  assert.equal(d.readyState, 'READY', 'DEPLOYMENT_NOT_READY');
  assert.equal(d.target, 'production', 'DEPLOYMENT_NOT_PRODUCTION');
  assert.equal(d.meta && d.meta.githubCommitSha, expectedSha, 'DEPLOYMENT_SHA_MISMATCH');
  const envNames = (Array.isArray(d.env) ? d.env : []).map(e => typeof e === 'string' ? e : (e && e.key)).filter(Boolean);
  assert.ok(!envNames.includes('CRON_SECRET'), 'CRON_SECRET_FORBIDDEN');
  for (const req of ['AUTONOMOUS_PROGRESSION_ENABLED', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', 'VDSEN_NUMERIC_PILOT_ENABLED', 'VDSEN_NUMERIC_PILOT_RUNTIME_SHA']) {
    assert.ok(envNames.includes(req), 'MISSING_REQUIRED_ENV_' + req);
  }
  if (expectedCohortEnvName) {
    const expectedList = Array.isArray(expectedCohortEnvName) ? expectedCohortEnvName : [expectedCohortEnvName];
    for (const shardName of expectedList) {
      assert.ok(envNames.includes(shardName), 'MISSING_COHORT_SHARD_' + shardName);
    }
  }
  let attestedCohorts = null;
  if (expectedShards) {
    const actualShardNames = envNames.filter(name => /^VDSEN_NUMERIC_COHORT_\d+$/.test(name));
    assert.ok(_sameSortedArray(actualShardNames, expectedShards.map(shard => shard.name)), 'RECOVERY_SHARD_SET_MISMATCH');
    if (stagedSeal) assert.ok(d.meta.vdsenRecoverySeal === stagedSeal.digest, 'RECOVERY_SEAL_MISMATCH');
    const effectiveProbeOpts = Object.assign({}, probeOpts || {});
    if (effectiveProbeOpts.requireClosedRuntime) {
      assert.ok(!envNames.some(name => ['VDSEN_PILOT_WINDOW', 'VDSEN_NUMERIC_PILOT_WINDOW', 'VDSEN_NUMERIC_COHORT_WINDOWS'].includes(name)),
        'RECOVERY_UNEXPECTED_LEGACY_WINDOW');
      if (stagedSeal) assert.equal(d.meta.vdsenPilotOperation, stagedSeal.closedOperation, 'RECOVERY_STAGE_OPERATION_MISMATCH');
    }
    if (effectiveProbeOpts.protectionBypassSecret === undefined && effectiveProbeOpts.skipProjectBypassLookup !== true) {
      const bypass = await readVercelAutomationBypass(vercelToken, fetcher);
      effectiveProbeOpts.protectionBypassSecret = bypass.secret;
      if (!effectiveProbeOpts.ssoProtectionType) effectiveProbeOpts.ssoProtectionType = bypass.ssoProtectionType;
    }
    attestedCohorts = await attestRecoveryShards(d, expectedShards, expectedSha, probeIdToken, fetcher, effectiveProbeOpts);
  }
  const aliasData = await vget(vercelToken, '/v2/aliases/' + encodeURIComponent(EXPECTED_ALIAS), fetcher);
  const liveId = aliasData.deploymentId || (aliasData.deployment && aliasData.deployment.id);
  if (stagedSeal) {
    assert.equal(d.meta.vdsenRecoverySeal, stagedSeal.digest, 'RECOVERY_SEAL_MISMATCH');
    assert.equal(liveId, stagedSeal.expectedLive, 'RECOVERY_STAGE_ALIAS_CHANGED');
    assert.notEqual(liveId, deploymentId, 'RECOVERY_CANDIDATE_ALREADY_LIVE');
  } else {
    assert.equal(liveId, deploymentId, 'LIVE_ALIAS_TARGET_MISMATCH: expected=' + deploymentId + ' actual=' + liveId);
  }
  return { attested: true, deploymentId, runtimeSha: expectedSha, alias: EXPECTED_ALIAS, envNames,
    recoverySeal: d.meta.vdsenRecoverySeal || null, attestedCohorts };
}

async function findReusableRecoveryCandidate(vercelToken, runtimeSha, digest, expectedLive, allShardNames, fetcher = globalThis.fetch) {
  try {
    const list = await vget(vercelToken, '/v6/deployments?projectId=' + DEFAULT_PROJECT_ID + '&target=production&limit=20', fetcher);
    const deployments = Array.isArray(list && list.deployments) ? list.deployments : [];
    const matches = deployments.filter((d) => {
      const id = d && (d.uid || d.id);
      const ready = d && (d.readyState === 'READY' || d.state === 'READY');
      return !!(id && id !== expectedLive && ready && d.target === 'production' &&
        d.meta && d.meta.githubCommitSha === runtimeSha && d.meta.vdsenRecoverySeal === digest);
    }).sort((a, b) => Number((b && (b.createdAt || b.created)) || 0) - Number((a && (a.createdAt || a.created)) || 0));
    if (!matches.length) return null;
    const candId = matches[0].uid || matches[0].id;
    const full = await vget(vercelToken, '/v13/deployments/' + encodeURIComponent(candId), fetcher);
    if (!full || (full.id || full.uid) === expectedLive || full.readyState !== 'READY' || full.target !== 'production') return null;
    if (!full.meta || full.meta.githubCommitSha !== runtimeSha || full.meta.vdsenRecoverySeal !== digest) return null;
    const envNames = (Array.isArray(full.env) ? full.env : []).map(e => typeof e === 'string' ? e : (e && e.key)).filter(Boolean);
    const actualShardNames = envNames.filter(name => /^VDSEN_NUMERIC_COHORT_\d+$/.test(name));
    if (!_sameSortedArray(actualShardNames, allShardNames)) return null;
    return full;
  } catch {
    return null;
  }
}

function recoverySealBaseline(state, runtimeSha) {
  if (state.runtime_sha === runtimeSha) return state.production_deployment;
  const release = state.app_release;
  assert.ok(release && release.runtime_sha === state.runtime_sha &&
    release.deployment === state.production_deployment &&
    /^[1-9]\d*$/.test(String(release.source_release_run || '')) &&
    release.previous_runtime_sha === runtimeSha &&
    /^dpl_[A-Za-z0-9]+$/.test(release.previous_deployment || '') &&
    release.previous_deployment !== state.production_deployment, 'RECOVERY_PRIOR_BASELINE_NOT_ACCREDITED');
  return release.previous_deployment;
}

function recoverySealCandidates(state, runtimeSha, approvedRecoverySha) {
  const bases = [];
  if (runtimeSha === state.runtime_sha || runtimeSha === approvedRecoverySha) bases.push(state.production_deployment);
  if (state.app_release?.previous_runtime_sha) {
    const prior = state.app_release.previous_runtime_sha;
    if (runtimeSha === prior || runtimeSha === state.runtime_sha) bases.push(recoverySealBaseline(state, prior));
  }
  assert.ok(bases.length, 'RECOVERY_PRIOR_BASELINE_NOT_ACCREDITED');
  return [...new Set(bases)];
}

function sealRecoveryShards(manifest, baselineDeployment, runtimeSha, expiresAt, coachId, closedOperation) {
  return createHash('sha256').update(JSON.stringify({
    baselineDeployment, runtimeSha, expiresAt, coachId,
    ...(closedOperation ? { closedOperation } : {}),
    shards: manifest.cohorts.flatMap(co => co.envShards),
  })).digest('hex');
}

function validateRecoveryScope(manifest, co, fences, runtimeSha, expiresAt, now) {
  assert.equal(manifest.eligibleCount, 25, 'RECOVERY_ROSTER_COUNT_CHANGED');
  assert.equal(manifest.totalEligiblePids, 836, 'RECOVERY_PID_COUNT_CHANGED');
  assert.deepEqual(manifest.cohorts.map(c => c.cohortId), ['cohort-01', 'cohort-02', 'cohort-03']);
  assert.equal(manifest.cohorts.flatMap(c => c.envShards).length, 5, 'RECOVERY_SHARD_COUNT_CHANGED');
  assert.ok(co.compactWindows.every(w => C.windowValid(w, now)), 'RECOVERY_WINDOW_INVALID');
  const v = _verifyCohortAuthorizationExact(co, fences, new Set(manifest.cohorts.flatMap(c => c.clientIds)), runtimeSha);
  const pilotMismatch = 'PLAN_ID_MISMATCH_z82EDPvsCaabfMN3eGAP3rpxeMt1';
  assert.ok(v.outOfRosterClients.length === 0 && v.mismatches.every(m =>
    co.cohortId === 'cohort-03' && m === pilotMismatch), 'RECOVERY_AUTHORIZATION_DRIFT');
  assert.equal(v.expiresAt, expiresAt, 'RECOVERY_EXPIRY_CHANGED');
}

// Preserve the closed authorization byte-for-byte in its V2 shard projection.
// Old windows retain their original runtime, generation and expiry, while live
// plan changes made while fences are closed are reported as pending authorization
// instead of blocking software recovery or implicitly authorizing new PIDs.
function inspectClosedV2Fleet(eligible, cohorts, coachId) {
  const { computeWindowInventoryDigest } = require('./renewal-fence-v2.cjs');
  const { buildV2CohortEnvShards } = require('./v2-transition-runner.cjs');
  const byUid = new Map(eligible.map(client => [client.uid, client]));
  const covered = new Set();
  const windows = [];
  const pendingPlanAuthorizations = [];
  for (const { cohortId, fences } of cohorts) {
    const { releaseFence, numericFence, coachCanaryCohort, coachCanaryEnabled } = fences;
    assert.ok(releaseFence?.enabled === false && numericFence?.enabled === false &&
      coachCanaryCohort?.enabled === false && !coachCanaryEnabled, 'RECOVERY_V2_FENCES_NOT_CLOSED');
    const result = _verifyV2CohortAuthorizationExact(cohortId, fences, byUid, null, null, computeWindowInventoryDigest, { closed: true, allowLivePlanDrift: true });
    assert.ok(result.mismatches.length === 0 && result.outOfRosterClients.length === 0, 'RECOVERY_V2_AUTHORIZATION_DRIFT');
    for (const uid of result.clientIds) {
      const w = numericFence.windows[uid];
      const client = byUid.get(uid);
      assert.ok(!covered.has(uid) && w.uid === uid && w.coachId === coachId && client.coachId === coachId &&
        w.mode === 'NUMERIC_APPLY' &&
        Number.isFinite(Date.parse(w.startsAt)) && Date.parse(w.startsAt) < Date.parse(w.expiresAt) &&
        typeof client.planId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(client.planId) &&
        Array.isArray(client.pids) && Number.isInteger(client.pidCount) && client.pidCount >= 1 &&
        client.pids.length === client.pidCount && C.computePidsHash(client.pids) === client.pidsHash &&
        typeof client.planContentHash === 'string' && /^[a-f0-9]{64}$/.test(client.planContentHash),
      'RECOVERY_V2_AUTHORIZATION_DRIFT');
      const planIdChanged = w.planId !== client.planId;
      const pidsChanged = w.pidsHash !== client.pidsHash || w.pidCount !== client.pidCount || !_sameSortedArray(w.pids, client.pids);
      const contentHashChanged = w.planContentHash !== client.planContentHash;
      if (planIdChanged || pidsChanged || contentHashChanged) {
        pendingPlanAuthorizations.push({
          cohortId,
          uid,
          reason: planIdChanged ? 'PLAN_REPLACED' : (pidsChanged ? 'PLAN_PIDS_MODIFIED' : 'PLAN_PRESCRIPTION_MODIFIED'),
          historicalPlanId: w.planId,
          livePlanId: client.planId,
          historicalPidCount: w.pidCount,
          livePidCount: client.pidCount,
          historicalPidsHash: w.pidsHash,
          livePidsHash: client.pidsHash,
          historicalPlanContentHash: w.planContentHash,
          livePlanContentHash: client.planContentHash,
          historicalOperationId: w.operationId,
          historicalFenceGeneration: w.fenceGeneration,
          historicalExpiresAt: w.expiresAt,
          operationalAuthority: 'PENDING_AUTHORIZATION',
        });
      }
      covered.add(uid);
      windows.push(w);
    }
  }
  assert.ok(covered.size > 0 && covered.size === byUid.size, 'RECOVERY_V2_COVERAGE_INCOMPLETE');
  const shards = buildV2CohortEnvShards(windows).map(({ name, json }) => ({ name, windows: JSON.parse(json) }));
  return {
    shards,
    historicalPidCount: windows.reduce((sum, w) => sum + w.pidCount, 0),
    livePidCount: eligible.reduce((sum, client) => sum + client.pidCount, 0),
    pendingPlanAuthorizations,
  };
}

function projectClosedV2Fleet(eligible, cohorts, coachId) {
  return inspectClosedV2Fleet(eligible, cohorts, coachId).shards;
}

async function readClosedV2Shards(projectId, token, coachId, eligible, fetcher, { legacyReader = false, maxReaderVersion = 1, includeMetadata = false } = {}) {
  const [discovery, releaseControl, numericPilot, coach] = await Promise.all([
    discoverOpenCohortIds(projectId, token, coachId, fetcher),
    fsGet(projectId, token, 'releaseControl/autonomousProgression', fetcher),
    fsGet(projectId, token, 'releaseControl/numericPilot', fetcher),
    fsGet(projectId, token, 'coaches/' + coachId, fetcher),
  ]);
  require('./numeric-runtime-prep.cjs').assertAllFencesClosed({ releaseControl, numericPilot, coach });
  assert.ok(coach && coach.autoApplyCanary?.enabled === false && discovery.complete &&
    discovery.cohortIds.every(id => /^cohort-\d{2}$/.test(id)), 'RECOVERY_V2_DISCOVERY_INCOMPLETE');
  const cohorts = await Promise.all(discovery.cohortIds.map(async cohortId => ({
    cohortId, fences: await fetchCohortFences(projectId, token, cohortId, coachId, fetcher),
  })));
  if (legacyReader) assert.ok(cohorts.every(({ fences }) => fences.numericFence &&
    !Object.hasOwn(fences.numericFence, 'operationalSource')), 'RECOVERY_BASELINE_READER_INCOMPATIBLE');
  else assert.ok(cohorts.every(({ fences }) => !Object.hasOwn(fences.numericFence || {}, 'operationalSource') ||
    (Number.isInteger(fences.numericFence.operationalSource?.readerVersion) && fences.numericFence.operationalSource.readerVersion <= maxReaderVersion)),
  'RECOVERY_BASELINE_READER_INCOMPATIBLE');
  const projection = inspectClosedV2Fleet(eligible, cohorts, coachId);
  return includeMetadata ? projection : projection.shards;
}

function verifyProtectedOperationalDeployment(dpl, state, {
  githubSha,
  recovery = require('./closed-v2-recovery-evidence.cjs'),
  assertTarget = assertProtectedRecoveryTarget,
} = {}) {
  const observedAlias = dpl?.id || dpl?.uid || '';
  assert.ok(/^dpl_[A-Za-z0-9]+$/.test(observedAlias), 'OPERATIONAL_MIGRATION_TARGET_INVALID');
  const matchedBaseline = recovery.findProtectedRecoveryBaseline(observedAlias);
  if (matchedBaseline) {
    assert.ok((matchedBaseline.readerVersion ?? 0) >= 1, 'OPERATIONAL_MIGRATION_BASELINE_INCOMPATIBLE');
    const baselineProof = recovery.readProtectedRecoveryBaseline(matchedBaseline);
    assertTarget(dpl, state, baselineProof, matchedBaseline);
    return {
      deployment: matchedBaseline.deployment,
      runtimeSha: matchedBaseline.runtimeSha,
      readerVersion: matchedBaseline.readerVersion,
      provenanceMode: 'VERIFIED_PINNED_BASELINE',
    };
  }
  assert.ok(state?.production_project === DEFAULT_PROJECT_ID && state?.vercel_team === DEFAULT_TEAM_ID &&
    state?.numeric_apply_enabled === false, 'OPERATIONAL_MIGRATION_STATE_MISMATCH');
  assert.ok(/^[a-f0-9]{40}$/.test(githubSha || ''), 'OPERATIONAL_MIGRATION_CANONICAL_SHA_REQUIRED');
  assert.ok(dpl?.projectId === state.production_project && (dpl?.teamId || dpl?.ownerId) === state.vercel_team &&
    dpl?.readyState === 'READY' && dpl?.target === 'production' && dpl?.meta?.githubCommitSha === githubSha &&
    dpl?.meta?.vdsenRecoveryMode === 'CLOSED_V2' && /^[a-f0-9]{64}$/.test(dpl?.meta?.vdsenRecoverySeal || '') &&
    /^[A-Za-z0-9_-]{8,80}$/.test(dpl?.meta?.vdsenPilotOperation || ''),
  'OPERATIONAL_MIGRATION_BASELINE_INCOMPATIBLE');
  const parent = recovery.findProtectedRecoveryBaseline(dpl.meta?.vdsenBaselineDeployment || '');
  assert.ok(parent && recovery.isBaselineChainAnchoredToState(parent, state.production_deployment),
  'OPERATIONAL_MIGRATION_BASELINE_UNANCHORED');
  return {
    deployment: observedAlias,
    runtimeSha: githubSha,
    readerVersion: 1,
    provenanceMode: 'VERIFIED_CLOSED_V2_PROMOTED_HEAD',
    parentBaseline: parent.deployment,
  };
}

function assertProtectedRecoveryTarget(deployment, state, proof, expectedBaseline) {
  const { PROTECTED_RECOVERY_BASELINE, isBaselineChainAnchoredToState } = require('./closed-v2-recovery-evidence.cjs');
  const expected = expectedBaseline || PROTECTED_RECOVERY_BASELINE;
  assert.ok(proof?.status === 'VERIFIED_CLOSED_V2_PROVENANCE' && proof.runId === expected.runId &&
    proof.runtimeSha === expected.runtimeSha && proof.packageTree === expected.packageTree &&
    proof.deployment === expected.deployment && proof.seal === expected.seal, 'RECOVERY_BASELINE_PROVENANCE_UNVERIFIED');
  assert.ok(state.production_project === DEFAULT_PROJECT_ID && state.vercel_team === DEFAULT_TEAM_ID &&
    state.numeric_apply_enabled === false && isBaselineChainAnchoredToState(expected, state.production_deployment),
  'RECOVERY_BASELINE_STATE_MISMATCH');
  assert.ok((deployment?.id || deployment?.uid) === expected.deployment && deployment.projectId === state.production_project &&
    (deployment.teamId || deployment.ownerId) === state.vercel_team && deployment.readyState === 'READY' &&
    deployment.target === 'production' && deployment.meta?.githubCommitSha === expected.runtimeSha &&
    deployment.meta?.vdsenRecoveryMode === 'CLOSED_V2' && deployment.meta?.vdsenBaselineDeployment === expected.previousDeployment &&
    deployment.meta?.vdsenPilotOperation === expected.operationId && deployment.meta?.vdsenRecoverySeal === expected.seal,
  'RECOVERY_BASELINE_TARGET_MISMATCH');
  return { deployment: expected.deployment, runtimeSha: expected.runtimeSha, provenanceRun: expected.runId };
}

async function verifyClosedRecoveryBaseline(s, app, token, fetcher) {
  const baseline = { runtimeSha: s.runtime_sha, deployment: s.production_deployment,
    officialReleaseRun: String(s.app_release?.source_release_run || '') };
  assert.equal(s.numeric_apply_enabled, false, 'RECOVERY_OFF_BASELINE_REQUIRED');
  const B = require('./off-baseline.cjs');
  B.download(s, baseline);
  B.load(s, baseline, await vget(token, '/v13/deployments/' + encodeURIComponent(baseline.deployment), fetcher));
  await app.verifyPublicBytes(s, s.runtime_sha, app.servedSurface());
}

const REPO = 'vdsenasesoria-svg/vdsen-ecosistema';
function readGitHub(args) {
  return JSON.parse(execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}

function verifyClosedRecoveryCI(runtimeSha) {
  const runs = readGitHub(['api', 'repos/' + REPO + '/actions/workflows/vdsen-release-check.yml/runs?' +
    new URLSearchParams({ head_sha: runtimeSha, branch: 'codex/client-app-next', event: 'push', status: 'success' })]);
  assert.ok(runs.workflow_runs?.some(run => run.head_sha === runtimeSha && run.head_branch === 'codex/client-app-next' &&
    run.repository?.full_name === REPO && run.path === '.github/workflows/vdsen-release-check.yml' &&
    run.event === 'push' && run.conclusion === 'success'), 'RECOVERY_CANONICAL_CI_NOT_VERIFIED');
}

async function prepareFleetRuntime(opts) {
  const { projectId, googleToken, vercelToken, runtimeSha, operationId, startsAt, expiresAt, coachId, outFile,
    stageOnly = false, expectedDeploymentId = '', stagedRecoveryId = '', approvedRecoverySha = '',
    recoverClosedV2: closedV2 = false, recoveryStageRunId = '',
    fetcher = globalThis.fetch, app = A } = opts;
  let probeIdToken = null;
  let packageIdentity = null;
  if (stageOnly || stagedRecoveryId) {
    assert.equal(typeof opts.acquireProbeIdentity, 'function', 'RECOVERY_PROBE_AUTH_UNAVAILABLE');
    opts.validateProbeContext?.();
  }
  const s = opts.releaseState || JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
  if (stageOnly) {
    assert.match(approvedRecoverySha, /^[a-f0-9]{40}$/, 'RECOVERY_CANONICAL_SHA_REQUIRED');
    assert.equal(runtimeSha, approvedRecoverySha, 'RECOVERY_CANONICAL_SHA_MISMATCH');
  } else if (!stagedRecoveryId) {
    assert.equal(s.runtime_sha, runtimeSha, 'BASELINE_SHA_MISMATCH');
  }
  const recovery = require('./closed-v2-recovery-evidence.cjs');
  const observedAlias = await app.currentApp(s);
  const matchedBaseline = closedV2 ? recovery.findProtectedRecoveryBaseline(observedAlias) : null;
  const recognized = Boolean(matchedBaseline);
  const baselineDeployment = recognized ? observedAlias : s.production_deployment;
  const baselineSha = recognized ? matchedBaseline.runtimeSha : s.runtime_sha;
  const expectedLive = stageOnly ? expectedDeploymentId : baselineDeployment;
  if (stagedRecoveryId) assert.match(stagedRecoveryId, /^dpl_[A-Za-z0-9]+$/, 'RECOVERY_DEPLOYMENT_REQUIRED');
  if (stageOnly) assert.match(expectedLive, /^dpl_[A-Za-z0-9]+$/, 'RECOVERY_DEPLOYMENT_REQUIRED');
  assert.equal(observedAlias, expectedLive, 'LIVE_ALIAS_NOT_ON_BASELINE');
  let baselineProof;
  const promoteCandidate = stagedRecoveryId ? await app.deployment(s, stagedRecoveryId) : null;
  assert.ok(!stageOnly || closedV2 || expectedLive !== baselineDeployment, 'RECOVERY_STAGE_REQUIRES_ACTIVE_FLEET');
  assert.ok(!promoteCandidate || (promoteCandidate.meta?.vdsenRecoveryMode === 'CLOSED_V2') === closedV2, 'RECOVERY_V2_MODE_MISMATCH');
  if (closedV2) {
    assert.ok((stageOnly || stagedRecoveryId) && expectedLive === baselineDeployment, 'RECOVERY_V2_OFF_ALIAS_REQUIRED');
    assert.match(approvedRecoverySha, /^[a-f0-9]{40}$/, 'RECOVERY_CANONICAL_SHA_REQUIRED');
    assert.equal(runtimeSha, approvedRecoverySha, 'RECOVERY_CANONICAL_SHA_MISMATCH');
    assert.match(operationId, /^[A-Za-z0-9_-]{8,60}$/, 'RECOVERY_OPERATION_ID_INVALID');
    app.verifyProductIdentity(runtimeSha);
    packageIdentity = app.completeExportIdentity(runtimeSha);
    assert.ok(/^[a-f0-9]{40}$/.test(packageIdentity.packageTree || '') &&
      Number.isSafeInteger(packageIdentity.verifiedExportFiles) && packageIdentity.verifiedExportFiles > 0,
    'RECOVERY_PACKAGE_IDENTITY_UNAVAILABLE');
    (opts.verifyClosedCI || verifyClosedRecoveryCI)(runtimeSha);
    if (recognized) {
      baselineProof = (opts.readProtectedRecoveryBaseline || recovery.readProtectedRecoveryBaseline)(matchedBaseline);
      assertProtectedRecoveryTarget(await app.deployment(s, baselineDeployment), s, baselineProof, matchedBaseline);
      assert.ok((await app.verifyPublicBytes(s, baselineSha, app.servedSurface())).length > 0, 'RECOVERY_BASELINE_BYTES_UNVERIFIED');
      assert.equal(await app.currentApp(s), baselineDeployment, 'LIVE_ALIAS_NOT_ON_BASELINE');
    } else {
      await (opts.verifyClosedBaseline || verifyClosedRecoveryBaseline)(s, app, vercelToken, fetcher);
    }
  }

  // Verify project-level Numeric Guard is OFF
  const readGuard = async () => {
    const response = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false', fetcher);
    assert.ok(!closedV2 || (Array.isArray(response.envs) && !response.pagination?.next), 'RECOVERY_ENV_LIST_INCOMPLETE');
    return G.evaluateProductionEnv(response.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID });
  };
  const offBefore = await readGuard();
  assert.equal(offBefore.status, 'DISARMED', 'PROJECT_NUMERIC_GUARD_NOT_DISARMED');

  // Load live roster and build isolated cohorts (<= 10 clients each)
  const loadRoster = () => loadLiveRoster(projectId, googleToken, {
    runtimeSha, operationId, startsAt, expiresAt, fetcher, commercialRosterPath: opts.commercialRosterPath,
    commercialRegistry: opts.commercialRegistry, includePlanContentHash: closedV2,
  });
  const manifest = await loadRoster();
  assert.ok(manifest.cohortCount >= 1 && manifest.cohortCount <= 20, 'INVALID_COHORT_COUNT_' + manifest.cohortCount);
  const eligible = manifest.cohorts.flatMap(co => co.clients);
  const readClosed = (roster, includeMetadata = false) =>
    readClosedV2Shards(projectId, googleToken, coachId, roster, fetcher, {
      legacyReader: Boolean(matchedBaseline && (matchedBaseline.readerVersion ?? 0) < 1),
      maxReaderVersion: matchedBaseline ? (matchedBaseline.readerVersion ?? 0) : 1,
      includeMetadata,
    });
  const closedProjection = closedV2 ? await readClosed(eligible, true) : null;
  const expectedShards = closedProjection
    ? closedProjection.shards
    : (stageOnly || stagedRecoveryId ? manifest.cohorts.flatMap(co => co.envShards) : null);
  const allShardNames = expectedShards ? expectedShards.map(shard => shard.name) : manifest.cohorts.flatMap(co => co.envVarNames);
  const probeOpts = closedV2 ? { requireClosedRuntime: true } : null;
  const attestBaseline = async () => {
    if (!recognized) return;
    const target = await app.deployment(s, baselineDeployment);
    assertProtectedRecoveryTarget(target, s, baselineProof);
    const [token, bypass] = await Promise.all([
      opts.acquireProbeIdentity(baselineDeployment), readVercelAutomationBypass(vercelToken, fetcher),
    ]);
    const attested = await attestRecoveryShards(target, expectedShards, baselineSha, token, fetcher, {
      ...probeOpts,
      expectedAttestedCohorts: baselineProof.attestedCohorts,
      protectionBypassSecret: bypass.secret,
      ssoProtectionType: bypass.ssoProtectionType,
    });
    assert.deepEqual(attested, baselineProof.attestedCohorts, 'RECOVERY_BASELINE_SHARD_ATTESTATION_CHANGED');
  };
  if (recognized) {
    await attestBaseline();
    assert.equal(await app.currentApp(s), baselineDeployment, 'LIVE_ALIAS_NOT_ON_BASELINE');
  }
  const closedSeal = shards => sealRecoveryShards({ cohorts: [{ envShards: shards }] }, baselineDeployment, runtimeSha, null, coachId, operationId);
  let digest = closedV2 ? closedSeal(expectedShards) : (stageOnly ? sealRecoveryShards(manifest, baselineDeployment, runtimeSha, expiresAt, coachId) : null);
  const assertRecoveryIdle = async () => {
    const lock = await fsGet(projectId, googleToken, 'releaseControl/numericPilotGlobalLock', fetcher);
    assert.ok(lock && lock.status === 'IDLE' && !lock.activeOperationId &&
      Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0, 'RECOVERY_LOCK_NOT_IDLE');
  };
  if (expectedShards) await assertRecoveryIdle();
  if (stageOnly && !closedV2) {
    await verifyFleetDeploymentLive(vercelToken, expectedLive, s.runtime_sha, allShardNames, fetcher);
  }

  if (!closedV2) {
    const discovery = await discoverOpenCohortIds(projectId, googleToken, coachId, fetcher);
    assert.ok(discovery.complete, 'RECOVERY_COHORT_DISCOVERY_INCOMPLETE');
    for (const cohortId of discovery.cohortIds) {
      const { numericFence } = await fetchCohortFences(projectId, googleToken, cohortId, coachId, fetcher);
      assert.ok(numericFence?.bindingVersion !== 2 && !numericFence?.windowInventory, 'RECOVERY_V2_REQUIRES_CLOSED_MODE');
    }
  }

  // Confirm all cohort fences are CLOSED before promotion
  for (const co of closedV2 ? [] : manifest.cohorts) {
    const f = await fetchCohortFences(projectId, googleToken, co.cohortId, coachId, fetcher);
    if (stageOnly) {
      validateRecoveryScope(manifest, co, f, s.runtime_sha, expiresAt, Date.now());
      assert.ok(!await fsGet(projectId, googleToken, 'releaseControl/numericPilot/operations/' + co.operationId, fetcher),
        'RECOVERY_OPERATION_ALREADY_USED');
      continue;
    }
    assert.ok(!(f.releaseFence && f.releaseFence.enabled === true), 'COHORT_RELEASE_FENCE_ALREADY_OPEN_' + co.cohortId);
    assert.ok(!(f.numericFence && f.numericFence.enabled === true), 'COHORT_NUMERIC_FENCE_ALREADY_OPEN_' + co.cohortId);
    if (stagedRecoveryId) assert.ok(!(f.coachCanaryCohort && f.coachCanaryCohort.enabled === true),
      'COHORT_COACH_FENCE_ALREADY_OPEN_' + co.cohortId);
  }

  let stagedId = stagedRecoveryId;
  let staged;
  let reusedCandidate = false;
  if (stagedRecoveryId) {
    probeIdToken = await opts.acquireProbeIdentity(stagedId);
    staged = promoteCandidate;
    if (!closedV2) digest = recoverySealCandidates(s, runtimeSha, approvedRecoverySha)
      .map(base => sealRecoveryShards(manifest, base, runtimeSha, expiresAt, coachId))
      .find(seal => seal === staged.meta?.vdsenRecoverySeal);
    assert.ok(digest && digest === staged.meta?.vdsenRecoverySeal, 'RECOVERY_SEAL_MISMATCH');
    if (closedV2) {
      const evidence = (opts.readClosedStageEvidence || require('./closed-v2-recovery-evidence.cjs').readStageEvidence)(recoveryStageRunId, runtimeSha);
      assert.ok(evidence?.schema === 'vdsen-fleet-recovery-stage-v1' && evidence.recoveryMode === 'CLOSED_V2' &&
        evidence.status === 'STAGED_NOT_PROMOTED' && evidence.stagedId === stagedId && evidence.digest === digest &&
        evidence.operationId === operationId && evidence.runtimeSha === runtimeSha && evidence.baselineDeployment === baselineDeployment &&
        evidence.packageTree === packageIdentity.packageTree && evidence.verifiedExportFiles === packageIdentity.verifiedExportFiles,
      'RECOVERY_STAGE_EVIDENCE_MISMATCH');
    }
    for (const co of closedV2 ? [] : manifest.cohorts) {
      assert.ok(co.compactWindows.every(w => C.windowValid(w, Date.now())), 'RECOVERY_WINDOW_INVALID');
      assert.ok(!await fsGet(projectId, googleToken, 'releaseControl/numericPilot/operations/' + co.operationId, fetcher),
        'RECOVERY_OPERATION_ALREADY_USED');
    }
    await verifyFleetDeploymentLive(vercelToken, stagedId, runtimeSha, allShardNames, fetcher, { expectedLive, digest, closedOperation: closedV2 ? operationId : undefined }, expectedShards, probeIdToken, probeOpts);
  } else {
    const reusable = stageOnly
      ? await findReusableRecoveryCandidate(vercelToken, runtimeSha, digest, expectedLive, allShardNames, fetcher)
      : null;
    if (reusable) {
      assert.ok(!closedV2, 'RECOVERY_V2_STAGE_ALREADY_EXISTS');
      staged = reusable;
      stagedId = reusable.id || reusable.uid;
      reusedCandidate = true;
    } else {
      const tmpRoot = path.resolve(process.env.RUNNER_TEMP || require('node:os').tmpdir());
      const dest = path.resolve(tmpRoot, 'vdsen-fleet-' + (process.env.GITHUB_RUN_ID || Date.now()));
      app.exportCandidateTree(runtimeSha, dest);
      app.verifyExportedTree(runtimeSha, dest, app.servedSurface());
      if (closedV2) assert.equal(app.verifyCompleteExport(runtimeSha, dest), packageIdentity.verifiedExportFiles, 'RECOVERY_EXPORT_COUNT_MISMATCH');

      const enabled = closedV2 ? 'false' : 'true';
      const args = [
        'deploy', '--prod', '--skip-domain', '--yes',
        '-e', 'AUTONOMOUS_PROGRESSION_ENABLED=' + enabled,
        '-e', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED=' + enabled,
        '-e', 'VDSEN_NUMERIC_PILOT_ENABLED=' + enabled,
        '-e', 'VDSEN_NUMERIC_PILOT_RUNTIME_SHA=' + runtimeSha,
        '-m', 'githubCommitSha=' + runtimeSha,
        '-m', 'vdsenPilotOperation=' + operationId,
        '-m', 'vdsenFleetCohorts=' + String(manifest.cohortCount),
        '-m', 'vdsenBaselineDeployment=' + baselineDeployment,
      ];
      if (stageOnly) args.push('-m', 'vdsenRecoverySeal=' + digest);
      if (closedV2) args.push('-m', 'vdsenRecoveryMode=CLOSED_V2',
        '-e', 'VDSEN_AUTO_COHORT_RENEWAL_ENABLED=false', '-e', 'VDSEN_AUTO_COHORT_RENEWAL_MODE=disabled');
      for (const sh of expectedShards || manifest.cohorts.flatMap(co => co.envShards)) {
        args.push('-e', sh.name + '=' + JSON.stringify(sh.windows));
      }

      const r = await app.runVercelCli(args, dest, { VERCEL_ORG_ID: DEFAULT_TEAM_ID, VERCEL_PROJECT_ID: DEFAULT_PROJECT_ID });
      assert.equal(r.code, 0, 'FLEET_DEPLOY_FAILED');
      const match = (String(r.out) + '\n' + String(r.err)).match(/https:\/\/([A-Za-z0-9.-]+\.vercel\.app)/);
      assert.ok(match, 'FLEET_DEPLOY_URL_MISSING');
      staged = await app.deployment(s, match[1]);
      stagedId = staged.id || staged.uid;
    }
  }

  // Confirm project Numeric Guard stayed DISARMED
  const verifyGuard = async () => G.assertPromotionAllowed({ preflight: offBefore, fresh: await readGuard() });
  await verifyGuard();

  const verifyClosedSnapshot = async () => {
    if (!closedV2) return;
    await assertRecoveryIdle();
    const freshRoster = await loadRoster();
    assert.equal(closedSeal(await readClosed(freshRoster.cohorts.flatMap(co => co.clients))), digest, 'RECOVERY_V2_SHARDS_CHANGED');
    await assertRecoveryIdle();
  };
  if (stageOnly) {
    assert.ok(!closedV2 || staged.meta?.vdsenRecoveryMode === 'CLOSED_V2', 'RECOVERY_V2_MODE_MISMATCH');
    await verifyClosedSnapshot();
    probeIdToken = await opts.acquireProbeIdentity(stagedId);
    let live;
    try {
      live = await verifyFleetDeploymentLive(vercelToken, stagedId, runtimeSha, allShardNames, fetcher, { expectedLive, digest, closedOperation: closedV2 ? operationId : undefined }, expectedShards, probeIdToken, probeOpts);
    } catch (err) {
      const failReport = {
        schema: 'vdsen-fleet-recovery-stage-v1',
        status: 'STAGE_ATTESTATION_FAILED',
        errorCode: err && err.message ? err.message : String(err),
        expectedLive,
        baselineDeployment,
        stagedId,
        stagedHost: staged && staged.url ? staged.url : null,
        runtimeSha,
        operationId,
        digest,
        reusedCandidate,
        diagnostic: (err && err.diagnostic) || null,
      };
      if (outFile) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, JSON.stringify(failReport, null, 2) + '\n');
      }
      console.error('RECOVERY_PROBE_DIAGNOSTIC:', JSON.stringify({
        errorCode: failReport.errorCode,
        stagedId,
        reusedCandidate,
        diagnostic: failReport.diagnostic,
      }));
      throw err;
    }
    const report = {
      schema: 'vdsen-fleet-recovery-stage-v1', status: 'STAGED_NOT_PROMOTED',
      expectedLive, baselineDeployment, stagedId, stagedHost: staged && staged.url ? staged.url : null,
      reusedCandidate, runtimeSha, operationId, startsAt, expiresAt,
      ...(closedV2 ? {
        recoveryMode: 'CLOSED_V2',
        ...packageIdentity,
        historicalAuthorizedPidCount: closedProjection.historicalPidCount,
        pendingPlanAuthorizationCount: closedProjection.pendingPlanAuthorizations.length,
        pendingPlanAuthorizations: closedProjection.pendingPlanAuthorizations,
      } : {}),
      digest, clientCount: manifest.eligibleCount, pidCount: manifest.totalEligiblePids, shardCount: allShardNames.length,
      attestedCohorts: live.attestedCohorts || [],
    };
    if (outFile) {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    }
    return report;
  }

  if (stagedRecoveryId && !closedV2) await assertRecoveryIdle();
  if (closedV2) {
    assert.equal(typeof opts.verifyClosedPromotionClaim, 'function', 'RECOVERY_PROMOTION_CLAIM_REQUIRED');
    await opts.verifyClosedPromotionClaim();
    await verifyClosedSnapshot();
    await verifyGuard();
  }
  assert.equal(await app.currentApp(s), baselineDeployment, 'FLEET_ALIAS_CHANGED_BEFORE_PROMOTION');
  try {
    await app.promote(s, stagedId);
    const verifiedPaths = await app.verifyPublicBytes(s, runtimeSha, app.servedSurface());
    const att = await verifyFleetDeploymentLive(vercelToken, stagedId, runtimeSha, allShardNames, fetcher, null, expectedShards, probeIdToken, probeOpts);
    await verifyClosedSnapshot();
    if (closedV2) await verifyGuard();
    assert.equal(await app.currentApp(s), stagedId, 'FLEET_ALIAS_CHANGED_AFTER_ATTESTATION');
    const report = {
      schema: 'vdsen-fleet-runtime-prep-v1',
      status: 'FLEET_RUNTIME_READY_FENCES_CLOSED',
      operationId,
      runtimeSha,
      baselineDeployment,
      ...(closedV2 ? {
        recoveryMode: 'CLOSED_V2',
        ...packageIdentity,
        recoveryStageRunId,
        historicalAuthorizedPidCount: closedProjection.historicalPidCount,
        pendingPlanAuthorizationCount: closedProjection.pendingPlanAuthorizations.length,
        pendingPlanAuthorizations: closedProjection.pendingPlanAuthorizations,
      } : {}),
      fleetDeployment: stagedId,
      fleetUrl: staged.url,
      verifiedPublicPaths: verifiedPaths.length,
      attestation: att,
      rosterSummary: {
        totalClients: manifest.totalClients,
        eligibleCount: manifest.eligibleCount,
        eligibleWithUpdatedAt: manifest.eligibleWithUpdatedAt,
        eligibleMissingUpdatedAt: manifest.eligibleMissingUpdatedAt,
        excludedCount: manifest.excludedCount,
        excludedByReason: manifest.excludedByReason,
        totalEligiblePids: manifest.totalEligiblePids,
        cohortCount: manifest.cohortCount,
      },
      cohorts: closedV2 ? att.attestedCohorts : manifest.cohorts.map(co => ({
        cohortId: co.cohortId,
        envVarName: co.envVarName,
        envVarNames: co.envVarNames,
        envVarBytes: co.envVarBytes,
        operationId: co.operationId,
        clientCount: co.clientCount,
        pidCount: co.pidCount,
        clientIds: co.clientIds,
      })),
      preparedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    return report;
  } catch (err) {
    const live = await app.currentApp(s).catch(() => null);
    let rollbackStatus = 'ROLLBACK_ALIAS_UNVERIFIED';
    let verifiedPublicPaths = 0;
    try {
      if (live === stagedId) {
        if (recognized) {
          await verifyClosedSnapshot();
          await verifyGuard();
          await attestBaseline();
          assert.equal(await app.currentApp(s), stagedId, 'FLEET_ROLLBACK_REQUIRED_ALIAS_UNVERIFIED');
        }
        await app.revertApp(s, baselineDeployment);
      } else assert.equal(live, baselineDeployment, 'FLEET_ROLLBACK_REQUIRED_ALIAS_UNVERIFIED');
      if (live === stagedId || closedV2) {
        assert.equal(await app.currentApp(s), baselineDeployment, 'FLEET_ROLLBACK_ALIAS_MISMATCH');
        if (closedV2) {
          rollbackStatus = 'ROLLBACK_BYTES_UNVERIFIED';
          verifiedPublicPaths = (await app.verifyPublicBytes(s, baselineSha, app.servedSurface())).length;
          assert.ok(verifiedPublicPaths > 0, 'FLEET_ROLLBACK_BYTES_UNVERIFIED');
          if (recognized) await attestBaseline();
          rollbackStatus = 'ROLLBACK_ALIAS_UNVERIFIED';
          assert.equal(await app.currentApp(s), baselineDeployment, 'FLEET_ROLLBACK_ALIAS_MISMATCH');
          rollbackStatus = 'ROLLBACK_VERIFIED';
        }
      }
    } catch (rollbackError) {
      if (!closedV2) throw rollbackError;
    } finally {
      if (closedV2 && outFile) {
        const record = { schema: 'vdsen-fleet-runtime-prep-v1', status: rollbackStatus, recoveryStageRunId, operationId,
          runtimeSha, fleetDeployment: stagedId, baselineDeployment, baselineSha, verifiedPublicPaths };
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, JSON.stringify(record, null, 2) + '\n');
      }
    }
    if (closedV2 && rollbackStatus !== 'ROLLBACK_VERIFIED') throw new Error(rollbackStatus, { cause: err });
    throw err;
  }
}

async function preflightCohort(opts) {
  const { projectId, googleToken, vercelToken, cohortId, deploymentId, runtimeSha, operationId, startsAt, expiresAt, coachId, outFile, fetcher = globalThis.fetch, commercialRosterPath } = opts;
  const manifest = await loadLiveRoster(projectId, googleToken, { runtimeSha, operationId, startsAt, expiresAt, fetcher, commercialRosterPath });
  const co = manifest.cohorts.find(x => x.cohortId === cohortId);
  assert.ok(co, 'COHORT_NOT_FOUND_' + cohortId);

  let att = await verifyFleetDeploymentLive(vercelToken, deploymentId, runtimeSha, co.envVarNames, fetcher);
  if (att.recoverySeal) {
    const state = opts.releaseState || JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    const shards = manifest.cohorts.flatMap(c => c.envShards);
    const digest = recoverySealCandidates(state, runtimeSha, opts.approvedRecoverySha)
      .map(base => sealRecoveryShards(manifest, base, runtimeSha, expiresAt, coachId))
      .find(seal => seal === att.recoverySeal);
    assert.ok(digest, 'RECOVERY_ARM_SCOPE_CHANGED');
    const probeIdToken = await opts.acquireProbeIdentity?.(deploymentId);
    att = await verifyFleetDeploymentLive(vercelToken, deploymentId, runtimeSha, shards.map(shard => shard.name),
      fetcher, null, shards, probeIdToken);
    assert.equal(att.recoverySeal, digest, 'RECOVERY_ARM_SEAL_CHANGED');
  }
  const fences = await fetchCohortFences(projectId, googleToken, cohortId, coachId, fetcher);
  const priorLedger = await fsGet(projectId, googleToken, 'releaseControl/numericPilot/operations/' + co.operationId, fetcher);

  const blockers = [];
  if (fences.releaseFence && fences.releaseFence.enabled === true) blockers.push('COHORT_RELEASE_FENCE_ALREADY_ACTIVE');
  if (fences.numericFence && fences.numericFence.enabled === true) blockers.push('COHORT_NUMERIC_FENCE_ALREADY_ACTIVE');
  if (priorLedger) blockers.push('OPERATION_ALREADY_IN_LEDGER');
  if (co.clientCount < 1 || co.clientCount > MAX_COHORT_CLIENTS) blockers.push('COHORT_CAP_VIOLATION');
  const now = Date.now();
  for (const w of co.compactWindows) {
    if (!C.windowValid(w, now)) blockers.push('WINDOW_INVALID_' + w.uid);
  }

  const decision = blockers.length === 0 ? 'GO' : 'NO-GO';
  const result = {
    schema: 'vdsen-cohort-preflight-v1',
    decision,
    cohortId,
    operationId: co.operationId,
    deploymentId,
    runtimeSha,
    clientCount: co.clientCount,
    pidCount: co.pidCount,
    clientIds: co.clientIds,
    attestation: att,
    blockers,
    checkedAt: new Date().toISOString(),
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
  }
  return { result, cohort: co, manifest };
}

async function armCohort(opts) {
  const { projectId, googleToken, cohortId, coachId, runId, outFile } = opts;
  const { result: pf, cohort: co } = await preflightCohort(opts);
  assert.equal(pf.decision, 'GO', 'COHORT_PREFLIGHT_NOT_GO: ' + JSON.stringify(pf.blockers));

  const nowIso = new Date().toISOString();
  const windowsMap = {};
  for (const client of co.clients) {
    const w = co.compactWindows.find(x => x.uid === client.uid);
    windowsMap[client.uid] = Object.assign({}, w, { pids: client.pids, enabled: true });
  }
  const ledgerWindows = {};
  for (const w of co.compactWindows) ledgerWindows[w.uid] = w;

  const numExisting = await fsGet(projectId, googleToken, 'releaseControl/numericPilot_cohort_' + co.cohortId, opts.fetcher || globalThis.fetch);
  if (numExisting && (numExisting.windowInventory || numExisting.bindingVersion === 2)) {
    throw new Error('LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT:' + co.cohortId);
  }
  const writes = [
    {
      update: {
        name: docName(projectId, 'releaseControl/numericPilot/operations/' + co.operationId),
        fields: toFsFields({
          schema: 'vdsen-numeric-operations-ledger-v1',
          status: 'RESERVED',
          operationId: co.operationId,
          cohortId: co.cohortId,
          runtimeSha: opts.runtimeSha,
          deploymentId: opts.deploymentId,
          runId: String(runId || ''),
          reservedAt: nowIso,
          windows: ledgerWindows,
          scope: {
            schema: 'vdsen-canary-cohort-v1',
            enabled: true,
            cohort: true,
            cohortId: co.cohortId,
            clientIds: co.clientIds,
            prescriptionExerciseIds: co.allPids,
          },
          appliedRecordKeys: [],
          history: [{ sequence: 1, action: 'COHORT_RESERVED', at: nowIso, actor: 'vdsen-release-bot' }],
        }),
      },
      currentDocument: { exists: false },
    },
    {
      update: {
        name: docName(projectId, 'releaseControl/autonomousProgression_cohort_' + co.cohortId),
        fields: toFsFields({
          schema: 'vdsen-autonomous-release-v1',
          enabled: true,
          cohortId: co.cohortId,
          operationId: co.operationId,
          clientIds: co.clientIds,
          expiresAt: opts.expiresAt,
          updatedAt: nowIso,
        }),
      },
    },
    {
      update: {
        name: docName(projectId, 'releaseControl/numericPilot_cohort_' + co.cohortId),
        fields: toFsFields({
          schema: C.COHORT_SCHEMA,
          enabled: true,
          cohortId: co.cohortId,
          operationId: co.operationId,
          runtimeSha: opts.runtimeSha,
          expiresAt: opts.expiresAt,
          windows: windowsMap,
          updatedAt: nowIso,
        }),
      },
    },
    {
      update: {
        name: docName(projectId, 'coaches/' + coachId),
        fields: toFsFields({
          autoApplyCanary: {
            enabled: true,
            schema: 'vdsen-canary-cohort-v1',
            cohort: true,
            cohorts: {
              [co.cohortId]: {
                enabled: true,
                cohortId: co.cohortId,
                operationId: co.operationId,
                clientIds: co.clientIds,
                prescriptionExerciseIds: co.allPids,
                expiresAt: opts.expiresAt,
                updatedAt: nowIso,
              },
            },
          },
        }),
      },
      updateMask: {
        fieldPaths: [
          'autoApplyCanary.enabled',
          'autoApplyCanary.schema',
          'autoApplyCanary.cohort',
          'autoApplyCanary.cohorts.`' + co.cohortId + '`',
        ],
      },
    },
  ];

  const fetcher = opts.fetcher || globalThis.fetch;
  if (pf.attestation.recoverySeal) {
    const lockPath = 'releaseControl/numericPilotGlobalLock';
    const raw = await Promise.all([
      fsGetRaw(projectId, googleToken, 'releaseControl/autonomousProgression_cohort_' + co.cohortId, fetcher),
      fsGetRaw(projectId, googleToken, 'releaseControl/numericPilot_cohort_' + co.cohortId, fetcher),
      fsGetRaw(projectId, googleToken, 'coaches/' + coachId, fetcher),
      fsGetRaw(projectId, googleToken, lockPath, fetcher),
    ]);
    assert.ok(raw.every(d => d && d.updateTime), 'RECOVERY_ARM_VERSION_REQUIRED');
    const [release, numeric, coach, lock] = raw.map(fromFsDoc);
    const coachFence = coach.autoApplyCanary && coach.autoApplyCanary.cohorts &&
      coach.autoApplyCanary.cohorts[co.cohortId];
    assert.ok(release.enabled === false && numeric.enabled === false &&
      coachFence && coachFence.enabled === false, 'RECOVERY_ARM_FENCES_NOT_CLOSED');
    assert.ok(lock.status === 'IDLE' && !lock.activeOperationId &&
      Array.isArray(lock.pendingQueue) && lock.pendingQueue.length === 0, 'RECOVERY_LOCK_NOT_IDLE');
    for (let i = 0; i < 3; i++) writes[i + 1].currentDocument = { updateTime: raw[i].updateTime };
    writes.push({
      update: { name: docName(projectId, lockPath), fields: { status: { stringValue: 'IDLE' } } },
      updateMask: { fieldPaths: ['status'] },
      currentDocument: { updateTime: raw[3].updateTime },
    });
    const live = await verifyFleetDeploymentLive(opts.vercelToken, opts.deploymentId, opts.runtimeSha, co.envVarNames, fetcher);
    assert.equal(live.recoverySeal, pf.attestation.recoverySeal, 'RECOVERY_ARM_SEAL_CHANGED');
  }
  await fsCommit(projectId, googleToken, writes, fetcher);
  const verifiedFences = await fetchCohortFences(projectId, googleToken, co.cohortId, coachId, fetcher);
  assert.equal(verifiedFences.releaseFence && verifiedFences.releaseFence.enabled, true, 'VERIFY_RELEASE_FENCE_FAILED');
  assert.equal(verifiedFences.numericFence && verifiedFences.numericFence.enabled, true, 'VERIFY_NUMERIC_FENCE_FAILED');
  assert.equal(verifiedFences.coachCanaryCohort && verifiedFences.coachCanaryCohort.enabled, true, 'VERIFY_COACH_COHORT_FAILED');
  if (pf.attestation.recoverySeal) {
    const coverage = _verifyCohortAuthorizationExact(co, verifiedFences, new Set(co.clientIds), opts.runtimeSha);
    assert.equal(coverage.exactMatch, true, 'RECOVERY_ARM_POST_VERIFY_MISMATCH');
    assert.equal(coverage.operationId, co.operationId, 'RECOVERY_ARM_OPERATION_CHANGED');
  }

  const out = {
    schema: 'vdsen-cohort-arm-result-v1',
    status: 'COHORT_ARMED_VERIFIED',
    cohortId: co.cohortId,
    operationId: co.operationId,
    deploymentId: opts.deploymentId,
    runtimeSha: opts.runtimeSha,
    clientCount: co.clientCount,
    pidCount: co.pidCount,
    clientIds: co.clientIds,
    armedAt: nowIso,
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
  }
  return out;
}

async function discoverOpenCohortIds(projectId, googleToken, coachId, fetcher = globalThis.fetch) {
  const discovered = new Set();
  const discoveryErrors = [];
  try {
    const rcDocs = await fsList(projectId, googleToken, 'releaseControl', fetcher);
    for (const d of rcDocs) {
      const id = String(d && d._id || '');
      if (id.startsWith('autonomousProgression_cohort_')) discovered.add(id.slice('autonomousProgression_cohort_'.length));
      if (id.startsWith('numericPilot_cohort_')) discovered.add(id.slice('numericPilot_cohort_'.length));
    }
  } catch (err) {
    discoveryErrors.push('RELEASE_CONTROL_LIST_FAILED: ' + (err && err.message ? err.message : String(err)));
  }
  if (coachId) {
    try {
      const coachDoc = await fsGet(projectId, googleToken, 'coaches/' + coachId, fetcher);
      const cohortsMap = coachDoc && coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts;
      if (cohortsMap && typeof cohortsMap === 'object') {
        for (const cid of Object.keys(cohortsMap)) discovered.add(cid);
      }
    } catch (err) {
      discoveryErrors.push('COACH_DOC_READ_FAILED: ' + (err && err.message ? err.message : String(err)));
    }
  }
  return {
    cohortIds: [...discovered].filter(Boolean).sort(),
    discoveryErrors,
    complete: discoveryErrors.length === 0,
  };
}

function _sameSortedArray(a, b) {
  const sa = (Array.isArray(a) ? a : []).map(String).sort();
  const sb = (Array.isArray(b) ? b : []).map(String).sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return false;
  return true;
}

function _verifyCohortAuthorizationExact(co, f, activeSet, expectedRuntimeSha) {
  const mismatches = [];
  const outOfRoster = new Set();
  const rel = f.releaseFence;
  const num = f.numericFence;
  const cc = f.coachCanaryCohort;
  const relEnabled = !!(rel && rel.enabled === true);
  const numEnabled = !!(num && num.enabled === true);
  const ccEnabled = !!(cc && cc.enabled === true);

  if (rel && Array.isArray(rel.clientIds)) {
    for (const u of rel.clientIds) if (activeSet && !activeSet.has(u)) outOfRoster.add(u);
  }
  if (num && num.windows && typeof num.windows === 'object') {
    for (const u of Object.keys(num.windows)) if (activeSet && !activeSet.has(u)) outOfRoster.add(u);
  }
  if (cc && Array.isArray(cc.clientIds)) {
    for (const u of cc.clientIds) if (activeSet && !activeSet.has(u)) outOfRoster.add(u);
  }

  if (!relEnabled) mismatches.push('RELEASE_FENCE_DISABLED');
  if (!numEnabled) mismatches.push('NUMERIC_FENCE_DISABLED');
  if (!ccEnabled) mismatches.push('COACH_COHORT_DISABLED');
  if (!f.coachCanaryEnabled) mismatches.push('COACH_CANARY_DISABLED');

  if (relEnabled && !_sameSortedArray(rel.clientIds, co.clientIds)) mismatches.push('RELEASE_CLIENT_IDS_MISMATCH');
  if (ccEnabled && !_sameSortedArray(cc.clientIds, co.clientIds)) mismatches.push('COACH_CLIENT_IDS_MISMATCH');
  if (ccEnabled && !_sameSortedArray(cc.prescriptionExerciseIds, co.allPids)) mismatches.push('COACH_PIDS_MISMATCH');

  const opId = (num && num.operationId) || null;
  const expAt = (rel && rel.expiresAt) || null;
  const rtSha = (num && num.runtimeSha) || null;
  if (relEnabled && numEnabled && ccEnabled) {
    if (!opId || rel.operationId !== opId || cc.operationId !== opId) mismatches.push('OPERATION_ID_MISMATCH');
    if (!expAt || num.expiresAt !== expAt || cc.expiresAt !== expAt) mismatches.push('EXPIRES_AT_MISMATCH');
    if (expAt && (!Number.isFinite(Date.parse(expAt)) || Date.parse(expAt) <= Date.now())) mismatches.push('WINDOW_EXPIRED');
    if (!rtSha || !/^[0-9a-f]{40}$/.test(rtSha)) mismatches.push('RUNTIME_SHA_INVALID');
    if (expectedRuntimeSha && rtSha !== expectedRuntimeSha) mismatches.push('RUNTIME_SHA_MISMATCH');
  }

  if (numEnabled) {
    const winMap = (num.windows && typeof num.windows === 'object') ? num.windows : {};
    if (!_sameSortedArray(Object.keys(winMap), co.clientIds)) {
      mismatches.push('NUMERIC_WINDOW_CLIENTS_MISMATCH');
    } else {
      for (const client of co.clients) {
        const w = winMap[client.uid];
        if (!w || w.enabled !== true) { mismatches.push('WINDOW_DISABLED_' + client.uid); continue; }
        if (w.planId !== client.planId) mismatches.push('PLAN_ID_MISMATCH_' + client.uid);
        if (w.pidsHash !== client.pidsHash) mismatches.push('PIDS_HASH_MISMATCH_' + client.uid);
        if (w.pidCount !== client.pidCount) mismatches.push('PID_COUNT_MISMATCH_' + client.uid);
        if (!_sameSortedArray(w.pids, client.pids)) mismatches.push('PIDS_LIST_MISMATCH_' + client.uid);
        if (w.runtimeSha !== rtSha) mismatches.push('WINDOW_RUNTIME_SHA_MISMATCH_' + client.uid);
        if (w.operationId !== opId) mismatches.push('WINDOW_OPERATION_ID_MISMATCH_' + client.uid);
        if (w.expiresAt !== expAt) mismatches.push('WINDOW_EXPIRES_AT_MISMATCH_' + client.uid);
      }
    }
  }

  return {
    releaseFenceEnabled: relEnabled,
    numericFenceEnabled: numEnabled,
    coachCohortEnabled: ccEnabled,
    runtimeSha: rtSha,
    expiresAt: expAt,
    operationId: opId,
    exactMatch: mismatches.length === 0 && outOfRoster.size === 0,
    mismatches,
    outOfRosterClients: [...outOfRoster].sort(),
  };
}

function _verifyV2CohortAuthorizationExact(cohortId, f, eligibleByUid, reg, expectedRuntimeSha, computeWindowInventoryDigest, { closed = false, allowLivePlanDrift = false } = {}) {
  const mismatches = [];
  const outOfRoster = new Set();
  const rel = f.releaseFence;
  const num = f.numericFence;
  const cc = f.coachCanaryCohort;
  const relEnabled = !!(rel && rel.enabled === true);
  const numEnabled = !!(num && num.enabled === true);
  const ccEnabled = !!(cc && cc.enabled === true);

  if (!closed && !relEnabled) mismatches.push('RELEASE_FENCE_DISABLED');
  if (!closed && !numEnabled) mismatches.push('NUMERIC_FENCE_DISABLED');
  if (!closed && !ccEnabled) mismatches.push('COACH_COHORT_DISABLED');
  if (!closed && !f.coachCanaryEnabled) mismatches.push('COACH_CANARY_DISABLED');

  const winMap = (num && num.windows && typeof num.windows === 'object' && !Array.isArray(num.windows)) ? num.windows : {};
  const winKeys = Object.keys(winMap);
  const relIds = (rel && Array.isArray(rel.clientIds)) ? rel.clientIds : [];
  const ccIds = (cc && Array.isArray(cc.clientIds)) ? cc.clientIds : [];

  for (const u of [...relIds, ...ccIds, ...winKeys]) {
    if (reg && reg.inactiveSet && reg.inactiveSet.has(u)) outOfRoster.add(u);
    else if (!eligibleByUid.has(u)) outOfRoster.add(u);
  }

  if (!rel || rel.bindingVersion !== 2) mismatches.push('RELEASE_BINDING_VERSION_INVALID');
  if (!num || num.bindingVersion !== 2) mismatches.push('NUMERIC_BINDING_VERSION_INVALID');
  if (!cc || cc.bindingVersion !== 2) mismatches.push('COACH_BINDING_VERSION_INVALID');

  const gen = num && Number.isSafeInteger(num.fenceGeneration) && num.fenceGeneration >= 1 ? num.fenceGeneration : null;
  if (!gen || !rel || rel.fenceGeneration !== gen || !cc || cc.fenceGeneration !== gen) {
    mismatches.push('FENCE_GENERATION_MISMATCH');
  }

  const opId = (num && num.operationId) || null;
  const expAt = (rel && rel.expiresAt) || null;
  if (!opId || !rel || rel.operationId !== opId || !cc || cc.operationId !== opId) mismatches.push('OPERATION_ID_MISMATCH');
  if (!expAt || !num || num.expiresAt !== expAt || !cc || cc.expiresAt !== expAt) mismatches.push('EXPIRES_AT_MISMATCH');
  if (expAt && (!Number.isFinite(Date.parse(expAt)) || (!closed && Date.parse(expAt) <= Date.now()))) mismatches.push('WINDOW_EXPIRED');

  if (winKeys.length < 1 || winKeys.length > MAX_COHORT_CLIENTS) mismatches.push('V2_WINDOW_COUNT_INVALID');
  if (new Set(relIds).size !== relIds.length || !_sameSortedArray(relIds, winKeys)) mismatches.push('RELEASE_CLIENT_IDS_MISMATCH');
  if (new Set(ccIds).size !== ccIds.length || !_sameSortedArray(ccIds, winKeys)) mismatches.push('COACH_CLIENT_IDS_MISMATCH');

  const inv = num && num.windowInventory;
  if (!inv || inv.schema !== 'vdsen-window-inventory-v1' || inv.bindingVersion !== 2 ||
      inv.cohortId !== cohortId || inv.operationId !== opId || inv.fenceGeneration !== gen ||
      !_sameSortedArray(inv.windowIds, winKeys) ||
      computeWindowInventoryDigest(inv, winKeys) !== inv.digest) {
    mismatches.push('WINDOW_INVENTORY_MISMATCH');
  }

  const matchedClients = [];
  const windowRuntimeShas = new Set();
  for (const uid of winKeys) {
    const client = eligibleByUid.get(uid);
    const w = winMap[uid];
    if (!client) {
      mismatches.push('ELIGIBLE_CLIENT_MISSING_' + uid);
      continue;
    }
    matchedClients.push(client);
    if (!w || (!closed && w.enabled !== true) || (closed && typeof w.enabled !== 'boolean')) { mismatches.push('WINDOW_DISABLED_' + uid); continue; }
    if (w.bindingVersion !== 2 || w.schema !== C.COHORT_SCHEMA_V2 || w.fenceGeneration !== gen || w.cohortId !== cohortId) {
      mismatches.push('WINDOW_V2_CONTRACT_MISMATCH_' + uid);
    }
    if (w.revoked === true || w.revokedAt) {
      mismatches.push('WINDOW_REVOKED_' + uid);
    }
    if (typeof w.planId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(w.planId)) {
      mismatches.push('WINDOW_PLAN_ID_INVALID_' + uid);
    }
    if (!Array.isArray(w.pids) || !Number.isInteger(w.pidCount) || w.pidCount < 1 ||
        w.pids.length !== w.pidCount || C.computePidsHash(w.pids) !== w.pidsHash) {
      mismatches.push('WINDOW_PIDS_INTEGRITY_INVALID_' + uid);
    }
    if (!(closed && allowLivePlanDrift)) {
      if (w.planId !== client.planId) mismatches.push('PLAN_ID_MISMATCH_' + uid);
      if (w.pidsHash !== client.pidsHash) mismatches.push('PIDS_HASH_MISMATCH_' + uid);
      if (w.pidCount !== client.pidCount) mismatches.push('PID_COUNT_MISMATCH_' + uid);
      if (!_sameSortedArray(w.pids, client.pids)) mismatches.push('PIDS_LIST_MISMATCH_' + uid);
    }
    if (typeof w.planContentHash !== 'string' || !/^[a-f0-9]{64}$/.test(w.planContentHash) ||
        w.planVersion !== 'training-sha256-v1:' + w.planContentHash) {
      mismatches.push('PLAN_VERSION_HASH_INVALID_' + uid);
    }
    if (w.operationId !== opId) mismatches.push('WINDOW_OPERATION_ID_MISMATCH_' + uid);
    if (w.expiresAt !== expAt) mismatches.push('WINDOW_EXPIRES_AT_MISMATCH_' + uid);
    if (typeof w.runtimeSha !== 'string' || !/^[0-9a-f]{40}$/.test(w.runtimeSha)) {
      mismatches.push('WINDOW_RUNTIME_SHA_INVALID_' + uid);
    } else {
      windowRuntimeShas.add(w.runtimeSha);
    }
  }

  let rtSha = null;
  if (windowRuntimeShas.size === 1) {
    rtSha = [...windowRuntimeShas][0];
    if (expectedRuntimeSha && rtSha !== expectedRuntimeSha) mismatches.push('RUNTIME_SHA_MISMATCH');
  } else {
    mismatches.push('WINDOW_RUNTIME_SHA_INCONSISTENT');
  }

  const cohortAllPids = closed && allowLivePlanDrift
    ? [...new Set(winKeys.flatMap(uid => Array.isArray(winMap[uid]?.pids) ? winMap[uid].pids : []))]
    : [...new Set(matchedClients.flatMap(c => c.pids || []))];
  if ((ccEnabled || closed) && !_sameSortedArray(cc.prescriptionExerciseIds, cohortAllPids)) mismatches.push('COACH_PIDS_MISMATCH');

  return {
    cohortId,
    clientIds: winKeys.slice().sort(),
    clientCount: winKeys.length,
    pidCount: matchedClients.reduce((sum, c) => sum + (c.pidCount || 0), 0),
    releaseFenceEnabled: relEnabled,
    numericFenceEnabled: numEnabled,
    coachCohortEnabled: ccEnabled,
    runtimeSha: rtSha,
    expiresAt: expAt,
    operationId: opId,
    exactMatch: mismatches.length === 0 && outOfRoster.size === 0,
    mismatches,
    outOfRosterClients: [...outOfRoster].sort(),
  };
}

async function auditFleet(opts) {
  const { projectId, googleToken, coachId, outFile, expectedRuntimeSha, fetcher = globalThis.fetch, commercialRosterPath } = opts;
  const reg = await resolveCommercialRoster({
    read: (docPath) => fsGet(projectId, googleToken, docPath, fetcher), commercialRosterPath,
  });
  const manifest = await loadLiveRoster(projectId, googleToken, { fetcher, commercialRegistry: reg });
  const discovery = await discoverOpenCohortIds(projectId, googleToken, coachId, fetcher);

  const eligibleList = (manifest.cohorts || []).flatMap(c => c.clients || []);
  const eligibleByUid = new Map(eligibleList.map(c => [c.uid, c]));
  const allDiscoveredIds = [...new Set([...discovery.cohortIds, ...manifest.cohorts.map(c => c.cohortId)])].sort();
  const fencesById = new Map();
  for (const cid of allDiscoveredIds) {
    fencesById.set(cid, await fetchCohortFences(projectId, googleToken, cid, coachId, fetcher));
  }

  const v2CohortIds = allDiscoveredIds.filter(cid => {
    const f = fencesById.get(cid);
    return f && f.numericFence && f.numericFence.bindingVersion === 2;
  });

  const cohortStates = [];
  const allOutOfRoster = new Set();
  const staleOpenCohorts = [];
  const duplicateCohortMembers = [];
  const uncoveredEligibleClients = [];
  const seenUids = new Set();

  if (v2CohortIds.length > 0) {
    const { computeWindowInventoryDigest } = require('./renewal-fence-v2.cjs');
    for (const cid of v2CohortIds) {
      const f = fencesById.get(cid);
      const v = _verifyV2CohortAuthorizationExact(cid, f, eligibleByUid, reg, expectedRuntimeSha, computeWindowInventoryDigest);
      for (const u of v.outOfRosterClients) allOutOfRoster.add(u);
      for (const u of v.clientIds) {
        if (seenUids.has(u)) duplicateCohortMembers.push(u);
        else seenUids.add(u);
      }
      const numF = f.numericFence || null;
      cohortStates.push({
        cohortId: cid,
        clientCount: v.clientCount,
        pidCount: v.pidCount,
        releaseFenceEnabled: v.releaseFenceEnabled,
        numericFenceEnabled: v.numericFenceEnabled,
        coachCohortEnabled: v.coachCohortEnabled,
        bindingVersion: 2,
        fenceGeneration: numF && Number.isSafeInteger(numF.fenceGeneration) ? numF.fenceGeneration : null,
        hasWindowInventory: Boolean(numF && numF.windowInventory && numF.windowInventory.schema === 'vdsen-window-inventory-v1'),
        windowKeyCount: numF && numF.windows && typeof numF.windows === 'object' ? Object.keys(numF.windows).length : 0,
        runtimeSha: v.runtimeSha,
        expiresAt: v.expiresAt,
        operationId: v.operationId,
        exactMatch: v.exactMatch,
        mismatches: v.mismatches,
      });
    }
    for (const client of eligibleList) {
      if (!seenUids.has(client.uid)) uncoveredEligibleClients.push(client.uid);
    }
    const v2Set = new Set(v2CohortIds);
    for (const cid of discovery.cohortIds) {
      if (v2Set.has(cid)) continue;
      const f = fencesById.get(cid) || await fetchCohortFences(projectId, googleToken, cid, coachId, fetcher);
      const anyOpen = !!(
        (f.releaseFence && f.releaseFence.enabled === true) ||
        (f.numericFence && f.numericFence.enabled === true) ||
        (f.coachCanaryCohort && f.coachCanaryCohort.enabled === true)
      );
      if (anyOpen) {
        staleOpenCohorts.push(cid);
        if (f.releaseFence && Array.isArray(f.releaseFence.clientIds)) {
          for (const u of f.releaseFence.clientIds) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
        if (f.numericFence && f.numericFence.windows && typeof f.numericFence.windows === 'object') {
          for (const u of Object.keys(f.numericFence.windows)) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
        if (f.coachCanaryCohort && Array.isArray(f.coachCanaryCohort.clientIds)) {
          for (const u of f.coachCanaryCohort.clientIds) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
      }
    }
  } else {
    const expectedCohortSet = new Set(manifest.cohorts.map(c => c.cohortId));
    for (const co of manifest.cohorts) {
      const f = fencesById.get(co.cohortId) || await fetchCohortFences(projectId, googleToken, co.cohortId, coachId, fetcher);
      const v = _verifyCohortAuthorizationExact(co, f, reg.activeSet, expectedRuntimeSha);
      for (const u of v.outOfRosterClients) allOutOfRoster.add(u);
      const numF = f.numericFence || null;
      cohortStates.push({
        cohortId: co.cohortId,
        clientCount: co.clientCount,
        pidCount: co.pidCount,
        releaseFenceEnabled: v.releaseFenceEnabled,
        numericFenceEnabled: v.numericFenceEnabled,
        coachCohortEnabled: v.coachCohortEnabled,
        bindingVersion: numF && Number.isSafeInteger(numF.bindingVersion) ? numF.bindingVersion : 1,
        fenceGeneration: numF && Number.isSafeInteger(numF.fenceGeneration) ? numF.fenceGeneration : null,
        hasWindowInventory: Boolean(numF && numF.windowInventory && numF.windowInventory.schema === 'vdsen-window-inventory-v1'),
        windowKeyCount: numF && numF.windows && typeof numF.windows === 'object' ? Object.keys(numF.windows).length : 0,
        runtimeSha: v.runtimeSha,
        expiresAt: v.expiresAt,
        operationId: v.operationId,
        exactMatch: v.exactMatch,
        mismatches: v.mismatches,
      });
    }
    for (const cid of discovery.cohortIds) {
      if (expectedCohortSet.has(cid)) continue;
      const f = fencesById.get(cid) || await fetchCohortFences(projectId, googleToken, cid, coachId, fetcher);
      const anyOpen = !!(
        (f.releaseFence && f.releaseFence.enabled === true) ||
        (f.numericFence && f.numericFence.enabled === true) ||
        (f.coachCanaryCohort && f.coachCanaryCohort.enabled === true)
      );
      if (anyOpen) {
        staleOpenCohorts.push(cid);
        if (f.releaseFence && Array.isArray(f.releaseFence.clientIds)) {
          for (const u of f.releaseFence.clientIds) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
        if (f.numericFence && f.numericFence.windows && typeof f.numericFence.windows === 'object') {
          for (const u of Object.keys(f.numericFence.windows)) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
        if (f.coachCanaryCohort && Array.isArray(f.coachCanaryCohort.clientIds)) {
          for (const u of f.coachCanaryCohort.clientIds) if (!reg.activeSet.has(u)) allOutOfRoster.add(u);
        }
      }
    }
  }

  const allCohortsArmed = cohortStates.length > 0 && cohortStates.every(x => x.releaseFenceEnabled && x.numericFenceEnabled && x.coachCohortEnabled);
  const outOfRosterClients = [...allOutOfRoster].sort();
  const exactCoverageVerified = allCohortsArmed &&
    cohortStates.every(x => x.exactMatch === true) &&
    duplicateCohortMembers.length === 0 &&
    uncoveredEligibleClients.length === 0 &&
    staleOpenCohorts.length === 0 &&
    outOfRosterClients.length === 0 &&
    discovery.complete === true;

  const unconfirmedExcluded = (manifest.excluded || []).filter(x => x.reason === 'COMMERCIAL_UNCONFIRMED');
  const unconfirmedBreakdown = {
    total: unconfirmedExcluded.length,
    withCoach: unconfirmedExcluded.filter(x => !!x.coachId).length,
    withActivePlanId: unconfirmedExcluded.filter(x => !!x.activePlanId).length,
    planValid: unconfirmedExcluded.filter(x => x.planStatus === 'VALID').length,
    planPendingFinalization: unconfirmedExcluded.filter(x => x.planStatus === 'PENDING_FINALIZATION').length,
    planInvalidOrMissing: unconfirmedExcluded.filter(x => x.planStatus === 'INVALID').length,
  };

  let numericApplyGlobalContract = null;
  try {
    const relState = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../.release/vdsen-client.json'), 'utf8'));
    numericApplyGlobalContract = relState.numeric_apply_enabled === true;
  } catch (_) {}

  const safeRead = async (docPath) => {
    try { return await fsGet(projectId, googleToken, docPath, fetcher); } catch (_) { return undefined; }
  };
  const safeList = async (colPath) => {
    try { return await fsList(projectId, googleToken, colPath, fetcher); } catch (_) { return null; }
  };

  const [legacyPilotDoc, globalLockDoc, renewalControlDoc, opsDocs] = await Promise.all([
    safeRead('releaseControl/numericPilot'),
    safeRead('releaseControl/numericPilotGlobalLock'),
    safeRead('releaseControl/autoCohortRenewalControl'),
    safeList('releaseControl/numericPilot/operations'),
  ]);

  const opsByStatus = {};
  let opsV2Count = 0;
  let opsPendingOrActiveCount = 0;
  let opsRollbackRequiredCount = 0;
  if (Array.isArray(opsDocs)) {
    for (const op of opsDocs) {
      const st = String(op && op.status || 'UNKNOWN');
      opsByStatus[st] = (opsByStatus[st] || 0) + 1;
      if (op && op.bindingVersion === 2) opsV2Count++;
      if (['REQUESTED', 'QUEUED', 'VALIDATING', 'PROMOTING', 'REARMING', 'RESERVED'].includes(st)) opsPendingOrActiveCount++;
      if (st === 'ROLLBACK_REQUIRED') opsRollbackRequiredCount++;
    }
  }

  const numericGuard = {
    globalNumericApplyEnabled: numericApplyGlobalContract,
    legacySingleClientFenceEnabled: legacyPilotDoc === undefined ? null : Boolean(legacyPilotDoc && legacyPilotDoc.enabled === true),
    globalLock: globalLockDoc === undefined ? { status: 'UNAVAILABLE' } : (!globalLockDoc ? { exists: false } : {
      exists: true,
      status: globalLockDoc.status || null,
      cohortId: globalLockDoc.cohortId || null,
      hasActiveOperation: Boolean(globalLockDoc.activeOperationId),
      bindingVersion: globalLockDoc.bindingVersion || 1,
      version: Number.isSafeInteger(globalLockDoc.version) ? globalLockDoc.version : null,
      pendingQueueLength: Array.isArray(globalLockDoc.pendingQueue) ? globalLockDoc.pendingQueue.length : 0,
      leaseExpiresAt: globalLockDoc.leaseExpiresAt || null,
    }),
    renewalControl: renewalControlDoc === undefined ? { status: 'UNAVAILABLE' } : (!renewalControlDoc ? { exists: false } : {
      exists: true,
      enabled: renewalControlDoc.enabled !== false,
      stopped: renewalControlDoc.stopped === true,
      // T892: epoch a release approval must name (payload expectedStopEpoch); absent = 0.
      stopEpoch: renewalControlDoc.stopEpoch === undefined ? 0 : renewalControlDoc.stopEpoch,
    }),
    operationsSummary: Array.isArray(opsDocs) ? {
      total: opsDocs.length,
      v2Count: opsV2Count,
      pendingOrActiveCount: opsPendingOrActiveCount,
      rollbackRequiredCount: opsRollbackRequiredCount,
      byStatus: opsByStatus,
    } : { status: 'UNAVAILABLE' },
  };

  let executorReadinessProbe = null;
  const probeDeploymentId = process.env.INPUT_DEPLOYMENT || '';
  if (process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN &&
      /^dpl_[A-Za-z0-9]+$/.test(probeDeploymentId)) {
    try {
      const { acquireExecutorReadyProbeIdentity } = require('./recovery-probe-identity.cjs');
      const probeToken = await acquireExecutorReadyProbeIdentity(process.env, probeDeploymentId, fetcher);
      const probeRes = await fetcher('https://' + EXPECTED_ALIAS + '/api/autonomous-progression-trigger?check=executor-ready&auth=workflow-oidc', {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + probeToken, 'Cache-Control': 'no-store' },
        redirect: 'error',
      });
      const probeBody = await probeRes.json().catch(() => null);
      executorReadinessProbe = probeBody && typeof probeBody === 'object'
        ? { httpStatus: probeRes.status, ...probeBody }
        : { ok: false, httpStatus: probeRes.status, error: 'EXECUTOR_PROBE_INVALID_JSON' };
    } catch (probeErr) {
      executorReadinessProbe = {
        ok: false,
        error: probeErr && probeErr.message ? String(probeErr.message).split(/\s+/)[0] : 'EXECUTOR_PROBE_FAILED',
      };
    }
  }

  const report = {
    schema: 'vdsen-fleet-audit-v1',
    status: discovery.complete ? 'FLEET_AUDIT_SUCCESS' : 'FLEET_AUDIT_INCOMPLETE',
    totalClients: manifest.totalClients,
    eligibleCount: manifest.eligibleCount,
    eligibleWithUpdatedAt: manifest.eligibleWithUpdatedAt,
    eligibleMissingUpdatedAt: manifest.eligibleMissingUpdatedAt,
    excludedCount: manifest.excludedCount,
    excludedByReason: manifest.excludedByReason,
    unconfirmedBreakdown,
    totalEligiblePids: manifest.totalEligiblePids,
    cohortCount: cohortStates.length,
    coveredEligibleCount: v2CohortIds.length > 0 ? seenUids.size : manifest.eligibleCount,
    uncoveredEligibleCount: uncoveredEligibleClients.length,
    duplicateCohortMembersCount: duplicateCohortMembers.length,
    coveredPidCount: cohortStates.reduce((sum, x) => sum + (x.pidCount || 0), 0),
    allCohortsArmed,
    exactCoverageVerified,
    staleOpenCohorts,
    outOfRosterClients,
    discoveryErrors: discovery.discoveryErrors,
    numericGuard,
    executorReadinessProbe,
    cohorts: cohortStates,
    auditedAt: new Date().toISOString(),
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

async function stopCohorts(opts) {
  const { projectId, googleToken, coachId, targetCohortId, reason, outFile, fetcher = globalThis.fetch, commercialRosterPath } = opts;
  let targets;
  const discoveryErrors = [];
  const incompleteReasons = [];

  if (targetCohortId === 'ALL') {
    const discovery = await discoverOpenCohortIds(projectId, googleToken, coachId, fetcher);
    discoveryErrors.push(...discovery.discoveryErrors);
    const union = new Set(discovery.cohortIds);
    try {
      const manifest = await loadLiveRoster(projectId, googleToken, { fetcher, commercialRosterPath });
      for (const co of manifest.cohorts) union.add(co.cohortId);
    } catch (err) {
      // Emergency STOP continues even if manifest is missing/updated, but records incomplete discovery if Firestore discovery also failed
      if (!discovery.complete) {
        incompleteReasons.push('MANIFEST_FALLBACK_UNAVAILABLE: ' + (err && err.message ? err.message : String(err)));
      }
    }
    targets = [...union].sort();
  } else {
    targets = [targetCohortId];
  }

  const nowIso = new Date().toISOString();
  const writes = [];
  for (const cid of targets) {
    writes.push(
      {
        update: {
          name: docName(projectId, 'releaseControl/autonomousProgression_cohort_' + cid),
          fields: toFsFields({ enabled: false, stoppedAt: nowIso, stopReason: reason || 'COHORT_STOP' }),
        },
        updateMask: { fieldPaths: ['enabled', 'stoppedAt', 'stopReason'] },
      },
      {
        update: {
          name: docName(projectId, 'releaseControl/numericPilot_cohort_' + cid),
          fields: toFsFields({ enabled: false, stoppedAt: nowIso, stopReason: reason || 'COHORT_STOP' }),
        },
        updateMask: { fieldPaths: ['enabled', 'stoppedAt', 'stopReason'] },
      },
      {
        update: {
          name: docName(projectId, 'coaches/' + coachId),
          fields: toFsFields({ autoApplyCanary: { cohorts: { [cid]: { enabled: false, stoppedAt: nowIso } } } }),
        },
        updateMask: { fieldPaths: ['autoApplyCanary.cohorts.`' + cid + '`.enabled', 'autoApplyCanary.cohorts.`' + cid + '`.stoppedAt'] },
      }
    );
  }
  if (targetCohortId === 'ALL') {
    writes.push({
      update: {
        name: docName(projectId, 'coaches/' + coachId),
        fields: toFsFields({ autoApplyCanary: { enabled: false } }),
      },
      updateMask: { fieldPaths: ['autoApplyCanary.enabled'] },
    });
  }
  if (writes.length > 0) {
    await fsCommit(projectId, googleToken, writes, fetcher);
  }

  // Mandatory post-STOP readback verification of all targeted fences
  const pendingCohorts = [];
  let coachCanaryDisabledVerified = targetCohortId !== 'ALL';
  for (const cid of targets) {
    try {
      const vf = await fetchCohortFences(projectId, googleToken, cid, coachId, fetcher);
      const stillOpen = !!(
        (vf.releaseFence && vf.releaseFence.enabled === true) ||
        (vf.numericFence && vf.numericFence.enabled === true) ||
        (vf.coachCanaryCohort && vf.coachCanaryCohort.enabled === true)
      );
      if (stillOpen) pendingCohorts.push(cid);
    } catch (err) {
      pendingCohorts.push(cid);
      incompleteReasons.push('POST_VERIFY_READ_FAILED_' + cid + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  if (targetCohortId === 'ALL' && coachId) {
    try {
      const coachDoc = await fsGet(projectId, googleToken, 'coaches/' + coachId, fetcher);
      const globalEnabled = !!(coachDoc && coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.enabled === true);
      coachCanaryDisabledVerified = !globalEnabled;
      if (globalEnabled) incompleteReasons.push('COACH_CANARY_STILL_ENABLED');
    } catch (err) {
      coachCanaryDisabledVerified = false;
      incompleteReasons.push('POST_VERIFY_COACH_READ_FAILED: ' + (err && err.message ? err.message : String(err)));
    }
  }

  if (discoveryErrors.length > 0) {
    incompleteReasons.push(...discoveryErrors);
  }
  const verifiedComplete = pendingCohorts.length === 0 && incompleteReasons.length === 0 && coachCanaryDisabledVerified;
  const out = {
    schema: 'vdsen-cohort-stop-v1',
    status: verifiedComplete ? 'STOPPED_VERIFIED' : 'STOP_INCOMPLETE',
    stoppedCohorts: targets.filter(cid => !pendingCohorts.includes(cid)),
    pendingCohorts,
    discoveryErrors,
    incompleteReasons,
    stoppedAt: nowIso,
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
  }
  return out;
}

async function main() {
  const cmd = process.argv[2];
  const env = process.env;
  const projectId = env.GCP_PROJECT_ID || 'vdsen-ecosistema';
  const googleToken = env.GOOGLE_ACCESS_TOKEN;
  const vercelToken = env.VERCEL_TOKEN;
  const reportDir = env.REPORT_DIR || 'release-output/numeric-pilot';
  const uidInput = String(env.INPUT_UID || '');
  const cohortId = uidInput.startsWith('COHORT:') ? uidInput.slice('COHORT:'.length) : null;
  const identity = require('./recovery-probe-identity.cjs');
  const acquireProbeIdentity = (deploymentId) => identity.acquireRecoveryProbeIdentity(env, deploymentId);

  if (cmd === 'reconcile-v2-lock') {
    require('./numeric-pilot-ops.cjs').invocation(env, 'reconcile-v2-lock');
    assert.equal(projectId, 'vdsen-ecosistema', 'V2_LOCK_RECONCILE_PROJECT_MISMATCH');
    assert.ok(!env.FIRESTORE_EMULATOR_HOST, 'V2_LOCK_RECONCILE_PROTECTED_CONTEXT_REQUIRED');
    verifyClosedRecoveryCI(env.GITHUB_SHA);
    const state = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    assert.equal(await A.currentApp(state), state.production_deployment, 'V2_LOCK_RECONCILE_OFF_ALIAS_REQUIRED');
    await verifyClosedRecoveryBaseline(state, A, vercelToken, globalThis.fetch);
    const projectEnv = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false');
    assert.ok(Array.isArray(projectEnv.envs) && !projectEnv.pagination?.next, 'RECOVERY_ENV_LIST_INCOMPLETE');
    assert.equal(G.evaluateProductionEnv(projectEnv.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID }).status,
      'DISARMED', 'PROJECT_NUMERIC_GUARD_NOT_DISARMED');
    assert.equal(await A.currentApp(state), state.production_deployment, 'V2_LOCK_RECONCILE_OFF_ALIAS_REQUIRED');
    const { createFirestoreRestTxDb } = require('./v2-transition-runner.cjs');
    const { reconcileCompletedV2LockTransaction } = require('./renewal-fence-v2.cjs');
    const result = await reconcileCompletedV2LockTransaction(createFirestoreRestTxDb({ projectId, googleToken }), {
      coachId: env.INPUT_COACH, cohortId, operationId: env.INPUT_OPERATION,
    });
    const evidence = { schema: 'vdsen-v2-completed-lock-reconciliation-v1', runtimeSha: env.GITHUB_SHA,
      baselineDeployment: state.production_deployment, ...result };
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'v2-lock-reconciliation.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence));
    return;
  }
  if (cmd === 'remove-plan-carryover' || cmd === 'restore-plan-carryover') {
    // T894: one client's logbook carry-over, one Firestore transaction. Same governance as the T891 binding recovery:
    // dry-run by default; commit only with the owner's approval bound to this SHA + action + operation + exact request.
    const PBR = require('./pilot-binding-recovery.cjs');
    const CR = require('./plan-carryover-recovery.cjs');
    const request = CR.parseRequest(env.INPUT_CONTROL_PAYLOAD_JSON, cmd);
    const governance = PBR.resolveGovernance(env, cmd, request);
    assert.equal(projectId, 'vdsen-ecosistema', 'CARRYOVER_PROJECT_MISMATCH');
    assert.ok(!env.FIRESTORE_EMULATOR_HOST, 'CARRYOVER_PROTECTED_CONTEXT_REQUIRED');
    verifyClosedRecoveryCI(env.GITHUB_SHA);
    const barrierProbe = async () => {
      const projectEnv = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false');
      assert.ok(Array.isArray(projectEnv.envs) && !projectEnv.pagination?.next, 'CARRYOVER_ENV_LIST_INCOMPLETE');
      let numericGuard;
      try { numericGuard = G.evaluateProductionEnv(projectEnv.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID }).status; }
      catch (e) { numericGuard = 'NOT_DISARMED:' + String((e && e.code) || 'UNPROVEN'); }
      const contract = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../.release/vdsen-client.json'), 'utf8'));
      return { numericGuard, releaseContractNumericApply: contract.numeric_apply_enabled === true };
    };
    const result = await CR.runCarryover(PBR.createRawFirestore({ projectId, googleToken }), request,
      { action: cmd, operationId: env.INPUT_OPERATION, approvedBy: governance.approval?.approvedBy, barrierProbe });
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'plan-carryover.json'), JSON.stringify({ schema: 'vdsen-plan-carryover-evidence-v1',
      runtimeSha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, operationId: env.INPUT_OPERATION, requestDigest: governance.payloadDigest,
      approval: governance.approval, request, ...result }, null, 2) + '\n');
    console.log(JSON.stringify({ action: cmd, mode: request.mode, status: result.status, blockers: result.blockers,
      writesCommitted: result.writesCommitted, keysDigest: result.keysDigest, records: result.records }));
    if (!['READY', 'REMOVED', 'RESTORED', 'ALREADY_REMOVED', 'ALREADY_RESTORED', 'NOTHING_TO_REMOVE'].includes(result.status)) process.exitCode = 1;
    return;
  }
  if (cmd === 'recover-pilot-plan-binding' || cmd === 'rollback-pilot-plan-binding') {
    // T891: one client's plan binding, one Firestore transaction. Dry-run by default; commit only with the owner's
    // approval bound to this SHA + action + operation + exact request digest (see pilot-binding-recovery.cjs).
    const PBR = require('./pilot-binding-recovery.cjs');
    const rollback = cmd === PBR.ACTIONS.ROLLBACK;
    const request = rollback ? PBR.parseRollbackRequest(env.INPUT_CONTROL_PAYLOAD_JSON) : PBR.parseRecoveryRequest(env.INPUT_CONTROL_PAYLOAD_JSON);
    const governance = PBR.resolveGovernance(env, cmd, request);
    assert.equal(projectId, 'vdsen-ecosistema', 'PBR_PROJECT_MISMATCH');
    assert.ok(!env.FIRESTORE_EMULATOR_HOST, 'PBR_PROTECTED_CONTEXT_REQUIRED');
    verifyClosedRecoveryCI(env.GITHUB_SHA);
    const db = PBR.createRawFirestore({ projectId, googleToken });
    fs.mkdirSync(reportDir, { recursive: true });
    const custodyDir = path.join(reportDir, 'custody');
    const precommitFile = path.join(custodyDir, 'pilot-binding-precommit.json');
    const sha256File = (p) => require('node:crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    // External production barriers, probed inside every transaction window (the Firestore barriers are read in the transaction itself).
    const barrierProbe = async () => {
      const projectEnv = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false');
      assert.ok(Array.isArray(projectEnv.envs) && !projectEnv.pagination?.next, 'PBR_ENV_LIST_INCOMPLETE');
      let numericGuard;
      try { numericGuard = G.evaluateProductionEnv(projectEnv.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID }).status; }
      catch (e) { numericGuard = 'NOT_DISARMED:' + String((e && e.code) || 'UNPROVEN'); }
      const contract = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../.release/vdsen-client.json'), 'utf8'));
      return { numericGuard, releaseContractNumericApply: contract.numeric_apply_enabled === true };
    };
    let result, phase = null;
    if (rollback) {
      // Provenance: the protected recovery run of this repository/workflow/branch, finished (any conclusion: a credited
      // commit followed by a failed post-verification ends as a failure). Whether it wrote is proven by the state itself.
      const run = readGitHub(['api', 'repos/' + REPO + '/actions/runs/' + request.recoveryRunId]);
      assert.ok(run.path === '.github/workflows/vdsen-numeric-pilot.yml' && run.head_branch === 'codex/client-app-next' &&
        run.event === 'workflow_dispatch' && run.status === 'completed' && run.repository?.full_name === REPO, 'PBR_ROLLBACK_SOURCE_RUN_INVALID');
      // The custody artifact was published by that run before its commit phase (downloaded by run id + exact name).
      const precommit = JSON.parse(fs.readFileSync(env.PBR_ROLLBACK_PRECOMMIT_FILE, 'utf8'));
      assert.ok(precommit && precommit.runId === String(request.recoveryRunId) && precommit.codeSha === run.head_sha &&
        PBR.digest(precommit.rollbackMaterial) === precommit.rollbackMaterialSha256, 'PBR_ROLLBACK_CUSTODY_PROVENANCE_INVALID');
      let receipt = null;
      if (env.PBR_ROLLBACK_RECEIPT_FILE && fs.existsSync(env.PBR_ROLLBACK_RECEIPT_FILE)) {
        const r = JSON.parse(fs.readFileSync(env.PBR_ROLLBACK_RECEIPT_FILE, 'utf8'));
        receipt = { runId: r.runId, rollbackMaterialSha256: r.rollbackMaterialSha256, post: r.post };
      }
      result = await PBR.runRollback(db, request, precommit.rollbackMaterial, { barrierProbe, receipt });
      result.sourceRun = { id: String(run.id), conclusion: run.conclusion, headSha: run.head_sha, receiptPresent: !!receipt };
    } else {
      phase = env.PBR_PHASE;
      assert.ok(phase === 'prepare' || phase === 'commit', 'PBR_PHASE_INVALID');
      const provenance = { runId: env.GITHUB_RUN_ID, codeSha: env.GITHUB_SHA, requestDigest: governance.payloadDigest };
      if (request.mode !== 'commit') {
        if (phase === 'commit') { console.log(JSON.stringify({ action: cmd, mode: request.mode, phase, skipped: 'DRY_RUN_HAS_NO_COMMIT_PHASE' })); return; }
        result = await PBR.runRecovery(db, request, { barrierProbe });
      } else if (phase === 'prepare') {
        // PREPARE: read-only; seals the encrypted pre-image and the complete rollback material for publication.
        result = await PBR.prepareRecovery(db, request, Object.assign({ barrierProbe, custody: (preImage) => PBR.encryptPreImage(preImage, {
          directory: custodyDir, runId: env.GITHUB_RUN_ID, codeSha: env.GITHUB_SHA, ageBinary: env.PBR_AGE_BINARY }) }, provenance));
        if (result.status === 'CUSTODY_SEALED') {
          assert.equal(sha256File(path.join(custodyDir, 'pilot-binding-preimage.json.age')), result.precommit.custody.ciphertextSha256, 'PBR_CUSTODY_CIPHERTEXT_MISMATCH');
          fs.writeFileSync(precommitFile, JSON.stringify(result.precommit, null, 2) + '\n');
        }
      } else {
        // COMMIT: only after the workflow published the custody artifact of THIS run; proven through the API.
        const precommit = JSON.parse(fs.readFileSync(precommitFile, 'utf8'));
        result = await PBR.runRecovery(db, request, Object.assign({ barrierProbe, precommit, verifyCustody: async (p) => {
          assert.match(env.PBR_CUSTODY_ARTIFACT_ID || '', /^[1-9][0-9]*$/, 'PBR_CUSTODY_ARTIFACT_ID_REQUIRED');
          assert.match(env.PBR_CUSTODY_ARTIFACT_DIGEST || '', /^[a-f0-9]{64}$/, 'PBR_CUSTODY_ARTIFACT_DIGEST_REQUIRED');
          const art = readGitHub(['api', 'repos/' + REPO + '/actions/artifacts/' + env.PBR_CUSTODY_ARTIFACT_ID]);
          assert.ok(art.name === 'pilot-binding-custody-' + env.GITHUB_RUN_ID && String(art.workflow_run && art.workflow_run.id) === env.GITHUB_RUN_ID &&
            art.workflow_run.head_sha === env.GITHUB_SHA && art.expired === false && art.size_in_bytes > 0 &&
            art.digest === 'sha256:' + env.PBR_CUSTODY_ARTIFACT_DIGEST, 'PBR_CUSTODY_ARTIFACT_UNVERIFIED');
          assert.equal(sha256File(path.join(custodyDir, 'pilot-binding-preimage.json.age')), p.custody.ciphertextSha256, 'PBR_CUSTODY_CIPHERTEXT_MISMATCH');
          return { status: 'PUBLISHED', artifactId: String(art.id), artifactDigest: art.digest, artifactName: art.name };
        } }, provenance));
        if (result.writesCommitted > 0) {
          // Commit receipt (optional for a rollback): the versions this commit produced.
          fs.writeFileSync(path.join(reportDir, 'pilot-binding-rollback-material.json'), JSON.stringify({ runId: env.GITHUB_RUN_ID,
            rollbackMaterialSha256: result.rollbackMaterialSha256, post: result.postVersions }, null, 2) + '\n');
        }
      }
    }
    const { rollbackMaterial, precommit: _sealed, ...summary } = result;
    const evidence = { schema: 'vdsen-pilot-binding-evidence-v1', runtimeSha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID,
      operationId: env.INPUT_OPERATION, requestDigest: governance.payloadDigest, approval: governance.approval, request, ...summary };
    fs.writeFileSync(path.join(reportDir, rollback ? 'pilot-binding-rollback.json' : 'pilot-binding-recovery' + (phase === 'prepare' && request.mode === 'commit' ? '-prepare' : '') + '.json'),
      JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify({ action: cmd, mode: request.mode, phase, status: result.status, blockers: result.blockers, writesCommitted: result.writesCommitted }));
    const ok = ['READY', 'ALREADY_RECOVERED', 'CUSTODY_SEALED', 'RECOVERED', 'ROLLED_BACK'].includes(result.status);
    if (!ok) process.exitCode = 1;
    return;
  }
  if (['provision-operational-controls', 'release-operational-stop', 'reconcile-cohort-custody', 'align-closed-cohort', 'realign-cohort-operational', 'migrate-cohort-operational', 'rollback-cohort-operational', 'shorten-cohort-window-operational'].includes(cmd)) {
    require('./numeric-pilot-ops.cjs').invocation(env, cmd);
    assert.equal(projectId, 'vdsen-ecosistema', 'OPERATIONAL_MIGRATION_PROJECT_MISMATCH');
    assert.ok(!env.FIRESTORE_EMULATOR_HOST, 'OPERATIONAL_MIGRATION_PROTECTED_CONTEXT_REQUIRED');
    verifyClosedRecoveryCI(env.GITHUB_SHA);
    const state = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    const observedAlias = await A.currentApp(state);
    const dpl = await A.deployment(state, observedAlias);
    const verifiedRuntime = verifyProtectedOperationalDeployment(dpl, state, { githubSha: env.GITHUB_SHA });
    const projectEnv = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false');
    assert.ok(Array.isArray(projectEnv.envs) && !projectEnv.pagination?.next, 'RECOVERY_ENV_LIST_INCOMPLETE');
    assert.equal(G.evaluateProductionEnv(projectEnv.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID }).status,
      'DISARMED', 'PROJECT_NUMERIC_GUARD_NOT_DISARMED');
    assert.equal(await A.currentApp(state), observedAlias, 'OPERATIONAL_MIGRATION_ALIAS_DRIFTED');
    const { createFirestoreRestTxDb } = require('./v2-transition-runner.cjs');
    const migration = require('./operational-source-migration.cjs');
    const { resolveProtectedWorkflowGovernance } = require('./operational-governance.cjs');
    const governance = resolveProtectedWorkflowGovernance(env, cmd, { expectedDeploymentId: verifiedRuntime.deployment });
    const db = createFirestoreRestTxDb({ projectId, googleToken });
    const generation = Number(env.INPUT_TARGET_GENERATION || 0);
    let result;
    if (cmd === 'provision-operational-controls') {
      const payload = env.INPUT_CONTROL_PAYLOAD_JSON ? JSON.parse(env.INPUT_CONTROL_PAYLOAD_JSON) : {};
      result = await migration.executeProtectedOperationalControlProvision({
        db,
        coachId: env.INPUT_COACH,
        runtimeSha: verifiedRuntime.runtimeSha,
        deploymentId: verifiedRuntime.deployment,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
        policyCohorts: payload.policyCohorts,
        policyStartsAt: payload.policyStartsAt,
        policyExpiresAt: payload.policyExpiresAt,
        migrationGrant: payload.migrationGrant,
        rollbackGrant: payload.rollbackGrant,
      });
    } else if (cmd === 'release-operational-stop') {
      // T892 (B1): reopens the logical STOP only; cohorts, windows and Numeric Apply stay untouched and closed.
      // The approval digest covers expectedStopEpoch, so any later STOP order supersedes the approval.
      const payload = JSON.parse(env.INPUT_CONTROL_PAYLOAD_JSON || '{}');
      assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload) &&
        ['expectedStopEpoch,releaseReason', 'expectedStopEpoch,releaseReason,windowOperationId'].includes(Object.keys(payload).sort().join(',')),
        'STOP_RELEASE_PAYLOAD_INVALID');
      result = await migration.executeProtectedOperationalStopRelease({
        db,
        coachId: env.INPUT_COACH,
        runtimeSha: verifiedRuntime.runtimeSha,
        deploymentId: verifiedRuntime.deployment,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
        releaseReason: payload.releaseReason,
        expectedStopEpoch: payload.expectedStopEpoch,
        windowOperationId: payload.windowOperationId,
      });
    } else if (cmd === 'reconcile-cohort-custody') {
      result = await migration.reconcileClosedCohortCustodyTransaction({
        db,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        generation,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
      });
    } else if (cmd === 'align-closed-cohort') {
      const alignPayload = env.INPUT_CONTROL_PAYLOAD_JSON ? JSON.parse(env.INPUT_CONTROL_PAYLOAD_JSON) : {};
      result = await migration.alignClosedCohortWindowsTransaction({
        db,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        newOperationId: env.INPUT_MIGRATION_ID,
        generation,
        runtimeSha: verifiedRuntime.runtimeSha,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
        startsAt: env.INPUT_STARTS || undefined,
        expiresAt: env.INPUT_EXPIRES || undefined,
        allowUnstartedMesocycle: alignPayload.allowUnstartedMesocycle === true,
      });
    } else if (cmd === 'realign-cohort-operational') {
      result = await migration.alignClosedCohortWindowsTransaction({
        db,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        newOperationId: env.INPUT_MIGRATION_ID,
        generation,
        runtimeSha: verifiedRuntime.runtimeSha,
        deploymentId: verifiedRuntime.deployment,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
        operationalRealignment: true,
      });
    } else if (cmd === 'shorten-cohort-window-operational') {
      // T894: the approval digest already binds these values; the transaction re-verifies them against the live state.
      const bound = governance.operationScope.shortenWindow;
      assert.ok(bound && bound.productionRuntimeSha === verifiedRuntime.runtimeSha &&
        bound.productionDeploymentId === verifiedRuntime.deployment, 'SHORTEN_RUNTIME_BINDING_MISMATCH');
      result = await migration.shortenClosedCohortWindowsTransaction({
        db,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        newOperationId: env.INPUT_MIGRATION_ID,
        generation,
        stopEpoch: bound.stopEpoch,
        windowKind: bound.windowKind,
        envelopeStartsAt: bound.envelopeStartsAt,
        envelopeExpiresAt: bound.envelopeExpiresAt,
        runtimeSha: verifiedRuntime.runtimeSha,
        deploymentId: verifiedRuntime.deployment,
        startsAt: bound.startsAt,
        expiresAt: bound.expiresAt,
        inventoryDigest: bound.inventoryDigest,
        windowsDigest: bound.windowsDigest,
        approvedBy: governance.approvedBy,
        approvalContext: governance,
      });
    } else if (cmd === 'migrate-cohort-operational') {
      result = await migration.executeProtectedClosedCohortMigration({
        db,
        migrationId: env.INPUT_MIGRATION_ID,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        generation,
        runtimeSha: verifiedRuntime.runtimeSha,
        deploymentId: verifiedRuntime.deployment,
        approvalContext: governance,
      });
    } else {
      result = await migration.executeProtectedClosedCohortRollback({
        db,
        migrationId: env.INPUT_MIGRATION_ID,
        rollbackId: env.INPUT_OPERATION,
        coachId: env.INPUT_COACH,
        cohortId,
        generation,
        approvalContext: governance,
      });
    }
    const evidence = {
      schema: 'vdsen-protected-operational-migration-v1',
      action: cmd,
      provenanceMode: verifiedRuntime.provenanceMode,
      runtimeSha: verifiedRuntime.runtimeSha,
      baselineDeployment: verifiedRuntime.deployment,
      approvalModel: governance.approvalModel,
      approvedBy: governance.approvedBy,
      authorizationNonce: governance.authorizationNonce,
      ...result,
    };
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, cmd + '.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log(JSON.stringify(evidence));
    return;
  }
  if (cmd === 'audit-fleet') {
    const rep = await auditFleet({ projectId, googleToken, coachId: env.INPUT_COACH, outFile: path.join(reportDir, 'fleet-audit.json') });
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status !== 'FLEET_AUDIT_SUCCESS') process.exitCode = 1;
    return;
  }
  if (cmd === 'prepare-fleet-runtime') {
    const rep = await prepareFleetRuntime({
      projectId, googleToken, vercelToken,
      runtimeSha: env.INPUT_RUNTIME, operationId: env.INPUT_OPERATION,
      startsAt: env.INPUT_STARTS, expiresAt: env.INPUT_EXPIRES,
      coachId: env.INPUT_COACH, outFile: path.join(reportDir, 'fleet-runtime-prep.json'),
      stageOnly: uidInput === 'FLEET:RECOVERY-STAGE', expectedDeploymentId: env.INPUT_DEPLOYMENT,
      stagedRecoveryId: uidInput === 'FLEET:RECOVERY-PROMOTE' ? env.INPUT_DEPLOYMENT : '',
      recoverClosedV2: env.INPUT_RECOVER_CLOSED_V2 === 'true', recoveryStageRunId: env.INPUT_RECOVERY_STAGE_RUN_ID,
      verifyClosedPromotionClaim: () => require('./closed-v2-recovery-evidence.cjs').verifyPromotionClaim(env),
      acquireProbeIdentity,
      validateProbeContext: () => identity.recoveryProbeRequest(env),
      approvedRecoverySha: env.GITHUB_SHA,
    });
    console.log(JSON.stringify(rep, null, 2));
    return;
  }
  if (cmd === 'preflight-cohort') {
    assert.ok(cohortId, 'COHORT_ID_REQUIRED');
    const { result } = await preflightCohort({
      projectId, googleToken, vercelToken, cohortId,
      deploymentId: env.INPUT_DEPLOYMENT, runtimeSha: env.INPUT_RUNTIME,
      operationId: env.INPUT_OPERATION, startsAt: env.INPUT_STARTS,
      expiresAt: env.INPUT_EXPIRES, coachId: env.INPUT_COACH,
      outFile: path.join(reportDir, 'cohort-preflight-' + cohortId + '.json'),
      acquireProbeIdentity,
      approvedRecoverySha: env.GITHUB_SHA,
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.decision !== 'GO') process.exitCode = 1;
    return;
  }
  if (cmd === 'arm-cohort') {
    assert.ok(cohortId, 'COHORT_ID_REQUIRED');
    const rep = await armCohort({
      projectId, googleToken, vercelToken, cohortId,
      deploymentId: env.INPUT_DEPLOYMENT, runtimeSha: env.INPUT_RUNTIME,
      operationId: env.INPUT_OPERATION, startsAt: env.INPUT_STARTS,
      expiresAt: env.INPUT_EXPIRES, coachId: env.INPUT_COACH,
      runId: env.GITHUB_RUN_ID,
      outFile: path.join(reportDir, 'cohort-arm-' + cohortId + '.json'),
      acquireProbeIdentity,
      approvedRecoverySha: env.GITHUB_SHA,
    });
    console.log(JSON.stringify(rep, null, 2));
    return;
  }
  if (cmd === 'activation-deadline-stop') {
    // T1113: independent close of a released window whose integration was never effectively activated by the deadline. It can only close.
    const { activationDeadlineStop, SAFE } = require('./activation-deadline-stop.cjs');
    const { createFirestoreRestTxDb } = require('./v2-transition-runner.cjs');
    const report = await activationDeadlineStop({ db: createFirestoreRestTxDb({ projectId, googleToken }), deadlineIso: env.INPUT_EXPIRES,
      expect: { windowOperationId: env.INPUT_MIGRATION_ID, cohortId: String(env.INPUT_UID || '').replace(/^COHORT:/, '') } });
    console.log(JSON.stringify({ event: 'activation-deadline-stop', ...report }));
    if (!SAFE.has(report.outcome)) process.exitCode = 1;
    return;
  }
  if (cmd === 'close-window-stop') {
    // T916: independent persisted closure of a temporary release; it can only close.
    const { closeWindowStop, SAFE } = require('./close-window-stop.cjs');
    const { createFirestoreRestTxDb } = require('./v2-transition-runner.cjs');
    const report = await closeWindowStop({ db: createFirestoreRestTxDb({ projectId, googleToken }),
      expect: env.INPUT_EXPIRES ? { expiresAt: env.INPUT_EXPIRES } : null });
    console.log(JSON.stringify({ event: 'close-window-stop', ...report }));
    if (!SAFE.has(report.outcome)) process.exitCode = 1;
    return;
  }
  if (cmd === 'stop-cohort') {
    const target = uidInput === 'FLEET:ALL' ? 'ALL' : cohortId;
    assert.ok(target, 'STOP_COHORT_TARGET_REQUIRED');
    // T892 (B1): a fleet STOP also re-engages the logical STOP control (fail-closed, idempotent, no approval);
    // a cohort STOP bumps the STOP epoch. Either way every pending release approval is superseded. It runs
    // even when closing the cohort fences throws, so an emergency stop never leaves the control open.
    const engageStopOrder = () => {
      const { createFirestoreRestTxDb } = require('./v2-transition-runner.cjs');
      const ops = require('./operational-source-migration.cjs');
      const scope = target === 'ALL' ? 'FLEET_STOP_' : 'COHORT_STOP_';
      return (target === 'ALL' ? ops.engageOperationalStop : ops.supersedePendingStopRelease)({
        db: createFirestoreRestTxDb({ projectId, googleToken }),
        reason: (scope + String(env.INPUT_STOP_REASON || 'OPERATOR').toUpperCase().replace(/[^A-Z0-9_]/g, '_')).slice(0, 80),
      });
    };
    let rep;
    try {
      rep = await stopCohorts({
        projectId, googleToken, coachId: env.INPUT_COACH,
        targetCohortId: target, reason: env.INPUT_STOP_REASON || 'OPERATOR_COHORT_STOP',
        outFile: path.join(reportDir, 'cohort-stop.json'),
      });
    } catch (stopErr) {
      await engageStopOrder();
      throw stopErr;
    }
    rep.operationalStop = await engageStopOrder();
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status !== 'STOPPED_VERIFIED') process.exitCode = 1;
    return;
  }
  if (cmd === 'detect-plan-drift') {
    const rep = await detectPlanChangeDrift({
      projectId, googleToken, coachId: env.INPUT_COACH,
      outFile: path.join(reportDir, 'plan-change-drift.json'),
    });
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status === 'BLOCKED_NEW_PLAN_INVALID') process.exitCode = 1;
    return;
  }
  if (cmd === 'diagnose-scoped-drift') {
    const allowedCohortOps = {
      'cohort-01': 'COACH3B-RECOVER-20261129-02-cohort-01',
      'cohort-02': 'COACH3B-RECOVER-20261129-02-cohort-02',
      'cohort-03': 'COACH3B-RECOVER-20261129-02-cohort-03',
    };
    assert.ok(
      env.INPUT_COACH === 'z82EDPvsCaabfMN3eGAP3rpxeMt1' &&
      Object.prototype.hasOwnProperty.call(allowedCohortOps, cohortId) &&
      env.INPUT_OPERATION === allowedCohortOps[cohortId],
      'DIAGNOSTIC_SCOPE_NOT_APPROVED'
    );
    const rep = await detectPlanChangeDrift({
      projectId,
      googleToken,
      coachId: env.INPUT_COACH,
      diagnosticScope: { cohortId, operationId: env.INPUT_OPERATION, includeExtendedBaseline: true },
    });
    const evidence = require('./drift-custody.cjs').encryptReport(rep, {
      recipient: env.DRIFT_RECIPIENT, ageBinary: env.DRIFT_AGE_BINARY,
      directory: path.join(reportDir, 'encrypted'), runId: env.GITHUB_RUN_ID, codeSha: env.GITHUB_SHA,
    });
    console.log(JSON.stringify(evidence));
    return;
  }
  if (cmd === 'renew-cohort') {
    assert.ok(cohortId, 'COHORT_ID_REQUIRED');
    const rep = await renewDriftedCohort({
      projectId, googleToken, vercelToken, cohortId,
      deploymentId: env.INPUT_DEPLOYMENT, runtimeSha: env.INPUT_RUNTIME,
      operationId: env.INPUT_OPERATION, startsAt: env.INPUT_STARTS,
      expiresAt: env.INPUT_EXPIRES, coachId: env.INPUT_COACH,
      runId: env.GITHUB_RUN_ID,
      outFile: path.join(reportDir, 'cohort-renew-' + cohortId + '.json'),
    });
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status !== 'COHORT_RENEWED_VERIFIED') process.exitCode = 1;
    return;
  }
  if (cmd === 'initialize-empty-logbooks') {
    assert.ok(cohortId, 'COHORT_ID_REQUIRED');
    assert.equal(env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true', true, 'V2_PROTECTED_WORKFLOW_DISABLED');
    const { createFirestoreRestTxDb, initializeEmptyLogbooksTransaction } = require('./v2-transition-runner.cjs');
    const db = createFirestoreRestTxDb({ projectId, googleToken });
    const rawUids = String(env.INPUT_PID || '').split(',').map(s => s.trim()).filter(Boolean);
    assert.ok(rawUids.length >= 1, 'LOGBOOK_INIT_FULL_UID_REQUIRED');
    const rep = await initializeEmptyLogbooksTransaction(db, {
      coachId: env.INPUT_COACH,
      cohortId,
      clientIds: rawUids,
    });
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'empty-logbook-init-' + cohortId + '.json'), JSON.stringify(rep, null, 2) + '\n');
    console.log(JSON.stringify(rep, null, 2));
    return;
  }
  if (cmd === 'v1-to-v2-transition') {
    assert.ok(cohortId, 'COHORT_ID_REQUIRED');
    const { createFirestoreRestTxDb, executeProtectedV1ToV2Transition } = require('./v2-transition-runner.cjs');
    const db = createFirestoreRestTxDb({ projectId, googleToken });
    const rep = await executeProtectedV1ToV2Transition({
      env,
      db,
      vercelToken,
      coachId: env.INPUT_COACH,
      cohortId,
      operationId: env.INPUT_OPERATION,
      runtimeSha: env.INPUT_RUNTIME,
      startsAt: env.INPUT_STARTS,
      expiresAt: env.INPUT_EXPIRES,
      allowEmptyLogbookInit: env.INPUT_ALLOW_EMPTY_LOGBOOK_INIT === 'true',
      runId: env.GITHUB_RUN_ID || '1',
      ageBinary: env.DRIFT_AGE_BINARY || 'age',
      custodyDir: path.join(reportDir, 'encrypted'),
      outFile: path.join(reportDir, 'v1-to-v2-transition-' + cohortId + '.json'),
    });
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status !== 'V1_TO_V2_TRANSITION_PASS') process.exitCode = 1;
    return;
  }
  if (cmd === 'renew-cohort-op') {
    const existingOp = await fsGet(projectId, googleToken, 'releaseControl/numericPilot/operations/' + env.INPUT_OPERATION, fetcher);
    if (existingOp && existingOp.bindingVersion === 2) {
      const { runProtectedV2RenewWorkflow } = require('./renewal-fence-v2.cjs');
      const { createFirestoreRestTxDb, acquireProtectedT890CustodyReceipt, createProtectedV2DeploymentAdapters } = require('./v2-transition-runner.cjs');
      const db = createFirestoreRestTxDb({ projectId, googleToken });
      const gen = Number(existingOp.fenceGeneration || 0);
      const state = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
      const liveId = await A.currentApp(state);
      const live = await A.deployment(state, liveId);
      assert.ok((live.id || live.uid) === liveId && live.projectId === DEFAULT_PROJECT_ID &&
        (live.teamId || live.ownerId) === DEFAULT_TEAM_ID && live.target === 'production' && live.readyState === 'READY' &&
        /^[a-f0-9]{40}$/.test(existingOp.runtimeSha || '') && live.meta?.githubCommitSha === existingOp.runtimeSha,
      'V2_RENEWAL_RUNTIME_NOT_LIVE');
      const adapters = createProtectedV2DeploymentAdapters({ env, db, vercelToken,
        state: { ...state, runtime_sha: existingOp.runtimeSha }, expectedLiveDeployment: liveId });
      const custody = await acquireProtectedT890CustodyReceipt(db, {
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        generation: gen,
        runId: env.GITHUB_RUN_ID || '1',
        codeSha: existingOp.runtimeSha || env.INPUT_RUNTIME,
        ageBinary: env.DRIFT_AGE_BINARY || 'age',
        custodyDir: path.join(reportDir, 'encrypted'),
      });
      const repV2 = await runProtectedV2RenewWorkflow({
        env,
        db,
        coachId: env.INPUT_COACH,
        cohortId,
        operationId: env.INPUT_OPERATION,
        generation: gen,
        coverageEvidence: {
          schema: 'vdsen-exact-coverage-evidence-v1',
          writerParityVerified: true,
          independentSource: custody.independentSource,
          custodyReceipt: custody.custodyReceipt,
        },
        buildCandidate: adapters.buildCandidate,
        probeCandidate: (p) => adapters.probeCandidate(p),
        promoteDeployment: adapters.promoteDeployment,
        revertAlias: adapters.revertAlias,
        closeFences: (c) => adapters.closeFences({ ...c, coachId: env.INPUT_COACH }),
      });
      console.log(JSON.stringify(repV2, null, 2));
      if (repV2.status !== 'RENEWED_VERIFIED') process.exitCode = 1;
      return;
    }
    const rep = await executeRenewCohortOperation({
      projectId,
      googleToken,
      vercelToken,
      operationId: env.INPUT_OPERATION,
      cohortId,
      runtimeSha: env.INPUT_RUNTIME,
      coachId: env.INPUT_COACH,
      clientId: env.INPUT_PID || '',
      planId: env.INPUT_PLAN || '',
      startsAt: env.INPUT_STARTS || '',
      expiresAt: env.INPUT_EXPIRES || '',
      renewalMode: env.INPUT_STOP_REASON || '',
      runId: env.GITHUB_RUN_ID || '',
      outFile: path.join(reportDir, 'cohort-renew-op-' + (env.INPUT_OPERATION || 'op') + '.json'),
    });
    console.log(JSON.stringify(rep, null, 2));
    if (rep.status !== 'RENEWED_VERIFIED') process.exitCode = 1;
    return;
  }
  throw new Error('UNKNOWN_COHORT_CMD: ' + cmd);
}

// T878 — Detect planId / PID / pidsHash drift for confirmed active clients when the Coach
// activates a new routine, and plan targeted renewal ONLY for affected cohorts without
// interrupting unaffected cohorts or expanding the commercial roster.
async function detectPlanChangeDrift(opts) {
  if (opts.diagnosticScope) return detectScopedPlanDrift(opts);
  const { projectId, googleToken, coachId, outFile, expectedRuntimeSha, fetcher = globalThis.fetch, commercialRosterPath } = opts;
  const reg = await resolveCommercialRoster({
    read: (docPath) => fsGet(projectId, googleToken, docPath, fetcher), commercialRosterPath,
  });
  const manifest = await loadLiveRoster(projectId, googleToken, { fetcher, commercialRegistry: reg });

  const driftedClients = [];
  const blockedNewPlans = [];
  const affectedCohortSet = new Set();
  const unaffectedCohortIds = [];

  for (const ex of manifest.excluded || []) {
    if (reg.activeSet.has(ex.uid)) {
      blockedNewPlans.push({
        uid: ex.uid,
        planId: ex.planId || null,
        reason: ex.reason || 'NEW_PLAN_INVALID',
      });
    }
  }

  for (const co of manifest.cohorts) {
    const f = await fetchCohortFences(projectId, googleToken, co.cohortId, coachId, fetcher);
    const v = _verifyCohortAuthorizationExact(co, f, reg.activeSet, expectedRuntimeSha);
    const winMap = (f.numericFence && f.numericFence.windows && typeof f.numericFence.windows === 'object')
      ? f.numericFence.windows
      : {};
    let cohortHasDrift = false;

    for (const client of co.clients) {
      const w = winMap[client.uid] || null;
      const reasons = [];
      if (!w || w.enabled !== true) {
        reasons.push('WINDOW_MISSING_OR_DISABLED');
      } else {
        if (w.planId !== client.planId) reasons.push('PLAN_ID_CHANGED');
        if (w.pidsHash !== client.pidsHash) reasons.push('PIDS_HASH_CHANGED');
        if (w.pidCount !== client.pidCount) reasons.push('PID_COUNT_CHANGED');
        if (!_sameSortedArray(w.pids, client.pids)) reasons.push('PIDS_LIST_CHANGED');
      }
      const hasValidUpdatedAt = typeof client.updatedAt === 'string' && Number.isFinite(Date.parse(client.updatedAt));
      if (!hasValidUpdatedAt) {
        reasons.push('NEW_PLAN_MISSING_UPDATED_AT');
        blockedNewPlans.push({ uid: client.uid, cohortId: co.cohortId, planId: client.planId, reason: 'NEW_PLAN_MISSING_UPDATED_AT' });
      }
      if (reasons.length > 0) {
        cohortHasDrift = true;
        affectedCohortSet.add(co.cohortId);
        driftedClients.push({
          uid: client.uid,
          cohortId: co.cohortId,
          armedPlanId: w ? (w.planId || null) : null,
          livePlanId: client.planId,
          armedPidsHash: w ? (w.pidsHash || null) : null,
          livePidsHash: client.pidsHash,
          armedPidCount: w && Number.isFinite(w.pidCount) ? w.pidCount : 0,
          livePidCount: client.pidCount,
          reasons,
          readyForRenewal: hasValidUpdatedAt && client.pidCount >= 1,
        });
      }
    }
    if (!cohortHasDrift && v.exactMatch) {
      unaffectedCohortIds.push(co.cohortId);
    } else if (!cohortHasDrift && !v.exactMatch) {
      affectedCohortSet.add(co.cohortId);
    }
  }

  const affectedCohortIds = [...affectedCohortSet].sort();
  unaffectedCohortIds.sort();
  const status = blockedNewPlans.length > 0
    ? 'BLOCKED_NEW_PLAN_INVALID'
    : (driftedClients.length > 0 || affectedCohortIds.length > 0 ? 'DRIFT_DETECTED' : 'NO_DRIFT');

  const report = {
    schema: 'vdsen-plan-drift-v1',
    status,
    commercialActiveCount: reg.activeSet.size,
    driftedClients,
    blockedNewPlans,
    affectedCohortIds,
    unaffectedCohortIds,
    numericApplyBlockedUntilVerified: driftedClients.length > 0 || blockedNewPlans.length > 0,
    checkedAt: new Date().toISOString(),
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

// Diagnostic mode reads only the selected retained authorization and its members.
// It never feeds the renewal path or confers operational authority.
async function detectScopedPlanDrift(opts) {
  const { projectId, googleToken, coachId, diagnosticScope, fetcher = globalThis.fetch } = opts;
  const { cohortId, operationId, includeExtendedBaseline = false } = diagnosticScope || {};
  const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
  const toSnapshotVersion = iso => {
    const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(String(iso || ''));
    if (!m) return null;
    const sec = Math.floor(Date.parse(m[1] + 'Z') / 1000);
    const nano = String(m[2] || '').padEnd(9, '0');
    return String(sec) + ':' + nano;
  };
  const canonicalStringify = val => {
    if (val === null || typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) return '[' + val.map(canonicalStringify).join(',') + ']';
    const keys = Object.keys(val).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalStringify(val[k])).join(',') + '}';
  };
  const canonicalSha256 = val => require('node:crypto').createHash('sha256').update(canonicalStringify(val), 'utf8').digest('hex');
  const countNestedRecords = mapVal => {
    if (!mapVal || typeof mapVal !== 'object' || Array.isArray(mapVal)) return 0;
    let total = 0;
    for (const v of Object.values(mapVal)) {
      total += Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 1);
    }
    return total;
  };
  const summarizeLogDoc = (doc, meta = {}) => {
    if (!doc) {
      return {
        exists: false,
        snapshotVersion: meta.snapshotVersion || null,
        planId: null,
        currentWeek: null,
        updatedAt: null,
        entryCount: 0,
        entryDigests: {},
        entriesSha256: null,
        weekCount: 0,
        weeksSha256: null,
        cardioCount: 0,
        cardioSha256: null,
        exerciseHistoryKeyCount: 0,
        exerciseHistoryRecordCount: 0,
        exerciseHistorySha256: null,
        exerciseUnitsCount: 0,
        exerciseUnitsSha256: null,
        progressionApplicationsCount: 0,
        progressionApplicationsSha256: null,
        nextExposureOverlaysCount: 0,
        nextExposureOverlaysSha256: null,
        consumptionReceiptsCount: 0,
        consumptionReceiptsSha256: null,
        hasProgressionApplicationSummary: false,
        progressionApplicationSummarySha256: null,
        canonicalSha256: null,
      };
    }
    const entriesObj = (doc.entries && typeof doc.entries === 'object' && !Array.isArray(doc.entries)) ? doc.entries : {};
    const entryKeys = Object.keys(entriesObj).sort();
    const entryDigests = {};
    for (const k of entryKeys) entryDigests[k] = canonicalSha256(entriesObj[k]);
    const weeksObj = (doc.weeks && typeof doc.weeks === 'object' && !Array.isArray(doc.weeks)) ? doc.weeks : {};
    const cardioVal = Array.isArray(doc.cardioLogs) ? doc.cardioLogs : (Array.isArray(doc.cardio) ? doc.cardio : (doc.cardio && typeof doc.cardio === 'object' ? doc.cardio : []));
    const cardioCount = Array.isArray(cardioVal) ? cardioVal.length : Object.keys(cardioVal).length;
    const exHistObj = (doc.exerciseHistory && typeof doc.exerciseHistory === 'object' && !Array.isArray(doc.exerciseHistory)) ? doc.exerciseHistory : {};
    const exUnitsObj = (doc.exerciseUnits && typeof doc.exerciseUnits === 'object' && !Array.isArray(doc.exerciseUnits)) ? doc.exerciseUnits : {};
    const progAppsObj = (doc.progressionApplications && typeof doc.progressionApplications === 'object' && !Array.isArray(doc.progressionApplications)) ? doc.progressionApplications : {};
    const overlaysObj = (doc.nextExposureOverlays && typeof doc.nextExposureOverlays === 'object' && !Array.isArray(doc.nextExposureOverlays)) ? doc.nextExposureOverlays : {};
    const receiptsObj = (doc.consumptionReceipts && typeof doc.consumptionReceipts === 'object' && !Array.isArray(doc.consumptionReceipts)) ? doc.consumptionReceipts : {};
    const hasSummary = Boolean(doc.progressionApplicationSummary && typeof doc.progressionApplicationSummary === 'object');
    return {
      exists: true,
      snapshotVersion: meta.snapshotVersion || null,
      planId: doc.planId || null,
      currentWeek: Number.isSafeInteger(doc.currentWeek) ? doc.currentWeek : null,
      updatedAt: doc.updatedAt || null,
      entryCount: entryKeys.length,
      entryDigests,
      entriesSha256: canonicalSha256(entriesObj),
      weekCount: Object.keys(weeksObj).length,
      weeksSha256: canonicalSha256(weeksObj),
      cardioCount,
      cardioSha256: canonicalSha256(cardioVal),
      exerciseHistoryKeyCount: Object.keys(exHistObj).length,
      exerciseHistoryRecordCount: countNestedRecords(exHistObj),
      exerciseHistorySha256: canonicalSha256(exHistObj),
      exerciseUnitsCount: Object.keys(exUnitsObj).length,
      exerciseUnitsSha256: canonicalSha256(exUnitsObj),
      progressionApplicationsCount: Object.keys(progAppsObj).length,
      progressionApplicationsSha256: canonicalSha256(progAppsObj),
      nextExposureOverlaysCount: Object.keys(overlaysObj).length,
      nextExposureOverlaysSha256: canonicalSha256(overlaysObj),
      consumptionReceiptsCount: Object.keys(receiptsObj).length,
      consumptionReceiptsSha256: canonicalSha256(receiptsObj),
      hasProgressionApplicationSummary: hasSummary,
      progressionApplicationSummarySha256: hasSummary ? canonicalSha256(doc.progressionApplicationSummary) : null,
      canonicalSha256: canonicalSha256(doc),
    };
  };
  assert.equal(projectId, 'vdsen-ecosistema', 'DIAGNOSTIC_PROJECT_INVALID');
  assert.ok(safeId(coachId) && /^cohort-\d{2}$/.test(cohortId || '') && safeId(operationId), 'DIAGNOSTIC_SCOPE_INVALID');
  const base = fsBase(projectId);
  const begin = await fetcher(base + ':beginTransaction', { method: 'POST', headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
    body: JSON.stringify({ options: { readOnly: {} } }) });
  assert.equal(begin.status, 200, 'DIAGNOSTIC_SNAPSHOT_FAILED');
  const tx = (await begin.json()).transaction;
  assert.ok(typeof tx === 'string' && /^[A-Za-z0-9+/=_-]+$/.test(tx), 'DIAGNOSTIC_SNAPSHOT_INVALID');
  try {
  const coachPath = 'coaches/' + coachId;
  const cohortField = 'autoApplyCanary.cohorts.`' + cohortId + '`';
  const versions = new Map(), checks = [];
  const remember = (name, version) => {
    assert.ok(typeof version === 'string' && Number.isFinite(Date.parse(version)), 'DIAGNOSTIC_VERSION_MISSING');
    if (versions.has(name)) assert.equal(version, versions.get(name), 'DIAGNOSTIC_CONCURRENT_CHANGE');
    else versions.set(name, version);
  };
  const read = async (docPath, fields) => {
    const get = async () => {
      const res = await fetcher(base + ':batchGet', { method: 'POST', headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
        body: JSON.stringify({ documents: [docName(projectId, docPath)], mask: { fieldPaths: fields }, transaction: tx }) });
      assert.equal(res.status, 200, 'DIAGNOSTIC_READ_FAILED');
      const rows = await res.json();
      assert.ok(Array.isArray(rows) && rows.length === 1 && (rows[0].found || rows[0].missing === docName(projectId, docPath)), 'DIAGNOSTIC_READ_INVALID');
      if (rows[0].found) assert.equal(rows[0].found.name, docName(projectId, docPath), 'DIAGNOSTIC_READ_INVALID');
      return rows[0].found || null;
    };
    const raw = await get();
    if (raw) remember(docPath, raw.updateTime);
    checks.push(async () => {
      const latest = await get();
      assert.equal(!!latest, !!raw, 'DIAGNOSTIC_CONCURRENT_CHANGE');
      if (latest) assert.equal(latest.updateTime, raw.updateTime, 'DIAGNOSTIC_CONCURRENT_CHANGE');
    });
    return fromFsDoc(raw);
  };
  const coachDoc = await read(coachPath, [cohortField + '.clientIds', cohortField + '.operationId', cohortField + '.enabled']);
  const coach = coachDoc?.autoApplyCanary?.cohorts?.[cohortId];
  assert.ok(coach && coach.operationId === operationId, 'DIAGNOSTIC_AUTHORIZATION_SCOPE_MISMATCH');
  const ids = coach.clientIds;
  assert.ok(Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_COHORT_CLIENTS &&
    ids.every(safeId) && new Set(ids).size === ids.length, 'DIAGNOSTIC_MEMBERSHIP_MISMATCH');
  const relPath = 'releaseControl/autonomousProgression_cohort_' + cohortId;
  // The owner-authorized cohort list is read only as membership metadata.
  // Do not use unexpected IDs to read a client, window, or plan.
  const rel = await read(relPath, ['cohortId', 'operationId', 'enabled', 'clientIds']);
  assert.ok(rel && rel.cohortId === cohortId && rel.operationId === operationId, 'DIAGNOSTIC_AUTHORIZATION_SCOPE_MISMATCH');
  const releaseIds = rel.clientIds;
  const releaseListValid = Array.isArray(releaseIds) && releaseIds.length > 0 && releaseIds.length <= MAX_COHORT_CLIENTS &&
    releaseIds.every(safeId) && new Set(releaseIds).size === releaseIds.length;
  const reverseMembershipStatus = !releaseListValid ? 'UNKNOWN' :
    ids.length === releaseIds.length && ids.every(uid => releaseIds.includes(uid)) ? 'MATCH' : 'MISMATCH';
  const entries = [];
  const memberBaselines = [];
  let windowInventoryEvidence = null;
  if (includeExtendedBaseline) {
    const numFullRes = await fetcher(base + ':batchGet', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
      body: JSON.stringify({
        documents: [docName(projectId, 'releaseControl/numericPilot_cohort_' + cohortId)],
        mask: { fieldPaths: ['cohortId', 'operationId', 'enabled', 'bindingVersion', 'fenceGeneration', 'runtimeSha', 'expiresAt', 'windowInventory', 'windows'] },
        transaction: tx,
      }),
    });
    assert.equal(numFullRes.status, 200, 'DIAGNOSTIC_READ_FAILED');
    const numRows = await numFullRes.json();
    const numFound = Array.isArray(numRows) && numRows[0] && numRows[0].found ? numRows[0].found : null;
    if (numFound) {
      remember('releaseControl/numericPilot_cohort_' + cohortId, numFound.updateTime);
      const nf = fromFsDoc(numFound) || {};
      const winKeys = (nf.windows && typeof nf.windows === 'object' && !Array.isArray(nf.windows)) ? Object.keys(nf.windows).sort() : [];
      windowInventoryEvidence = {
        snapshotVersion: toSnapshotVersion(numFound.updateTime),
        enabled: nf.enabled === true,
        bindingVersion: Number.isSafeInteger(nf.bindingVersion) ? nf.bindingVersion : 1,
        fenceGeneration: Number.isSafeInteger(nf.fenceGeneration) ? nf.fenceGeneration : null,
        hasWindowInventory: Boolean(nf.windowInventory && nf.windowInventory.schema === 'vdsen-window-inventory-v1'),
        windowsKeyCount: winKeys.length,
        windowsKeys: winKeys,
        matchesReleaseList: releaseListValid && winKeys.length === releaseIds.length && winKeys.every(u => releaseIds.includes(u)),
        matchesCoachList: winKeys.length === ids.length && winKeys.every(u => ids.includes(u)),
      };
    }
  }
  const coverage = { expected: ids.length, compared: 0, clientUnavailable: 0, planMissing: 0, invalidExtraction: 0, historicalInsufficient: 0 };
  const compare = require('./drift-evidence.cjs').compareAuthorization;
  for (const uid of ids) {
    const query = async body => {
      body.transaction = tx;
      const run = async () => {
        const res = await fetcher(base + ':runQuery', { method: 'POST', headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        assert.equal(res.status, 200, 'DIAGNOSTIC_MEMBERSHIP_QUERY_FAILED');
        const rows = await res.json(); assert.ok(Array.isArray(rows), 'DIAGNOSTIC_QUERY_INVALID');
        return rows.filter(row => row.document).map(row => ({ name: row.document.name, updateTime: row.document.updateTime }));
      };
      const docs = await run();
      for (const doc of docs) remember(doc.name.split('/documents/')[1], doc.updateTime);
      checks.push(async () => assert.deepEqual(await run(), docs, 'DIAGNOSTIC_CONCURRENT_CHANGE'));
      return docs;
    };
    const identities = await query({ structuredQuery: { from: [{ collectionId: 'clients' }], select: { fields: [{ fieldPath: 'coachId' }] },
        where: { compositeFilter: { op: 'AND', filters: [
          { fieldFilter: { field: { fieldPath: '__name__' }, op: 'EQUAL', value: { referenceValue: docName(projectId, 'clients/' + uid) } } },
          { fieldFilter: { field: { fieldPath: 'coachId' }, op: 'EQUAL', value: { stringValue: coachId } } },
        ] } } } });
    if (identities.filter(x => x.name === docName(projectId, 'clients/' + uid)).length !== 1) {
      coverage.clientUnavailable++; entries.push({ reason: 'CLIENT_MISSING_OR_UNAUTHORIZED', classification: 'UNKNOWN' }); continue;
    }
    const membership = await query({ structuredQuery: { from: [{ collectionId: 'releaseControl' }], select: { fields: [{ fieldPath: 'cohortId' }] },
        where: { compositeFilter: { op: 'AND', filters: [
          { fieldFilter: { field: { fieldPath: '__name__' }, op: 'EQUAL', value: { referenceValue: docName(projectId, relPath) } } },
          { fieldFilter: { field: { fieldPath: 'clientIds' }, op: 'ARRAY_CONTAINS', value: { stringValue: uid } } },
        ] } } } });
    assert.ok(membership.filter(x => x.name === docName(projectId, relPath)).length === 1, 'DIAGNOSTIC_MEMBERSHIP_MISMATCH');
    const num = await read('releaseControl/numericPilot_cohort_' + cohortId, ['cohortId', 'operationId', 'enabled', 'windows.`' + uid + '`']);
    assert.ok(num && num.cohortId === cohortId && num.operationId === operationId, 'DIAGNOSTIC_AUTHORIZATION_SCOPE_MISMATCH');
    const previous = num.windows?.[uid];
    assert.ok(previous && previous.uid === uid && previous.operationId === operationId && previous.cohortId === cohortId &&
      previous.schema === C.COHORT_SCHEMA && previous.mode === 'NUMERIC_APPLY', 'DIAGNOSTIC_WINDOW_IDENTITY_MISMATCH');
    const client = await read('clients/' + uid, ['coachId', 'activePlanId']);
    assert.ok(client && client.coachId === coachId, 'DIAGNOSTIC_CLIENT_IDENTITY_MISMATCH');
    assert.ok(safeId(client.activePlanId), 'DIAGNOSTIC_PLAN_ID_INVALID');
    const planIdentity = await read('plans/' + client.activePlanId, ['clientId', 'coachId']);
    if (!planIdentity) {
      coverage.planMissing++;
      entries.push({ uid, authorizationState: 'HISTORICAL_UNKNOWN', historicalEvidence: 'RETAINED_COHORT_WINDOW',
        classification: 'UNKNOWN', reason: 'CURRENT_PLAN_MISSING', previousPlanId: previous.planId || null,
        currentPlanId: client.activePlanId, previousPidsHash: previous.pidsHash || null, currentPidsHash: null });
      continue;
    }
    assert.ok(planIdentity.clientId === uid && planIdentity.coachId === coachId, 'DIAGNOSTIC_PLAN_SCOPE_MISMATCH');
    const plan = await read('plans/' + client.activePlanId, ['clientId', 'coachId', 'days']);
    assert.ok(plan && plan.clientId === uid && plan.coachId === coachId, 'DIAGNOSTIC_PLAN_SCOPE_MISMATCH');
    const structurallyValid = Array.isArray(plan.days) && plan.days.length > 0 && plan.days.every(day =>
      day && Array.isArray(day.exercises) && day.exercises.length > 0 && day.exercises.every(ex => ex && typeof ex === 'object'));
    const extracted = extractPlanPids(plan);
    const rawPids = structurallyValid ? plan.days.flatMap(day => day.exercises.filter(ex => exerciseTypeOf(ex) !== 'cardio').map(ex => ex.prescriptionExerciseId)) : [];
    if (!structurallyValid || !C.computePidsHash([...new Set(rawPids)]) || extracted.missingPidExercises > 0 || extracted.duplicatePidExercises > 0 || extracted.totalExercises === 0) {
      coverage.invalidExtraction++;
      entries.push({ uid, classification: 'UNKNOWN', reason: 'CURRENT_PID_EXTRACTION_INCOMPLETE', previousPlanId: previous.planId || null,
        currentPlanId: client.activePlanId, previousPidsHash: previous.pidsHash || null, currentPidsHash: null });
      continue;
    }
    const pids = extracted.pids;
    const comparison = compare(previous, { planId: client.activePlanId, pids, pidsHash: C.computePidsHash(pids) });
    if (!Array.isArray(previous.pids) || !Number.isInteger(previous.pidCount) || previous.pidCount !== previous.pids.length) {
      comparison.classification = 'UNKNOWN';
      comparison.reason = 'HISTORICAL_PID_COUNT_MISMATCH';
      delete comparison.addedPids;
      delete comparison.removedPids;
    }
    if (comparison.reason !== 'CHANGE_CAUSE_NOT_ATTESTED') coverage.historicalInsufficient++;
    else coverage.compared++;
    const unchanged = comparison.reason === 'CHANGE_CAUSE_NOT_ATTESTED' &&
      comparison.previousPlanId === comparison.currentPlanId && comparison.previousPidsHash === comparison.currentPidsHash &&
      comparison.addedPids.length === 0 && comparison.removedPids.length === 0;
    if (includeExtendedBaseline) {
      const logFields = [
        'planId', 'currentWeek', 'entries', 'weeks', 'cardioLogs', 'cardio',
        'exerciseHistory', 'exerciseUnits', 'progressionApplications',
        'nextExposureOverlays', 'consumptionReceipts', 'progressionApplicationSummary', 'updatedAt',
      ];
      const readWithMeta = async (docPath, fields) => {
        const res = await fetcher(base + ':batchGet', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
          body: JSON.stringify({ documents: [docName(projectId, docPath)], mask: { fieldPaths: fields }, transaction: tx }),
        });
        assert.equal(res.status, 200, 'DIAGNOSTIC_READ_FAILED');
        const rows = await res.json();
        const found = Array.isArray(rows) && rows[0] && rows[0].found ? rows[0].found : null;
        if (found) remember(docPath, found.updateTime);
        return { data: fromFsDoc(found), snapshotVersion: found ? toSnapshotVersion(found.updateTime) : null };
      };
      const [cMetaRes, pMetaRes, rootLogRes, mesosQueryRes] = await Promise.all([
        readWithMeta('clients/' + uid, ['name', 'displayName', 'status', 'activePlanId']),
        readWithMeta('plans/' + client.activePlanId, ['name', 'title', 'updatedAt', 'status']),
        readWithMeta('logs/' + uid, logFields),
        fetcher(base + '/logs/' + encodeURIComponent(uid) + ':runQuery', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
          body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'mesos' }] }, transaction: tx }),
        }),
      ]);
      assert.equal(mesosQueryRes.status, 200, 'DIAGNOSTIC_MESOS_QUERY_FAILED');
      const mesosRows = await mesosQueryRes.json();
      assert.ok(Array.isArray(mesosRows), 'DIAGNOSTIC_MESOS_QUERY_INVALID');
      let activeMeso = summarizeLogDoc(null);
      const historicalMesos = [];
      for (const row of mesosRows) {
        if (!row || !row.document) continue;
        const doc = row.document;
        const relDocPath = doc.name.split('/documents/')[1];
        const mesoId = relDocPath.split('/').pop();
        remember(relDocPath, doc.updateTime);
        const summarized = summarizeLogDoc(fromFsDoc(doc), { snapshotVersion: toSnapshotVersion(doc.updateTime) });
        if (mesoId === client.activePlanId) {
          activeMeso = { mesoId, ...summarized };
        } else {
          historicalMesos.push({ mesoId, ...summarized });
        }
      }
      historicalMesos.sort((a, b) => String(a.mesoId).localeCompare(String(b.mesoId)));
      const cMeta = cMetaRes.data;
      const pMeta = pMetaRes.data;
      memberBaselines.push({
        uid,
        displayName: (cMeta && (cMeta.displayName || cMeta.name)) || null,
        clientStatus: (cMeta && cMeta.status) || null,
        clientSnapshotVersion: cMetaRes.snapshotVersion,
        previousPlanId: previous.planId || null,
        currentPlanId: client.activePlanId,
        planChanged: previous.planId !== client.activePlanId,
        planUpdatedAt: (pMeta && pMeta.updatedAt) || null,
        planSnapshotVersion: pMetaRes.snapshotVersion,
        pidCount: pids.length,
        currentPidsHash: comparison.currentPidsHash || null,
        rootLog: summarizeLogDoc(rootLogRes.data, { snapshotVersion: rootLogRes.snapshotVersion }),
        activeMeso,
        historicalMesoCount: historicalMesos.length,
        historicalMesos,
      });
    }
    if (unchanged) continue;
    const expires = Date.parse(previous.expiresAt || '');
    const suspended = rel.enabled !== true || num.enabled !== true || coach.enabled !== true || previous.enabled !== true;
    entries.push({ uid, authorizationState: suspended ? 'SUSPENDED' : !Number.isFinite(expires) ? 'HISTORICAL_UNKNOWN' : expires <= Date.now() ? 'EXPIRED' : 'NOT_EXPIRED_UNVERIFIED',
      historicalEvidence: 'RETAINED_COHORT_WINDOW', ...comparison });
  }
  for (const check of checks) await check();
  const snapshotVersions = includeExtendedBaseline ? {
    coach: versions.get(coachPath) ? toSnapshotVersion(versions.get(coachPath)) : null,
    release: versions.get(relPath) ? toSnapshotVersion(versions.get(relPath)) : null,
    numeric: versions.get('releaseControl/numericPilot_cohort_' + cohortId)
      ? toSnapshotVersion(versions.get('releaseControl/numericPilot_cohort_' + cohortId))
      : null,
  } : undefined;
  return { schema: 'vdsen-scoped-plan-drift-v1', coachId, cohortId, operationId, reverseMembershipStatus,
    coverageStatus: 'PARTIAL', listedMembersStatus: coverage.compared === coverage.expected ? 'COMPARED' : 'PARTIAL', coverage,
    classification: 'UNKNOWN', limitation: 'Release/coach membership is compared, but orphan windows and roster completeness are not established; snapshot does not establish cause or authorize ARM.', consistency: 'READ_ONLY_TRANSACTION', entries,
    ...(includeExtendedBaseline ? { snapshotVersions, windowInventoryEvidence, memberBaselines } : {}),
    checkedAt: new Date().toISOString() };
  } finally {
    const end = await fetcher(base + ':rollback', { method: 'POST', headers: { authorization: 'Bearer ' + googleToken, 'content-type': 'application/json' },
      body: JSON.stringify({ transaction: tx }) });
    assert.equal(end.status, 200, 'DIAGNOSTIC_TRANSACTION_CLOSE_FAILED');
  }
}

async function renewDriftedCohort(opts) {
  const {
    projectId, googleToken, vercelToken, cohortId, deploymentId, runtimeSha,
    operationId, startsAt, expiresAt, coachId, runId, outFile,
    fetcher = globalThis.fetch, commercialRosterPath, force = false,
  } = opts;
  assert.ok(cohortId, 'COHORT_ID_REQUIRED');

  const drift = await detectPlanChangeDrift({
    projectId, googleToken, coachId, expectedRuntimeSha: runtimeSha, fetcher, commercialRosterPath,
  });
  const cohortBlocked = drift.blockedNewPlans.filter(b => !b.cohortId || b.cohortId === cohortId);
  assert.equal(cohortBlocked.length, 0, 'COHORT_RENEWAL_BLOCKED_INVALID_PLAN: ' + cohortBlocked.map(b => b.uid + ':' + b.reason).join(','));
  if (!force) {
    assert.ok(drift.affectedCohortIds.includes(cohortId), 'COHORT_NOT_AFFECTED_BY_DRIFT: ' + cohortId);
  }

  // Step 1: Invalidate incompatible prior authorization ONLY for the affected cohort
  // (blocks numeric apply for this cohort while leaving unaffected cohorts 100% uninterrupted).
  const stopped = await stopCohorts({
    projectId, googleToken, coachId,
    targetCohortId: cohortId,
    reason: 'PLAN_CHANGE_RENEWAL:' + (operationId || cohortId),
    fetcher, commercialRosterPath,
  });
  assert.equal(stopped.status, 'STOPPED_VERIFIED', 'COHORT_RENEWAL_STOP_INCOMPLETE: ' + JSON.stringify(stopped.incompleteReasons || []));

  // Step 2: Re-authorize ONLY the affected cohort via official preflightCohort -> armCohort.
  // Unaffected cohorts are never written and the 25-client commercial roster is never expanded.
  const armed = await armCohort({
    projectId, googleToken, vercelToken, cohortId, deploymentId, runtimeSha,
    operationId, startsAt, expiresAt, coachId, runId, fetcher, commercialRosterPath,
  });

  // Post-renewal exact verification for this cohort
  const reg = await resolveCommercialRoster({
    read: (docPath) => fsGet(projectId, googleToken, docPath, fetcher), commercialRosterPath,
  });
  const manifest = await loadLiveRoster(projectId, googleToken, { fetcher, commercialRegistry: reg });
  const co = manifest.cohorts.find(c => c.cohortId === cohortId);
  assert.ok(co, 'RENEWED_COHORT_NOT_FOUND_IN_MANIFEST: ' + cohortId);
  const f = await fetchCohortFences(projectId, googleToken, cohortId, coachId, fetcher);
  const v = _verifyCohortAuthorizationExact(co, f, reg.activeSet, runtimeSha);
  assert.equal(v.exactMatch, true, 'COHORT_RENEWAL_POST_VERIFY_FAILED: ' + v.mismatches.join(','));

  const report = {
    schema: 'vdsen-cohort-renewal-v1',
    status: 'COHORT_RENEWED_VERIFIED',
    cohortId,
    operationId,
    runtimeSha,
    deploymentId,
    renewedClients: drift.driftedClients.filter(d => d.cohortId === cohortId).map(d => ({
      uid: d.uid,
      previousPlanId: d.armedPlanId,
      newPlanId: d.livePlanId,
      previousPidsHash: d.armedPidsHash,
      newPidsHash: d.livePidsHash,
    })),
    unaffectedCohortIds: drift.unaffectedCohortIds,
    exactMatch: v.exactMatch,
    armed,
    verifiedAt: new Date().toISOString(),
  };
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

// T882 — Autonomous GitHub Actions cohort renewal orchestrator (`renew-cohort`).
// Executes the full 19-step state machine with:
//   - Persistent ledger updates (`VALIDATING` -> `PREPARING_RUNTIME` -> `DEPLOYING` ->
//     `VERIFYING_RUNTIME` -> `PROMOTING` -> `REARMING` -> `RENEWED_VERIFIED`)
//   - Effective STOP checks (`releaseControl/autoCohortRenewalControl`) at start, pre-build, pre-promote, and pre-rearm
//   - Preservation of ALL 5 cohort shard slots and unaffected cohorts (zero permanent project-level shards)
//   - Optimistic concurrency checks (live alias + live client activePlanId re-read before promotion)
//   - Granular phase-aware rollback (never reverts a newer legitimate promotion, never deletes logbooks)
async function executeRenewCohortOperation(opts) {
  const {
    projectId = 'vdsen-ecosistema',
    googleToken,
    vercelToken,
    operationId,
    cohortId: inputCohortId,
    runtimeSha: inputRuntimeSha,
    coachId: inputCoachId,
    clientId: inputClientId = '',
    planId: inputPlanId = '',
    startsAt: inputStartsAt = '',
    expiresAt: inputExpiresAt = '',
    renewalMode: inputRenewalMode = '',
    runId = '',
    outFile,
    io = {},
  } = opts || {};

  assert.ok(operationId && /^[a-zA-Z0-9_-]{8,80}$/.test(operationId), 'RENEW_OP_ID_INVALID');

  const now = () => (typeof io.now === 'function' ? io.now() : new Date().toISOString());
  const readDoc = io.readDoc || ((docPath) => fsGet(projectId, googleToken, docPath));
  const readVersion = io.readVersion || ((docPath) => fsGetRaw(projectId, googleToken, docPath));
  const commitVersion = io.commitVersion || ((writes) => fsCommit(projectId, googleToken, writes));
  const injectedDocs = !!io.readDoc && !io.readVersion && !io.commitVersion;
  const writeDoc = io.writeDoc || (async (docPath, data) => {
    const url = 'https://firestore.googleapis.com/v1/projects/' + projectId + '/databases/(default)/documents/' + docPath;
    const r = await fetch(url, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + googleToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: toFsFields(data) }),
      signal: AbortSignal.timeout(30000),
    });
    assert.ok(r.ok, 'FS_WRITE_FAILED_' + r.status + ':' + docPath);
    return r.json();
  });
  const loadRoster = io.loadLiveRoster || ((p) => loadLiveRoster(projectId, googleToken, p));
  const getCurrentAlias = io.currentApp || (async () => {
    const s = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    return A.currentApp(s);
  });
  const checkNumericGuardOff = io.checkNumericGuardOff || (async () => {
    const envData = await vget(vercelToken, '/v9/projects/' + DEFAULT_PROJECT_ID + '/env?decrypt=false');
    const res = G.evaluateProductionEnv(envData.envs, { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID });
    assert.equal(res.status, 'DISARMED', 'PROJECT_NUMERIC_GUARD_NOT_DISARMED');
    return res;
  });
  const buildDeployment = io.buildDeployment || (async ({ runtimeSha, operationId: opId, baselineDeployment, cohorts }) => {
    const tmpRoot = path.resolve(process.env.RUNNER_TEMP || require('node:os').tmpdir());
    const dest = path.resolve(tmpRoot, 'vdsen-renew-' + (runId || Date.now()));
    A.exportCandidateTree(runtimeSha, dest);
    A.verifyExportedTree(runtimeSha, dest, A.servedSurface());
    const args = [
      'deploy', '--prod', '--skip-domain', '--yes',
      '-e', 'AUTONOMOUS_PROGRESSION_ENABLED=true',
      '-e', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED=true',
      '-e', 'VDSEN_NUMERIC_PILOT_ENABLED=true',
      '-e', 'VDSEN_NUMERIC_PILOT_RUNTIME_SHA=' + runtimeSha,
      '-m', 'githubCommitSha=' + runtimeSha,
      '-m', 'vdsenPilotOperation=' + opId,
      '-m', 'vdsenFleetCohorts=' + String(cohorts.length),
      '-m', 'vdsenBaselineDeployment=' + baselineDeployment,
    ];
    for (const co of cohorts) {
      for (const sh of co.envShards) {
        args.push('-e', sh.name + '=' + JSON.stringify(sh.windows));
      }
    }
    const s = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    const r = await A.runVercelCli(args, dest, { VERCEL_ORG_ID: DEFAULT_TEAM_ID, VERCEL_PROJECT_ID: DEFAULT_PROJECT_ID });
    assert.equal(r.code, 0, 'RENEW_DEPLOY_FAILED: ' + String(r.err || r.out).slice(0, 300));
    const match = (String(r.out) + '\n' + String(r.err)).match(/https:\/\/([A-Za-z0-9.-]+\.vercel\.app)/);
    assert.ok(match, 'RENEW_DEPLOY_URL_MISSING');
    const staged = await A.deployment(s, match[1]);
    return { deploymentId: staged.id || staged.uid, url: staged.url, readyState: staged.readyState || staged.ready };
  });
  const verifyCandidate = io.verifyCandidate || (async ({ deploymentId, runtimeSha, shardNames }) => {
    const d = await vget(vercelToken, '/v13/deployments/' + encodeURIComponent(deploymentId));
    assert.equal(d.projectId, DEFAULT_PROJECT_ID, 'PROJECT_ID_MISMATCH');
    assert.equal(d.teamId || d.ownerId, DEFAULT_TEAM_ID, 'TEAM_ID_MISMATCH');
    assert.equal(d.readyState, 'READY', 'DEPLOYMENT_NOT_READY');
    assert.equal(d.target, 'production', 'DEPLOYMENT_NOT_PRODUCTION');
    assert.equal(d.meta && d.meta.githubCommitSha, runtimeSha, 'DEPLOYMENT_SHA_MISMATCH');
    const envNames = (Array.isArray(d.env) ? d.env : []).map(e => typeof e === 'string' ? e : (e && e.key)).filter(Boolean);
    assert.ok(!envNames.includes('CRON_SECRET'), 'CRON_SECRET_FORBIDDEN');
    for (const req of ['AUTONOMOUS_PROGRESSION_ENABLED', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', 'VDSEN_NUMERIC_PILOT_ENABLED', 'VDSEN_NUMERIC_PILOT_RUNTIME_SHA']) {
      assert.ok(envNames.includes(req), 'MISSING_REQUIRED_ENV_' + req);
    }
    for (const sh of shardNames) {
      assert.ok(envNames.includes(sh), 'MISSING_COHORT_SHARD_' + sh);
    }
    return { verified: true, deploymentId, runtimeSha, envNames };
  });
  const promoteDeployment = io.promoteDeployment || (async ({ deploymentId, runtimeSha }) => {
    const s = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    await A.promote(s, deploymentId);
    const verifiedPaths = await A.verifyPublicBytes(s, runtimeSha, A.servedSurface());
    return { promoted: true, deploymentId, verifiedPublicPaths: verifiedPaths.length };
  });
  const revertDeployment = io.revertDeployment || (async (targetDeploymentId) => {
    const s = JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    await A.revertApp(s, targetDeploymentId);
    assert.equal(await A.currentApp(s), targetDeploymentId, 'ROLLBACK_ALIAS_MISMATCH');
    return { restored: true, deploymentId: targetDeploymentId };
  });
  const rearmCohortFences = io.rearmCohortFences || (async ({ cohort, coachId, runtimeSha, operationId: opId, startsAt, expiresAt }) => {
    const relPath = 'releaseControl/autonomousProgression_cohort_' + cohort.cohortId;
    const numPath = 'releaseControl/numericPilot_cohort_' + cohort.cohortId;
    const coachPath = 'coaches/' + coachId;
    const existingNum = fenceBase ? fromFsDoc(fenceBase[1]) : (await readDoc(numPath));
    if (existingNum && (existingNum.windowInventory || existingNum.bindingVersion === 2)) {
      throw new Error('LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT:' + cohort.cohortId);
    }
    const windowsMap = {};
    for (const cl of cohort.clients) {
      windowsMap[cl.uid] = {
        schema: C.COHORT_SCHEMA,
        mode: 'NUMERIC_APPLY',
        cohortId: cohort.cohortId,
        enabled: true,
        uid: cl.uid,
        planId: cl.planId,
        pids: cl.pids,
        pidCount: cl.pidCount,
        pidsHash: cl.pidsHash,
        runtimeSha,
        operationId: opId,
        startsAt,
        expiresAt,
      };
    }
    const coachDoc = fenceBase ? fromFsDoc(fenceBase[2]) : ((await readDoc(coachPath)) || {});
    const existingCohorts = (coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts) || {};
    const nextCohorts = Object.assign({}, existingCohorts, {
      [cohort.cohortId]: {
        enabled: true,
        cohortId: cohort.cohortId,
        operationId: opId,
        startsAt,
        expiresAt,
        clientIds: cohort.clientIds,
        prescriptionExerciseIds: cohort.allPids,
      },
    });
    const rel = {
      schema: 'vdsen-autonomous-release-v1',
      enabled: true,
      cohortId: cohort.cohortId,
      operationId: opId,
      startsAt,
      expiresAt,
      clientIds: cohort.clientIds,
    };
    const num = {
      schema: C.COHORT_SCHEMA,
      mode: 'NUMERIC_APPLY',
      enabled: true,
      cohortId: cohort.cohortId,
      operationId: opId,
      runtimeSha,
      startsAt,
      expiresAt,
      windows: windowsMap,
    };
    const coach = Object.assign({}, coachDoc, {
      autoApplyCanary: Object.assign({}, coachDoc.autoApplyCanary || {}, {
        enabled: true,
        cohorts: nextCohorts,
      }),
    });
    if (injectedDocs) {
      for (const [path, data] of [[relPath, rel], [numPath, num], [coachPath, coach]]) await writeDoc(path, data);
    } else {
      const lock = await readOwnedLockVersion('REARM_COMMIT');
      const writes = [rel, num, coach].map((data, i) => {
        const base = fenceBase[i];
        return {
          update: { name: base.name, fields: i === 2 ? { autoApplyCanary: toFsFields(data).autoApplyCanary } : toFsFields(data) },
          ...(i === 2 ? { updateMask: { fieldPaths: ['autoApplyCanary'] } } : {}),
          currentDocument: { updateTime: base.updateTime },
        };
      });
      const result = await commitVersion([...writes, verifyVersion(lock)]);
      rearmedVersions = result.writeResults.slice(0, 3).map(w => w.updateTime);
    }
    return { rearmed: true, cohortId: cohort.cohortId };
  });
  const dispatchNextQueued = io.dispatchNextQueued || null;

  const opPath = 'releaseControl/numericPilot/operations/' + operationId;
  const lockPath = 'releaseControl/numericPilotGlobalLock';
  const stopPath = 'releaseControl/autoCohortRenewalControl';
  let fenceBase = null;
  let rearmedVersions = null;
  const verifyVersion = (raw) => ({
    update: { name: raw.name, fields: { status: raw.fields.status } },
    updateMask: { fieldPaths: ['status'] },
    currentDocument: { updateTime: raw.updateTime },
  });

  const checkStopFence = async () => {
    const sc = await readDoc(stopPath);
    if (sc && (sc.stopped === true || sc.enabled === false)) {
      const err = new Error('STOP_ACTIVE_DURING_RENEWAL:' + (sc.reason || 'AUTO_RENEWAL_STOPPED'));
      err.code = 'STOP_ACTIVE_DURING_RENEWAL';
      throw err;
    }
  };

  let opDoc = await readDoc(opPath);
  // T883: When Vercel runs with strictly read-only Firestore IAM (roles/datastore.viewer),
  // GitHub Actions (vdsen-release-bot WIF) bootstraps the persisted ledger, global lock,
  // and single-use pilotAuthorization atomically after independently validating inputs.
  if (!opDoc && inputClientId && inputPlanId && inputCohortId && inputCoachId && inputRuntimeSha && inputExpiresAt) {
    await checkStopFence();
    const bootLock = injectedDocs ? null : await readVersion(lockPath);
    const curLock = (injectedDocs ? await readDoc(lockPath) : bootLock && fromFsDoc(bootLock)) ||
      { version: 0, activeOperationId: null, pendingQueue: [] };
    assert.ok(!['PROMOTING', 'ROLLBACK_REQUIRED'].includes(curLock.status), 'UNRESOLVED_ROLLBACK');
    assert.ok(!C.operationalReservationHeld(curLock), 'OPERATIONAL_RESERVATION_HELD');
    const bootWrites = [];
    const stageBootWrite = async (path, data, raw) => {
      if (injectedDocs) return writeDoc(path, data);
      assert.ok(!raw || raw.updateTime, 'BOOTSTRAP_VERSION_REQUIRED');
      bootWrites.push({ update: { name: docName(projectId, path), fields: toFsFields(data) },
        currentDocument: raw ? { updateTime: raw.updateTime } : { exists: false } });
    };
    const activeOpId = curLock.activeOperationId || null;
    const activeLeaseMs = Date.parse(curLock.leaseExpiresAt || '');
    const nowIsoBoot = now();
    const nowMsBoot = Date.parse(nowIsoBoot);
    if (activeOpId && activeOpId !== operationId && Number.isFinite(activeLeaseMs) && activeLeaseMs > nowMsBoot) {
      throw new Error('GLOBAL_LOCK_HELD_BY_OTHER:' + activeOpId);
    }
    const resolvedMode = (inputRenewalMode === 'PILOT_RESTRICTED' || inputRenewalMode === 'GENERAL_AUTHORIZED')
      ? inputRenewalMode
      : 'GENERAL_AUTHORIZED';
    if (resolvedMode === 'PILOT_RESTRICTED') {
      const pAuthPath = 'releaseControl/numericPilot/pilotAuthorizations/' + operationId;
      const rawAuth = injectedDocs ? null : await readVersion(pAuthPath);
      const existingAuth = injectedDocs ? await readDoc(pAuthPath) : rawAuth && fromFsDoc(rawAuth);
      if (existingAuth && existingAuth.consumed === true) {
        throw new Error('PILOT_AUTHORIZATION_ALREADY_CONSUMED:' + operationId);
      }
      await stageBootWrite(pAuthPath, {
        schema: 'vdsen-auto-renewal-pilot-scope-v1',
        operationId,
        uid: inputClientId,
        planId: inputPlanId,
        cohortId: inputCohortId,
        consumed: true,
        consumedAt: nowIsoBoot,
        bootstrappedByWorkflow: true,
      }, rawAuth);
    }
    const nextLockVersion = (Number(curLock.version) || 0) + 1;
    const leaseExpiresAt = new Date(nowMsBoot + 15 * 60 * 1000).toISOString();
    opDoc = {
      schema: 'vdsen-plan-activation-sync-ledger-v1',
      operationId,
      renewalMode: resolvedMode,
      cohortId: inputCohortId,
      clientId: inputClientId,
      coachUid: inputCoachId,
      planId: inputPlanId,
      runtimeSha: inputRuntimeSha,
      startsAt: inputStartsAt || nowIsoBoot,
      expiresAt: inputExpiresAt,
      status: 'REQUESTED',
      lockVersion: nextLockVersion,
      workflowRunId: runId || null,
      bootstrappedByWorkflow: true,
      requestedAt: nowIsoBoot,
      updatedAt: nowIsoBoot,
      leaseExpiresAt,
      history: [{ state: 'REQUESTED', at: nowIsoBoot, lockVersion: nextLockVersion, bootstrappedByWorkflow: true }],
    };
    await stageBootWrite(opPath, opDoc, null);
    await stageBootWrite(lockPath, {
      schema: 'vdsen-numeric-global-lock-v1',
      activeOperationId: operationId,
      cohortId: inputCohortId,
      clientId: inputClientId,
      planId: inputPlanId,
      status: 'REQUESTED',
      acquiredAt: nowIsoBoot,
      updatedAt: nowIsoBoot,
      leaseExpiresAt,
      pendingQueue: Array.isArray(curLock.pendingQueue) ? curLock.pendingQueue.filter(q => q && q.operationId !== operationId) : [],
      version: nextLockVersion,
    }, bootLock);
    if (!injectedDocs) await commitVersion(bootWrites);
  }
  assert.ok(opDoc, 'PERSISTED_OPERATION_NOT_FOUND:' + operationId);
  // V2 producer, protected workflow attestation and ledger finalization are
  // not connected yet. Never let a versioned request take the legacy path.
  assert.equal(opDoc.bindingVersion, undefined, 'VERSIONED_RENEWAL_WORKFLOW_NOT_READY');
  assert.ok(['REQUESTED', 'QUEUED', 'VALIDATING'].includes(opDoc.status), 'OPERATION_STATE_NOT_ELIGIBLE:' + opDoc.status);
  const cohortId = inputCohortId || opDoc.cohortId;
  const clientId = opDoc.clientId;
  const expectedPlanId = opDoc.planId;
  const coachId = inputCoachId || opDoc.coachUid;
  const runtimeSha = inputRuntimeSha || opDoc.runtimeSha;
  assert.ok(cohortId && clientId && expectedPlanId && coachId && runtimeSha, 'OPERATION_METADATA_INCOMPLETE');
  // T883-B1: Never trust workflow_dispatch inputs blindly; verify against persisted ledger doc
  if (inputCohortId) assert.equal(opDoc.cohortId, inputCohortId, 'OPERATION_COHORT_MISMATCH');
  if (inputCoachId && opDoc.coachUid) assert.equal(opDoc.coachUid, inputCoachId, 'OPERATION_REQUESTER_MISMATCH');
  if (inputRuntimeSha && opDoc.runtimeSha) assert.equal(opDoc.runtimeSha, inputRuntimeSha, 'OPERATION_RUNTIME_SHA_MISMATCH');

  // T883-B3: Capture monotonic fencing token (`lockVersion`) and verify active lock ownership + unexpired lease
  let expectedLockVersion = null;
  const verifyFencingLock = async (stage) => {
    const curLock = await readDoc(lockPath);
    if (!curLock) return; // legacy tests without lock doc
    assert.equal(curLock.activeOperationId, operationId, 'STALE_LOCK_FENCING_ABORT:ACTIVE_OP_CHANGED_AT_' + stage);
    if (expectedLockVersion !== null && curLock.version !== undefined) {
      assert.equal(Number(curLock.version), expectedLockVersion, 'STALE_LOCK_FENCING_ABORT:VERSION_MISMATCH_AT_' + stage);
    }
    if (curLock.leaseExpiresAt) {
      const leaseMs = Date.parse(curLock.leaseExpiresAt);
      const nowMs = Date.parse(now());
      assert.ok(Number.isFinite(leaseMs) && leaseMs > nowMs, 'STALE_LOCK_FENCING_ABORT:LEASE_EXPIRED_AT_' + stage);
    }
  };
  const initialLock = await readDoc(lockPath);
  assert.ok(!initialLock || !['PROMOTING', 'ROLLBACK_REQUIRED'].includes(initialLock.status), 'UNRESOLVED_ROLLBACK');
  if (initialLock) {
    expectedLockVersion = Number(opDoc.lockVersion !== undefined ? opDoc.lockVersion : initialLock.version);
    await verifyFencingLock('VALIDATING');
  }

  const history = Array.isArray(opDoc.history) ? opDoc.history.slice(-20) : [];
  const transition = async (state, extra = {}) => {
    const at = now();
    history.push(Object.assign({ state, at }, extra.errorCode ? { errorCode: extra.errorCode } : {}));
    opDoc = Object.assign({}, opDoc, {
      status: state,
      workflowRunId: runId || opDoc.workflowRunId || null,
      updatedAt: at,
      history,
    }, extra);
    if (!injectedDocs && (state === 'PROMOTING' || state === 'ROLLBACK_REQUIRED')) {
      const lock = await readOwnedLockVersion(state, state === 'ROLLBACK_REQUIRED');
      await commitVersion([
        { update: { name: docName(projectId, opPath), fields: toFsFields(opDoc) } },
        { update: { name: lock.name, fields: { status: { stringValue: state } } },
          updateMask: { fieldPaths: ['status'] }, currentDocument: { updateTime: lock.updateTime } },
      ]);
    } else {
      await writeDoc(opPath, opDoc);
    }
  };

  const releaseGlobalLock = async (finalState) => {
    const raw = injectedDocs ? null : await readOwnedLockVersion('FINALIZE_LOCK', true);
    const curLock = raw ? fromFsDoc(raw) : ((await readDoc(lockPath)) || {});
    if (curLock.activeOperationId !== operationId ||
        (expectedLockVersion !== null && Number(curLock.version) !== expectedLockVersion)) return null;
    const queue = Array.isArray(curLock.pendingQueue) ? curLock.pendingQueue.slice() : [];
    const blocked = finalState === 'ROLLBACK_REQUIRED';
    const nextQueued = blocked ? null : (queue[0] || null);
    const next = Object.assign({}, curLock, {
        activeOperationId: blocked ? operationId : null,
        status: blocked ? finalState : 'IDLE',
        lastCompletedOperationId: operationId,
        lastFinalState: finalState,
        leaseExpiresAt: null,
        updatedAt: now(),
        version: (Number(curLock.version) || 0) + 1,
    });
    if (raw) {
      const fieldPaths = ['activeOperationId', 'status', 'lastCompletedOperationId',
        'lastFinalState', 'leaseExpiresAt', 'updatedAt', 'version'];
      const fields = toFsFields(Object.fromEntries(fieldPaths.map(key => [key, next[key]])));
      await commitVersion([{ update: { name: raw.name, fields },
        updateMask: { fieldPaths }, currentDocument: { updateTime: raw.updateTime } }]);
    }
    else await writeDoc(lockPath, next);
    if (nextQueued && typeof dispatchNextQueued === 'function') {
      await dispatchNextQueued(nextQueued).catch(() => {});
    }
    return nextQueued;
  };

  async function readOwnedLockVersion(stage, allowExpired = false) {
    const raw = await readVersion(lockPath);
    const lock = raw && fromFsDoc(raw);
    assert.ok(raw && raw.name && raw.updateTime && lock.activeOperationId === operationId &&
      expectedLockVersion !== null && Number(lock.version) === expectedLockVersion,
    'STALE_LOCK_FENCING_ABORT:' + stage);
    if (!allowExpired) assert.ok(Date.parse(lock.leaseExpiresAt) > Date.parse(now()), 'LOCK_LEASE_EXPIRED:' + stage);
    return raw;
  }

  let phase = 'VALIDATING';
  let previousDeploymentId = null;
  let candidateDeploymentId = null;
  let promoted = false;
  let fencesMutated = false;
  let prevFenceSnapshot = null;
  let effectiveDeploymentProvenance = null;

  try {
    // 1–7. VALIDATING
    await transition('VALIDATING');
    await checkStopFence();
    const guardBefore = await checkNumericGuardOff();
    previousDeploymentId = await getCurrentAlias();
    assert.ok(previousDeploymentId, 'LIVE_ALIAS_UNAVAILABLE');

    const startsAt = opDoc.startsAt || now().replace(/\.\d{3}Z$/, 'Z');
    const expiresAt = opDoc.expiresAt;
    assert.ok(expiresAt && Date.parse(expiresAt) > Date.now(), 'RENEWAL_WINDOW_EXPIRED');

    const manifest = await loadRoster({ runtimeSha, operationId, startsAt, expiresAt });
    const targetCohort = manifest.cohorts.find(c => c.cohortId === cohortId);
    assert.ok(targetCohort, 'TARGET_COHORT_NOT_FOUND:' + cohortId);
    const targetClient = targetCohort.clients.find(c => c.uid === clientId);
    assert.ok(targetClient, 'TARGET_CLIENT_NOT_ELIGIBLE:' + clientId);
    assert.equal(targetClient.planId, expectedPlanId, 'PLAN_CHANGED_BEFORE_DEPLOY');
    if (targetClient.coachId) assert.equal(targetClient.coachId, coachId, 'CLIENT_COACH_OWNERSHIP_MISMATCH');
    if (opDoc.renewalMode === 'PILOT_RESTRICTED') {
      const pAuth = await readDoc('releaseControl/numericPilot/pilotAuthorizations/' + operationId);
      assert.ok(pAuth && pAuth.uid === clientId && pAuth.planId === expectedPlanId && pAuth.cohortId === cohortId, 'PILOT_AUTHORIZATION_VERIFICATION_FAILED');
    }

    const allShardNames = manifest.cohorts.flatMap(co => co.envVarNames);
    assert.equal(allShardNames.length, 5, 'EXPECTED_FIVE_SHARD_SLOTS_MISMATCH:' + allShardNames.length);
    const unaffectedCohortIds = manifest.cohorts.filter(c => c.cohortId !== cohortId).map(c => c.cohortId);

    // Capture affected cohort fences BEFORE any mutation for granular rollback
    prevFenceSnapshot = {
      rel: await readDoc('releaseControl/autonomousProgression_cohort_' + cohortId),
      num: await readDoc('releaseControl/numericPilot_cohort_' + cohortId),
      coach: await readDoc('coaches/' + coachId),
    };
    if (!injectedDocs) {
      fenceBase = await Promise.all([
        readVersion('releaseControl/autonomousProgression_cohort_' + cohortId),
        readVersion('releaseControl/numericPilot_cohort_' + cohortId),
        readVersion('coaches/' + coachId),
      ]);
      assert.ok(fenceBase.every(raw => raw && raw.name && raw.updateTime), 'FENCE_VERSION_REQUIRED');
    }

    // 8–12. PREPARING_RUNTIME & DEPLOYING
    phase = 'PREPARING_RUNTIME';
    await transition('PREPARING_RUNTIME', { previousDeploymentId, shardNames: allShardNames });
    await checkStopFence();

    phase = 'DEPLOYING';
    await transition('DEPLOYING');
    const baselineState = io.baselineState || JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    const buildRes = await buildDeployment({
      runtimeSha,
      operationId,
      baselineDeployment: baselineState.production_deployment,
      cohorts: manifest.cohorts,
    });
    candidateDeploymentId = buildRes && buildRes.deploymentId;
    assert.ok(candidateDeploymentId, 'CANDIDATE_DEPLOYMENT_ID_MISSING');

    // 13. VERIFYING_RUNTIME
    phase = 'VERIFYING_RUNTIME';
    await transition('VERIFYING_RUNTIME', { candidateDeploymentId });
    await verifyCandidate({ deploymentId: candidateDeploymentId, runtimeSha, shardNames: allShardNames });
    const guardAfter = await checkNumericGuardOff();
    G.assertPromotionAllowed({ preflight: guardBefore, fresh: guardAfter });

    // Optimistic concurrency re-read BEFORE promotion (STOP + fencing lock + alias + client activePlanId)
    await checkStopFence();
    await verifyFencingLock('PRE_PROMOTE');
    const liveAliasPrePromote = await getCurrentAlias();
    assert.equal(liveAliasPrePromote, previousDeploymentId, 'OPTIMISTIC_CONCURRENCY_ALIAS_CHANGED');
    const freshClientDoc = await readDoc('clients/' + clientId);
    if (!freshClientDoc || freshClientDoc.coachId !== coachId || freshClientDoc.activePlanId !== expectedPlanId) {
      const err = new Error('PLAN_CHANGED_DURING_DEPLOYMENT');
      err.code = 'PLAN_CHANGED_DURING_DEPLOYMENT';
      throw err;
    }

    // 14–15. PROMOTING
    phase = 'PROMOTING';
    await transition('PROMOTING');
    const promotionResult = await promoteDeployment({ deploymentId: candidateDeploymentId, runtimeSha });
    assert.ok(promotionResult && promotionResult.promoted === true, 'PROMOTION_EVIDENCE_MISSING');
    promoted = true;
    const liveAliasPostPromote = await getCurrentAlias();
    assert.equal(liveAliasPostPromote, candidateDeploymentId, 'POST_PROMOTE_ALIAS_MISMATCH');
    // T883-A: production_deployment remains the immutable OFF baseline supplied to
    // the build. Record the numerically-effective deployment separately and only
    // after both the promotion evidence and the live alias bind to the candidate.
    assert.ok(Number.isInteger(promotionResult.verifiedPublicPaths) && promotionResult.verifiedPublicPaths > 0,
      'PROMOTION_SURFACE_EVIDENCE_MISSING');
    if (promotionResult.deploymentId !== undefined && promotionResult.deploymentId !== candidateDeploymentId) {
      throw new Error('PROMOTION_EVIDENCE_DEPLOYMENT_MISMATCH');
    }
    effectiveDeploymentProvenance = {
      schema: 'vdsen-effective-numeric-deployment-provenance-v1',
      operationId,
      runtimeSha,
      baselineOffDeployment: baselineState.production_deployment,
      previousDeploymentId,
      effectiveDeploymentId: candidateDeploymentId,
      productionAliasDeploymentId: liveAliasPostPromote,
      promotionEvidence: {
        promoted: true,
        verifiedPublicPaths: promotionResult.verifiedPublicPaths,
      },
      attestedAt: now(),
    };

    // 16–17. REARMING (ONLY affected cohort; unaffected cohorts untouched)
    phase = 'REARMING';
    await transition('REARMING', { deploymentId: candidateDeploymentId, effectiveDeploymentProvenance });
    await checkStopFence();
    await verifyFencingLock('PRE_REARM');
    const rearmClient = await readDoc('clients/' + clientId);
    if (!rearmClient || rearmClient.coachId !== coachId || rearmClient.activePlanId !== expectedPlanId) {
      const err = new Error('PLAN_CHANGED_DURING_DEPLOYMENT');
      err.code = 'PLAN_CHANGED_DURING_DEPLOYMENT';
      throw err;
    }
    fencesMutated = true;
    await rearmCohortFences({
      cohort: targetCohort,
      coachId,
      runtimeSha,
      operationId,
      startsAt,
      expiresAt,
    });

    // 18–19. RENEWED_VERIFIED
    phase = 'RENEWED_VERIFIED';
    await transition('RENEWED_VERIFIED', {
      deploymentId: candidateDeploymentId,
      previousDeploymentId,
      pidsHash: targetClient.pidsHash,
      pidCount: targetClient.pidCount,
      unaffectedCohortIds,
      effectiveDeploymentProvenance,
      verifiedAt: now(),
    });
    const nextQueued = await releaseGlobalLock('RENEWED_VERIFIED');
    const report = {
      schema: 'vdsen-renew-cohort-op-v1',
      status: 'RENEWED_VERIFIED',
      operationId,
      cohortId,
      clientId,
      planId: expectedPlanId,
      pidsHash: targetClient.pidsHash,
      pidCount: targetClient.pidCount,
      runtimeSha,
      previousDeploymentId,
      deploymentId: candidateDeploymentId,
      effectiveDeploymentProvenance,
      shardNames: allShardNames,
      unaffectedCohortIds,
      nextQueuedOperationId: nextQueued ? nextQueued.operationId : null,
      verifiedAt: now(),
    };
    if (outFile) {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    }
    return report;
  } catch (err) {
    const errorCode = (err && err.code && err.code !== 'ERR_ASSERTION')
      ? err.code
      : String(err && err.message || 'RENEW_FAILED').split(':')[0].split('\n')[0].trim().slice(0, 64);
    if (!promoted && !fencesMutated && phase !== 'PROMOTING') {
      // Pre-promotion failure: zero production traffic or fence impact
      await transition('FAILED', { failedPhase: phase, errorCode, failedAt: now() });
      await releaseGlobalLock('FAILED');
      const report = {
        schema: 'vdsen-renew-cohort-op-v1',
        status: 'FAILED',
        failedPhase: phase,
        errorCode,
        operationId,
        cohortId,
        clientId,
        planId: expectedPlanId,
        rollbackPerformed: false,
        previousDeploymentId,
        candidateDeploymentId,
        failedAt: now(),
      };
      if (outFile) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
      }
      return report;
    }

    // Post-promotion or re-arm failure: granular rollback without overwriting newer promotions
    await transition('ROLLBACK_REQUIRED', { failedPhase: phase, errorCode });
    let aliasRestored = false;
    let fencesRestored = false;
    let rollbackSkippedNewerPromotion = false;
    let rollbackError = null;
    try {
      const currentLive = await getCurrentAlias();
      if ((promoted || phase === 'PROMOTING') && previousDeploymentId) {
        if (currentLive === candidateDeploymentId) {
          assert.ok(await readDoc(lockPath), 'ROLLBACK_LOCK_REQUIRED');
          await verifyFencingLock('ROLLBACK');
          assert.equal(await getCurrentAlias(), candidateDeploymentId, 'ROLLBACK_ALIAS_CHANGED');
          await revertDeployment(previousDeploymentId);
          aliasRestored = (await getCurrentAlias()) === previousDeploymentId;
        } else if (currentLive === previousDeploymentId) {
          aliasRestored = true;
        } else {
          // A newer legitimate promotion happened; do NOT revert it blindly
          rollbackSkippedNewerPromotion = true;
        }
      }
      if (fencesMutated && !rollbackSkippedNewerPromotion && !injectedDocs) {
        assert.ok(rearmedVersions && rearmedVersions.length === 3 && rearmedVersions.every(Boolean),
          'FENCE_COMMIT_OUTCOME_UNVERIFIED');
        const lock = await readOwnedLockVersion('RESTORE_FENCES');
        assert.equal(await getCurrentAlias(), previousDeploymentId, 'ROLLBACK_ALIAS_CHANGED_BEFORE_FENCE_RESTORE');
        const writes = fenceBase.map((base, i) => ({
          update: { name: base.name, fields: i === 2
            ? (base.fields.autoApplyCanary ? { autoApplyCanary: base.fields.autoApplyCanary } : {})
            : base.fields },
          ...(i === 2 ? { updateMask: { fieldPaths: ['autoApplyCanary'] } } : {}),
          currentDocument: { updateTime: rearmedVersions[i] },
        }));
        await commitVersion([...writes, verifyVersion(lock)]);
        fencesRestored = true;
      } else if (fencesMutated && !rollbackSkippedNewerPromotion && prevFenceSnapshot) {
        if (prevFenceSnapshot.rel) await writeDoc('releaseControl/autonomousProgression_cohort_' + cohortId, prevFenceSnapshot.rel);
        if (prevFenceSnapshot.num) await writeDoc('releaseControl/numericPilot_cohort_' + cohortId, prevFenceSnapshot.num);
        if (prevFenceSnapshot.coach) await writeDoc('coaches/' + coachId, prevFenceSnapshot.coach);
        fencesRestored = true;
      }
    } catch (rbErr) {
      rollbackError = rbErr && rbErr.message ? rbErr.message : String(rbErr);
    }

    const rollbackVerified = !rollbackError && !rollbackSkippedNewerPromotion && (!(promoted || phase === 'PROMOTING') || aliasRestored) && (!fencesMutated || fencesRestored);
    const finalStatus = rollbackVerified ? 'ROLLED_BACK_VERIFIED' : 'ROLLBACK_REQUIRED';
    await transition(finalStatus, {
      failedPhase: phase,
      errorCode,
      aliasRestored,
      fencesRestored,
      rollbackSkippedNewerPromotion,
      rollbackError,
      rolledBackAt: now(),
    });
    await releaseGlobalLock(finalStatus);
    const report = {
      schema: 'vdsen-renew-cohort-op-v1',
      status: finalStatus,
      failedPhase: phase,
      errorCode,
      operationId,
      cohortId,
      clientId,
      planId: expectedPlanId,
      rollbackPerformed: true,
      aliasRestored,
      fencesRestored,
      rollbackSkippedNewerPromotion,
      rollbackError,
      previousDeploymentId,
      candidateDeploymentId,
      rolledBackAt: now(),
    };
    if (outFile) {
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
    }
    return report;
  }
}

function compareLogbookBaseline(before, after) {
  assert.ok(before && typeof before === 'object' && after && typeof after === 'object', 'LOGBOOK_BASELINE_REQUIRED');
  const beforeEntries = (before.rootLog && before.rootLog.entryDigests) || {};
  const afterEntries = (after.rootLog && after.rootLog.entryDigests) || {};
  const missingOrMutatedKeys = [];
  for (const [key, digest] of Object.entries(beforeEntries)) {
    if (afterEntries[key] !== digest) missingOrMutatedKeys.push(key);
  }
  const addedEntryCount = Object.keys(afterEntries).filter(k => !Object.prototype.hasOwnProperty.call(beforeEntries, k)).length;

  const beforeHist = new Map((before.historicalMesos || []).map(m => [m.mesoId, m]));
  const afterHist = new Map((after.historicalMesos || []).map(m => [m.mesoId, m]));
  const mutatedHistoricalMesos = [];
  for (const [mesoId, prevMeso] of beforeHist.entries()) {
    const nextMeso = afterHist.get(mesoId);
    if (!nextMeso || nextMeso.canonicalSha256 !== prevMeso.canonicalSha256) {
      mutatedHistoricalMesos.push(mesoId);
    }
  }

  const rootBefore = before.rootLog || {};
  const rootAfter = after.rootLog || {};
  const countDrop =
    (rootAfter.exerciseHistoryRecordCount || 0) < (rootBefore.exerciseHistoryRecordCount || 0) ||
    (rootAfter.consumptionReceiptsCount || 0) < (rootBefore.consumptionReceiptsCount || 0) ||
    (rootAfter.cardioCount || 0) < (rootBefore.cardioCount || 0);

  if (missingOrMutatedKeys.length > 0 || mutatedHistoricalMesos.length > 0 || countDrop) {
    return {
      status: 'LOSS_OR_MUTATION_DETECTED',
      addedEntryCount,
      missingOrMutatedKeys,
      mutatedHistoricalMesos,
      countDrop,
    };
  }
  return {
    status: addedEntryCount > 0 || rootAfter.canonicalSha256 !== rootBefore.canonicalSha256
      ? 'LEGITIMATE_APPEND'
      : 'INTACT_UNCHANGED',
    addedEntryCount,
    missingOrMutatedKeys: [],
    mutatedHistoricalMesos: [],
    countDrop: false,
  };
}

module.exports = {
  DEFAULT_PROJECT_ID,
  DEFAULT_TEAM_ID,
  EXPECTED_ALIAS,
  buildCohortsFromRoster,
  loadCommercialRoster,
  resolveCommercialRoster,
  loadLiveRoster,
  discoverOpenCohortIds,
  prepareFleetRuntime,
  inspectClosedV2Fleet,
  projectClosedV2Fleet,
  validateRecoveryScope,
  verifyFleetDeploymentLive,
  attestRecoveryShards,
  assertProtectedRecoveryTarget,
  verifyProtectedOperationalDeployment,
  readVercelAutomationBypass,
  findReusableRecoveryCandidate,
  recoverySealBaseline,
  sealRecoveryShards,
  preflightCohort,
  armCohort,
  auditFleet,
  stopCohorts,
  detectPlanChangeDrift,
  renewDriftedCohort,
  executeRenewCohortOperation,
  extractPlanPids,
  compareLogbookBaseline,
  toFsFields,
  MAX_COHORT_CLIENTS,
};

if (require.main === module) {
  main().catch((err) => {
    const message = err?.message || String(err);
    if (process.argv[2] === 'reconcile-v2-lock') {
      const code = /^(?:V2_LOCK_RECONCILE_|V2_ATTESTATION_|RECOVERY_|PROJECT_NUMERIC_GUARD_|FS_)[A-Z0-9_]+(?=[:\s]|$)/.exec(message)?.[0];
      console.error('COHORT_OPS_ERROR:', code || 'V2_LOCK_RECONCILE_FAILED');
    } else {
      console.error('COHORT_OPS_ERROR:', message);
    }
    process.exit(1);
  });
}
