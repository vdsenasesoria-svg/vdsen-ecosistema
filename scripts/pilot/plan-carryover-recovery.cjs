'use strict';
// T894: protected removal of records carried over from the predecessor plan into the active plan's logbook.
//
// Incident shape this action repairs (and only this shape):
//   clients/{uid}.activePlanId is the new plan, logs/{uid} and logs/{uid}/mesos/{planId} are bound to it, but both
//   hold entries of the previous mesocycle, each one still preserved in logs/{uid}/mesos/{archivePlanId}.
//
// An entry is carried over only when the archive holds the identical raw value (server stamp aside) AND it is either
// an execution record the active plan does not prescribe, or a session mark (done / postsession / progrec) of a
// session with no record of the active plan. A foreign record the archive does not preserve blocks the whole run.
//
// One Firestore transaction, raw REST values (no type is re-encoded). It writes `entries` and `updatedAt` of the two
// logbook documents plus one receipt holding the removed raw values, from which the restore action puts them back.
// The archive, plans, client, history and every releaseControl control document are only read.

const assert = require('node:assert/strict');
const PBR = require('./pilot-binding-recovery.cjs');
const C = require('../../api/_numericPilotContract.js');
const { extractPlanExecutionPids } = require('./operational-source-migration.cjs');

const ACTIONS = Object.freeze({ REMOVE: 'remove-plan-carryover', RESTORE: 'restore-plan-carryover' });
const REQUEST_SCHEMA = 'vdsen-plan-carryover-request-v1';
const RECEIPT_SCHEMA = 'vdsen-plan-carryover-receipt-v1';
const RECEIPTS = 'releaseControl/numericPilot/carryoverRecoveries/';
const ID_RE = /^[A-Za-z0-9_-]{3,128}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const MARK_RE = /^(?:done|postsession|progrec)_(\d+)_(\d+)$/;

function parseRequest(json, action) {
  let r;
  try { r = typeof json === 'string' ? JSON.parse(json) : json; } catch (_) { throw new Error('CARRYOVER_REQUEST_INVALID_JSON'); }
  assert.ok(Object.values(ACTIONS).includes(action), 'CARRYOVER_ACTION_UNKNOWN');
  assert.ok(r && typeof r === 'object' && !Array.isArray(r) && r.schema === REQUEST_SCHEMA, 'CARRYOVER_REQUEST_SCHEMA_INVALID');
  assert.ok(['dry-run', 'commit'].includes(r.mode), 'CARRYOVER_REQUEST_MODE_INVALID');
  for (const k of ['clientId', 'coachId', 'planId', 'archivePlanId', 'recoveryId']) assert.match(r[k] || '', ID_RE, 'CARRYOVER_' + k.toUpperCase() + '_INVALID');
  assert.notEqual(r.planId, r.archivePlanId, 'CARRYOVER_ARCHIVE_IS_ACTIVE_PLAN');
  if (r.mode === 'commit') {
    assert.match(r.keysDigest || '', SHA256_RE, 'CARRYOVER_KEYS_DIGEST_REQUIRED');
    assert.ok(typeof r.expected?.rootUpdateTime === 'string' && typeof r.expected?.mesoUpdateTime === 'string', 'CARRYOVER_EXPECTED_VERSIONS_REQUIRED');
  }
  return r;
}

const rawEntries = (doc) => doc?.fields?.entries?.mapValue?.fields || null;
const identity = (value) => {
  const fields = value?.mapValue?.fields;
  if (!fields) return PBR.canonicalJson(value);
  const { sts: _stamp, ...rest } = fields;
  return PBR.canonicalJson({ mapValue: { fields: rest } });
};

