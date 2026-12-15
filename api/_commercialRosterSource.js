'use strict';
// T900: the commercial roster lives in a private document no rule matches, so no app can read it; only server
// identities can. The repository keeps a pin of what the owner confirmed: totals and one digest of the whole membership,
// never an identity. A copy that does not match the pin grants nothing, so changing who is a member still takes a
// reviewed change. Nothing falls back and nothing stale is served: without a verified copy there is no roster.
const crypto = require('node:crypto');
const { ROSTER_KEY_RE, rosterKey } = require('./_rosterIds');

const COLLECTION = 'private_config';
const DOCUMENT = 'commercialRoster';
const DOCUMENT_PATH = COLLECTION + '/' + DOCUMENT;
const PIN_SCHEMA = 'vdsen-commercial-roster-pin-v1';
const TTL_MS = 5 * 60 * 1000;

const keyOf = (entry) => (ROSTER_KEY_RE.test(entry) ? entry : rosterKey(entry));

// Order matters for active members (cohort assignment reads it); it does not for inactive ones.
function membershipDigest(roster) {
  const value = { active: roster.activeUids.map(keyOf), inactive: roster.inactiveUids.map(keyOf).sort() };
  return crypto.createHash('sha256').update('vdsen-roster-membership-v1|' + JSON.stringify(value)).digest('hex');
}

function assertPinned(raw, pin) {
  if (!pin || pin.schema !== PIN_SCHEMA) throw new Error('COMMERCIAL_ROSTER_PIN_MISMATCH');
  const lists = raw && [raw.activeUids, raw.inactiveUids];
  if (!lists || !lists.every((list) => Array.isArray(list) && list.every((entry) => typeof entry === 'string'))) {
    throw new Error('COMMERCIAL_ROSTER_INVALID');
  }
  if (raw.firebaseProject !== pin.firebaseProject || raw.activeUids.length !== pin.activeCount
    || raw.inactiveUids.length !== pin.inactiveCount || membershipDigest(raw) !== pin.membershipDigest) {
    throw new Error('COMMERCIAL_ROSTER_PIN_MISMATCH');
  }
}

function createRosterSource({ db, pin, validate, now = Date.now, ttlMs = TTL_MS, onResult }) {
  let cache = null;

  async function resolve() {
    let stored;
    try {
      const snap = await db.collection(COLLECTION).doc(DOCUMENT).get();
      stored = snap && snap.exists === true ? snap.data() : null;
    } catch (_) { throw new Error('COMMERCIAL_ROSTER_UNAVAILABLE'); }
    if (!stored) throw new Error('COMMERCIAL_ROSTER_MISSING');
    const roster = validate(stored);
    assertPinned(stored, pin);
    return { roster, source: 'private', reason: null };
  }

  return {
    async current() {
      if (cache && now() - cache.at < ttlMs) return cache.value;
      // Only a verified answer is remembered: the next request after a failure asks again.
      cache = null;
      let value;
      try { value = await resolve(); }
      catch (err) {
        if (onResult) onResult('unavailable', String(err && err.message).slice(0, 64));
        throw err;
      }
      cache = { at: now(), value };
      if (onResult) onResult(value.source, value.reason);
      return value;
    },
  };
}

module.exports = { COLLECTION, DOCUMENT, DOCUMENT_PATH, PIN_SCHEMA, TTL_MS, membershipDigest, assertPinned, createRosterSource };
