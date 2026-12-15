'use strict';
// T899: the private copy of the commercial roster. It lives where no rule matches, so no app can read it; only server
// identities can. Transition, in order:
//   1. (now) the file in the repository is still authoritative: the private copy is used only when it says exactly the same,
//      so it cannot add, remove or reorder a member.
//   2. once every consumer reads it, the file is removed; from then on the private copy is required and nothing falls back.
const crypto = require('node:crypto');
const { ROSTER_KEY_RE, rosterKey } = require('./_rosterIds');

const COLLECTION = 'private_config';
const DOCUMENT = 'commercialRoster';
const TTL_MS = 5 * 60 * 1000;

const keyOf = (entry) => (ROSTER_KEY_RE.test(entry) ? entry : rosterKey(entry));

// Order matters for active members (cohort assignment reads it); it does not for inactive ones.
function membershipDigest(roster) {
  const value = { active: roster.activeUids.map(keyOf), inactive: roster.inactiveUids.map(keyOf).sort() };
  return crypto.createHash('sha256').update('vdsen-roster-membership-v1|' + JSON.stringify(value)).digest('hex');
}

// bundled() returns the validated file roster, or null once the file has been retired.
function createRosterSource({ db, bundled, validate, now = Date.now, ttlMs = TTL_MS, onResult }) {
  let cache = null;

  async function read() {
    const snap = await db.collection(COLLECTION).doc(DOCUMENT).get();
    return snap && snap.exists === true ? snap.data() : null;
  }

  async function resolve() {
    const file = bundled();
    let stored;
    try { stored = await read(); }
    catch (_) { return { roster: file, source: 'bundled', reason: 'PRIVATE_UNAVAILABLE' }; }
    if (!stored) return { roster: file, source: 'bundled', reason: 'PRIVATE_MISSING' };
    let roster;
    try { roster = validate(stored); }
    catch (_) { return { roster: file, source: 'bundled', reason: 'PRIVATE_INVALID' }; }
    if (file && membershipDigest(roster) !== membershipDigest(file)) return { roster: file, source: 'bundled', reason: 'PRIVATE_DIFFERS' };
    return { roster, source: 'private', reason: null };
  }

  return {
    async current() {
      if (cache && now() - cache.at < ttlMs) return cache.value;
      const value = await resolve();
      if (!value.roster) throw new Error('COMMERCIAL_ROSTER_UNAVAILABLE');
      // A failed read is not remembered: the next request asks again.
      cache = value.reason === 'PRIVATE_UNAVAILABLE' ? null : { at: now(), value };
      if (onResult) onResult(value.source, value.reason);
      return value;
    },
  };
}

module.exports = { COLLECTION, DOCUMENT, TTL_MS, membershipDigest, createRosterSource };
