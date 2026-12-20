'use strict';
// T1160: compute cost of the REAL server evaluation (materializeRecords) over synthetic populations, plus an explicit operations model. Synthetic data only
// (tests/fixtures scenarios), in memory, no network, no Firestore. Prints JSON.
const path = require('node:path');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const consumer = require('../../assets/progression-application-consumer.js');
const fixture = require('../../tests/fixtures/t583-real-client-capture.json').scenarios.A;

function one(i) {
  const clientId = 'syn-client-' + i, planId = 'syn-plan-' + i;
  const plan = { ...structuredClone(fixture.plan), clientId };
  return shadow.materializeRecords({ clientId, planId, activePlanId: planId, plan, interventions: [], entries: structuredClone(fixture.entriesThroughW2), records: {}, overlays: {},
    structural: true, at: '2026-12-19T15:00:00.000Z', isStarted: consumer.targetStarted });
}
function run(n) {
  if (global.gc) global.gc();
  const heap0 = process.memoryUsage().heapUsed, t0 = process.hrtime.bigint();
  let created = 0, peak = heap0;
  for (let i = 0; i < n; i++) { created += one(i).created.length; peak = Math.max(peak, process.memoryUsage().heapUsed); }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { clients: n, totalMs: Math.round(ms), msPerClient: +(ms / n).toFixed(2), recordsCreated: created, peakHeapDeltaMB: +((peak - heap0) / 1048576).toFixed(1) };
}
run(5); // warm-up
const results = [25, 100, 250, 500].map(run);
// Operations model for ONE sweep pass per client (assumptions are explicit; see the document):
//   reads : client, plan, meso log, root log, cohort/runtime/stop control (shared, amortized) ≈ 4 per client + 3 shared
//   writes: 1 transaction with 1 write ONLY when a decision is created or staled; 0 on a repeat pass (idempotent)
const model = (n, passesPerDay, writeShare) => ({ clients: n, readsPerPass: n * 4 + 3, writesPerPassFirst: Math.round(n * writeShare), writesPerPassRepeat: 0, readsPerDay: (n * 4 + 3) * passesPerDay });
console.log(JSON.stringify({ schema: 'vdsen-scale-experiment-v1', node: process.version, compute: results, opsModel: [25, 100, 250, 500].map((n) => model(n, 96, 0.25)),
  assumptions: ['one sweep every 15 min (96/day) only while a window is open; outside windows the sweep is paused (0 passes)', '4 document reads per client per pass; writes in 25% of passes only the first time', 'compute measured here is the pure evaluation; Firestore latency is NOT measured'] }, null, 1));
