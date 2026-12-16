'use strict';
// Synthetic authority world shared by the unit and emulator suites. No real identity appears here.
const RT = 'a'.repeat(40);
const T0 = 1_800_000_000_000;
const HOUR = 3600000;
const who = { identityKey: 'synthetic-a' };
const grant = (over) => Object.assign({ id: 'grant-1', stage: 2, permissions: ['EVALUATE', 'APPLY_NUMERIC'], subject: { identityKey: 'synthetic-a' },
  planRef: { planId: 'plan-1', revision: 3 }, window: { from: T0, to: T0 + 2 * HOUR }, runtimeSha: RT, stopEpoch: 10,
  cohortId: 'cohort-x', cohortGeneration: 33, revokedAt: null }, over);
const request = (over) => Object.assign({ requestId: 'request-0001', kind: 'APPLY_NUMERIC', grantId: 'grant-1', planRef: { planId: 'plan-1', revision: 3 },
  operation: { week: 2, day: 0, changes: [{ pid: 'pid-1', load: 62.5 }] } }, over);
const world = (over) => Object.assign({
  'grant:grant-1': grant(), 'authority:stop': { stopped: false, epoch: 10 }, 'authority:global': { runtimeSha: RT, numericApply: true },
  'authority:membership': { members: ['synthetic-a', 'synthetic-b'] }, 'cohort:cohort-x': { id: 'cohort-x', open: true, generation: 33, members: ['synthetic-a'] },
  'plan:synthetic-a': { planId: 'plan-1', revision: 3 } }, over);
// The effect of an application: a target document and a counter that exposes any second application.
const effect = {
  read: async (tx, r, p) => (await tx.get('target:' + p.identityKey)) || { applications: 0 },
  write: (tx, data, r, p) => { tx.set('target:' + p.identityKey, { applications: data.applications + 1, changes: r.operation.changes }); return { applications: data.applications + 1 }; },
};
// In memory store with the two properties the ledger relies on: one transaction at a time and all or nothing commits.
function memoryStore(initial, commitClock = Date.now) {
  const docs = new Map(Object.entries(JSON.parse(JSON.stringify(initial || {}))));
  const created = new Map();
  let line = Promise.resolve();
  const faults = { beforeCommit: 0, afterCommit: 0 };
  return {
    docs, faults, created,
    transact: (fn) => {
      const run = line.then(async () => {
        const writes = [];
        const out = await fn({
          get: async (k) => { if (writes.length) throw new Error('READ_AFTER_WRITE'); return docs.has(k) ? JSON.parse(JSON.stringify(docs.get(k))) : undefined; },
          committedAt: async (k) => { if (writes.length) throw new Error('READ_AFTER_WRITE'); return created.get(k); },
          set: (k, v) => writes.push([k, JSON.parse(JSON.stringify(v))]),
        });
        if (faults.beforeCommit > 0) { faults.beforeCommit--; throw new Error('CRASH_BEFORE_COMMIT'); }
        // A slow commit: the clock moves between the last check of the body and the instant the store assigns.
        const instant = commitClock() + (faults.commitDelay || 0);
        writes.forEach(([k, v]) => { docs.set(k, v); if (!created.has(k)) created.set(k, instant); });
        if (faults.afterCommit > 0) { faults.afterCommit--; throw new Error('LOST_ANSWER'); }
        return out;
      });
      line = run.catch(() => {});
      return run;
    },
  };
}
module.exports = { RT, T0, HOUR, who, grant, request, world, effect, memoryStore };
