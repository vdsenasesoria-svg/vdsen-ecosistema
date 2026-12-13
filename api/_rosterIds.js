'use strict';

// The commercial roster is committed to a public repository, so it stores a digest of each uid and never the uid.
// Membership and order are all the runtime needs from it: both work on digests. Raw ids (test fixtures) still match.
const crypto = require('node:crypto');

const ROSTER_KEY_RE = /^sha256:[a-f0-9]{64}$/;

function rosterKey(uid) {
  return 'sha256:' + crypto.createHash('sha256').update('vdsen-roster-v1|' + uid).digest('hex');
}

class RosterSet extends Set {
  // The digests are public, so one presented as a client id must never match: only the real id does.
  has(uid) { return typeof uid === 'string' && !ROSTER_KEY_RE.test(uid) && (super.has(uid) || super.has(rosterKey(uid))); }
  // Loader only: whether this stored entry was already read (duplicate and overlap checks).
  hasEntry(entry) { return super.has(entry); }
}

function rosterIndexOf(list, uid) {
  if (!Array.isArray(list) || typeof uid !== 'string' || ROSTER_KEY_RE.test(uid)) return -1;
  const raw = list.indexOf(uid);
  return raw >= 0 ? raw : list.indexOf(rosterKey(uid));
}

module.exports = { ROSTER_KEY_RE, rosterKey, RosterSet, rosterIndexOf };
