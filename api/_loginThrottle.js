'use strict';
// T896: phone sign-in attempt limits. Each web instance keeps an in-memory floor. The count shared by all instances is
// written by the operational executor, because the web runtime identity is read-only on Firestore. Only keyed hashes
// travel and are stored, never a phone number or an address. No rule matches the collection, so clients cannot touch it.
var crypto = require('crypto');

var COLLECTION = 'loginThrottle';
var WINDOW_MS = 5 * 60 * 1000;
var LIMITS = Object.freeze({ address: 30, phone: 10 });
// T903: attempts admitted without a shared count (counter slow or down) spend this smaller allowance per instance, so
// a burst that outruns the counter cannot take the whole floor. Versioned: DEGRADED_VERSION changes with the numbers.
var DEGRADED_VERSION = 1;
var DEGRADED_LIMITS = Object.freeze({ address: 15, phone: 5 });
// Sign-ins of one phone being decided at once in one instance. A person never signs in twice in parallel.
var MAX_IN_FLIGHT = 3;
// A refusal from the shared count is remembered this long for the same address and phone, which spares the counter.
var DENY_MEMORY_MS = 15000;
var KEY_RE = /^[0-9a-f]{64}$/;
// T908: long enough for a cold start of the executor (3.6 s observed), so a sleeping counter is not read as absent.
var SHARED_DEADLINE_MS = 6000;
// T908: after this many failures in a row the counter is not asked for a while; then one request probes it.
var BREAKER_FAILURES = 3;
var BREAKER_OPEN_MS = 10000;
// Shorter than the web's deadline: an answer that arrives after it is read as "no count", which lets the sign-in on.
var QUEUE_BUDGET_MS = 2000;

function attemptKey(secret, kind, value) {
  return crypto.createHmac('sha256', secret).update(kind + ':' + value).digest('hex');
}

// Fixed window, one document per bucket of the key: the collection never exceeds 65536 documents per kind, so nothing
// has to expire or be deleted. Two keys that share a bucket share its allowance.
function createCounter(opts) {
  var now = opts.now || Date.now;
  // T899: a burst on one counter made its own transactions collide and fail, and a failed count lets the sign-in
  // through. Each counter is now taken in turn, an exhausted one is remembered for the rest of its window, and a
  // collision that still happens (another instance) counts as "no".
  var chains = new Map(), exhausted = new Map();
  function take(id, limit) {
    var ref = opts.db.collection(COLLECTION).doc(id);
    if (exhausted.get(id) > now()) return Promise.resolve(false);
    return opts.db.runTransaction(async function(tx) {
      var snap = await tx.get(ref), at = now(), data = snap.exists ? snap.data() : null;
      if (!data || !(at - data.since < WINDOW_MS)) {
        tx.set(ref, { since: at, count: 1 });
        return true;
      }
      if (data.count >= limit) {   // nothing is written once the limit is reached
        exhausted.delete(id);
        exhausted.set(id, data.since + WINDOW_MS);
        if (exhausted.size > 5000) exhausted.delete(exhausted.keys().next().value);
        return false;
      }
      tx.update(ref, { count: data.count + 1 });
      return true;
    }).catch(function(error) {
      if (error && (error.code === 10 || error.code === 'aborted')) return false;
      throw error;
    });
  }
  return function count(kind, key) {
    var limit = LIMITS[kind], id = kind + '_' + key.slice(0, 4);
    if (exhausted.get(id) > now()) return Promise.resolve(false);
    var asked = now();
    // A request that waited this long behind others on its own counter is part of a burst: it is told "no" in time.
    var run = function() { return now() - asked > QUEUE_BUDGET_MS ? false : take(id, limit); };
    var result = (chains.get(id) || Promise.resolve()).then(run, run);
    var tail = result.then(function() {}, function() {}).then(function() { if (chains.get(id) === tail) chains.delete(id); });
    chains.set(id, tail);
    return result;
  };
}

// Address first: a blocked address cannot spend the attempts of a phone number.
async function countAttempt(count, keys) {
  return (await count('address', keys.address)) && (await count('phone', keys.phone));
}

// Per-instance floor, same window. Bounded: the oldest key is dropped first.
function createMemoryThrottle(opts) {
  var now = (opts && opts.now) || Date.now, max = (opts && opts.max) || 5000, hits = new Map();
  var limits = (opts && opts.limits) || LIMITS;
  return function allow(kind, value) {
    var key = kind + ':' + value, at = now(), data = hits.get(key);
    if (!data || !(at - data.since < WINDOW_MS)) {
      hits.delete(key);
      hits.set(key, { since: at, count: 1 });
      if (hits.size > max) hits.delete(hits.keys().next().value);
      return true;
    }
    if (data.count >= limits[kind]) return false;
    data.count++;
    return true;
  };
}

var RECOVERY_WINDOW_MS = 15 * 60 * 1000;
var RECOVERY_LIMIT = 3;

