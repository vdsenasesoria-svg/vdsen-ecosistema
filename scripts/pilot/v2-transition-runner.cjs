'use strict';
// T890 — Protected V1->V2 Transition Runner, T890 Custody Adapter & Empty Logbook Initializer.
// Connects existing V2 primitives (`createV2Request`, `verifyAndUpgradeV2CoverageTransaction`,
// `executeV2RenewCohortOperation`, `rollbackV1ToV2TransitionTransaction`, `compareLogbookBaseline`,
// `validateCustodyReceipt`, `evaluateIndependentWindowInventory`, `encryptReport`) to a real
// transactional Firestore REST client and real Vercel/OIDC deployment adapters.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const C = require('../../api/_numericPilotContract.js');
const eligibility = require('../../api/_clientEligibility.js');
const { computeServedCohortDigestV2 } = require('../../api/_planActivationSync.js');
const A = require('../release/app-live.cjs');
const G = require('../release/numeric-guard.cjs');
const { verifyReviewedRollback } = require('../release/rollback-readiness.cjs');
const { encryptReport, RECIPIENT, FINGERPRINT } = require('./drift-custody.cjs');
const { protectedV2Run, DIRECT_V2 } = require('./renewal-dispatch.cjs');
const { acquireRecoveryProbeIdentity } = require('./recovery-probe-identity.cjs');
const {
  evaluateIndependentWindowInventory,
  validateCustodyReceipt,
} = require('./window-inventory-proposal.cjs');
const {
  createV2Request,
  verifyAndUpgradeV2CoverageTransaction,
  emptyV2Logbook,
  assertV2DispatchClaim,
  reconcileDirectV2Promotion,
  runProtectedV2RenewWorkflow,
  computeWindowInventoryDigest,
  retainedV2CoverageMembers,
  versionOf,
} = require('./renewal-fence-v2.cjs');
const {
  DEFAULT_PROJECT_ID,
  DEFAULT_TEAM_ID,
  EXPECTED_ALIAS,
  toFsFields,
  extractPlanPids,
  loadCommercialRoster,
  readVercelAutomationBypass,
  compareLogbookBaseline,
} = require('./numeric-cohort-ops.cjs');

assert.ok(typeof DEFAULT_PROJECT_ID === 'string' && DEFAULT_PROJECT_ID.length > 0, 'V2_RUNNER_DEFAULT_PROJECT_ID_MISSING');
assert.ok(typeof DEFAULT_TEAM_ID === 'string' && DEFAULT_TEAM_ID.length > 0, 'V2_RUNNER_DEFAULT_TEAM_ID_MISSING');
assert.ok(typeof EXPECTED_ALIAS === 'string' && EXPECTED_ALIAS.length > 0, 'V2_RUNNER_EXPECTED_ALIAS_MISSING');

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

function isValidLogMirrorPair(activePlanId, root, meso) {
  const validDoc = (d) => {
    if (!d || d.planId !== activePlanId || !Number.isSafeInteger(d.currentWeek) || d.currentWeek < 1) return false;
    return ['entries', 'exerciseHistory', 'exerciseUnits'].every(k => C.normalizeLogMap(d[k]) !== null);
  };
  if (!validDoc(root) || !validDoc(meso) || root.currentWeek !== meso.currentWeek) return false;
  return Boolean(
    isDeepStrictEqual(C.stripEntryServerStamps(C.normalizeLogMap(root.entries)), C.stripEntryServerStamps(C.normalizeLogMap(meso.entries))) &&
    ['exerciseHistory', 'exerciseUnits'].every(k => isDeepStrictEqual(C.normalizeLogMap(root[k]), C.normalizeLogMap(meso[k])))
  );
}

