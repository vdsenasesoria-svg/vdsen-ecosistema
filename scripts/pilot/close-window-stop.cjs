'use strict';
// T916: writes STOP when a temporary release ends, without depending on the terminal that opened the window. Authority
// already ends by time alone (api/_stopControl.js); this only persists that fact. It can close, never open.
const { releaseLapsed } = require('../../api/_stopControl.js');

const CONTROL = 'autoCohortRenewalControl';
const MAX_WAIT_MS = 150 * 60 * 1000;
const POLL_MS = 30 * 1000;
const released = (stop) => !!stop && stop.enabled === true && stop.stopped === false;
const closedDoc = (stop) => !!stop && stop.stopped === true && stop.enabled === false;

// The runtime SDK and the protected REST adapter name a document differently.
const controlRef = (db) => (typeof db.doc === 'function' ? db.doc('releaseControl/' + CONTROL) : db.collection('releaseControl').doc(CONTROL));

async function read(ref) {
  const snap = await ref.get();
  return snap && snap.exists ? snap.data() : null;
}

// One transaction: engages STOP only if the release it finds is past its end.
async function engageLapsedStop(db, now) {
  const ref = controlRef(db);
  if (!releaseLapsed(await read(ref), now())) return false;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap && snap.exists ? snap.data() : null;
    const at = now();
    if (!releaseLapsed(prev, at)) return false;
    const stamp = new Date(at).toISOString();
    tx.set(ref, {
      schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true,
      stopEpoch: Number.isSafeInteger(prev.stopEpoch) && prev.stopEpoch >= 0 ? prev.stopEpoch + 1 : 1,
      stopReason: 'RELEASE_WINDOW_LAPSED', stoppedAt: stamp, updatedAt: stamp,
      endedRelease: { releasedAt: prev.releasedAt || null, releasedBy: prev.releasedBy || null, releaseReason: prev.releaseReason || null },
    });
    return true;
  });
}

// T927: what the closure was scheduled for. It can be scheduled before STOP is released, so it names the window it
// means; a different window that is still running is reported, never waited for or touched.
const describes = (scope, expect) => !expect || (
  (!expect.expiresAt || Date.parse(scope.expiresAt) === Date.parse(expect.expiresAt)) &&
  (!expect.cohortId || scope.cohortId === expect.cohortId) &&
  (!expect.windowOperationId || scope.windowOperationId === expect.windowOperationId));
const windowOf = (stop) => ({ stopEpoch: stop?.stopEpoch ?? null, cohortId: stop?.releaseScope?.cohortId || null,
  expiresAt: stop?.releaseScope?.expiresAt || null });

// Waits until the end of the window found at start and closes it. It reports CLOSED_VERIFIED only after reading back a
// stopped document. A release that was closed or replaced meanwhile is left to whoever owns it.
async function closeWindowStop({ db, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = MAX_WAIT_MS, expect = null }) {
  const ref = controlRef(db);
  const first = await read(ref);
  if (!released(first)) return { outcome: closedDoc(first) ? 'ALREADY_STOPPED' : 'NOT_RELEASED', stopEpoch: first?.stopEpoch ?? null };
  if (!first.releaseScope) return { outcome: 'RELEASE_NOT_BOUND', stopEpoch: first.stopEpoch ?? null };
  // A release already past its end is closed whoever it was scheduled for: closing it can only reduce authority.
  if (!releaseLapsed(first, now()) && !describes(first.releaseScope, expect)) return { outcome: 'RELEASE_CHANGED', ...windowOf(first) };
  const end = Date.parse(first.releaseScope.expiresAt);
  if (Number.isFinite(end) && end - now() > maxWaitMs) return { outcome: 'WINDOW_TOO_FAR', stopEpoch: first.stopEpoch ?? null };
  let current = first;
  while (!releaseLapsed(current, now())) {
    await sleep(Math.min(POLL_MS, Math.max(1, end - now())));
    current = await read(ref);
    if (!released(current)) return { outcome: closedDoc(current) ? 'ALREADY_STOPPED' : 'NOT_RELEASED', stopEpoch: current?.stopEpoch ?? null };
    if (current.releaseScope?.windowOperationId !== first.releaseScope.windowOperationId || current.stopEpoch !== first.stopEpoch) {
      return { outcome: 'RELEASE_CHANGED', stopEpoch: current.stopEpoch ?? null };
    }
  }
  await engageLapsedStop(db, now);
  const after = await read(ref);
  if (!closedDoc(after)) return { outcome: 'NOT_VERIFIED', stopEpoch: after?.stopEpoch ?? null };
  return { outcome: 'CLOSED_VERIFIED', stopEpoch: after.stopEpoch ?? null };
}

// Credential-free wait for the announced end of the window. The closing step re-reads the real release afterwards.
async function waitUntil(expiresAt, { now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = MAX_WAIT_MS } = {}) {
  const end = Date.parse(expiresAt);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(String(expiresAt || '')) || !Number.isFinite(end)) throw new Error('CLOSE_WINDOW_EXPIRY_REQUIRED');
  if (end - now() > maxWaitMs) throw new Error('CLOSE_WINDOW_TOO_FAR');
  while (now() < end) await sleep(Math.min(POLL_MS, end - now()));
}

const SAFE = new Set(['CLOSED_VERIFIED', 'ALREADY_STOPPED']);

module.exports = { closeWindowStop, engageLapsedStop, waitUntil, MAX_WAIT_MS, SAFE };