// Per instance, on top of the sign-in limiter: a reset link is a message to a real person.
function createRecoveryLimit(now) {
  var clock = now || Date.now, sent = new Map();
  return function(phone) {
    var at = clock(), data = sent.get(phone);
    if (!data || !(at - data.since < RECOVERY_WINDOW_MS)) {
      sent.delete(phone);
      sent.set(phone, { since: at, count: 1 });
      if (sent.size > 5000) sent.delete(sent.keys().next().value);
      return true;
    }
    if (data.count >= RECOVERY_LIMIT) return false;
    data.count++;
    return true;
  };
}

function fail(code) { return Object.assign(new Error(code), { reason: code }); }

// Web side: asks the executor to count the attempt, proving the service identity with the request's Vercel token.
function createRemoteCounter(opts) {
  var fetchFn = opts.fetch || function(url, init) { return fetch(url, init); };
  var deadline = opts.timeoutMs || SHARED_DEADLINE_MS;
  return async function shared(attempt) {
    var env = opts.env || process.env;
    var base = String(env.VDSEN_OPERATIONAL_EXECUTOR_URL || '').trim().replace(/\/+$/, '');
    var secret = opts.secret();
    if (!/^https:\/\//.test(base) || !secret) throw fail('NOT_CONFIGURED');
    var controller = new AbortController(), timer;
    var call = async function() {
      var token;
      try { token = await opts.getToken(base, attempt.requestToken); } catch (_) { throw fail('NO_SERVICE_IDENTITY'); }
      var response = await fetchFn(base + '/v1/login-attempt', {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: attemptKey(secret, 'address', attempt.address), phone: attemptKey(secret, 'phone', attempt.phone) })
      });
      if (!response.ok) throw fail('HTTP_' + response.status);
      var data = await response.json();
      if (!data || data.ok !== true || typeof data.allowed !== 'boolean') throw fail('BAD_ANSWER');
      return data.allowed;
    };
    // The deadline covers the token exchange too, so a slow dependency never holds a sign-in.
    try {
      return await Promise.race([call(), new Promise(function(_, reject) {
        timer = setTimeout(function() { controller.abort(); reject(fail('TIMEOUT')); }, deadline);
      })]);
    } finally { clearTimeout(timer); }
  };
}

// Policy when the shared count cannot be obtained (docs/politica-limitador.md):
//  'refuse'  (production): nothing is looked up or checked; the answer is "unavailable, try again". No distributed
//            protection, no verification. The app then signs in directly with Firebase Auth, under Firebase's own limits.
//  'degrade' (no executor: local and previews): a smaller allowance per instance.
function unavailableError() { return Object.assign(new Error('COUNTER_UNAVAILABLE'), { code: 'COUNTER_UNAVAILABLE' }); }
function createLayeredThrottle(opts) {
  var refusing = opts.whenUnavailable === 'refuse', failures = 0, openUntil = 0, probing = false;
  var now = opts.now || Date.now;
  var degraded = opts.degraded || createMemoryThrottle({ now: now, limits: DEGRADED_LIMITS });
  var inFlight = new Map(), denied = new Map();
  return async function allow(attempt) {
    var pair = attempt.address + '|' + attempt.phone;
    if (denied.get(pair) > now()) return false;
    if ((inFlight.get(attempt.phone) || 0) >= MAX_IN_FLIGHT) return false;
    if (!opts.local('address', attempt.address) || !opts.local('phone', attempt.phone)) return false;
    var probe = false;
    if (refusing && failures >= BREAKER_FAILURES) {
      if (openUntil > now() || probing) throw unavailableError();
      probing = probe = true;
    }
    inFlight.set(attempt.phone, (inFlight.get(attempt.phone) || 0) + 1);
    try {
      var allowed = await opts.shared(attempt);
      failures = 0;
      if (!allowed) {
        denied.delete(pair);
        denied.set(pair, now() + DENY_MEMORY_MS);
        if (denied.size > 5000) denied.delete(denied.keys().next().value);
      }
      return allowed;
    } catch (e) {
      if (opts.onUnavailable) opts.onUnavailable((e && e.reason) || 'ERROR');
      if (refusing) {
        failures++;
        openUntil = now() + BREAKER_OPEN_MS;
        throw unavailableError();
      }
      return degraded('address', attempt.address) && degraded('phone', attempt.phone);
    } finally {
      if (probe) probing = false;
      var left = (inFlight.get(attempt.phone) || 1) - 1;
      if (left > 0) inFlight.set(attempt.phone, left); else inFlight.delete(attempt.phone);
    }
  };
}

module.exports = { attemptKey: attemptKey, createCounter: createCounter, countAttempt: countAttempt,
  createMemoryThrottle: createMemoryThrottle, createRemoteCounter: createRemoteCounter,
  createLayeredThrottle: createLayeredThrottle, createRecoveryLimit: createRecoveryLimit, COLLECTION: COLLECTION, BREAKER_FAILURES: BREAKER_FAILURES, BREAKER_OPEN_MS: BREAKER_OPEN_MS, SHARED_DEADLINE_MS: SHARED_DEADLINE_MS, DEGRADED_LIMITS: DEGRADED_LIMITS, DEGRADED_VERSION: DEGRADED_VERSION, MAX_IN_FLIGHT: MAX_IN_FLIGHT, DENY_MEMORY_MS: DENY_MEMORY_MS, WINDOW_MS: WINDOW_MS, LIMITS: LIMITS, KEY_RE: KEY_RE };
