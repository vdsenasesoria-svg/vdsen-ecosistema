'use strict';
// T906: verifiable model of the engine's authority (NOT wired to production, grants nothing by itself).
//  - Authority is judged NOW, from state read inside the same transaction and from the server clock. A recorded
//    decision is history: replaying a request id never turns an old "yes" into a new permission.
//  - An idempotency key is bound to the authenticated identity and to the content of the operation.
//  - Applying numbers is reserve -> execute. The effect, the consumption and the audit entry commit together, so a
//    failure or a lost answer can neither leave a half application nor cause a second one.
//  - The audit chain is hash linked, its head is authenticated with a key that is not in the store, and it can be
//    checked against anchors kept outside the store.
var crypto = require('crypto');

var STAGE = Object.freeze({ SHADOW: 1, APPLY_ONE: 2, APPLY_COHORT: 3, MULTI: 4 });
var KINDS = Object.freeze({ EVALUATE: 'EVALUATE', APPLY_NUMERIC: 'APPLY_NUMERIC' });
var HOUR = 3600000;
var MAX_WINDOW_MS = Object.freeze({ 1: 24 * HOUR, 2: 24 * HOUR, 3: 8 * 24 * HOUR, 4: 8 * 24 * HOUR });
var LEASE_MS = 60000;
var ZERO = '0'.repeat(64);

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(function(k) { return JSON.stringify(k) + ':' + canonical(value[k]); }).join(',') + '}';
  return JSON.stringify(value === undefined ? null : value);
}
function sha256(text) { return crypto.createHash('sha256').update(text).digest('hex'); }

