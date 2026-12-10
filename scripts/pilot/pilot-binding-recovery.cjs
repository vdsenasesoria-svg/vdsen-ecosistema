'use strict';
// T891: protected recovery of a client's plan binding after an interrupted plan replacement.
//
// Incident shape this action repairs (and only this shape):
//   clients/{uid}.activePlanId is null, the newest plan of the supersession chain is still `active`,
//   logs/{uid} and logs/{uid}/mesos/{newPlanId} are bound to that plan but carry records that belong to an
//   earlier mesocycle, and every one of those records is preserved in the predecessor archive
//   logs/{uid}/mesos/{archivePlanId}. The new plan has never been trained.
//
// The recovery is ONE Firestore transaction: every document involved is re-read inside it, every invariant is
// re-proven, every write carries an exact currentDocument.updateTime precondition, and anything unexpected is
// refused (fail-closed). It writes three documents and nothing else:
//   clients/{uid}.activePlanId                      -> newPlanId
//   logs/{uid}            entries/currentWeek/updatedAt -> {} / 1 / commit time
//   logs/{uid}/mesos/{new} entries/currentWeek/updatedAt -> {} / 1 / commit time
// exerciseHistory, exerciseUnits, planId, follow-up fields, plans, the archive, every other mesocycle and every
// releaseControl authorization document are only read and proven unchanged.
//
// Rollback is a separate protected action with its own approval. It restores the exact pre-image (reconstructed
// byte-for-byte from the untouched archive plus the non-sensitive server stamps recorded by the recovery) and only
// while nothing has been written since the recovery.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { RECIPIENT, FINGERPRINT } = require('./drift-custody.cjs');
const { ACCREDITED_OWNER, CANONICAL_REPO, CANONICAL_BRANCH, CANONICAL_WORKFLOW_PATH, CANONICAL_ENVIRONMENT,
  CANONICAL_WIF_SA, MAX_APPROVAL_TTL_MS } = require('./operational-governance.cjs');

const ACTIONS = Object.freeze({ RECOVER: 'recover-pilot-plan-binding', ROLLBACK: 'rollback-pilot-plan-binding' });
const REQUEST_SCHEMA = 'vdsen-pilot-binding-recovery-request-v1';
const ROLLBACK_SCHEMA = 'vdsen-pilot-binding-rollback-request-v1';
const MATERIAL_SCHEMA = 'vdsen-pilot-binding-rollback-material-v1';
const APPROVAL_ENV = Object.freeze({ [ACTIONS.RECOVER]: 'VDSEN_PILOT_BINDING_RECOVERY_APPROVAL', [ACTIONS.ROLLBACK]: 'VDSEN_PILOT_BINDING_ROLLBACK_APPROVAL' });
const TOKEN_VERSION = 'pbr1';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OP_RE = /^[A-Za-z0-9_-]{8,80}$/;
const SHA_RE = /^[a-f0-9]{40}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const LOG_DOC_FIELDS = new Set(['planId', 'currentWeek', 'entries', 'exerciseHistory', 'exerciseUnits', 'updatedAt']);
// Fields of logs/{uid} outside the engine mirror that the recovery must leave untouched.
const ROOT_PRESERVED_FIELDS = new Set(['clientId', 'seguimientoRequests', 'seguimientoSummary']);
const PROGRESSION_STATE_FIELDS = ['progressionApplications', 'progressionApplicationSummary'];
const WRITE_MASK = ['entries', 'currentWeek', 'updatedAt'];

// ── canonical hashing ───────────────────────────────────────────────────────────────────────────
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}
const sha256 = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
const digest = (value) => sha256(canonicalJson(value === undefined ? null : value));

// ── raw Firestore REST values (pre-images are kept in wire encoding so a rollback is byte-exact) ─────
function decodeValue(v) {
  if (!v || typeof v !== 'object') return v;
  if ('nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return { __timestamp: v.timestampValue };
  if ('referenceValue' in v) return { __reference: v.referenceValue };
  if ('bytesValue' in v) return { __bytes: v.bytesValue };
  if ('geoPointValue' in v) return { __geo: v.geoPointValue };
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  throw new Error('PBR_UNSUPPORTED_FIRESTORE_VALUE');
}
function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}
const rawMapFields = (raw, field) => (raw && raw.fields && raw.fields[field] && raw.fields[field].mapValue && raw.fields[field].mapValue.fields) || {};
const docData = (raw) => (raw ? decodeFields(raw.fields || {}) : null);
const stripSts = (v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.prototype.hasOwnProperty.call(v, 'sts'))
  ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'sts')) : v;

// ── REST transport (production through WIF token, or a localhost emulator in tests) ─────────────────
function createRawFirestore(opts = {}) {
  const projectId = opts.projectId || 'vdsen-ecosistema';
  const emulatorHost = opts.emulatorHost || '';
  const fetcher = opts.fetcher || globalThis.fetch;
  const token = emulatorHost ? 'owner' : opts.googleToken;
  assert.ok(typeof fetcher === 'function', 'PBR_FETCH_REQUIRED');
  assert.ok(typeof token === 'string' && token.length > 0, 'PBR_TOKEN_REQUIRED');
  if (emulatorHost) assert.match(emulatorHost, /^(127\.0\.0\.1|localhost):\d+$/, 'PBR_EMULATOR_HOST_INVALID');
  const base = (emulatorHost ? 'http://' + emulatorHost : 'https://firestore.googleapis.com') + '/v1/projects/' + projectId + '/databases/(default)/documents';
  const name = (p) => 'projects/' + projectId + '/databases/(default)/documents/' + p;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  if (opts.quotaProject) headers['x-goog-user-project'] = opts.quotaProject;
  async function call(url, body, label) {
    const res = await fetcher(url, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error('PBR_FIRESTORE_' + label + '_FAILED_' + res.status + (err && err.error && err.error.status ? ':' + err.error.status : ''));
    }
    return res.json();
  }
  return {
    projectId,
    name,
    async beginTransaction(readOnly) {
      const r = await call(base + ':beginTransaction', { options: readOnly ? { readOnly: {} } : { readWrite: {} } }, 'BEGIN');
      assert.ok(typeof r.transaction === 'string' && r.transaction, 'PBR_TX_ID_MISSING');
      return r.transaction;
    },
    async batchGet(paths, transaction) {
      const r = await call(base + ':batchGet', { documents: paths.map(name), ...(transaction ? { transaction } : {}) }, 'BATCH_GET');
      const out = new Map();
      for (const item of r) {
        if (item.found) out.set(item.found.name.split('/documents/')[1], item.found);
        else if (item.missing) out.set(item.missing.split('/documents/')[1], null);
      }
      for (const p of paths) assert.ok(out.has(p), 'PBR_BATCH_GET_INCOMPLETE');
      return out;
    },
    async listDocumentNames(collectionPath) {
      const names = [];
      let pageToken = '';
      do {
        const r = await call(base + '/' + collectionPath + '?pageSize=300&mask.fieldPaths=__name__' + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''), undefined, 'LIST');
        for (const d of r.documents || []) names.push(d.name.split('/documents/')[1]);
        pageToken = r.nextPageToken || '';
      } while (pageToken);
      return names.sort();
    },
    async commit(transaction, writes) { return call(base + ':commit', { transaction, writes }, 'COMMIT'); },
    async rollback(transaction) { await call(base + ':rollback', { transaction }, 'ROLLBACK').catch(() => {}); },
  };
}

