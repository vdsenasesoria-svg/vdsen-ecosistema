'use strict';
// T1113: independent close when a released window has no effective activation by its deadline.
// Same contract as close-window-stop: it can close, never open; it names the window it was scheduled for; a different window is left alone;
// it reports CLOSED only after reading back a stopped document. It runs where the operator is not needed.
const { releaseLapsed } = require('../../api/_stopControl.js');
const { integrationActive } = require('./window-lifecycle.cjs');

const CONTROL = 'releaseControl/autoCohortRenewalControl';
const MAX_WAIT_MS = 150 * 60 * 1000;
const POLL_MS = 30 * 1000;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const released = (s) => !!s && s.enabled === true && s.stopped === false;
const closedDoc = (s) => !!s && s.stopped === true && s.enabled === false;
const CONTENTION_ATTEMPTS = 8;
const SPREAD_MS = 1500;
const POLL_SLICE_MS = 250;
const SAFE = new Set(['ACTIVATION_CONFIRMED', 'CLOSED_NO_ACTIVATION_VERIFIED', 'ALREADY_STOPPED', 'NOT_RELEASED', 'WINDOW_ALREADY_LAPSED']);

async function readDoc(db, path) {
  const snap = await db.doc(path).get();
  return snap && snap.exists ? snap.data() : null;
}
const txRead = async (tx, db, path) => { const snap = await tx.get(db.doc(path)); return snap && snap.exists ? snap.data() : null; };

function parseDeadline(deadlineIso) {
  const ms = Date.parse(deadlineIso);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(String(deadlineIso || '')) || !Number.isFinite(ms)) throw new Error('ACTIVATION_DEADLINE_REQUIRED');
  return ms;
}