const FULL_UID_RE = /^[A-Za-z0-9_-]{10,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;

function stableSha256(val) {
  const norm = (v) => {
    if (v === null || v === undefined) return v;
    if (Array.isArray(v)) return v.map(norm);
    if (typeof v === 'object') {
      const out = {};
      for (const k of Object.keys(v).sort()) out[k] = norm(v[k]);
      return out;
    }
    return v;
  };
  return createHash('sha256').update(JSON.stringify(norm(val)), 'utf8').digest('hex');
}

function parseIsoTimestampToProto(iso) {
  if (typeof iso !== 'string' || !iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const match = /\.(\d+)Z$/.exec(iso);
  const frac = match ? match[1].padEnd(9, '0').slice(0, 9) : '000000000';
  return { seconds: Math.floor(ms / 1000), nanoseconds: Number(frac) };
}

function decodeFsFields(fields) {
  const out = {};
  for (const [k, val] of Object.entries(fields || {})) out[k] = fromFsValue(val);
  return out;
}

// ── Real Transactional Firestore REST Client (WIF & Emulator compatible) ───────────────────────
function createFirestoreRestTxDb(opts = {}) {
  const projectId = opts.projectId || process.env.GCP_PROJECT_ID || 'vdsen-ecosistema';
  const emulatorHost = opts.emulatorHost || process.env.FIRESTORE_EMULATOR_HOST || '';
  const fetcher = opts.fetcher || globalThis.fetch;
  const token = emulatorHost ? 'owner' : (opts.googleToken || process.env.GOOGLE_ACCESS_TOKEN || '');
  assert.ok(typeof fetcher === 'function', 'FIRESTORE_FETCH_REQUIRED');
  assert.ok(token, 'FIRESTORE_TOKEN_REQUIRED');

  const rootBase = emulatorHost
    ? `http://${emulatorHost.replace(/^https?:\/\//, '')}/v1/projects/${projectId}/databases/(default)/documents`
    : `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
  const docName = (docPath) => `projects/${projectId}/databases/(default)/documents/${docPath}`;
  const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  async function readDocRaw(docPath, txId = null) {
    if (txId) {
      const res = await fetcher(`${rootBase}:batchGet`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ transaction: txId, documents: [docName(docPath)] }),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        throw new Error(`FS_TX_GET_FAILED_${res.status}:${docPath}`);
      }
      const arr = await res.json();
      const item = Array.isArray(arr) ? arr[0] : null;
      if (!item || !item.found) {
        return { exists: false, ref: { path: docPath }, updateTime: null, data: () => undefined };
      }
      const decoded = decodeFsFields(item.found.fields || {});
      return {
        exists: true,
        ref: { path: docPath },
        updateTime: parseIsoTimestampToProto(item.found.updateTime),
        data: () => structuredClone(decoded),
      };
    }
    const res = await fetcher(`${rootBase}/${docPath}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 404) {
      return { exists: false, ref: { path: docPath }, updateTime: null, data: () => undefined };
    }
    if (!res.ok) {
      throw new Error(`FS_TX_GET_FAILED_${res.status}:${docPath}`);
    }
    const raw = await res.json();
    const decoded = decodeFsFields(raw.fields || {});
    return {
      exists: true,
      ref: { path: docPath },
      updateTime: parseIsoTimestampToProto(raw.updateTime),
      data: () => structuredClone(decoded),
    };
  }

  async function listCollection(colPath) {
    const docs = [];
    let pageToken = '';
    while (true) {
      const qs = `?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await fetcher(`${rootBase}/${colPath}${qs}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (res.status === 404) return [];
      if (!res.ok) throw new Error(`FS_LIST_FAILED_${res.status}:${colPath}`);
      const payload = await res.json();
      for (const raw of (payload.documents || [])) {
        const id = raw.name ? raw.name.split('/').pop() : null;
        docs.push({
          id,
          path: raw.name ? raw.name.split('/documents/')[1] : `${colPath}/${id}`,
          updateTime: parseIsoTimestampToProto(raw.updateTime),
          data: decodeFsFields(raw.fields || {}),
        });
      }
      if (!payload.nextPageToken) break;
      pageToken = payload.nextPageToken;
    }
    return docs;
  }

  function doc(docPath) {
    return {
      path: docPath,
      get: () => readDocRaw(docPath, null),
    };
  }

  async function runTransaction(fn) {
    const beginRes = await fetcher(`${rootBase}:beginTransaction`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ options: { readWrite: {} } }),
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    if (!beginRes.ok) throw new Error(`FS_BEGIN_TX_FAILED_${beginRes.status}`);
    const beginData = await beginRes.json();
    const txId = beginData.transaction;
    assert.ok(typeof txId === 'string' && txId.length > 0, 'FS_TX_ID_MISSING');

    const writes = [];
    const tx = {
      get: (ref) => readDocRaw(ref.path, txId),
      set: (ref, val, setOpts = {}) => {
        const write = {
          update: {
            name: docName(ref.path),
            fields: toFsFields(val),
          },
        };
        if (setOpts && Array.isArray(setOpts.mergeFields) && setOpts.mergeFields.length > 0) {
          write.updateMask = { fieldPaths: setOpts.mergeFields.slice() };
        } else if (setOpts && setOpts.merge === true) {
          write.updateMask = { fieldPaths: Object.keys(val || {}) };
        }
        writes.push(write);
      },
      create: (ref, val) => {
        writes.push({
          update: {
            name: docName(ref.path),
            fields: toFsFields(val),
          },
          currentDocument: { exists: false },
        });
      },
    };

    try {
      const result = await fn(tx);
      const commitRes = await fetcher(`${rootBase}:commit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ transaction: txId, writes }),
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      });
      if (!commitRes.ok) {
        const errBody = await commitRes.json().catch(() => ({}));
        throw new Error(`FS_COMMIT_TX_FAILED_${commitRes.status}:${String(errBody.error?.message || '').slice(0, 120)}`);
      }
      return result;
    } catch (err) {
      await fetcher(`${rootBase}:rollback`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ transaction: txId }),
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      }).catch(() => {});
      throw err;
    }
  }

  return { doc, listCollection, runTransaction };
}

// ── PR #271 Contract Empty Week-1 Logbook Initializer ──────────────────────────────────────────
async function initializeEmptyLogbooksTransaction(db, input) {
  const {
    coachId,
    cohortId,
    clientIds,
    expectedPlanIdsByUid = {},
    commercialRosterPath,
    commercialRegistry,
    listSubcollectionDocs,
    clock = Date.now,
  } = input || {};

  assert.ok(db && typeof db.runTransaction === 'function' && typeof db.doc === 'function', 'LOGBOOK_INIT_DB_REQUIRED');
  assert.ok(FULL_UID_RE.test(coachId || ''), 'LOGBOOK_INIT_COACH_INVALID');
  assert.ok(/^cohort-\d{2}$/.test(cohortId || ''), 'LOGBOOK_INIT_COHORT_INVALID');
  assert.ok(Array.isArray(clientIds) && clientIds.length >= 1 && clientIds.length <= C.COHORT_MAX_CLIENTS, 'LOGBOOK_INIT_CLIENTS_INVALID');
  assert.ok(clientIds.every(uid => FULL_UID_RE.test(uid || '')), 'LOGBOOK_INIT_FULL_UID_REQUIRED');
  assert.equal(new Set(clientIds).size, clientIds.length, 'LOGBOOK_INIT_DUPLICATE_UID');

  const roster = commercialRegistry || loadCommercialRoster(commercialRosterPath);
  for (const uid of clientIds) {
    assert.ok(!roster.inactiveSet.has(uid) && roster.activeSet.has(uid), 'LOGBOOK_INIT_CLIENT_NOT_ELIGIBLE');
  }

  const listMesos = listSubcollectionDocs || (async (uid) => {
    if (typeof db.listCollection === 'function') return db.listCollection(`logs/${uid}/mesos`);
    if (typeof db.collection === 'function') {
      const snap = await db.collection(`logs/${uid}/mesos`).get();
      return (snap.docs || []).map(d => ({ id: d.id, data: d.data() }));
    }
    throw new Error('LOGBOOK_INIT_SUBCOLLECTION_READER_REQUIRED');
  });

  const outcomes = [];
  for (const uid of clientIds) {
    const existingMesos = await listMesos(uid);
    const txRes = await db.runTransaction(async (tx) => {
      const clientRef = db.doc(`clients/${uid}`);
      const clientSnap = await tx.get(clientRef);
      const client = clientSnap && clientSnap.exists ? clientSnap.data() : null;
      assert.ok(client && client.coachId === coachId && eligibility.isClientStatusValid(client), 'LOGBOOK_INIT_CLIENT_INVALID');
      const activePlanId = client.activePlanId;
      assert.ok(typeof activePlanId === 'string' && activePlanId.trim().length > 0, 'LOGBOOK_INIT_ACTIVE_PLAN_MISSING');
      if (expectedPlanIdsByUid[uid] !== undefined) {
        assert.equal(activePlanId, expectedPlanIdsByUid[uid], 'LOGBOOK_INIT_CONCURRENT_PLAN_CHANGE');
      }

      const planRef = db.doc(`plans/${activePlanId}`);
      const rootRef = db.doc(`logs/${uid}`);
      const mesoRef = db.doc(`logs/${uid}/mesos/${activePlanId}`);
      const [planSnap, rootSnap, mesoSnap] = await Promise.all([
        tx.get(planRef), tx.get(rootRef), tx.get(mesoRef),
      ]);
      const plan = planSnap && planSnap.exists ? planSnap.data() : null;
      assert.ok(plan && plan.clientId === uid && plan.coachId === coachId && eligibility.isPlanStatusValid(plan, client), 'LOGBOOK_INIT_PLAN_INVALID');
      const extractedPids = extractPlanPids(plan);
      assert.ok(extractedPids && extractedPids.missingPidExercises === 0 && extractedPids.duplicatePidExercises === 0 && extractedPids.pids.length > 0, 'LOGBOOK_INIT_PIDS_INVALID');
      const pids = extractedPids.pids;

      const rootExists = Boolean(rootSnap && rootSnap.exists);
      const mesoExists = Boolean(mesoSnap && mesoSnap.exists);
      if (rootExists && mesoExists) {
        const root = rootSnap.data();
        const meso = mesoSnap.data();
        assert.ok(isValidLogMirrorPair(activePlanId, root, meso), 'LOGBOOK_EXISTING_INCONSISTENT_REFUSING_INIT');
        return { uidSuffix: uid.slice(-4), status: 'ALREADY_INITIALIZED_INTACT', initialized: false, pidCount: pids.length };
      }
      if (rootExists || mesoExists) {
        throw new Error('LOGBOOK_PARTIAL_EXISTS_REFUSING_EMPTY_INIT');
      }
      if (Array.isArray(existingMesos) && existingMesos.length > 0) {
        throw new Error('LOGBOOK_HISTORY_EXISTS_REFUSING_EMPTY_INIT');
      }

      const emptyPayload = emptyV2Logbook(activePlanId, clock());
      tx.create(rootRef, emptyPayload);
      tx.create(mesoRef, emptyPayload);
      return { uidSuffix: uid.slice(-4), status: 'INITIALIZED_EMPTY_WEEK1', initialized: true, pidCount: pids.length };
    });
    outcomes.push(txRes);
  }

  return {
    schema: 'vdsen-empty-logbook-init-v1',
    cohortId,
    checkedCount: outcomes.length,
    initializedCount: outcomes.filter(o => o.initialized).length,
    alreadyIntactCount: outcomes.filter(o => o.status === 'ALREADY_INITIALIZED_INTACT').length,
    outcomes,
  };
}

// ── Logbook Baseline Capture & Preservation Check ──────────────────────────────────────────────
function buildLogbookBaselineRecord(activePlanId, rootDoc, allMesos) {
  const entries = (rootDoc && rootDoc.entries && typeof rootDoc.entries === 'object') ? rootDoc.entries : {};
  const entryDigests = {};
  for (const k of Object.keys(entries).sort()) {
    entryDigests[k] = stableSha256(entries[k]);
  }
  const exHist = (rootDoc && rootDoc.exerciseHistory && typeof rootDoc.exerciseHistory === 'object')
    ? rootDoc.exerciseHistory : {};
  const histMesos = (allMesos || [])
    .filter(m => m && m.id && m.id !== activePlanId)
    .map(m => ({ mesoId: m.id, canonicalSha256: stableSha256(m.data || {}) }));

  return {
    rootLog: {
      exists: Boolean(rootDoc),
      canonicalSha256: stableSha256(rootDoc || null),
      entryDigests,
      exerciseHistoryRecordCount: Object.keys(exHist).length,
      consumptionReceiptsCount: Array.isArray(rootDoc && rootDoc.consumptionReceipts) ? rootDoc.consumptionReceipts.length : 0,
      cardioCount: Object.keys(entries).filter(k => k.includes('cardio')).length,
    },
    historicalMesos: histMesos,
  };
}

async function captureCohortLogbookBaselines(db, memberPlanMap, opts = {}) {
  const listMesos = opts.listSubcollectionDocs || (async (uid) => {
    if (typeof db.listCollection === 'function') return db.listCollection(`logs/${uid}/mesos`);
    if (typeof db.collection === 'function') {
      const snap = await db.collection(`logs/${uid}/mesos`).get();
      return (snap.docs || []).map(d => ({ id: d.id, data: d.data() }));
    }
    return [];
  });
  const out = {};
  for (const [uid, activePlanId] of Object.entries(memberPlanMap || {})) {
    const [rootSnap, mesos] = await Promise.all([db.doc(`logs/${uid}`).get(), listMesos(uid)]);
    const rootDoc = rootSnap && rootSnap.exists ? rootSnap.data() : null;
    out[uid] = buildLogbookBaselineRecord(activePlanId, rootDoc, mesos);
  }
  return out;
}

function verifyCohortLogbookPreservation(beforeMap, afterMap) {
  const results = [];
  for (const uid of Object.keys(beforeMap || {})) {
    const cmp = compareLogbookBaseline(beforeMap[uid], afterMap[uid]);
    results.push({ uidSuffix: uid.slice(-4), ...cmp });
    assert.ok(
      cmp.status === 'INTACT_UNCHANGED' || cmp.status === 'LEGITIMATE_APPEND',
      `LOGBOOK_PRESERVATION_VIOLATED:${cmp.status}`
    );
  }
  return { status: 'LOGBOOKS_PRESERVED', count: results.length, results };
}

// ── T890 Transactional Custody Receipt Acquisition ─────────────────────────────────────────────
async function acquireProtectedT890CustodyReceipt(db, input) {
  const {
    coachId,
    cohortId,
    operationId,
    generation,
    runId,
    dispatchClaim,
    codeSha,
    ageBinary = process.env.DRIFT_AGE_BINARY || 'age',
    custodyDir = path.resolve(process.env.REPORT_DIR || 'release-output/numeric-pilot', 'encrypted'),
    encryptFn = encryptReport,
    clock = Date.now,
  } = input || {};

  assert.ok(FULL_UID_RE.test(coachId || ''), 'CUSTODY_COACH_INVALID');
  assert.ok(/^cohort-\d{2}$/.test(cohortId || ''), 'CUSTODY_COHORT_INVALID');
  assert.ok(typeof operationId === 'string' && operationId.length > 0, 'CUSTODY_OP_INVALID');
  assert.ok(Number.isSafeInteger(generation) && generation >= 1, 'CUSTODY_GENERATION_INVALID');

  const txSnapshot = await db.runTransaction(async (tx) => {
    const numSnap = await tx.get(db.doc(`releaseControl/numericPilot_cohort_${cohortId}`));
    const relSnap = await tx.get(db.doc(`releaseControl/autonomousProgression_cohort_${cohortId}`));
    const coachSnap = await tx.get(db.doc(`coaches/${coachId}`));
    const opSnap = await tx.get(db.doc(`releaseControl/numericPilot/operations/${operationId}`));

    const numDoc = numSnap && numSnap.exists ? numSnap.data() : null;
    const relDoc = relSnap && relSnap.exists ? relSnap.data() : null;
    const coachDoc = coachSnap && coachSnap.exists ? coachSnap.data() : null;
    const opDoc = opSnap && opSnap.exists ? opSnap.data() : null;
    const expectedDocVersion = versionOf(numSnap);
    assert.ok(numDoc && relDoc && coachDoc && opDoc, 'CUSTODY_TX_DOCS_MISSING');
    if (opDoc.dispatchSource === DIRECT_V2) {
      const lock = await tx.get(db.doc('releaseControl/numericPilotGlobalLock'));
      assert.ok(opDoc.status === 'REQUESTED' && lock.exists && lock.data()?.status === 'REQUESTED', 'V2_COVERAGE_LOCK_INVALID');
      await assertV2DispatchClaim(db, tx, opDoc, lock.data(), dispatchClaim, clock());
    }
    assert.ok(typeof expectedDocVersion === 'string' && /^\d+:\d{9}$/.test(expectedDocVersion), 'CUSTODY_SNAPSHOT_VERSION_MISSING');

    const observedWindowIds = Object.keys((numDoc.windows && typeof numDoc.windows === 'object') ? numDoc.windows : {}).sort();
    const releaseMembers = Array.isArray(relDoc.clientIds) ? relDoc.clientIds.slice() : [];
    const cc = coachDoc.autoApplyCanary && coachDoc.autoApplyCanary.cohorts && coachDoc.autoApplyCanary.cohorts[cohortId];
    const coachMembers = (cc && Array.isArray(cc.clientIds)) ? cc.clientIds.slice() : [];

    return {
      expectedDocVersion,
      observedWindowIds,
      releaseMembers,
      coachMembers,
      v2ScopeMembers: retainedV2CoverageMembers(opDoc, numDoc, observedWindowIds),
    };
  });

  const scope = { bindingVersion: 2, coachId, cohortId, operationId, fenceGeneration: generation };
  const independentSource = {
    acquiredUnderTransaction: true,
    derivedFromKnownMembersOnly: false,
    kind: 'FIRESTORE_TX_SNAPSHOT',
    snapshotVersion: txSnapshot.expectedDocVersion,
  };
  const evaluation = evaluateIndependentWindowInventory({
    scope,
    independentSource,
    observedWindowIds: txSnapshot.observedWindowIds,
    releaseMembers: txSnapshot.releaseMembers,
    coachMembers: txSnapshot.coachMembers,
    v2ScopeMembers: txSnapshot.v2ScopeMembers,
  });
  assert.equal(evaluation.status, 'EXACT_MATCH_UNATTESTED', 'V2_COVERAGE_MEMBERSHIP_MISMATCH');

  const reportPayload = {
    schema: 'vdsen-t890-v2-custody-payload-v1',
    coverageStatus: 'COMPLETE',
    cohortId,
    operationId,
    fenceGeneration: generation,
    snapshotVersion: txSnapshot.expectedDocVersion,
    windowsDigest: evaluation.proposal.digest,
    memberCount: txSnapshot.observedWindowIds.length,
    capturedAt: new Date(clock()).toISOString(),
  };
  const custodyEvidence = encryptFn(reportPayload, {
    recipient: RECIPIENT,
    directory: custodyDir,
    ageBinary,
    runId: String(runId || '1'),
    codeSha: String(codeSha || '0'.repeat(40)),
  });
  assert.ok(custodyEvidence && SHA256_RE.test(custodyEvidence.ciphertextSha256 || ''), 'T890_CUSTODY_DIGEST_INVALID');

  const custodyReceipt = {
    schema: 't890-encrypted-custody-receipt-v1',
    acquiredUnderTransaction: true,
    source: 'T890_PROTECTED_DIAGNOSTIC',
    simulated: false,
    admissibleAsProductionEvidence: true,
    coachId,
    cohortId,
    operationId,
    snapshotVersion: txSnapshot.expectedDocVersion,
    windowsDigest: evaluation.proposal.digest,
    ciphertextSha256: custodyEvidence.ciphertextSha256,
    recipientFingerprint: FINGERPRINT,
    artifactPath: path.join(custodyDir, 'scoped-plan-drift.json.age'),
    createdAt: new Date(clock()).toISOString(),
  };
  validateCustodyReceipt(custodyReceipt, {
    coachId,
    cohortId,
    operationId,
    expectedDocVersion: txSnapshot.expectedDocVersion,
    windowsDigest: evaluation.proposal.digest,
    allowSimulated: false,
  });

  return {
    custodyReceipt,
    custodyEvidence,
    expectedDocVersion: txSnapshot.expectedDocVersion,
    observedWindowIds: txSnapshot.observedWindowIds,
    evaluation,
    independentSource,
  };
}

async function certifyProtectedV2RenewalCoverage(db, input) {
  assert.ok(input.env?.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true', 'V2_PROTECTED_WORKFLOW_DISABLED');
  const custody = await acquireProtectedT890CustodyReceipt(db, input);
  // Requests without a committed activation keep the legacy requirement for pre-existing EXACT evidence.
  const verified = input.activation && await verifyAndUpgradeV2CoverageTransaction(db, { ...input,
    expectedDocVersion: custody.expectedDocVersion, custodyReceipt: custody.custodyReceipt,
  });
  return {
    schema: 'vdsen-exact-coverage-evidence-v1', writerParityVerified: true,
    ...(verified?.transitionFromV1 ? { transitionMode: 'V1_TO_V2_ATOMIC' } : {}),
    independentSource: custody.independentSource, custodyReceipt: custody.custodyReceipt,
  };
}

// ── Real Vercel / OIDC Deployment Adapters for V2 Transitions ──────────────────────────────────
function compactV2ShardWindow(w) {
  assert.ok(w && typeof w === 'object' && !Array.isArray(w), 'V2_SHARD_WINDOW_INVALID');
  return {
    schema: w.schema,
    mode: w.mode,
    bindingVersion: w.bindingVersion,
    uid: w.uid,
    coachId: w.coachId,
    planId: w.planId,
    cohortId: w.cohortId,
    planVersion: w.planVersion,
    planContentHash: w.planContentHash,
    pidsHash: w.pidsHash,
    pidCount: w.pidCount,
    fenceGeneration: w.fenceGeneration,
    operationId: w.operationId,
    runtimeSha: w.runtimeSha,
    startsAt: w.startsAt,
    expiresAt: w.expiresAt,
  };
}

function buildV2CohortEnvShards(windows, extraOpenWindows = []) {
  const combined = [...(Array.isArray(windows) ? windows : []), ...(Array.isArray(extraOpenWindows) ? extraOpenWindows : [])]
    .map(compactV2ShardWindow);
  const shards = [];
  let idx = 1;
  let current = [];
  const flush = () => {
    if (current.length === 0) return;
    assert.ok(idx <= 20, 'COHORT_ENV_SHARD_CAP_EXCEEDED_20');
    const json = JSON.stringify(current);
    const bytes = Buffer.byteLength(json, 'utf8');
    assert.ok(bytes < 4000, `COHORT_ENV_SHARD_EXCEEDS_4KB:VDSEN_NUMERIC_COHORT_${idx}`);
    shards.push({ name: `VDSEN_NUMERIC_COHORT_${idx++}`, json });
    current = [];
  };
  for (const w of combined) {
    const candidate = [...current, w];
    const candidateBytes = Buffer.byteLength(JSON.stringify(candidate), 'utf8');
    if (current.length >= 5 || (current.length > 0 && candidateBytes >= 3900)) {
      flush();
    }
    current.push(w);
  }
  flush();
  return shards;
}

function createProtectedV2DeploymentAdapters(opts = {}) {
  const env = opts.env || process.env;
  const db = opts.db;
  const vercelToken = opts.vercelToken || env.VERCEL_TOKEN || '';
  const statePath = opts.statePath || '.release/vdsen-client.json';
  const readState = () => (opts.state || JSON.parse(fs.readFileSync(statePath, 'utf8')));
  const fetcher = opts.fetcher || globalThis.fetch;

  async function checkNumericGuardDisarmed() {
    if (opts.io && typeof opts.io.checkNumericGuardDisarmed === 'function') {
      return opts.io.checkNumericGuardDisarmed();
    }
    assert.ok(vercelToken, 'VERCEL_TOKEN_REQUIRED');
    const url = `https://api.vercel.com/v9/projects/${DEFAULT_PROJECT_ID}/env?decrypt=false&teamId=${DEFAULT_TEAM_ID}`;
    const res = await fetcher(url, { headers: { authorization: `Bearer ${vercelToken}` }, redirect: 'error', signal: AbortSignal.timeout(30000) });
    assert.equal(res.status, 200, `VERCEL_ENV_READ_FAILED_${res.status}`);
    const payload = await res.json();
    const guard = G.evaluateProductionEnv(payload.envs || [], { project: DEFAULT_PROJECT_ID, team: DEFAULT_TEAM_ID });
    assert.equal(guard.status, 'DISARMED', 'PROJECT_NUMERIC_GUARD_NOT_DISARMED');
    return guard;
  }

  async function rollbackTarget(state, deploymentId) {
    assert.match(deploymentId || '', /^dpl_[A-Za-z0-9]+$/, 'V2_ROLLBACK_PROVENANCE_REQUIRED');
    const deployment = await A.deployment(state, deploymentId);
    const sha = deployment.meta?.githubCommitSha;
    assert.ok((deployment.id || deployment.uid) === deploymentId && deployment.projectId === DEFAULT_PROJECT_ID &&
      (deployment.teamId || deployment.ownerId) === DEFAULT_TEAM_ID && deployment.target === 'production' &&
      deployment.readyState === 'READY' && /^[a-f0-9]{40}$/.test(sha || ''), 'V2_ROLLBACK_PROVENANCE_REQUIRED');
    return sha;
  }

  async function buildCandidate({ operation, windows, verifyWorker }) {
    await checkNumericGuardDisarmed();
    if (opts.io && typeof opts.io.buildCandidate === 'function') {
      return opts.io.buildCandidate({ operation, windows });
    }
    const s = readState();
    const previousDeploymentId = await A.currentApp(s);
    const previousRuntimeSha = await rollbackTarget(s, previousDeploymentId);
    if (opts.expectedLiveDeployment) assert.equal(previousDeploymentId, opts.expectedLiveDeployment, 'V2_RENEWAL_ALIAS_CHANGED');
    const extraOpenWindows = [];
    if (db && typeof db.doc === 'function') {
      for (let i = 1; i <= 10; i++) {
        const otherCohortId = `cohort-${String(i).padStart(2, '0')}`;
        if (otherCohortId === operation.cohortId) continue;
        const otherSnap = await db.doc(`releaseControl/numericPilot_cohort_${otherCohortId}`).get();
        const otherDoc = otherSnap && otherSnap.exists ? otherSnap.data() : null;
        if (otherDoc && otherDoc.enabled === true && otherDoc.windows && typeof otherDoc.windows === 'object') {
          extraOpenWindows.push(...Object.values(otherDoc.windows));
        }
      }
    }
    const shards = buildV2CohortEnvShards(windows, extraOpenWindows);
    const tmpRoot = path.resolve(env.RUNNER_TEMP || require('node:os').tmpdir());
    const dest = path.resolve(tmpRoot, `vdsen-v2-${operation.cohortId}-${Date.now()}`);
    await verifyWorker();
    A.exportCandidateTree(operation.runtimeSha, dest);
    A.verifyExportedTree(operation.runtimeSha, dest, A.servedSurface());
    const args = [
      'deploy', '--prod', '--skip-domain', '--yes',
      '-e', 'AUTONOMOUS_PROGRESSION_ENABLED=true',
      '-e', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED=true',
      '-e', 'VDSEN_NUMERIC_PILOT_ENABLED=true',
      '-e', `VDSEN_NUMERIC_PILOT_RUNTIME_SHA=${operation.runtimeSha}`,
      '-m', `githubCommitSha=${operation.runtimeSha}`,
      '-m', `vdsenPilotOperation=${operation.operationId}`,
      '-m', `vdsenCohortId=${operation.cohortId}`,
    ];
    for (const sh of shards) args.push('-e', `${sh.name}=${sh.json}`);
    await verifyWorker();
    const r = await A.runVercelCli(args, dest, { VERCEL_ORG_ID: DEFAULT_TEAM_ID, VERCEL_PROJECT_ID: DEFAULT_PROJECT_ID });
    assert.equal(r.code, 0, 'V2_STAGE_DEPLOY_FAILED: ' + A.diagnosticLines(r.out, r.err));
    const match = (`${r.out}\n${r.err}`).match(/https:\/\/([A-Za-z0-9.-]+\.vercel\.app)/);
    assert.ok(match, 'V2_STAGE_URL_MISSING');
    const staged = await A.deployment(s, match[1]);
    await checkNumericGuardDisarmed();
    return { deploymentId: staged.id || staged.uid, deploymentUrl: staged.url || match[1], previousDeploymentId, previousRuntimeSha };
  }

  async function probeCandidate({ deploymentId, deploymentUrl, cohortId, windows }) {
    if (opts.io && typeof opts.io.probeCandidate === 'function') {
      return opts.io.probeCandidate({ deploymentId, deploymentUrl, cohortId, windows });
    }
    const s = readState();
    const d = await A.deployment(s, deploymentId);
    assert.equal(d.readyState, 'READY', 'V2_PROBE_DEPLOYMENT_NOT_READY');
    assert.equal(d.target, 'production', 'V2_PROBE_NOT_PRODUCTION');
    const host = deploymentUrl || d.url;
    assert.ok(/^[a-z0-9-]+\.vercel\.app$/i.test(host || '') && host.toLowerCase() !== EXPECTED_ALIAS, 'V2_PROBE_HOST_INVALID');
    const idToken = await acquireRecoveryProbeIdentity(env, deploymentId, fetcher);
    const bypass = await readVercelAutomationBypass(vercelToken, fetcher);
    const headers = { authorization: `Bearer ${idToken}` };
    if (bypass && bypass.secret) headers['x-vercel-protection-bypass'] = bypass.secret;
    const probeUrl = `https://${host}/api/autonomous-progression-trigger?check=cohort-shard&auth=workflow-oidc&cohortId=${encodeURIComponent(cohortId)}`;
    const res = await fetcher(probeUrl, { headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) });
    assert.equal(res.status, 200, `V2_PROBE_HTTP_${res.status}`);
    const parsed = await res.json();
    assert.equal(parsed.schema, 'vdsen-served-cohort-probe-v1', 'V2_PROBE_SCHEMA_MISMATCH');
    assert.equal(parsed.deploymentId, deploymentId, 'V2_PROBE_DEPLOYMENT_MISMATCH');
    assert.equal(parsed.cohortId, cohortId, 'V2_PROBE_COHORT_MISMATCH');
    assert.equal(parsed.bindingVersion, 2, 'V2_PROBE_VERSION_MISMATCH');
    assert.equal(parsed.v2ContractConsistent, true, 'V2_PROBE_CONTRACT_INCONSISTENT');
    assert.equal(parsed.windowCount, windows.length, 'V2_PROBE_COUNT_MISMATCH');
    assert.equal(parsed.v2WindowsDigest, computeServedCohortDigestV2(windows), 'V2_PROBE_DIGEST_MISMATCH');
    return parsed;
  }

  async function requestPromotion(state, deploymentId, verifyWorker) {
    await verifyWorker();
    // A lost response can follow a successful alias change. Submit once
    // and let the durable promotion record drive reconciliation.
    const url = A.vercelUrl(state, '/v10/projects/' + encodeURIComponent(state.production_project) +
      '/promote/' + encodeURIComponent(deploymentId));
    const response = await fetcher(url, { method: 'POST', headers: { authorization: 'Bearer ' + vercelToken },
      redirect: 'error', signal: AbortSignal.timeout(30000) });
    assert.ok(response.ok, 'V2_PROMOTE_HTTP_' + response.status);
  }

  async function promoteDeployment({ deploymentId, previousDeploymentId, operationId, cohortId, runtimeSha, verifyWorker }) {
    await checkNumericGuardDisarmed();
    if (opts.io && typeof opts.io.promoteDeployment === 'function') {
      return opts.io.promoteDeployment({ deploymentId, previousDeploymentId, operationId, cohortId, runtimeSha, verifyWorker });
    }
    const s = readState();
    assert.equal(await A.currentApp(s), previousDeploymentId, 'V2_RENEWAL_ALIAS_CHANGED');
    await requestPromotion(s, deploymentId, verifyWorker);
    assert.ok(await A.awaitApp(s, deploymentId), 'V2_PROMOTE_ALIAS_MISMATCH');
    const verifiedPaths = await A.verifyPublicBytes(s, runtimeSha, A.servedSurface());
    assert.equal(await A.currentApp(s), deploymentId, 'V2_PROMOTE_ALIAS_MISMATCH');
    await checkNumericGuardDisarmed();
    return { promoted: true, productionAliasDeploymentId: deploymentId, verifiedPublicPaths: verifiedPaths.length };
  }

  async function revertAlias({ previousDeploymentId, candidateDeploymentId, previousRuntimeSha, verifyRollbackWorker }) {
    if (opts.io && typeof opts.io.revertAlias === 'function') {
      return opts.io.revertAlias({ previousDeploymentId, candidateDeploymentId, previousRuntimeSha, verifyRollbackWorker });
    }
    const s = readState();
    assert.equal(await rollbackTarget(s, previousDeploymentId), previousRuntimeSha, 'V2_ROLLBACK_PROVENANCE_CHANGED');
    const liveId = await A.currentApp(s);
    if (liveId !== candidateDeploymentId && liveId !== previousDeploymentId) return { skipped: true, liveId };
    // An unchanged read is not an acknowledgment that the original POST failed.
    // Verify an explicit compensation to the exact captured rollback target.
    await verifyRollbackWorker();
    await A.revertApp(s, previousDeploymentId, {
      promote: (state, deploymentId) => requestPromotion(state, deploymentId, verifyRollbackWorker),
    });
    assert.equal(await A.currentApp(s), previousDeploymentId, 'V2_REVERT_ALIAS_MISMATCH');
    return { restored: true, deploymentId: previousDeploymentId };
  }

  return { checkNumericGuardDisarmed, buildCandidate, probeCandidate, promoteDeployment, revertAlias };
}