// ── request validation ─────────────────────────────────────────────────────────────────────────
const EXPECTED_KEYS = ['clientUpdateTime', 'newPlanUpdateTime', 'chainUpdateTimes', 'rootUpdateTime', 'newMesoUpdateTime', 'archiveUpdateTime',
  'rootEntriesSha256', 'newMesoEntriesSha256', 'archiveEntriesSha256', 'otherMesosSha256', 'releaseControlSha256'];

function parseRecoveryRequest(json) {
  let r;
  try { r = typeof json === 'string' ? JSON.parse(json) : json; } catch (_) { throw new Error('PBR_REQUEST_INVALID_JSON'); }
  assert.ok(r && typeof r === 'object' && !Array.isArray(r), 'PBR_REQUEST_INVALID');
  assert.equal(r.schema, REQUEST_SCHEMA, 'PBR_REQUEST_SCHEMA_INVALID');
  assert.ok(['dry-run', 'commit'].includes(r.mode), 'PBR_REQUEST_MODE_INVALID');
  for (const k of ['clientId', 'coachId', 'newPlanId', 'archivePlanId']) assert.match(r[k] || '', ID_RE, 'PBR_REQUEST_' + k.toUpperCase() + '_INVALID');
  assert.ok(Array.isArray(r.supersessionChain) && r.supersessionChain.length >= 2 && r.supersessionChain.length <= 10 &&
    r.supersessionChain.every(id => ID_RE.test(id || '')) && new Set(r.supersessionChain).size === r.supersessionChain.length, 'PBR_REQUEST_CHAIN_INVALID');
  assert.equal(r.supersessionChain[0], r.archivePlanId, 'PBR_REQUEST_CHAIN_MUST_START_AT_ARCHIVE');
  assert.equal(r.supersessionChain[r.supersessionChain.length - 1], r.newPlanId, 'PBR_REQUEST_CHAIN_MUST_END_AT_NEW_PLAN');
  if (r.mode === 'commit') {
    const e = r.expected;
    assert.ok(e && typeof e === 'object', 'PBR_REQUEST_EXPECTED_REQUIRED');
    assert.deepEqual(Object.keys(e).sort(), [...EXPECTED_KEYS].sort(), 'PBR_REQUEST_EXPECTED_KEYS_INVALID');
    for (const k of ['clientUpdateTime', 'newPlanUpdateTime', 'rootUpdateTime', 'newMesoUpdateTime', 'archiveUpdateTime']) assert.match(e[k] || '', TS_RE, 'PBR_REQUEST_' + k + '_INVALID');
    for (const k of ['rootEntriesSha256', 'newMesoEntriesSha256', 'archiveEntriesSha256', 'otherMesosSha256', 'releaseControlSha256']) assert.match(e[k] || '', SHA256_RE, 'PBR_REQUEST_' + k + '_INVALID');
    assert.ok(e.chainUpdateTimes && typeof e.chainUpdateTimes === 'object' &&
      isDeepStrictEqual(Object.keys(e.chainUpdateTimes).sort(), r.supersessionChain.slice(0, -1).sort()) &&
      Object.values(e.chainUpdateTimes).every(t => TS_RE.test(t || '')), 'PBR_REQUEST_CHAIN_UPDATE_TIMES_INVALID');
  } else {
    assert.ok(r.expected === undefined || (r.expected && typeof r.expected === 'object'), 'PBR_REQUEST_EXPECTED_INVALID');
  }
  return r;
}

function parseRollbackRequest(json) {
  let r;
  try { r = typeof json === 'string' ? JSON.parse(json) : json; } catch (_) { throw new Error('PBR_ROLLBACK_REQUEST_INVALID_JSON'); }
  assert.ok(r && typeof r === 'object' && !Array.isArray(r), 'PBR_ROLLBACK_REQUEST_INVALID');
  assert.equal(r.schema, ROLLBACK_SCHEMA, 'PBR_ROLLBACK_REQUEST_SCHEMA_INVALID');
  assert.ok(['dry-run', 'commit'].includes(r.mode), 'PBR_ROLLBACK_MODE_INVALID');
  for (const k of ['clientId', 'coachId', 'newPlanId', 'archivePlanId']) assert.match(r[k] || '', ID_RE, 'PBR_ROLLBACK_' + k.toUpperCase() + '_INVALID');
  assert.match(String(r.recoveryRunId || ''), /^[1-9][0-9]*$/, 'PBR_ROLLBACK_RECOVERY_RUN_INVALID');
  assert.match(r.materialSha256 || '', SHA256_RE, 'PBR_ROLLBACK_MATERIAL_DIGEST_INVALID');
  return r;
}

function computeRequestDigest(action, operationId, request) {
  return digest({ action, operationId, request });
}

