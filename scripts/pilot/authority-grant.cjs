'use strict';
// T904: verifiable model of the engine's authority (design stage, NOT wired to production, grants nothing by itself).
// A grant is explicit, scoped to one identity and one plan revision, expires, can be revoked, is bound to a runtime and a
// STOP epoch, and its use is recorded once per request in a hash-chained ledger. Evaluating and applying numbers are
// separate decisions: evaluation never needs the numeric switch; applying needs stage >= 2 and the switch.
var crypto = require('crypto');

var STAGE = Object.freeze({ SHADOW: 1, APPLY_ONE: 2, APPLY_COHORT: 3, MULTI: 4 });
var KINDS = Object.freeze({ EVALUATE: 'EVALUATE', APPLY_NUMERIC: 'APPLY_NUMERIC' });

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(function(k) { return JSON.stringify(k) + ':' + canonical(value[k]); }).join(',') + '}';
  return JSON.stringify(value === undefined ? null : value);
}

// Decision: pure function of (grant, request, context). Every refusal names its reasons; nothing is inferred.
function decide(grant, req, ctx) {
  var reasons = [], at = req.now;
  if (!grant) return result(false, 'NONE', ['GRANT_MISSING'], null, req);
  if (grant.revokedAt != null && grant.revokedAt <= at) reasons.push('GRANT_REVOKED');
  if (at < grant.window.from) reasons.push('GRANT_NOT_YET');
  if (at >= grant.window.to) reasons.push('GRANT_EXPIRED');
  if (req.identityKey !== grant.subject.identityKey) reasons.push('SCOPE_IDENTITY');
  if (req.planRef.planId !== grant.planRef.planId) reasons.push('SCOPE_PLAN');
  else if (req.planRef.revision !== grant.planRef.revision) reasons.push('PLAN_REVISION_STALE');
  if (ctx.stop.stopped) reasons.push('STOP_ACTIVE');
  if (grant.stopEpoch !== ctx.stop.epoch) reasons.push('STOP_EPOCH_MISMATCH');
  if (grant.runtimeSha !== ctx.runtimeSha) reasons.push('RUNTIME_MISMATCH');
  if (!ctx.membership.has(req.identityKey)) reasons.push('NOT_MEMBER');
  if (!ctx.cohort || !ctx.cohort.open) reasons.push('COHORT_CLOSED');
  else if (ctx.cohort.generation !== grant.cohortGeneration) reasons.push('COHORT_GENERATION');
  if (req.kind === KINDS.APPLY_NUMERIC) {
    if (grant.stage < STAGE.APPLY_ONE) reasons.push('STAGE_TOO_LOW');
    if (!ctx.numericApplyGlobal) reasons.push('NUMERIC_GLOBAL_OFF');
  } else if (req.kind !== KINDS.EVALUATE) reasons.push('UNKNOWN_KIND');
  var allow = reasons.length === 0;
  return result(allow, allow ? (req.kind === KINDS.APPLY_NUMERIC ? 'APPLY' : 'EVALUATE') : 'NONE', reasons, grant, req);
}
function result(allow, mode, reasons, grant, req) {
  return { allow: allow, mode: mode, reasons: reasons, grantId: grant ? grant.id : null, requestId: req.requestId, at: req.now };
}

// Ledger over an injected store { transact(fn) } whose transaction exposes get/set on string keys.
// Idempotent: the same requestId always returns the first recorded decision. A stage 2 grant applies once.
function createLedger(store) {
  return {
    decideAndRecord: function(grant, req, ctx) {
      return store.transact(function(tx) {
        var prior = tx.get('req:' + req.requestId);
        if (prior) return Object.assign({}, prior.decision, { replay: true });
        var decision = decide(grant, req, ctx);
        if (decision.allow && decision.mode === 'APPLY' && grant.stage === STAGE.APPLY_ONE && tx.get('applied:' + grant.id)) {
          decision = Object.assign({}, decision, { allow: false, mode: 'NONE', reasons: ['GRANT_ALREADY_APPLIED'] });
        }
        if (decision.allow && decision.mode === 'APPLY') tx.set('applied:' + grant.id, { requestId: req.requestId });
        var head = tx.get('head') || { seq: 0, hash: '0'.repeat(64) };
        var entry = { seq: head.seq + 1, prev: head.hash, decision: decision };
        entry.hash = crypto.createHash('sha256').update(head.hash + canonical(decision)).digest('hex');
        tx.set('audit:' + entry.seq, entry);
        tx.set('head', { seq: entry.seq, hash: entry.hash });
        tx.set('req:' + req.requestId, { decision: decision });
        return decision;
      });
    },
    verify: function(entries) {
      var prev = '0'.repeat(64);
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (e.prev !== prev || e.seq !== i + 1) return false;
        if (crypto.createHash('sha256').update(prev + canonical(e.decision)).digest('hex') !== e.hash) return false;
        prev = e.hash;
      }
      return true;
    }
  };
}

module.exports = { STAGE: STAGE, KINDS: KINDS, decide: decide, createLedger: createLedger, canonical: canonical };