// Pure: which keys of the active logbook are copies carried over from the predecessor archive.
function planCarryover({ plan, root, meso, archive }) {
  const active = rawEntries(root), mirrored = rawEntries(meso), kept = rawEntries(archive);
  assert.ok(active && mirrored && kept, 'CARRYOVER_ENTRIES_UNREADABLE');
  const names = Object.keys(active).sort();
  assert.ok(names.length === Object.keys(mirrored).length && names.every(k => mirrored[k] && identity(active[k]) === identity(mirrored[k])),
    'CARRYOVER_MIRROR_DIVERGED');
  const foreign = new Set(C.foreignExecutionEntries(C.normalizeLogMap(PBR.decodeFields(root.fields).entries), extractPlanExecutionPids(plan)));
  const preserved = (k) => kept[k] !== undefined && identity(active[k]) === identity(kept[k]);
  assert.ok([...foreign].every(preserved), 'CARRYOVER_FOREIGN_RECORD_NOT_PRESERVED');
  const carriedRecords = new Set([...foreign].filter(k => k.startsWith('log_')));
  const ownSession = (w, d) => names.some(k => k.startsWith('log_' + w + '_' + d + '_') && !carriedRecords.has(k));
  const keys = names.filter(k => {
    if (foreign.has(k)) return true;
    const mark = MARK_RE.exec(k);
    return Boolean(mark) && preserved(k) && !ownSession(mark[1], mark[2]);
  });
  return { keys, keysDigest: PBR.digest(keys), records: keys.filter(k => k.startsWith('log_')).length,
    marks: keys.filter(k => !k.startsWith('log_')).length, remaining: names.length - keys.length };
}

const stampLike = (current, ms) => current?.timestampValue !== undefined
  ? { timestampValue: new Date(ms).toISOString() } : { integerValue: String(ms) };

function logbookWrite(db, path, doc, entries, nowMs) {
  return { update: { name: db.name(path), fields: { entries: { mapValue: { fields: entries } }, updatedAt: stampLike(doc.fields.updatedAt, nowMs) } },
    updateMask: { fieldPaths: ['entries', 'updatedAt'] }, currentDocument: { updateTime: doc.updateTime } };
}