// ── governance: the exact SHA, action, operation and request are approved by the accredited owner ──
function formatApprovalToken(f) {
  assert.ok(Object.values(ACTIONS).includes(f.action), 'PBR_APPROVAL_ACTION_INVALID');
  assert.match(f.runtimeSha || '', SHA_RE, 'PBR_APPROVAL_SHA_INVALID');
  assert.match(f.operationId || '', OP_RE, 'PBR_APPROVAL_OPERATION_INVALID');
  assert.match(f.payloadDigest || '', SHA256_RE, 'PBR_APPROVAL_DIGEST_INVALID');
  assert.match(f.nonce || '', NONCE_RE, 'PBR_APPROVAL_NONCE_INVALID');
  assert.ok(Number.isFinite(Date.parse(f.expiresAt || '')), 'PBR_APPROVAL_EXPIRY_INVALID');
  return [TOKEN_VERSION, f.runtimeSha, f.action, f.operationId, f.payloadDigest, f.approvedBy || ACCREDITED_OWNER.derivedApprovedBy, f.nonce, f.expiresAt].join('|');
}

function parseApprovalToken(raw) {
  assert.ok(typeof raw === 'string' && raw.length > 0, 'PBR_NOT_APPROVED');
  assert.ok(!/[\r\n]/.test(raw), 'PBR_APPROVAL_MULTILINE_FORBIDDEN');
  const p = raw.split('|');
  assert.ok(p.length === 8 && p[0] === TOKEN_VERSION, 'PBR_NOT_APPROVED');
  const [, runtimeSha, action, operationId, payloadDigest, approvedBy, nonce, expiresAt] = p;
  assert.match(runtimeSha, SHA_RE, 'PBR_APPROVAL_SHA_INVALID');
  assert.ok(Object.values(ACTIONS).includes(action), 'PBR_APPROVAL_ACTION_INVALID');
  assert.match(operationId, OP_RE, 'PBR_APPROVAL_OPERATION_INVALID');
  assert.match(payloadDigest, SHA256_RE, 'PBR_APPROVAL_DIGEST_INVALID');
  assert.match(nonce, NONCE_RE, 'PBR_APPROVAL_NONCE_INVALID');
  const expiresMs = Date.parse(expiresAt);
  assert.ok(Number.isFinite(expiresMs), 'PBR_APPROVAL_EXPIRY_INVALID');
  return { runtimeSha, action, operationId, payloadDigest, approvedBy, nonce, expiresAt, expiresMs };
}

// Every invocation (dry-run included) must come from the protected workflow on the canonical branch with every
// numeric/renewal switch OFF. A commit additionally needs the owner's approval for this exact SHA + action +
// operation + request digest, bound to the accredited owner identity, unexpired and within the 24 h TTL.
function resolveGovernance(env, action, request, { now = Date.now() } = {}) {
  assert.ok(Object.values(ACTIONS).includes(action), 'PBR_ACTION_UNKNOWN');
  assert.equal(env.GITHUB_ACTIONS, 'true', 'PBR_WORKFLOW_REQUIRED');
  assert.equal(env.GITHUB_REPOSITORY, CANONICAL_REPO, 'PBR_REPO_UNAUTHORIZED');
  assert.equal(env.GITHUB_REF, CANONICAL_BRANCH, 'PBR_BRANCH_UNAUTHORIZED');
  assert.ok(typeof env.GITHUB_WORKFLOW_REF === 'string' && env.GITHUB_WORKFLOW_REF.startsWith(CANONICAL_REPO + '/' + CANONICAL_WORKFLOW_PATH + '@' + CANONICAL_BRANCH), 'PBR_WORKFLOW_UNAUTHORIZED');
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch', 'PBR_DISPATCH_REQUIRED');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1', 'NO_JOB_RERUNS');
  assert.match(env.GITHUB_RUN_ID || '', /^[1-9][0-9]*$/, 'PBR_RUN_ID_REQUIRED');
  assert.match(env.GITHUB_SHA || '', SHA_RE, 'PBR_CANONICAL_SHA_REQUIRED');
  assert.equal(env.INPUT_RUNTIME, env.GITHUB_SHA, 'PBR_SHA_MISMATCH');
  assert.equal(env.GITHUB_ENVIRONMENT, CANONICAL_ENVIRONMENT, 'PBR_ENVIRONMENT_INCOMPATIBLE');
  assert.equal(env.GCP_RELEASE_SERVICE_ACCOUNT, CANONICAL_WIF_SA, 'PBR_WIF_IDENTITY_INVALID');
  assert.match(env.INPUT_OPERATION || '', OP_RE, 'PBR_OPERATION_INVALID');
  assert.equal(env.INPUT_COACH, request.coachId, 'PBR_COACH_INPUT_MISMATCH');
  assert.ok(env.VDSEN_NUMERIC_PILOT_RELEASE_ENABLED === 'false' && env.VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED === 'false' &&
    env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'false', 'PBR_REQUIRES_NUMERIC_AND_RENEWAL_OFF');
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, env.GITHUB_ACTOR, 'PBR_RETRY_ACTOR_MISMATCH');
  const payloadDigest = computeRequestDigest(action, env.INPUT_OPERATION, request);
  if (request.mode !== 'commit') return { authorized: true, action, mode: request.mode, payloadDigest, approval: null };
  assert.ok(env.GITHUB_ACTOR === ACCREDITED_OWNER.githubLogin && env.GITHUB_ACTOR_ID === ACCREDITED_OWNER.githubActorId, 'PBR_OWNER_IDENTITY_UNVERIFIED');
  const token = parseApprovalToken(env[APPROVAL_ENV[action]]);
  assert.equal(token.action, action, 'PBR_APPROVAL_ACTION_MISMATCH');
  assert.equal(token.runtimeSha, env.GITHUB_SHA, 'PBR_APPROVAL_SHA_MISMATCH');
  assert.equal(token.operationId, env.INPUT_OPERATION, 'PBR_APPROVAL_OPERATION_MISMATCH');
  assert.equal(token.payloadDigest, payloadDigest, 'PBR_APPROVAL_PAYLOAD_MISMATCH');
  assert.equal(token.approvedBy, ACCREDITED_OWNER.derivedApprovedBy, 'PBR_APPROVAL_APPROVER_MISMATCH');
  assert.ok(now < token.expiresMs, 'PBR_APPROVAL_EXPIRED');
  assert.ok(token.expiresMs - now <= MAX_APPROVAL_TTL_MS, 'PBR_APPROVAL_TTL_EXCEEDED');
  return { authorized: true, action, mode: 'commit', payloadDigest,
    approval: { nonce: token.nonce, expiresAt: token.expiresAt, approvedBy: token.approvedBy, actorId: env.GITHUB_ACTOR_ID, runId: env.GITHUB_RUN_ID } };
}

