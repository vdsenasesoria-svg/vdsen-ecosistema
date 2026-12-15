'use strict';
// T896: phone sign-in attempt limits. Each web instance keeps an in-memory floor. The count shared by all instances is
// written by the operational executor, because the web runtime identity is read-only on Firestore. Only keyed hashes
// travel and are stored, never a phone number or an address. No rule matches the collection, so clients cannot touch it.
var crypto = require('crypto');

var COLLECTION = 'loginThrottle';
var WINDOW_MS = 5 * 60 * 1000;
var LIMITS = Object.freeze({ address: 30, phone: 10 });
var KEY_RE = /^[0-9a-f]{64}$/;
var SHARED_DEADLINE_MS = 3000;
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
  return function allow(kind, value) {
    var key = kind + ':' + value, at = now(), data = hits.get(key);
    if (!data || !(at - data.since < WINDOW_MS)) {
      hits.delete(key);
      hits.set(key, { since: at, count: 1 });
      if (hits.size > max) hits.delete(hits.keys().next().value);
      return true;
    }
    if (data.count >= LIMITS[kind]) return false;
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

// The floor always applies. When the shared count cannot be obtained, sign-in continues on the floor and on the per
// account limit that Firebase Auth enforces itself: an outage of the counter must not lock every account out.
function createLayeredThrottle(opts) {
  return async function allow(attempt) {
    if (!opts.local('address', attempt.address) || !opts.local('phone', attempt.phone)) return false;
    try { return await opts.shared(attempt); }
    catch (e) {
      if (opts.onUnavailable) opts.onUnavailable((e && e.reason) || 'ERROR');
      return true;
    }
  };
}

module.exports = { attemptKey: attemptKey, createCounter: createCounter, countAttempt: countAttempt,
  createMemoryThrottle: createMemoryThrottle, createRemoteCounter: createRemoteCounter,
  createLayeredThrottle: createLayeredThrottle, createRecoveryLimit: createRecoveryLimit, COLLECTION: COLLECTION, WINDOW_MS: WINDOW_MS, LIMITS: LIMITS, KEY_RE: KEY_RE };