async function runCarryover(db, request, { action, operationId, approvedBy, barrierProbe, clock = Date.now } = {}) {
  assert.ok(Object.values(ACTIONS).includes(action), 'CARRYOVER_ACTION_UNKNOWN');
  assert.ok(typeof barrierProbe === 'function' && typeof operationId === 'string' && operationId, 'CARRYOVER_CONTEXT_REQUIRED');
  const { clientId, coachId, planId, archivePlanId, recoveryId, mode } = request;
  const paths = { client: 'clients/' + clientId, coach: 'coaches/' + coachId, plan: 'plans/' + planId, root: 'logs/' + clientId,
    meso: 'logs/' + clientId + '/mesos/' + planId, archive: 'logs/' + clientId + '/mesos/' + archivePlanId, receipt: RECEIPTS + recoveryId };
  const releaseControl = await db.listDocumentNames('releaseControl');
  const transaction = await db.beginTransaction(mode !== 'commit');
  let committed = false;
  try {
    const docs = await db.batchGet([...releaseControl, ...Object.values(paths)], transaction);
    const get = (k) => docs.get(paths[k]);
    const data = (k) => (get(k) ? PBR.decodeFields(get(k).fields) : null);
    const barriers = PBR.evaluateBarriers(docs, releaseControl, get('coach'), await barrierProbe());
    const blockers = [...barriers.blockers];
    const [client, plan, root, meso, archive, receipt] = ['client', 'plan', 'root', 'meso', 'archive', 'receipt'].map(data);
    if (!client || client.coachId !== coachId) blockers.push('CARRYOVER_CLIENT_NOT_OWNED');
    if (client?.activePlanId !== planId) blockers.push('CARRYOVER_ACTIVE_PLAN_CHANGED');
    if (!plan || plan.clientId !== clientId) blockers.push('CARRYOVER_PLAN_NOT_OWNED');
    if (root?.planId !== planId || meso?.planId !== planId) blockers.push('CARRYOVER_LOGBOOK_NOT_BOUND_TO_PLAN');
    if (archive?.planId !== archivePlanId) blockers.push('CARRYOVER_ARCHIVE_INVALID');
    const done = (status, extra) => ({ status, mode, action, blockers, writesCommitted: 0, ...extra });
    if (blockers.length) return done('BLOCKED');

    const nowMs = clock();
    let entriesRoot, entriesMeso, receiptDoc, report;
    if (action === ACTIONS.REMOVE) {
      if (receipt?.status === 'REMOVED' && receipt.clientId === clientId && receipt.planId === planId) {
        return done('ALREADY_REMOVED', { keysDigest: receipt.keysDigest });
      }
      if (receipt) return done('BLOCKED', { blockers: ['CARRYOVER_RECOVERY_ID_USED'] });
      let found;
      try { found = planCarryover({ plan, root: get('root'), meso: get('meso'), archive: get('archive') }); }
      catch (e) { return done('BLOCKED', { blockers: [String(e.message || e)] }); }
      const { keys, ...summary } = found;
      report = { ...summary, rootUpdateTime: get('root').updateTime, mesoUpdateTime: get('meso').updateTime };
      if (!keys.length) return done('NOTHING_TO_REMOVE', report);
      if (mode !== 'commit') return done('READY', report);
      if (request.keysDigest !== found.keysDigest) return done('BLOCKED', { ...report, blockers: ['CARRYOVER_KEYS_CHANGED'] });
      const strip = (doc) => Object.fromEntries(Object.entries(rawEntries(doc)).filter(([k]) => !keys.includes(k)));
      const take = (doc) => ({ mapValue: { fields: Object.fromEntries(keys.map(k => [k, rawEntries(doc)[k]])) } });
      entriesRoot = strip(get('root')); entriesMeso = strip(get('meso'));
      const text = (v) => ({ stringValue: v });
      receiptDoc = { update: { name: db.name(paths.receipt), fields: {
        schema: text(RECEIPT_SCHEMA), status: text('REMOVED'), clientId: text(clientId), planId: text(planId),
        archivePlanId: text(archivePlanId), keysDigest: text(found.keysDigest), operationId: text(operationId),
        removedAt: text(new Date(nowMs).toISOString()), approvedBy: text(approvedBy || ''),
        rootEntries: take(get('root')), mesoEntries: take(get('meso')),
      } }, currentDocument: { exists: false } };
    } else {
      if (receipt?.status === 'RESTORED') return done('ALREADY_RESTORED');
      if (receipt?.status !== 'REMOVED' || receipt.clientId !== clientId || receipt.planId !== planId) {
        return done('BLOCKED', { blockers: ['CARRYOVER_RECEIPT_INVALID'] });
      }
      const fields = get('receipt').fields;
      const removedRoot = fields.rootEntries.mapValue.fields, removedMeso = fields.mesoEntries.mapValue.fields;
      report = { keysDigest: receipt.keysDigest, records: Object.keys(removedRoot).filter(k => k.startsWith('log_')).length,
        rootUpdateTime: get('root').updateTime, mesoUpdateTime: get('meso').updateTime };
      // Never overwrite a record written after the removal.
      if (Object.keys(removedRoot).some(k => rawEntries(get('root'))?.[k] !== undefined || rawEntries(get('meso'))?.[k] !== undefined)) {
        return done('BLOCKED', { ...report, blockers: ['CARRYOVER_RESTORE_CONFLICT'] });
      }
      if (mode !== 'commit') return done('READY', report);
      if (request.keysDigest !== receipt.keysDigest) return done('BLOCKED', { ...report, blockers: ['CARRYOVER_KEYS_CHANGED'] });
      entriesRoot = { ...rawEntries(get('root')), ...removedRoot }; entriesMeso = { ...rawEntries(get('meso')), ...removedMeso };
      receiptDoc = { update: { name: db.name(paths.receipt), fields: { status: { stringValue: 'RESTORED' },
        restoredAt: { stringValue: new Date(nowMs).toISOString() }, restoreOperationId: { stringValue: operationId } } },
      updateMask: { fieldPaths: ['status', 'restoredAt', 'restoreOperationId'] }, currentDocument: { updateTime: get('receipt').updateTime } };
    }
    if (get('root').updateTime !== request.expected.rootUpdateTime || get('meso').updateTime !== request.expected.mesoUpdateTime) {
      return done('BLOCKED', { ...report, blockers: ['CARRYOVER_LOGBOOK_CHANGED_SINCE_DRY_RUN'] });
    }
    await db.commit(transaction, [logbookWrite(db, paths.root, get('root'), entriesRoot, nowMs),
      logbookWrite(db, paths.meso, get('meso'), entriesMeso, nowMs), receiptDoc]);
    committed = true;
    return done(action === ACTIONS.REMOVE ? 'REMOVED' : 'RESTORED', { ...report, writesCommitted: 3 });
  } finally {
    if (!committed) await db.rollback(transaction);
  }
}

module.exports = { ACTIONS, REQUEST_SCHEMA, RECEIPTS, parseRequest, planCarryover, runCarryover };