// ── plan helpers ───────────────────────────────────────────────────────────────────────────────
function planPids(plan) {
  const pids = [];
  let missing = 0;
  for (const d of Array.isArray(plan && plan.days) ? plan.days : []) {
    for (const ex of Array.isArray(d && d.exercises) ? d.exercises : []) {
      if (!ex) continue;
      if (typeof ex.prescriptionExerciseId === 'string' && ID_RE.test(ex.prescriptionExerciseId)) pids.push(ex.prescriptionExerciseId);
      else missing++;
    }
  }
  return { pids, unique: new Set(pids), missing, duplicates: pids.length - new Set(pids).size };
}
const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

// ── state reading ──────────────────────────────────────────────────────────────────────────────
function statePaths(request, mesoPaths, releaseControlPaths) {
  const uid = request.clientId;
  return {
    client: 'clients/' + uid,
    chain: request.supersessionChain.map(id => 'plans/' + id),
    root: 'logs/' + uid,
    newMeso: 'logs/' + uid + '/mesos/' + request.newPlanId,
    archive: 'logs/' + uid + '/mesos/' + request.archivePlanId,
    mesos: mesoPaths,
    coach: 'coaches/' + request.coachId,
    releaseControl: releaseControlPaths,
  };
}

async function readState(db, request, transaction) {
  const uid = request.clientId;
  // Collection listings fix the set of documents; the transaction then reads (and locks) every one of them.
  const mesoPaths = await db.listDocumentNames('logs/' + uid + '/mesos');
  const releaseControlPaths = await db.listDocumentNames('releaseControl');
  const p = statePaths(request, mesoPaths, releaseControlPaths);
  const all = [...new Set([p.client, ...p.chain, p.root, p.newMeso, p.archive, p.coach, ...mesoPaths, ...releaseControlPaths])];
  const docs = await db.batchGet(all, transaction);
  return { paths: p, docs };
}

function untouchedDigest(rawDoc, written) {
  if (!rawDoc) return null;
  const skip = new Set(written);
  return digest(Object.fromEntries(Object.entries(rawDoc.fields || {}).filter(([k]) => !skip.has(k))));
}

function groupDigest(docs, paths, exclude = new Set()) {
  return digest(paths.filter(x => !exclude.has(x)).sort().map(x => {
    const d = docs.get(x);
    return [x, d ? d.updateTime : null, d ? digest(d.fields || {}) : null];
  }));
}

