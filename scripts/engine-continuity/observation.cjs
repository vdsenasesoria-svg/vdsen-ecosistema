'use strict';
const { createHash } = require('node:crypto');
const { canonical, decide } = require('../pilot/authority-grant.cjs');
const { VERSION, reconstruct, snapshotEntries, sourceIdentity } = require('./reconstruct.cjs');

const digest = input => createHash('sha256').update(canonical(input)).digest('hex');
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const deny = reason => ({ status: 'BLOCKED', reason, numericAuthority: false });

function createObservationLane(db, collectionName, clock = Date.now) {
  const host = /^127\.0\.0\.1:(\d{1,5})$/.exec(process.env.FIRESTORE_EMULATOR_HOST || '');
  if (!host || Number(host[1]) < 1 || Number(host[1]) > 65535 || !/^demo-[a-z0-9-]+$/.test(db?.projectId || '') ||
    !/^a3-synthetic-[a-z0-9-]+$/.test(collectionName)) throw new Error('DEMO_EMULATOR_REQUIRED');
  const refs = db.collection(collectionName);
  const doc = key => refs.doc(key);
  const read = async (tx, key) => (await tx.get(doc(key))).data();

  function scopeOf(key) {
    if (!id(key?.clientId) || !id(key.planId) || !Number.isSafeInteger(key.revision) || key.revision < 1 ||
      !Number.isSafeInteger(key.week) || key.week < 1 || !Number.isSafeInteger(key.day) || key.day < 0) {
      throw new Error('INVALID_EXPOSURE_KEY');
    }
    return digest(sourceIdentity(key));
  }

  // Only a trusted session-close producer supplies this transaction. No untrusted route calls it.
  function closeSyntheticSession(key) {
    const scope = scopeOf(key);
    return db.runTransaction(async tx => {
      const prior = await read(tx, 'closure-' + scope);
      if (prior) return { status: 'EXISTS' };
      const [active, logSnapshot] = await Promise.all([
        read(tx, 'plan-' + key.clientId), tx.get(doc('logbook-' + key.clientId)),
      ]);
      const logbook = logSnapshot.data(), closedAt = logSnapshot.updateTime?.toMillis();
      if (!active || active.planId !== key.planId || active.revision !== key.revision) return deny('PLAN_REPLACED');
      if (!logbook || !Number.isSafeInteger(closedAt) || logbook.planId !== key.planId || logbook.revision !== key.revision) {
        return { status: 'INCOMPLETE_OR_UNSYNCED' };
      }
      const entries = snapshotEntries(logbook.entries, key.week, key.day, closedAt);
      const session = { clientId: key.clientId, planId: key.planId, revision: key.revision, week: key.week, day: key.day,
        closedAt, version: VERSION, planHash: digest(active.plan), entriesHash: digest(entries) };
      if (!entries['done_' + key.week + '_' + key.day] || !entries['postsession_' + key.week + '_' + key.day]) {
        return { status: 'INCOMPLETE_OR_UNSYNCED' };
      }
      tx.create(doc('closure-' + scope), { session, entries });
      return { status: 'SEALED' };
    });
  }

  function observe(key, trustedPrincipal, { confirmOnly = false } = {}) {
    const scope = scopeOf(key);
    return db.runTransaction(async tx => {
      if (trustedPrincipal?.identityKey !== key.clientId) return deny('IDENTITY_MISMATCH');
      const [state, active, authorization, closed, logbook, prior] = await Promise.all([
        read(tx, 'authority'), read(tx, 'plan-' + key.clientId), read(tx, 'grant-' + key.clientId),
        tx.get(doc('closure-' + scope)), read(tx, 'logbook-' + key.clientId), tx.get(doc('decision-' + scope)),
      ]);
      if (!active || active.planId !== key.planId || active.revision !== key.revision) return deny('PLAN_REPLACED');
      const { scope: bound, grant } = authorization || {};
      const now = clock();
      if (state?.numericApplyGlobal !== false || grant?.stage !== 1 || !Array.isArray(grant.permissions) ||
        grant.permissions.length !== 1 || grant.permissions[0] !== 'MATERIALIZE' ||
        !bound || bound.planHash !== digest(active.plan) || bound.deployment !== state.deployment ||
        !Array.isArray(bound.pids) || !bound.pids.length || !bound.pids.every(id) || new Set(bound.pids).size !== bound.pids.length) {
        return deny('OBSERVATION_SCOPE_UNPROVEN');
      }
      const planRef = { planId: key.planId, revision: key.revision };
      const request = { requestId: scope, kind: 'MATERIALIZE', grantId: grant.id, planRef,
        operation: { week: key.week, day: key.day, changes: [] } };
      const decision = decide(grant, request, { ...state, now, principal: trustedPrincipal, plan: planRef });
      if (!decision.allow) return deny(decision.reasons[0]);
      if (!closed.exists) return { status: 'INCOMPLETE_OR_UNSYNCED', numericAuthority: false };
      if (!logbook || logbook.planId !== key.planId || logbook.revision !== key.revision) return deny('LOGBOOK_BINDING_CHANGED');
      const { session, entries } = closed.data();
      const originalCommit = closed.createTime?.toMillis();
      if (!session || !entries || sourceIdentity(session) !== sourceIdentity(key) || session.planHash !== bound.planHash ||
        session.entriesHash !== digest(entries)) return deny('CLOSURE_CHANGED');
      if (!Number.isFinite(originalCommit) || closed.updateTime?.isEqual(closed.createTime) !== true ||
        session.closedAt < grant.window.from || session.closedAt >= grant.window.to ||
        originalCommit < session.closedAt || originalCommit >= grant.window.to) return deny('CLOSURE_OUTSIDE_WINDOW');
      const keyOriginal = 'progrec_' + key.week + '_' + key.day;
      if (Object.hasOwn(logbook.entries || {}, keyOriginal)) {
        return reconstruct({ closure: session, plan: active.plan, entries, existing: logbook.entries[keyOriginal], pids: bound.pids, now });
      }
      if (prior.exists) {
        const stored = prior.data(), at = prior.createTime?.toMillis();
        if (stored.grantId !== grant.id || stored.stopEpoch !== state.stop.epoch || stored.runtimeSha !== state.runtimeSha ||
          stored.deployment !== state.deployment || stored.closedHash !== digest(session) ||
          stored.generation !== state.cohort.generation ||
          !Number.isFinite(at) || prior.updateTime?.isEqual(prior.createTime) !== true || at < grant.window.from || at >= grant.window.to) {
          return deny('DECISION_STALE_OR_UNCONFIRMED');
        }
        return { status: 'CONFIRMED_OBSERVATION', numericAuthority: false, committedAt: at, observation: stored.observation };
      }
      if (confirmOnly) return { status: 'NOT_RECORDED', numericAuthority: false };
      const observation = reconstruct({ closure: session, plan: active.plan, entries, pids: bound.pids, now });
      if (observation.status !== 'OBSERVED') return observation;
      tx.create(doc('decision-' + scope), { observation, grantId: grant.id, stopEpoch: state.stop.epoch,
        runtimeSha: state.runtimeSha, deployment: state.deployment, closedHash: digest(session),
        generation: state.cohort.generation });
      return { status: 'RECORDED_UNCONFIRMED', numericAuthority: false };
    });
  }

  return { closeSyntheticSession, observe };
}

module.exports = { createObservationLane, digest };
