'use strict';
// T896: attempt counters shared by every server instance (fixed window, one Firestore document per key).
// Document ids are keyed hashes: no phone number or address is stored. No rule matches this collection, so clients
// can neither read nor write it.
var crypto = require('crypto');

var COLLECTION = 'loginThrottle';
var WINDOW_MS = 5 * 60 * 1000;

function createThrottle(opts) {
  var now = opts.now || Date.now;
  return function allow(kind, value, limit) {
    var id = kind + '_' + crypto.createHmac('sha256', opts.secret).update(kind + ':' + value).digest('hex').slice(0, 40);
    var ref = opts.db.collection(COLLECTION).doc(id);
    return opts.db.runTransaction(async function(tx) {
      var snap = await tx.get(ref), at = now(), data = snap.exists ? snap.data() : null;
      if (!data || !(at - data.since < WINDOW_MS)) {
        tx.set(ref, { since: at, count: 1, expiresAt: new Date(at + WINDOW_MS) });
        return true;
      }
      if (data.count >= limit) return false;   // nothing is written once the limit is reached
      tx.update(ref, { count: data.count + 1 });
      return true;
    });
  };
}

// Per-instance floor, same window. Bounded: the oldest key is dropped first.
function createMemoryThrottle(opts) {
  var now = (opts && opts.now) || Date.now, max = (opts && opts.max) || 5000, hits = new Map();
  return function allow(kind, value, limit) {
    var key = kind + ':' + value, at = now(), data = hits.get(key);
    if (!data || !(at - data.since < WINDOW_MS)) {
      hits.delete(key);
      hits.set(key, { since: at, count: 1 });
      if (hits.size > max) hits.delete(hits.keys().next().value);
      return true;
    }
    if (data.count >= limit) return false;
    data.count++;
    return true;
  };
}

// The floor always applies. The shared counter applies whenever the server identity may write it. Only a permission
// refusal (a fixed configuration: the web runtime identity is read-only on Firestore) leaves the floor alone; any
// other failure of the shared counter still closes the endpoint.
function createLayeredThrottle(opts) {
  return async function allow(kind, value, limit) {
    if (!opts.local(kind, value, limit)) return false;
    try { return await opts.shared(kind, value, limit); }
    catch (e) {
      if (!e || e.code !== 7) throw e;   // gRPC PERMISSION_DENIED
      if (opts.onDenied) opts.onDenied();
      return true;
    }
  };
}

module.exports = { createThrottle: createThrottle, createMemoryThrottle: createMemoryThrottle,
  createLayeredThrottle: createLayeredThrottle, COLLECTION: COLLECTION, WINDOW_MS: WINDOW_MS };