// ── evaluation (pure) ──────────────────────────────────────────────────────────────────────────
function evaluateRecovery(state, request) {
  const { paths, docs } = state;
  const blockers = [];
  const block = (code) => { if (!blockers.includes(code)) blockers.push(code); };
  const raw = { client: docs.get(paths.client), root: docs.get(paths.root), newMeso: docs.get(paths.newMeso), archive: docs.get(paths.archive) };
  const chainRaw = paths.chain.map(x => docs.get(x));
  const newPlanRaw = chainRaw[chainRaw.length - 1];
  const client = docData(raw.client), root = docData(raw.root), newMeso = docData(raw.newMeso), archive = docData(raw.archive);
  const newPlan = docData(newPlanRaw);
  const checks = {};

  checks.CLIENT_OWNED = !!client && client.coachId === request.coachId;
  if (!checks.CLIENT_OWNED) block('PBR_CLIENT_NOT_OWNED');
  const bound = client ? (client.activePlanId === undefined ? null : client.activePlanId) : undefined;
  checks.CLIENT_UNBOUND = bound === null;

  checks.NEW_PLAN_VALID = !!newPlan && newPlan.clientId === request.clientId && newPlan.coachId === request.coachId &&
    !newPlan.supersededBy && !newPlan.supersededAt && eligibility.isPlanStatusValid(newPlan, Object.assign({}, client || {}, { activePlanId: request.newPlanId }));
  const pidInfo = planPids(newPlan);
  checks.NEW_PLAN_PIDS_VALID = pidInfo.pids.length > 0 && pidInfo.missing === 0 && pidInfo.duplicates === 0;
  if (!checks.NEW_PLAN_VALID) block('PBR_NEW_PLAN_INVALID_OR_REPLACED');
  if (!checks.NEW_PLAN_PIDS_VALID) block('PBR_NEW_PLAN_PIDS_INVALID');

  checks.SUPERSESSION_CHAIN = chainRaw.slice(0, -1).every((d, i) => {
    const pl = docData(d);
    return !!pl && pl.clientId === request.clientId && pl.coachId === request.coachId && pl.status === 'superseded' &&
      pl.supersededBy === request.supersessionChain[i + 1];
  });
  if (!checks.SUPERSESSION_CHAIN) block('PBR_SUPERSESSION_CHAIN_INVALID');

  const alreadyRecovered = bound === request.newPlanId;
  if (bound !== null && !alreadyRecovered) block('PBR_CLIENT_BOUND_TO_OTHER_PLAN');

  checks.LOGBOOK_BOUND_TO_NEW_PLAN = !!root && !!newMeso && root.planId === request.newPlanId && newMeso.planId === request.newPlanId;
  if (!checks.LOGBOOK_BOUND_TO_NEW_PLAN) block('PBR_LOGBOOK_NOT_BOUND_TO_NEW_PLAN');
  checks.ARCHIVE_BOUND = !!archive && archive.planId === request.archivePlanId;
  if (!checks.ARCHIVE_BOUND) block('PBR_ARCHIVE_MISSING_OR_FOREIGN');

  const rootEntries = (root && root.entries) || {}, mesoEntries = (newMeso && newMeso.entries) || {}, archiveEntries = (archive && archive.entries) || {};
  checks.MIRROR_PAIR_VALID = !!root && !!newMeso && Number.isSafeInteger(root.currentWeek) && root.currentWeek === newMeso.currentWeek &&
    isDeepStrictEqual(C.stripEntryServerStamps(rootEntries), C.stripEntryServerStamps(mesoEntries)) &&
    isDeepStrictEqual(root.exerciseHistory || {}, newMeso.exerciseHistory || {}) && isDeepStrictEqual(root.exerciseUnits || {}, newMeso.exerciseUnits || {});

  const copyKeys = Object.keys(rootEntries).sort();
  const nullKeys = [], missingFromArchive = [], conflicting = [];
  for (const k of copyKeys) {
    const copy = rootEntries[k];
    if (!Object.prototype.hasOwnProperty.call(archiveEntries, k)) { missingFromArchive.push(k); continue; }
    if (copy === null && archiveEntries[k] !== null) { nullKeys.push(k); continue; }
    if (!isDeepStrictEqual(stripSts(copy), stripSts(archiveEntries[k]))) conflicting.push(k);
  }

  // Training evidence that could belong to the new plan: any execution record carrying one of its PIDs, or any
  // record the archive does not already hold. Either one means the new mesocycle may have begun: refuse.
  const newPidRecords = [rootEntries, mesoEntries].reduce((n, entries) => n + Object.entries(entries)
    .filter(([, v]) => v && typeof v === 'object' && (pidInfo.unique.has(v.prescriptionExerciseId) || pidInfo.unique.has(v.executionExerciseId))).length, 0);
  checks.NEW_PLAN_NOT_TRAINED = newPidRecords === 0 && missingFromArchive.length === 0 && conflicting.length === 0;
  checks.ARCHIVE_PRESERVES_EVERY_RECORD = missingFromArchive.length === 0 && conflicting.length === 0;
  const rootMesoDelta = Object.keys(mesoEntries).filter(k => !Object.prototype.hasOwnProperty.call(rootEntries, k));
  if (!alreadyRecovered) {
    if (!checks.MIRROR_PAIR_VALID || rootMesoDelta.length) block('PBR_ROOT_AND_MESO_DIVERGE');
    if (!checks.ARCHIVE_PRESERVES_EVERY_RECORD) block('PBR_ARCHIVE_INCOMPLETE');
    if (newPidRecords) block('PBR_NEW_PLAN_TRAINING_EVIDENCE');
  }

  // Server stamps (sts) are not part of the archive copy: keep them per key, non-sensitive, for an exact rollback.
  const rawRootEntries = rawMapFields(raw.root, 'entries'), rawMesoEntries = rawMapFields(raw.newMeso, 'entries'), rawArchiveEntries = rawMapFields(raw.archive, 'entries');
  const reconstruction = { root: reconstructionMaterial(rawRootEntries, rawArchiveEntries, nullKeys), newMeso: reconstructionMaterial(rawMesoEntries, rawArchiveEntries, nullKeys) };
  const rootRebuilt = reconstructEntries(rawArchiveEntries, reconstruction.root), mesoRebuilt = reconstructEntries(rawArchiveEntries, reconstruction.newMeso);
  checks.ROLLBACK_RECONSTRUCTIBLE = digest(rootRebuilt) === digest(rawRootEntries) && digest(mesoRebuilt) === digest(rawMesoEntries);
  if (!alreadyRecovered && !checks.ROLLBACK_RECONSTRUCTIBLE) block('PBR_ROLLBACK_NOT_RECONSTRUCTIBLE');

  // Inherited recommendations must not survive in the current logbook: only progrec/engine records of other plans.
  const inheritedRecommendations = Object.keys(rootEntries).filter(k => /^progrec_|^engine_state$/.test(k));
  const foreignProgression = PROGRESSION_STATE_FIELDS.filter(f => (root && root[f] !== undefined) || (newMeso && newMeso[f] !== undefined));
  checks.NO_FOREIGN_PROGRESSION_STATE = foreignProgression.length === 0;
  if (!alreadyRecovered && foreignProgression.length) block('PBR_FOREIGN_PROGRESSION_STATE_PRESENT');
  const unknownMesoFields = newMeso ? Object.keys(newMeso).filter(k => !LOG_DOC_FIELDS.has(k)) : [];
  const unknownRootFields = root ? Object.keys(root).filter(k => !LOG_DOC_FIELDS.has(k) && !ROOT_PRESERVED_FIELDS.has(k)) : [];
  checks.LOG_DOCUMENT_SHAPE = unknownMesoFields.length === 0 && unknownRootFields.length === 0;
  if (!checks.LOG_DOCUMENT_SHAPE) block('PBR_UNEXPECTED_LOG_FIELDS');

  // Exercise history is never rewritten. Classify its keys: PID-keyed entries bind to an exact prescription; legacy
  // name-keyed entries are only a "last load" memory for an exercise with the same name.
  const hist = (root && root.exerciseHistory) || {};
  const histKeys = Object.keys(hist);
  const newNames = new Set();
  for (const d of (newPlan && newPlan.days) || []) for (const ex of d.exercises || []) newNames.add(normName(ex.exerciseName));
  const history = {
    keys: histKeys.length,
    pidKeyed: histKeys.filter(k => k.startsWith('__pid__')).length,
    pidKeyedForNewPlan: histKeys.filter(k => k.startsWith('__pid__') && pidInfo.unique.has(k.slice(7))).length,
    nameKeyed: histKeys.filter(k => !k.startsWith('__pid__')).length,
    nameKeyedMatchingNewPlanExercise: histKeys.filter(k => !k.startsWith('__pid__') && newNames.has(normName(k))).length,
    unchangedByRecovery: true,
  };
  // A PID-keyed history entry for the new plan can only come from executing it: the mesocycle has started.
  if (!alreadyRecovered && history.pidKeyedForNewPlan > 0) block('PBR_NEW_PLAN_HISTORY_PRESENT');

  // Partial sessions remain available in the archive (never written by this action).
  const archivePartialSessions = Object.entries(archiveEntries).filter(([k, v]) => /^done_\d+_\d+$/.test(k) && v && typeof v === 'object' && v.partial === true).map(([k]) => k);

  const otherMesoPaths = paths.mesos.filter(x => x !== paths.newMeso);
  const observed = {
    clientUpdateTime: raw.client ? raw.client.updateTime : null,
    newPlanUpdateTime: newPlanRaw ? newPlanRaw.updateTime : null,
    chainUpdateTimes: Object.fromEntries(request.supersessionChain.slice(0, -1).map((id, i) => [id, chainRaw[i] ? chainRaw[i].updateTime : null])),
    rootUpdateTime: raw.root ? raw.root.updateTime : null,
    newMesoUpdateTime: raw.newMeso ? raw.newMeso.updateTime : null,
    archiveUpdateTime: raw.archive ? raw.archive.updateTime : null,
    rootEntriesSha256: digest(rawRootEntries),
    newMesoEntriesSha256: digest(rawMesoEntries),
    archiveEntriesSha256: digest(rawArchiveEntries),
    otherMesosSha256: groupDigest(docs, otherMesoPaths),
    releaseControlSha256: groupDigest(docs, [...paths.releaseControl, paths.coach]),
  };
  // Everything the recovery does not write, per written document: proven identical after the commit.
  const untouched = {
    client: untouchedDigest(raw.client, ['activePlanId']),
    root: untouchedDigest(raw.root, WRITE_MASK),
    newMeso: untouchedDigest(raw.newMeso, WRITE_MASK),
  };
  checks.ARCHIVE_IN_MESO_LISTING = paths.mesos.includes(paths.archive) && paths.mesos.includes(paths.newMeso);
  if (!checks.ARCHIVE_IN_MESO_LISTING) block('PBR_MESO_LISTING_INCONSISTENT');

  let versionMismatches = [];
  if (request.mode === 'commit' || request.expected) {
    const e = request.expected || {};
    versionMismatches = EXPECTED_KEYS.filter(k => !isDeepStrictEqual(e[k], observed[k]));
    checks.VERSIONS_MATCH_APPROVED_DRY_RUN = versionMismatches.length === 0;
    if (request.mode === 'commit' && versionMismatches.length && !alreadyRecovered) block('PBR_STATE_CHANGED_SINCE_DRY_RUN');
  }

  // Idempotency: a completed recovery is recognised and never rewritten.
  const recoveredShape = alreadyRecovered && !!root && !!newMeso && root.planId === request.newPlanId && newMeso.planId === request.newPlanId &&
    root.currentWeek === 1 && newMeso.currentWeek === 1 && Object.keys(rootEntries).length === 0 && Object.keys(mesoEntries).length === 0 &&
    checks.ARCHIVE_BOUND && checks.ARCHIVE_PRESERVES_EVERY_RECORD &&
    (!request.expected || observed.archiveEntriesSha256 === request.expected.archiveEntriesSha256);
  if (alreadyRecovered && !recoveredShape) block('PBR_CLIENT_BOUND_BUT_LOGBOOK_NOT_RECOVERED');

  const status = blockers.length ? 'BLOCKED' : recoveredShape ? 'ALREADY_RECOVERED' : 'READY';
  return {
    status, blockers, checks, observed, untouched, versionMismatches,
    preservation: {
      recordsInRoot: copyKeys.length, recordsInNewMeso: Object.keys(mesoEntries).length, recordsInArchive: Object.keys(archiveEntries).length,
      missingFromArchive: missingFromArchive.length, conflictingWithArchive: conflicting.length, archiveRicherKeys: nullKeys,
      newPlanPidRecords: newPidRecords, archivePartialSessions, inheritedRecommendationRecords: inheritedRecommendations.length,
      mesocycleCount: paths.mesos.length, otherMesocycles: otherMesoPaths.length, releaseControlDocuments: paths.releaseControl.length,
      rootPreservedFields: root ? Object.keys(root).filter(k => ROOT_PRESERVED_FIELDS.has(k)).sort() : [],
    },
    history,
    exerciseUnits: { root: Object.keys((root && root.exerciseUnits) || {}).length, newMeso: Object.keys((newMeso && newMeso.exerciseUnits) || {}).length, unchangedByRecovery: true },
    rollbackMaterial: status === 'READY' ? buildRollbackMaterial(request, raw, reconstruction, observed) : null,
  };
}