// ── End-to-End Protected V1->V2 Transition Orchestrator ────────────────────────────────────────
async function executeProtectedV1ToV2Transition(opts = {}) {
  const env = opts.env || process.env;
  assert.equal(env.VDSEN_V2_PROTECTED_RENEWAL_ENABLED === 'true', true, 'V2_PROTECTED_WORKFLOW_DISABLED');

  const {
    db,
    coachId,
    cohortId,
    operationId,
    runtimeSha,
    startsAt,
    expiresAt,
    allowEmptyLogbookInit = false,
    commercialRosterPath,
    commercialRegistry,
    listSubcollectionDocs,
    runId = env.GITHUB_RUN_ID || '1',
    ageBinary = env.DRIFT_AGE_BINARY || 'age',
    custodyDir = path.resolve(env.REPORT_DIR || 'release-output/numeric-pilot', 'encrypted'),
    encryptFn = encryptReport,
    verifyRollback,
    outFile,
    clock = Date.now,
  } = opts || {};

  assert.ok(db && typeof db.runTransaction === 'function' && typeof db.doc === 'function', 'V2_TRANSITION_DB_REQUIRED');
  assert.ok(FULL_UID_RE.test(coachId || ''), 'V2_TRANSITION_COACH_INVALID');
  assert.ok(/^cohort-\d{2}$/.test(cohortId || ''), 'V2_TRANSITION_COHORT_INVALID');
  assert.ok(/^[A-Za-z0-9_-]{8,80}$/.test(operationId || ''), 'V2_TRANSITION_OP_INVALID');
  assert.match(runtimeSha || '', /^[a-f0-9]{40}$/, 'V2_TRANSITION_RUNTIME_SHA_INVALID');

  const directExecution = protectedV2Run(env);
  assert.equal(runId, directExecution.runId, 'V2_DIRECT_WORKFLOW_REQUIRED');
  const adapters = createProtectedV2DeploymentAdapters({ env, db, vercelToken: opts.vercelToken || env.VERCEL_TOKEN, state: opts.state, fetcher: opts.fetcher, io: opts.io });
  const opRef = db.doc('releaseControl/numericPilot/operations/' + operationId);
  const existing = await opRef.get();
  if (existing.exists) {
    // A fresh protected dispatch of the exact same operation is recovery-only.
    // Inspect the durable record before the V1-only preconditions (rearm may
    // already have committed). It can never build or promote again.
    return reconcileDirectV2Promotion({ env, db, coachId, cohortId, operationId, runtimeSha,
      readGitHub: opts.readGitHub, revertAlias: adapters.revertAlias, clock });
  }
  const numericGuardBefore = await adapters.checkNumericGuardDisarmed();
  if (typeof verifyRollback === 'function') {
    const rb = await verifyRollback();
    assert.equal(rb && rb.status, 'PASS', 'REVIEWED_ROLLBACK_NOT_READY');
  } else if ((opts.vercelToken || env.VERCEL_TOKEN) && !opts.skipRollbackCheckForUnitTest) {
    const s = opts.state || JSON.parse(fs.readFileSync('.release/vdsen-client.json', 'utf8'));
    const rb = await verifyReviewedRollback(s, opts.vercelToken || env.VERCEL_TOKEN);
    assert.equal(rb.status, 'PASS', `REVIEWED_ROLLBACK_NOT_READY:${rb.code || 'FAIL'}`);
  }

  const roster = commercialRegistry || loadCommercialRoster(commercialRosterPath);
  const [preNumSnap, preRelSnap, preCoachSnap] = await Promise.all([
    db.doc(`releaseControl/numericPilot_cohort_${cohortId}`).get(),
    db.doc(`releaseControl/autonomousProgression_cohort_${cohortId}`).get(),
    db.doc(`coaches/${coachId}`).get(),
  ]);
  const preNumDoc = preNumSnap.exists ? preNumSnap.data() : null;
  const preRelDoc = preRelSnap.exists ? preRelSnap.data() : null;
  const preCoachDoc = preCoachSnap.exists ? preCoachSnap.data() : null;
  assert.ok(preNumDoc && preRelDoc && preCoachDoc, 'V2_TRANSITION_COHORT_DOCS_MISSING');
  assert.ok(preNumDoc.enabled === false && preRelDoc.enabled === false, 'V2_TRANSITION_REQUIRES_CLOSED_FENCES');
  assert.ok(!preNumDoc.bindingVersion || preNumDoc.bindingVersion === 1, 'V2_TRANSITION_ALREADY_V2');
  const rawMemberIds = Array.isArray(preRelDoc.clientIds) ? preRelDoc.clientIds.slice() : [];
  assert.ok(rawMemberIds.length >= 1 && rawMemberIds.length <= C.COHORT_MAX_CLIENTS, 'V2_TRANSITION_MEMBERS_INVALID');

  const members = [];
  const memberIds = [];
  const prunedMissingClientIds = [];
  const memberPlanMap = {};
  for (const uid of rawMemberIds) {
    assert.ok(FULL_UID_RE.test(uid), 'V2_TRANSITION_ELIGIBILITY_FAILED');
    const cSnap = await db.doc(`clients/${uid}`).get();
    if (!cSnap.exists) {
      prunedMissingClientIds.push(uid);
      continue;
    }
    assert.ok(!roster.inactiveSet.has(uid) && roster.activeSet.has(uid), 'V2_TRANSITION_ELIGIBILITY_FAILED');
    const c = cSnap.data();
    assert.ok(c && c.coachId === coachId && eligibility.isClientStatusValid(c), 'V2_TRANSITION_CLIENT_INVALID');
    const pSnap = await db.doc(`plans/${c.activePlanId}`).get();
    const p = pSnap.exists ? pSnap.data() : null;
    assert.ok(p && p.clientId === uid && p.coachId === coachId && eligibility.isPlanStatusValid(p, c), 'V2_TRANSITION_PLAN_INVALID');
    const extractedPids = extractPlanPids(p);
    assert.ok(extractedPids && extractedPids.missingPidExercises === 0 && extractedPids.duplicatePidExercises === 0 && extractedPids.pids.length > 0, 'V2_TRANSITION_PIDS_INVALID');
    const pids = extractedPids.pids;
    memberIds.push(uid);
    members.push({ uid, pids });
    memberPlanMap[uid] = c.activePlanId;
  }
  assert.ok(memberIds.length >= 1, 'V2_TRANSITION_NO_ACTIVE_MEMBERS');

  const baselinesBefore = await captureCohortLogbookBaselines(db, memberPlanMap, { listSubcollectionDocs });
  const virginLogbooks = allowEmptyLogbookInit ? Object.fromEntries(memberIds
    .filter(uid => baselinesBefore[uid]?.rootLog.exists === false && baselinesBefore[uid].historicalMesos.length === 0)
    .map(uid => [uid, memberPlanMap[uid]])) : {};

  const req = await createV2Request(db, {
    coachId, cohortId, operationId, members, prunedMissingClientIds, runtimeSha, startsAt, expiresAt, acquireLock: true,
    directExecution, virginLogbooks, clock,
  });
  assert.ok(req.dispatchClaim, 'DISPATCH_CLAIM_REQUIRED');
  const initialized = new Set(req.initializedLogbookUids);
  const outcomes = members.filter(({ uid }) => Object.hasOwn(virginLogbooks, uid)).map(({ uid, pids }) => ({
    uidSuffix: uid.slice(-4), status: initialized.has(uid) ? 'INITIALIZED_EMPTY_WEEK1' : 'ALREADY_INITIALIZED_INTACT',
    initialized: initialized.has(uid), pidCount: pids.length,
  }));
  const emptyInitResult = outcomes.length === 0 ? null : { schema: 'vdsen-empty-logbook-init-v1', cohortId,
    checkedCount: outcomes.length, initializedCount: initialized.size, alreadyIntactCount: outcomes.length - initialized.size, outcomes };
  const baselinesAfterInit = await captureCohortLogbookBaselines(db, memberPlanMap, { listSubcollectionDocs });
  verifyCohortLogbookPreservation(baselinesBefore, baselinesAfterInit);
  const generation = req.fenceGeneration;

  const custody = await acquireProtectedT890CustodyReceipt(db, {
    coachId, cohortId, operationId, generation, runId, dispatchClaim: req.dispatchClaim,
    codeSha: runtimeSha, ageBinary, custodyDir, encryptFn, clock,
  });

  await verifyAndUpgradeV2CoverageTransaction(db, {
    coachId,
    cohortId,
    operationId,
    dispatchClaim: req.dispatchClaim,
    expectedDocVersion: custody.expectedDocVersion,
    custodyReceipt: custody.custodyReceipt,
    independentSource: custody.independentSource,
    observedWindowIds: custody.observedWindowIds,
    clock,
  });

  const coverageEvidence = {
    schema: 'vdsen-exact-coverage-evidence-v1',
    writerParityVerified: true,
    transitionMode: 'V1_TO_V2_ATOMIC',
    independentSource: custody.independentSource,
    custodyReceipt: custody.custodyReceipt,
  };

  let execResult;
  try {
    execResult = await runProtectedV2RenewWorkflow({
      env,
      db,
      coachId,
      cohortId,
      operationId,
      generation,
      coverageEvidence,
      dispatchClaim: req.dispatchClaim,
      buildCandidate: adapters.buildCandidate,
      probeCandidate: (p) => adapters.probeCandidate(p),
      promoteDeployment: adapters.promoteDeployment,
      revertAlias: adapters.revertAlias,
      verifyBeforeFinalize: adapters.checkNumericGuardDisarmed,
      clock,
    });
  } catch (err) {
    const baselinesOnFail = await captureCohortLogbookBaselines(db, memberPlanMap, { listSubcollectionDocs });
    verifyCohortLogbookPreservation(baselinesBefore, baselinesOnFail);
    throw err;
  }

  const baselinesAfter = await captureCohortLogbookBaselines(db, memberPlanMap, { listSubcollectionDocs });
  const logbookPreservation = verifyCohortLogbookPreservation(baselinesBefore, baselinesAfter);

  const [postNumSnap, postRelSnap, postOpSnap, postLockSnap] = await Promise.all([
    db.doc(`releaseControl/numericPilot_cohort_${cohortId}`).get(),
    db.doc(`releaseControl/autonomousProgression_cohort_${cohortId}`).get(),
    db.doc(`releaseControl/numericPilot/operations/${operationId}`).get(),
    db.doc('releaseControl/numericPilotGlobalLock').get(),
  ]);
  const postNum = postNumSnap.data();
  const postRel = postRelSnap.data();
  const postOp = postOpSnap.data();
  const postLock = postLockSnap.data();

  assert.equal(postNum.bindingVersion, 2, 'POST_VERIFY_BINDING_VERSION_NOT_2');
  assert.equal(postNum.enabled, true, 'POST_VERIFY_NUM_FENCE_NOT_ENABLED');
  assert.equal(postRel.enabled, true, 'POST_VERIFY_REL_FENCE_NOT_ENABLED');
  assert.ok(postNum.windowInventory && postNum.windowInventory.schema === 'vdsen-window-inventory-v1', 'POST_VERIFY_INVENTORY_MISSING');
  assert.equal(postNum.windowInventory.digest, computeWindowInventoryDigest({ coachId, cohortId, operationId, fenceGeneration: generation }, memberIds.slice().sort()), 'POST_VERIFY_INVENTORY_DIGEST_MISMATCH');
  assert.equal(postOp.renewalStatus, 'RENEWED_VERIFIED', 'POST_VERIFY_OP_NOT_VERIFIED');
  assert.equal(postLock.activeOperationId, null, 'POST_VERIFY_LOCK_NOT_RELEASED');

  const numericGuardAfter = await adapters.checkNumericGuardDisarmed();
  const report = {
    schema: 'vdsen-v1-to-v2-transition-report-v1',
    status: 'V1_TO_V2_TRANSITION_PASS',
    cohortId,
    operationId,
    fenceGeneration: generation,
    bindingVersion: 2,
    memberCount: memberIds.length,
    prunedMissingClientCount: prunedMissingClientIds.length,
    prunedMissingClientSuffixes: prunedMissingClientIds.map(u => u.slice(-4)),
    totalPids: members.reduce((s, m) => s + m.pids.length, 0),
    deploymentId: execResult.deploymentId,
    runtimeSha,
    windowInventoryDigest: postNum.windowInventory.digest,
    custodyCiphertextSha256: custody.custodyEvidence.ciphertextSha256,
    emptyLogbookInit: emptyInitResult,
    logbookPreservation,
    numericGuardBefore: numericGuardBefore.status,
    numericGuardAfter: numericGuardAfter.status,
    completedAt: new Date(clock()).toISOString(),
  };

  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

module.exports = {
  createFirestoreRestTxDb,
  initializeEmptyLogbooksTransaction,
  captureCohortLogbookBaselines,
  verifyCohortLogbookPreservation,
  acquireProtectedT890CustodyReceipt,
  certifyProtectedV2RenewalCoverage,
  createProtectedV2DeploymentAdapters,
  executeProtectedV1ToV2Transition,
  compactV2ShardWindow,
  buildV2CohortEnvShards,
};
