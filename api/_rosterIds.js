'use strict';

// The commercial roster is committed to a public repository, so it stores a digest of each uid and never the uid.
// Membership and order are all the runtime needs from it: both work on digests. Raw ids (test fixtures) still match.
const crypto = require('node:crypto');

const ROSTER_KEY_RE = /^sha256:[a-f0-9]{64}$/;

function rosterKey(uid) {
  return 'sha256:' + crypto.createHash('sha256').update('vdsen-roster-v1|' + uid).digest('hex');
}

class RosterSet extends Set {
  has(uid) {
    return typeof uid === 'string' && (super.has(uid) || super.has(rosterKey(uid)));
  }
}

function rosterIndexOf(list, uid) {
  if (!Array.isArray(list) || typeof uid !== 'string') return -1;
  const raw = list.indexOf(uid);
  return raw >= 0 ? raw : list.indexOf(rosterKey(uid));
}

module.exports = { ROSTER_KEY_RE, rosterKey, RosterSet, rosterIndexOf };