function reconstructionMaterial(rawCopy, rawArchive, nullKeys) {
  const keys = Object.keys(rawCopy).sort();
  const sts = {};
  for (const k of keys) {
    const fields = rawCopy[k] && rawCopy[k].mapValue && rawCopy[k].mapValue.fields;
    if (fields && fields.sts !== undefined) sts[k] = fields.sts;
    else if (rawArchive[k] && rawArchive[k].mapValue && rawArchive[k].mapValue.fields && rawArchive[k].mapValue.fields.sts !== undefined) sts[k] = null;
  }
  return { keys, nullKeys: nullKeys.slice().sort(), sts };
}

function reconstructEntries(rawArchive, material) {
  const out = {};
  for (const k of material.keys) {
    if (material.nullKeys.includes(k)) { out[k] = { nullValue: null }; continue; }
    const a = rawArchive[k];
    if (!a) { out[k] = { __missing: true }; continue; }
    if (!a.mapValue || !Object.prototype.hasOwnProperty.call(material.sts, k)) { out[k] = a; continue; }
    const fields = Object.assign({}, a.mapValue.fields || {});
    if (material.sts[k] === null) delete fields.sts; else fields.sts = material.sts[k];
    out[k] = { mapValue: { fields } };
  }
  return out;
}

function buildRollbackMaterial(request, raw, reconstruction, observed) {
  const pick = (d, f) => (d && d.fields && d.fields[f] !== undefined ? d.fields[f] : null);
  return {
    schema: MATERIAL_SCHEMA,
    clientId: request.clientId, coachId: request.coachId, newPlanId: request.newPlanId, archivePlanId: request.archivePlanId,
    archiveEntriesSha256: observed.archiveEntriesSha256,
    preImage: {
      client: { activePlanId: pick(raw.client, 'activePlanId') },
      root: { currentWeek: pick(raw.root, 'currentWeek'), updatedAt: pick(raw.root, 'updatedAt'), entriesSha256: observed.rootEntriesSha256 },
      newMeso: { currentWeek: pick(raw.newMeso, 'currentWeek'), updatedAt: pick(raw.newMeso, 'updatedAt'), entriesSha256: observed.newMesoEntriesSha256 },
    },
    reconstruction,
  };
}

// ── writes ─────────────────────────────────────────────────────────────────────────────────────
function recoveryWrites(db, state, request, nowMs) {
  const { paths, docs } = state;
  const empty = { mapValue: {} };
  const logFields = { entries: empty, currentWeek: { integerValue: '1' }, updatedAt: { integerValue: String(nowMs) } };
  return [
    { update: { name: db.name(paths.client), fields: { activePlanId: { stringValue: request.newPlanId } } }, updateMask: { fieldPaths: ['activePlanId'] },
      currentDocument: { updateTime: docs.get(paths.client).updateTime } },
    { update: { name: db.name(paths.root), fields: logFields }, updateMask: { fieldPaths: WRITE_MASK }, currentDocument: { updateTime: docs.get(paths.root).updateTime } },
    { update: { name: db.name(paths.newMeso), fields: logFields }, updateMask: { fieldPaths: WRITE_MASK }, currentDocument: { updateTime: docs.get(paths.newMeso).updateTime } },
  ];
}