// ── strict schemas ──────────────────────────────────────────────────────────
var isObj = function(v) { return !!v && typeof v === 'object' && !Array.isArray(v); };
var isId = function(v) { return typeof v === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(v); };
var isInt = function(v, min) { return Number.isSafeInteger(v) && v >= (min || 0); };
var own = function(o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
function exact(v, keys) { return isObj(v) && Object.keys(v).length === keys.length && keys.every(function(k) { return own(v, k); }); }

function grantProblems(g) {
  if (!exact(g, ['id', 'stage', 'permissions', 'subject', 'planRef', 'window', 'runtimeSha', 'stopEpoch', 'cohortId', 'cohortGeneration', 'revokedAt'])) return ['GRANT_SHAPE'];
  var bad = [];
  if (!isId(g.id)) bad.push('GRANT_ID');
  if (!isInt(g.stage, 1) || !own(MAX_WINDOW_MS, g.stage)) bad.push('GRANT_STAGE');
  if (!Array.isArray(g.permissions) || !g.permissions.length || g.permissions.some(function(p) { return !own(KINDS, p); })) bad.push('GRANT_PERMISSIONS');
  if (!exact(g.subject, ['identityKey']) || !isId(g.subject.identityKey)) bad.push('GRANT_SUBJECT');
  if (!exact(g.planRef, ['planId', 'revision']) || !isId(g.planRef.planId) || !isInt(g.planRef.revision, 1)) bad.push('GRANT_PLAN');
  if (!exact(g.window, ['from', 'to']) || !isInt(g.window.from) || !isInt(g.window.to) || !(g.window.from < g.window.to) ||
      g.window.to - g.window.from > (MAX_WINDOW_MS[g.stage] || 0)) bad.push('GRANT_WINDOW');
  if (!/^[0-9a-f]{40}$/.test(String(g.runtimeSha))) bad.push('GRANT_RUNTIME');
  if (!isInt(g.stopEpoch) || !isId(g.cohortId) || !isInt(g.cohortGeneration, 1)) bad.push('GRANT_BINDING');
  if (g.revokedAt !== null && !isInt(g.revokedAt)) bad.push('GRANT_REVOCATION');
  return bad;
}

function requestProblems(r) {
  // No time and no identity are accepted from the caller: both come from the server.
  if (!exact(r, ['requestId', 'kind', 'grantId', 'planRef', 'operation'])) return ['REQUEST_SHAPE'];
  var bad = [];
  if (typeof r.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(r.requestId)) bad.push('REQUEST_ID');
  if (!own(KINDS, r.kind)) bad.push('UNKNOWN_KIND');
  if (!isId(r.grantId)) bad.push('REQUEST_GRANT');
  if (!exact(r.planRef, ['planId', 'revision']) || !isId(r.planRef.planId) || !isInt(r.planRef.revision, 1)) bad.push('REQUEST_PLAN');
  var op = r.operation;
  if (!exact(op, ['week', 'day', 'changes']) || !isInt(op.week, 1) || !isInt(op.day, 0) || !Array.isArray(op.changes) ||
      (r.kind === KINDS.APPLY_NUMERIC && !op.changes.length)) bad.push('REQUEST_OPERATION');
  return bad;
}

function contextProblems(c) {
  var ok = isObj(c) && isInt(c.now) && isObj(c.principal) && isId(c.principal.identityKey) &&
    isObj(c.stop) && typeof c.stop.stopped === 'boolean' && isInt(c.stop.epoch) &&
    typeof c.runtimeSha === 'string' && typeof c.numericApplyGlobal === 'boolean' && Array.isArray(c.membership) &&
    isObj(c.cohort) && isId(c.cohort.id) && typeof c.cohort.open === 'boolean' && isInt(c.cohort.generation, 1) && Array.isArray(c.cohort.members) &&
    isObj(c.plan) && isId(c.plan.planId) && isInt(c.plan.revision, 1);
  return ok ? [] : ['CONTEXT_INVALID'];
}

// ── decision: pure function of (grant, request, context) ────────────────────
function decide(grant, request, ctx) {
  if (!grant) return verdict(['GRANT_MISSING'], request);
  var bad = grantProblems(grant).concat(requestProblems(request), contextProblems(ctx));
  if (bad.length) return verdict(bad, request);
  var who = ctx.principal.identityKey, at = ctx.now, reasons = [];
  if (request.grantId !== grant.id) reasons.push('SCOPE_GRANT');
  if (who !== grant.subject.identityKey) reasons.push('SCOPE_IDENTITY');
  if (grant.permissions.indexOf(request.kind) < 0) reasons.push('PERMISSION_MISSING');
  if (grant.revokedAt !== null && grant.revokedAt <= at) reasons.push('GRANT_REVOKED');
  if (at < grant.window.from) reasons.push('GRANT_NOT_YET');
  if (at >= grant.window.to) reasons.push('GRANT_EXPIRED');
  if (request.planRef.planId !== grant.planRef.planId || ctx.plan.planId !== grant.planRef.planId) reasons.push('SCOPE_PLAN');
  else if (request.planRef.revision !== grant.planRef.revision || ctx.plan.revision !== grant.planRef.revision) reasons.push('PLAN_REVISION_STALE');
  if (ctx.stop.stopped) reasons.push('STOP_ACTIVE');
  if (grant.stopEpoch !== ctx.stop.epoch) reasons.push('STOP_EPOCH_MISMATCH');
  if (grant.runtimeSha !== ctx.runtimeSha) reasons.push('RUNTIME_MISMATCH');
  if (ctx.membership.indexOf(who) < 0) reasons.push('NOT_MEMBER');
  // Global membership never stands in for membership of the cohort the grant names.
  if (ctx.cohort.id !== grant.cohortId) reasons.push('COHORT_MISMATCH');
  if (ctx.cohort.members.indexOf(who) < 0) reasons.push('NOT_COHORT_MEMBER');
  if (!ctx.cohort.open) reasons.push('COHORT_CLOSED');
  if (ctx.cohort.generation !== grant.cohortGeneration) reasons.push('COHORT_GENERATION');
  if (request.kind === KINDS.APPLY_NUMERIC) {
    if (grant.stage < STAGE.APPLY_ONE) reasons.push('STAGE_TOO_LOW');
    if (!ctx.numericApplyGlobal) reasons.push('NUMERIC_GLOBAL_OFF');
  }
  return verdict(reasons, request);
}
function verdict(reasons, request) {
  var allow = !reasons.length;
  return { allow: allow, mode: allow ? (request.kind === KINDS.APPLY_NUMERIC ? 'APPLY' : 'EVALUATE') : 'NONE', reasons: reasons };
}

function fingerprint(identityKey, request) {
  return sha256(canonical({ identity: identityKey, grant: request.grantId, kind: request.kind, plan: request.planRef, operation: request.operation }));
}

// ── ledger ──────────────────────────────────────────────────────────────────
// store.transact(async function(tx)): tx.get(key) resolves to the value or undefined, tx.set(key, value) is applied on
// commit. Every read happens before the first write, as a real transactional database requires.
function createLedger(options) {
  var store = options.store, clock = options.clock || Date.now, macKey = options.macKey;
  if (!store || typeof store.transact !== 'function' || !macKey) throw new Error('LEDGER_CONFIGURATION');
  var mac = function(seq, hash) { return crypto.createHmac('sha256', macKey).update(seq + '|' + hash).digest('hex'); };
  var opKey = function(identityKey, requestId) { return 'op:' + sha256(identityKey + '|' + requestId).slice(0, 40); };
  var chain = function(prev, record) { return sha256(prev + canonical(record)); };

  // Server side context: everything the decision depends on, read inside the transaction.
  async function load(tx, request, principal) {
    var grant = await tx.get('grant:' + request.grantId);
    var cohort = grant && isId(grant.cohortId) ? await tx.get('cohort:' + grant.cohortId) : undefined;
    var plan = await tx.get('plan:' + principal.identityKey);
    var stop = await tx.get('authority:stop'), global = await tx.get('authority:global'), membership = await tx.get('authority:membership');
    return { grant: grant || null, ctx: { now: clock(), principal: principal, stop: stop, runtimeSha: global && global.runtimeSha,
      numericApplyGlobal: global && global.numericApply, membership: membership && membership.members, cohort: cohort, plan: plan } };
  }

  // Optional head kept outside the store (options.trustedAnchor). The MAC proves a history was written by the holder of
  // the key, not that it is the latest one: an older copy restored whole passes it. Only a newer outside witness does not.
  var witness = options.trustedAnchor || null;

  // Reads the head and proves the chain was not cut before something is appended to it.
  async function readHead(tx) {
    var head = await tx.get('head');
    if (witness) {
      var seen = await witness();
      if (seen && seen.seq) {
        var known = head && head.seq >= seen.seq ? await tx.get('audit:' + seen.seq) : null;
        if (seen.mac !== mac(seen.seq, seen.hash) || !known || known.hash !== seen.hash) throw new Error('LEDGER_COMPROMISED');
      }
    }
    if (!head) {
      if (await tx.get('audit:1')) throw new Error('LEDGER_COMPROMISED');
      return { seq: 0, hash: ZERO, mac: null };
    }
    var last = await tx.get('audit:' + head.seq), beyond = await tx.get('audit:' + (head.seq + 1));
    if (head.mac !== mac(head.seq, head.hash) || !last || last.hash !== head.hash || chain(last.prev, last.record) !== last.hash || beyond) {
      throw new Error('LEDGER_COMPROMISED');
    }
    return head;
  }
  function append(tx, head, record) {
    var entry = { seq: head.seq + 1, prev: head.hash, record: record, hash: chain(head.hash, record) };
    tx.set('audit:' + entry.seq, entry);
    tx.set('head', { seq: entry.seq, hash: entry.hash, mac: mac(entry.seq, entry.hash) });
  }
  function refuse(reasons, extra) { return Object.assign({ allow: false, mode: 'NONE', state: 'REFUSED', reasons: reasons }, extra || {}); }

  // Common front: schema, idempotency binding and current authority.
  async function open(tx, request, principal, kind) {
    var bad = requestProblems(request);
    if (!isObj(principal) || !isId(principal.identityKey)) bad.push('PRINCIPAL_INVALID');
    if (bad.length) return { stop: refuse(bad) };
    if (request.kind !== kind) return { stop: refuse(['WRONG_OPERATION']) };
    var key = opKey(principal.identityKey, request.requestId), print = fingerprint(principal.identityKey, request);
    var prior = await tx.get(key);
    if (prior && prior.fingerprint !== print) return { stop: refuse(['IDEMPOTENCY_CONFLICT']) };
    var loaded = await load(tx, request, principal);
    var head = await readHead(tx);
    return { key: key, prior: prior, print: print, grant: loaded.grant, ctx: loaded.ctx, head: head, now: decide(loaded.grant, request, loaded.ctx) };
  }
  function record(c, request, principal, state, reasons) {
    return { identity: principal.identityKey, requestId: request.requestId, fingerprint: c.print, grantId: request.grantId,
      state: state, allow: state !== 'REFUSED' && state !== 'ABORTED' && !reasons.length, reasons: reasons, at: c.ctx.now };
  }
  function remember(tx, c, principal, state, entry, confirmation) {
    tx.set(c.key, { identity: principal.identityKey, fingerprint: c.print, state: state,
      first: c.prior ? c.prior.first : entry, confirmation: confirmation || null });
  }
  var applied = function(c) { return refuse(['ALREADY_APPLIED'], { state: 'APPLIED', confirmation: c.prior.confirmation }); };
  async function holds(tx, c) {
    return { holder: c.grant && isId(c.grant.id) ? await tx.get('reservation:' + c.grant.id) : undefined,
      consumed: c.grant && isId(c.grant.id) ? await tx.get('consumed:' + c.grant.id) : undefined };
  }

  return {
    // Evaluation only. A replay is allowed only if it was allowed then AND the authority still holds now.
    evaluate: function(request, principal) {
      return store.transact(async function(tx) {
        var c = await open(tx, request, principal, KINDS.EVALUATE);
        if (c.stop) return c.stop;
        if (c.prior) {
          var allow = c.now.allow && c.prior.first.allow;
          return { replay: true, state: 'EVALUATED', historical: c.prior.first, allow: allow, mode: allow ? 'EVALUATE' : 'NONE', reasons: c.now.reasons };
        }
        var entry = record(c, request, principal, c.now.allow ? 'EVALUATED' : 'REFUSED', c.now.reasons);
        append(tx, c.head, entry);
        remember(tx, c, principal, 'EVALUATED', entry);
        return Object.assign({ replay: false, state: 'EVALUATED' }, c.now);
      });
    },

    // Phase 1 of an application: holds the grant for this request. Authorised is not applied: nothing is consumed yet.
    reserve: function(request, principal) {
      return store.transact(async function(tx) {
        var c = await open(tx, request, principal, KINDS.APPLY_NUMERIC);
        if (c.stop) return c.stop;
        if (c.prior && c.prior.state === 'APPLIED') return applied(c);
        var h = await holds(tx, c), reasons = c.now.reasons.slice();
        if (c.grant && c.grant.stage === STAGE.APPLY_ONE && h.consumed) reasons.push('GRANT_CONSUMED');
        if (h.holder && h.holder.opKey && h.holder.opKey !== c.key && h.holder.leaseUntil > c.ctx.now) reasons.push('GRANT_RESERVED');
        var state = reasons.length ? 'REFUSED' : 'RESERVED';
        var entry = record(c, request, principal, state, reasons);
        append(tx, c.head, entry);
        remember(tx, c, principal, state, entry);
        if (!reasons.length) tx.set('reservation:' + c.grant.id, { opKey: c.key, leaseUntil: c.ctx.now + LEASE_MS });
        return { allow: !reasons.length, mode: reasons.length ? 'NONE' : 'APPLY', state: state, reasons: reasons };
      });
    },

    // Phase 2: re-judges the authority and commits effect, consumption and audit together.
    // effect = { read: async(tx, request, principal) => data, write: (tx, data, request, principal) => summary }
    execute: function(request, principal, effect) {
      return store.transact(async function(tx) {
        var c = await open(tx, request, principal, KINDS.APPLY_NUMERIC);
        if (c.stop) return c.stop;
        if (c.prior && c.prior.state === 'APPLIED') return applied(c);
        if (!c.prior || c.prior.state !== 'RESERVED') return refuse(['NOT_RESERVED']);
        var h = await holds(tx, c), reasons = c.now.reasons.slice();
        if (!h.holder || h.holder.opKey !== c.key) reasons.push('RESERVATION_LOST');
        else if (h.holder.leaseUntil <= c.ctx.now) reasons.push('RESERVATION_EXPIRED');
        if (c.grant && c.grant.stage === STAGE.APPLY_ONE && h.consumed) reasons.push('GRANT_CONSUMED');
        if (reasons.length) {
          var aborted = record(c, request, principal, 'ABORTED', reasons);
          append(tx, c.head, aborted);
          remember(tx, c, principal, 'ABORTED', aborted);
          if (h.holder && h.holder.opKey === c.key) tx.set('reservation:' + c.grant.id, { opKey: null, leaseUntil: 0 });
          return refuse(reasons, { state: 'ABORTED' });
        }
        var data = await effect.read(tx, request, principal);
        var summary = effect.write(tx, data, request, principal);
        var entry = record(c, request, principal, 'APPLIED', []);
        var confirmation = { at: c.ctx.now, seq: c.head.seq + 1, summary: summary === undefined ? null : summary };
        append(tx, c.head, entry);
        remember(tx, c, principal, 'APPLIED', entry, confirmation);
        tx.set('consumed:' + c.grant.id, { opKey: c.key, at: c.ctx.now });
        tx.set('reservation:' + c.grant.id, { opKey: null, leaseUntil: 0 });
        return { allow: true, mode: 'APPLY', state: 'APPLIED', reasons: [], confirmation: confirmation };
      });
    },

    // Read only: what happened to a request of this identity. It never authorises anything.
    history: function(requestId, principal) {
      return store.transact(async function(tx) {
        var prior = await tx.get(opKey(principal.identityKey, requestId));
        return prior ? { authoritative: false, state: prior.state, first: prior.first, confirmation: prior.confirmation || null } : null;
      });
    },

    // To be copied outside the store (for example to an append-only log) and passed back to verify().
    anchor: function() {
      return store.transact(async function(tx) { var head = await readHead(tx); return { seq: head.seq, hash: head.hash, mac: head.mac }; });
    },

    verify: function(entries, head, anchors) {
      var prev = ZERO;
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        if (e.seq !== i + 1 || e.prev !== prev || chain(prev, e.record) !== e.hash) return { ok: false, reason: 'CHAIN' };
        prev = e.hash;
      }
      if (!head || head.seq !== entries.length || head.hash !== prev) return { ok: false, reason: 'HEAD' };
      if (head.seq && head.mac !== mac(head.seq, head.hash)) return { ok: false, reason: 'HEAD_MAC' };
      for (var j = 0; j < (anchors || []).length; j++) {
        var a = anchors[j];
        if (a.seq > entries.length) return { ok: false, reason: 'TRUNCATED' };
        if (a.seq && entries[a.seq - 1].hash !== a.hash) return { ok: false, reason: 'REWRITTEN' };
      }
      return { ok: true, reason: null };
    }
  };
}

// Firestore adapter: one document per key in one collection, inside real transactions.
function firestoreStore(db, collection) {
  // T894: under contention Firestore can close a transaction without committing it; the whole body runs again.
  require('../../api/_retryClosedTransactions.js').retryClosedTransactions(db);
  var ref = function(key) { return db.collection(collection).doc(key.replace(/\//g, '_')); };
  return {
    transact: function(fn) {
      return db.runTransaction(function(t) {
        return fn({
          get: async function(key) { var snap = await t.get(ref(key)); return snap.exists ? snap.data().v : undefined; },
          set: function(key, value) { t.set(ref(key), { v: value }); }
        });
      }, { maxAttempts: 40 });
    }
  };
}

module.exports = { STAGE: STAGE, KINDS: KINDS, LEASE_MS: LEASE_MS, MAX_WINDOW_MS: MAX_WINDOW_MS, decide: decide,
  grantProblems: grantProblems, requestProblems: requestProblems, fingerprint: fingerprint, createLedger: createLedger,
  firestoreStore: firestoreStore, canonical: canonical };