// Waits for the deadline (credential-free in the workflow: this also polls so a window closed or replaced meanwhile ends the wait),
// then closes the window only if the integration is still not effectively active. `expect` is mandatory: { windowOperationId, cohortId }.
async function activationDeadlineStop({ db, deadlineIso, expect, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxWaitMs = MAX_WAIT_MS, random = Math.random, maxAttempts = CONTENTION_ATTEMPTS }) {
  if (!expect || !ID.test(expect.windowOperationId || '') || !/^cohort-\d{2}$/.test(expect.cohortId || '')) throw new Error('ACTIVATION_DEADLINE_WINDOW_REQUIRED');
  const deadline = parseDeadline(deadlineIso);
  if (deadline - now() > maxWaitMs) return { outcome: 'DEADLINE_TOO_FAR' };
  const same = (scope) => !!scope && scope.windowOperationId === expect.windowOperationId && scope.cohortId === expect.cohortId;
  const cohortDocs = async (read) => [await read('releaseControl/numericPilot_cohort_' + expect.cohortId), await read('releaseControl/autonomousProgression_cohort_' + expect.cohortId)];

  while (now() < deadline) {
    await sleep(Math.min(POLL_MS, Math.max(1, deadline - now())));
    const ctl = await readDoc(db, CONTROL);
    if (closedDoc(ctl)) return { outcome: 'ALREADY_STOPPED', stopEpoch: ctl.stopEpoch ?? null };
    if (released(ctl) && !same(ctl.releaseScope)) return { outcome: 'RELEASE_CHANGED', stopEpoch: ctl.stopEpoch ?? null };
  }

  const ctl = await readDoc(db, CONTROL);
  if (closedDoc(ctl)) return { outcome: 'ALREADY_STOPPED', stopEpoch: ctl.stopEpoch ?? null };
  if (!released(ctl)) return { outcome: 'NOT_RELEASED', stopEpoch: ctl ? ctl.stopEpoch ?? null : null };
  if (!same(ctl.releaseScope)) return { outcome: 'RELEASE_CHANGED', stopEpoch: ctl.stopEpoch ?? null };
  if (releaseLapsed(ctl, now())) return { outcome: 'WINDOW_ALREADY_LAPSED', stopEpoch: ctl.stopEpoch ?? null };
  const [num, auto] = await cohortDocs((p) => readDoc(db, p));
  if (integrationActive(num, auto)) return { outcome: 'ACTIVATION_CONFIRMED', stopEpoch: ctl.stopEpoch ?? null };

  // The decision is taken again inside the transaction: an activation that lands at the last moment wins, and so does a replaced window.
  // T1156: two lane processes (a retry while the first still waits) contend for the same document; the loser used to die with a 409 lock timeout. Contention is
  // retried a few times and, if the other process already closed it, that is the verified outcome.
  const contention = (e) => /409|lock timeout|ABORTED|contention/i.test(String(e && e.message || e));
  // Processes launched for the same window wake at the same instant; spreading their first write lets the first one close it and the rest verify it
  // with a plain read instead of contending for the document.
  await sleep(Math.floor(random() * SPREAD_MS));
  { const early = await readDoc(db, CONTROL); if (closedDoc(early)) return { outcome: 'ALREADY_STOPPED', stopEpoch: early.stopEpoch ?? null }; }
  let wrote = false;
  for (let attempt = 1; ; attempt++) {
    try { wrote = await closeOnce(); break; }
    catch (e) {
      if (!contention(e)) throw e;
      const seen = await readDoc(db, CONTROL);
      if (closedDoc(seen)) return { outcome: 'ALREADY_STOPPED', stopEpoch: seen.stopEpoch ?? null };
      if (attempt >= maxAttempts) throw e;
      // T1332: two (or ten) processes that read the same documents and then write hold each other's lock: every attempt of every contender ends in a lock timeout.
      // A contender that waits does NOT hold a transaction, so the wait is long, random and growing (full jitter, up to 8 s) and is spent polling for the winner's STOP
      // with plain reads. One of them re-enters alone, commits, and the rest find the verified STOP. The write is unchanged and still decided inside the transaction.
      const waitMs = Math.floor(random() * Math.min(8000, 1000 * 2 ** (attempt - 1))) + 20;
      for (let waited = 0; waited < waitMs; waited += POLL_SLICE_MS) {
        await sleep(Math.min(POLL_SLICE_MS, waitMs - waited));
        const polled = await readDoc(db, CONTROL);
        if (closedDoc(polled)) return { outcome: 'ALREADY_STOPPED', stopEpoch: polled.stopEpoch ?? null };
      }
    }
  }
  async function closeOnce() { return db.runTransaction(async (tx) => {
    const cur = await txRead(tx, db, CONTROL);
    if (!released(cur) || !same(cur.releaseScope)) return false;
    const [n2, a2] = await cohortDocs((p) => txRead(tx, db, p));
    if (integrationActive(n2, a2)) return false;
    const stamp = new Date(now()).toISOString();
    tx.set(db.doc(CONTROL), {
      schema: 'vdsen-auto-cohort-renewal-control-v1', enabled: false, stopped: true,
      stopEpoch: Number.isSafeInteger(cur.stopEpoch) && cur.stopEpoch >= 0 ? cur.stopEpoch + 1 : 1,
      stopReason: 'ACTIVATION_DEADLINE_MISSED', stoppedAt: stamp, updatedAt: stamp,
      endedRelease: { releasedAt: cur.releasedAt || null, releasedBy: cur.releasedBy || null, releaseReason: cur.releaseReason || null },
    });
    return true;
  }); }
  const after = await readDoc(db, CONTROL);
  if (closedDoc(after)) return { outcome: wrote ? 'CLOSED_NO_ACTIVATION_VERIFIED' : 'ALREADY_STOPPED', stopEpoch: after.stopEpoch ?? null };
  if (!wrote && released(after) && same(after.releaseScope)) return { outcome: 'ACTIVATION_CONFIRMED', stopEpoch: after.stopEpoch ?? null };
  return { outcome: wrote ? 'NOT_VERIFIED' : 'RELEASE_CHANGED', stopEpoch: after ? after.stopEpoch ?? null : null };
}

module.exports = { activationDeadlineStop, SAFE, MAX_WAIT_MS };
