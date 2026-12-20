'use strict';
// T1119–T1121 — PROTOTYPE, NOT WIRED. Closes the continuity gap found in W3: the client's single trigger request is consumed by a terminal
// "not authorized yet" answer (the app clears its intent), so a session saved BEFORE authority opened, or while the browser was closed, never gets
// evaluated. This runs the SAME materializer, server-side, once authority is open: for each member of the cohort it evaluates the evidence that is
// ALREADY persisted. It reads logs, never writes logs, never invents RIR/loads/reps/closures/questionnaires, produces no numeric application,
// and every decision still passes the materializer's own gates (STOP, window, fence, eligibility, evidence sufficiency).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const progression = require('../../api/_autonomousProgression.js');
const shadow = require('../../assets/progression-auto-apply-shadow.js');

const ROOT = 'releaseControl/';
const COHORT = /^cohort-(0[1-9]|10)$/;
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

// T1141: what the persisted logbook can and cannot support, per session. Pure and read-only; it never creates, completes or "repairs" evidence.
//   RECOMMENDATION_AVAILABLE      progrec exists (case A): evaluable by the materializer.
//   CLOSED_WITHOUT_RECOMMENDATION done_ but no progrec (case B): the recommendation is produced by the Client at completion; the server never synthesizes it.
//   SESSION_NOT_CLOSED            confirmed sets but no done_ (case B): no closure is invented.
function inspectSessionEvidence(entries) {
  entries = entries && typeof entries === 'object' ? entries : {};
  const sessions = new Map();
  const at = (w, d) => { const k = w + '_' + d; if (!sessions.has(k)) sessions.set(k, { week: Number(w), dayIndex: Number(d), sets: 0, done: false, progrec: false, postSession: false }); return sessions.get(k); };
  for (const [key, v] of Object.entries(entries)) {
    let m;
    if ((m = /^log_(\d+)_(\d+)_\d+_s\d+$/.exec(key))) { if (v && v.done === true) at(m[1], m[2]).sets++; }
    else if ((m = /^done_(\d+)_(\d+)$/.exec(key))) { if (v) at(m[1], m[2]).done = true; }
    else if ((m = /^progrec_(\d+)_(\d+)$/.exec(key))) { if (v && Array.isArray(v.recommendations) && v.recommendations.length) at(m[1], m[2]).progrec = true; }
    else if ((m = /^postsession_(\d+)_(\d+)$/.exec(key))) { if (v) at(m[1], m[2]).postSession = true; }
  }
  return [...sessions.values()].filter(s => s.sets > 0 || s.done || s.progrec).sort((a, b) => a.week - b.week || a.dayIndex - b.dayIndex).map(s => ({
    ...s, status: s.progrec ? 'RECOMMENDATION_AVAILABLE' : s.done ? 'CLOSED_WITHOUT_RECOMMENDATION' : 'SESSION_NOT_CLOSED' }));
}

async function catchUpCohortEvidence({ db, cohortId, runtime, clock = Date.now, causeRef = crypto.randomUUID() }) {
  assert.ok(COHORT.test(cohortId || '') && SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || ''), 'CATCHUP_REQUEST_INVALID');
  assert.ok(UUID.test(causeRef), 'CATCHUP_CAUSE_INVALID');
  const numeric = (await db.doc(ROOT + 'numericPilot_cohort_' + cohortId).get()).data();
  const windows = numeric && numeric.windows && typeof numeric.windows === 'object' ? Object.entries(numeric.windows) : [];
  if (numeric?.enabled !== true || windows.length === 0) return { status: 'NOT_ACTIVE', causeRef, members: {} };
  const isoClock = () => new Date(typeof clock === 'function' ? clock() : clock).toISOString();
  const members = {};
  for (const [uid, w] of windows) {
    let evidence = null;
    try {
      const [meso, root] = await Promise.all([db.doc('logs/' + uid + '/mesos/' + w.planId).get(), db.doc('logs/' + uid).get()]);
      const auth = shadow.selectLogAuthority(meso.exists ? meso.data() : null, root.exists ? root.data() : null, w.planId);
      const sessions = inspectSessionEvidence(auth && auth.entries);
      evidence = sessions.reduce((a, x) => { a[x.status] = (a[x.status] || 0) + 1; return a; }, {});
    } catch (_) { evidence = { UNREADABLE: 1 }; }
    try {
      const r = await progression.materialize(db, uid, w.planId, isoClock, {
        enforceActiveEligibility: true, causeRef, operationalAuthority: { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } },
      });
      members[uid] = { status: r && r.status, created: ((r && r.created) || []).length, evidence };
    } catch (e) {
      members[uid] = { status: 'FAILED', created: 0, evidence, recoverable: true, reason: String(e && e.message || e).split('\n')[0].slice(0, 100) };
    }
  }
  return { status: 'DONE', causeRef, members };
}

module.exports = { catchUpCohortEvidence, inspectSessionEvidence };