// ── custody (pre-image encrypted to the owner's approved age recipient before any write) ───────────
function encryptPreImage(preImage, opts) {
  if (crypto.createHash('sha256').update(RECIPIENT).digest('hex') !== FINGERPRINT) throw new Error('PBR_RECIPIENT_NOT_APPROVED');
  if (!/^[1-9][0-9]*$/.test(opts.runId || '') || !SHA_RE.test(opts.codeSha || '')) throw new Error('PBR_CUSTODY_PROVENANCE_INVALID');
  fs.mkdirSync(opts.directory, { recursive: true });
  const ciphertext = path.join(opts.directory, 'pilot-binding-preimage.json.age');
  const result = (opts.spawn || spawnSync)(opts.ageBinary, ['-r', RECIPIENT, '-o', ciphertext], { input: JSON.stringify(preImage), encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0 || !fs.existsSync(ciphertext) || !fs.readFileSync(ciphertext).length) throw new Error('PBR_ENCRYPTION_FAILED');
  return { schema: 'vdsen-pilot-binding-custody-v1', status: 'ENCRYPTED', recipientSha256: FINGERPRINT,
    ciphertextSha256: crypto.createHash('sha256').update(fs.readFileSync(ciphertext)).digest('hex'), plaintextSha256: digest(preImage), runId: opts.runId, codeSha: opts.codeSha };
}

// ── recovery ───────────────────────────────────────────────────────────────────────────────────
async function runRecovery(db, request, opts = {}) {
  const commit = request.mode === 'commit';
  const now = opts.now || (() => Date.now());
  const tx = await db.beginTransaction(!commit);
  let state, evaluation;
  try {
    state = await readState(db, request, tx);
    evaluation = evaluateRecovery(state, request);
    if (!commit || evaluation.status !== 'READY') {
      await db.rollback(tx);
      return { action: ACTIONS.RECOVER, mode: request.mode, writesCommitted: 0, ...evaluation, rollbackMaterial: commit ? null : evaluation.rollbackMaterial };
    }
    assert.equal(typeof opts.custody, 'function', 'PBR_CUSTODY_REQUIRED');
    const rawPre = { client: state.docs.get(state.paths.client), root: state.docs.get(state.paths.root), newMeso: state.docs.get(state.paths.newMeso) };
    const custody = opts.custody(rawPre);
    assert.equal(custody && custody.status, 'ENCRYPTED', 'PBR_CUSTODY_NOT_SEALED');
    if (opts.beforeCommit) await opts.beforeCommit();
    const nowMs = now();
    const writes = recoveryWrites(db, state, request, nowMs);
    const result = await db.commit(tx, writes);
    const wr = Array.isArray(result.writeResults) ? result.writeResults : [];
    assert.equal(wr.length, writes.length, 'PBR_COMMIT_RESULT_INCOMPLETE');
    const postVersions = { clientUpdateTime: wr[0].updateTime, rootUpdateTime: wr[1].updateTime, newMesoUpdateTime: wr[2].updateTime };
    const post = await verifyRecovered(db, request, evaluation, nowMs, postVersions);
    const rollbackMaterial = Object.assign({}, evaluation.rollbackMaterial, { post: postVersions });
    return { action: ACTIONS.RECOVER, mode: 'commit', writesCommitted: writes.length, ...evaluation,
      status: post.status === 'VERIFIED' ? 'RECOVERED' : 'RECOVERED_VERIFICATION_FAILED', custody,
      commitTime: result.commitTime || null, post, rollbackMaterial, rollbackMaterialSha256: digest(rollbackMaterial) };
  } catch (err) {
    await db.rollback(tx);
    throw err;
  }
}

async function verifyRecovered(db, request, evaluation, nowMs, postVersions) {
  const s = await readState(db, request, null);
  const raw = (p) => s.docs.get(p);
  const d = (p) => docData(raw(p));
  const client = d(s.paths.client), root = d(s.paths.root), meso = d(s.paths.newMeso);
  const otherMesos = s.paths.mesos.filter(x => x !== s.paths.newMeso);
  const checks = {
    activePlanBound: !!client && client.activePlanId === request.newPlanId,
    planIdCoherent: !!root && !!meso && root.planId === request.newPlanId && meso.planId === request.newPlanId,
    weekOneEmpty: !!root && !!meso && root.currentWeek === 1 && meso.currentWeek === 1 && Object.keys(root.entries || {}).length === 0 && Object.keys(meso.entries || {}).length === 0,
    mirrorContract: !!root && !!meso && isDeepStrictEqual(root.exerciseHistory || {}, meso.exerciseHistory || {}) && isDeepStrictEqual(root.exerciseUnits || {}, meso.exerciseUnits || {}),
    updatedAtWritten: !!root && !!meso && root.updatedAt === nowMs && meso.updatedAt === nowMs,
    untouchedFieldsIdentical: untouchedDigest(raw(s.paths.client), ['activePlanId']) === evaluation.untouched.client &&
      untouchedDigest(raw(s.paths.root), WRITE_MASK) === evaluation.untouched.root && untouchedDigest(raw(s.paths.newMeso), WRITE_MASK) === evaluation.untouched.newMeso,
    archiveIntact: digest(rawMapFields(raw(s.paths.archive), 'entries')) === evaluation.observed.archiveEntriesSha256,
    otherMesocyclesIntact: groupDigest(s.docs, otherMesos) === evaluation.observed.otherMesosSha256,
    plansIntact: request.supersessionChain.slice(0, -1).every(id => (raw('plans/' + id) || {}).updateTime === evaluation.observed.chainUpdateTimes[id]) &&
      (raw('plans/' + request.newPlanId) || {}).updateTime === evaluation.observed.newPlanUpdateTime,
    authorizationsIntact: groupDigest(s.docs, [...s.paths.releaseControl, s.paths.coach]) === evaluation.observed.releaseControlSha256,
    versionsAreCommitVersions: (raw(s.paths.client) || {}).updateTime === postVersions.clientUpdateTime &&
      (raw(s.paths.root) || {}).updateTime === postVersions.rootUpdateTime && (raw(s.paths.newMeso) || {}).updateTime === postVersions.newMesoUpdateTime,
  };
  const status = Object.values(checks).every(Boolean) ? 'VERIFIED' : 'VERIFICATION_FAILED';
  return { status, checks };
}

// ── rollback ───────────────────────────────────────────────────────────────────────────────────
function validateMaterial(material, request) {
  assert.ok(material && material.schema === MATERIAL_SCHEMA, 'PBR_ROLLBACK_MATERIAL_INVALID');
  assert.equal(digest(material), request.materialSha256, 'PBR_ROLLBACK_MATERIAL_DIGEST_MISMATCH');
  for (const k of ['clientId', 'coachId', 'newPlanId', 'archivePlanId']) assert.equal(material[k], request[k], 'PBR_ROLLBACK_MATERIAL_SCOPE_MISMATCH');
  assert.ok(material.post && TS_RE.test(material.post.clientUpdateTime || '') && TS_RE.test(material.post.rootUpdateTime || '') && TS_RE.test(material.post.newMesoUpdateTime || ''),
    'PBR_ROLLBACK_MATERIAL_POST_STATE_MISSING');
  return material;
}

async function runRollback(db, request, material, opts = {}) {
  validateMaterial(material, request);
  const commit = request.mode === 'commit';
  const tx = await db.beginTransaction(!commit);
  try {
    const paths = { client: 'clients/' + request.clientId, root: 'logs/' + request.clientId, newMeso: 'logs/' + request.clientId + '/mesos/' + request.newPlanId,
      archive: 'logs/' + request.clientId + '/mesos/' + request.archivePlanId };
    const docs = await db.batchGet(Object.values(paths), tx);
    const client = docData(docs.get(paths.client)), root = docData(docs.get(paths.root)), meso = docData(docs.get(paths.newMeso));
    const blockers = [];
    if (!client || client.coachId !== request.coachId || client.activePlanId !== request.newPlanId) blockers.push('PBR_ROLLBACK_CLIENT_NOT_IN_RECOVERED_STATE');
    // Exact post-recovery versions prove that nothing (no set, no check-in, no plan change) was written since.
    if (!docs.get(paths.client) || docs.get(paths.client).updateTime !== material.post.clientUpdateTime) blockers.push('PBR_ROLLBACK_CLIENT_CHANGED_SINCE_RECOVERY');
    if (!docs.get(paths.root) || docs.get(paths.root).updateTime !== material.post.rootUpdateTime) blockers.push('PBR_ROLLBACK_NEW_ACTIVITY_IN_ROOT');
    if (!docs.get(paths.newMeso) || docs.get(paths.newMeso).updateTime !== material.post.newMesoUpdateTime) blockers.push('PBR_ROLLBACK_NEW_ACTIVITY_IN_MESO');
    if (!root || !meso || Object.keys(root.entries || {}).length || Object.keys(meso.entries || {}).length) blockers.push('PBR_ROLLBACK_LOGBOOK_NOT_EMPTY');
    const rawArchive = rawMapFields(docs.get(paths.archive), 'entries');
    if (digest(rawArchive) !== material.archiveEntriesSha256) blockers.push('PBR_ROLLBACK_ARCHIVE_CHANGED');
    const rootEntries = reconstructEntries(rawArchive, material.reconstruction.root), mesoEntries = reconstructEntries(rawArchive, material.reconstruction.newMeso);
    if (digest(rootEntries) !== material.preImage.root.entriesSha256 || digest(mesoEntries) !== material.preImage.newMeso.entriesSha256) blockers.push('PBR_ROLLBACK_PREIMAGE_NOT_RECONSTRUCTIBLE');
    const status = blockers.length ? 'BLOCKED' : 'READY';
    if (!commit || blockers.length) {
      await db.rollback(tx);
      return { action: ACTIONS.ROLLBACK, mode: request.mode, status, blockers, writesCommitted: 0 };
    }
    const fieldsFor = (pre, entries) => {
      const out = { entries: { mapValue: { fields: entries } } };
      if (pre.currentWeek) out.currentWeek = pre.currentWeek;
      if (pre.updatedAt) out.updatedAt = pre.updatedAt;
      return out; // a field absent from the pre-image stays in the mask and is removed again
    };
    const activePlan = material.preImage.client.activePlanId;
    const writes = [
      { update: { name: db.name(paths.client), fields: activePlan ? { activePlanId: activePlan } : {} }, updateMask: { fieldPaths: ['activePlanId'] },
        currentDocument: { updateTime: material.post.clientUpdateTime } },
      { update: { name: db.name(paths.root), fields: fieldsFor(material.preImage.root, rootEntries) }, updateMask: { fieldPaths: WRITE_MASK }, currentDocument: { updateTime: material.post.rootUpdateTime } },
      { update: { name: db.name(paths.newMeso), fields: fieldsFor(material.preImage.newMeso, mesoEntries) }, updateMask: { fieldPaths: WRITE_MASK }, currentDocument: { updateTime: material.post.newMesoUpdateTime } },
    ];
    await db.commit(tx, writes);
    const after = await db.batchGet([paths.root, paths.newMeso, paths.client], null);
    const verified = digest(rawMapFields(after.get(paths.root), 'entries')) === material.preImage.root.entriesSha256 &&
      digest(rawMapFields(after.get(paths.newMeso), 'entries')) === material.preImage.newMeso.entriesSha256 &&
      isDeepStrictEqual((after.get(paths.client).fields || {}).activePlanId || null, activePlan);
    return { action: ACTIONS.ROLLBACK, mode: 'commit', status: verified ? 'ROLLED_BACK' : 'VERIFICATION_FAILED', blockers: [], writesCommitted: writes.length };
  } catch (err) {
    await db.rollback(tx);
    throw err;
  }
}

module.exports = {
  ACTIONS, APPROVAL_ENV, REQUEST_SCHEMA, ROLLBACK_SCHEMA, MATERIAL_SCHEMA, EXPECTED_KEYS,
  canonicalJson, digest, decodeFields, createRawFirestore,
  parseRecoveryRequest, parseRollbackRequest, computeRequestDigest,
  formatApprovalToken, parseApprovalToken, resolveGovernance,
  evaluateRecovery, reconstructEntries, runRecovery, runRollback, validateMaterial, encryptPreImage,
};
