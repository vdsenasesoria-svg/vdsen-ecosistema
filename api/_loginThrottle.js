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

module.exports = { createThrottle: createThrottle, COLLECTION: COLLECTION, WINDOW_MS: WINDOW_MS };
