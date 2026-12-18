'use strict';
const { fixture, appendExposure } = require('../../scripts/engine-validation/synthetic.cjs');
const { VERSION } = require('../../scripts/engine-continuity/reconstruct.cjs');

function sample(at = Date.parse('2026-12-17T12:00:00Z')) {
  const { clientId, planId, plan, pid } = fixture();
  const entries = {};
  for (const dayIndex of [0, 2]) {
    const sets = Object.fromEntries([0, 1, 2].map(i => [i, { ts: at - 120_000 + 10_000 * dayIndex + i }]));
    appendExposure(entries, { dayIndex, pid, reps: 12, sets });
  }
  entries.done_1_2 = { ts: at - 50 };
  entries.postsession_1_2 = { ts: at - 200, eimd: 1, articularPain: { present: false } };
  const key = { clientId, planId, revision: 1, week: 1, day: 2 };
  return { closure: { ...key, version: VERSION, closedAt: at }, key, plan, entries, pids: [pid], pid, now: at };
}
module.exports = { sample };
