'use strict';
// T1119–T1121 — PROTOTYPE, NOT WIRED. Closes the continuity gap found in W3: the client's single trigger request is consumed by a terminal
// "not authorized yet" answer (the app clears its intent), so a session saved BEFORE authority opened, or while the browser was closed, never gets
// evaluated. This runs the SAME materializer, server-side, once authority is open: for each member of the cohort it evaluates the evidence that is
// ALREADY persisted. It reads logs, never writes logs, never invents RIR/loads/reps/closures/questionnaires, produces no numeric application,
// and every decision still passes the materializer's own gates (STOP, window, fence, eligibility, evidence sufficiency).
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const progression = require('../../api/_autonomousProgression.js');

const ROOT = 'releaseControl/';
const COHORT = /^cohort-(0[1-9]|10)$/;
const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

async function catchUpCohortEvidence({ db, cohortId, runtime, clock = Date.now, causeRef = crypto.randomUUID() }) {
  assert.ok(COHORT.test(cohortId || '') && SHA.test(runtime?.sha || '') && /^dpl_[A-Za-z0-9]+$/.test(runtime?.deploymentId || ''), 'CATCHUP_REQUEST_INVALID');
  assert.ok(UUID.test(causeRef), 'CATCHUP_CAUSE_INVALID');
  const numeric = (await db.doc(ROOT + 'numericPilot_cohort_' + cohortId).get()).data();
  const windows = numeric && numeric.windows && typeof numeric.windows === 'object' ? Object.entries(numeric.windows) : [];
  if (numeric?.enabled !== true || windows.length === 0) return { status: 'NOT_ACTIVE', causeRef, members: {} };
  const isoClock = () => new Date(typeof clock === 'function' ? clock() : clock).toISOString();
  const members = {};
  for (const [uid, w] of windows) {
    try {
      const r = await progression.materialize(db, uid, w.planId, isoClock, {
        enforceActiveEligibility: true, causeRef, operationalAuthority: { enabled: true, runtime: { sha: runtime.sha, deploymentId: runtime.deploymentId } },
      });
      members[uid] = { status: r && r.status, created: ((r && r.created) || []).length };
    } catch (e) {
      members[uid] = { status: 'FAILED', created: 0, reason: String(e && e.message || e).split('\n')[0].slice(0, 100) };
    }
  }
  return { status: 'DONE', causeRef, members };
}

module.exports = { catchUpCohortEvidence };
