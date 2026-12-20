'use strict';
// T1229 (ANALYTIC MODEL, no production effect): compares six ways to evaluate progression for 25..1000 clients without
// widening the productive membership. These are MODEL numbers from explicit assumptions, NOT Firestore measurements
// (in-memory compute speed was measured separately by engine-scale-experiment.cjs and must not be confused with remote latency).
const A = {
  readsPerClientPass: 4, fixedReadsPerPass: 3, passesPerOpenDay: 120 /* every 5 min for 10 h */, sessionsPerClientDay: 0.5,
  readLatencyMs: 30, concurrency: 10, cpuMsPerClient: 0.75, maxMembersPerCohort: 10, groupSize: 100, shardSize: 50,
  usdPer100kReads: 0.06, usdPer100kWrites: 0.18, writesPerDecision: 2, decisionsPerClientDay: 0.5,
};
function model(n, arch) {
  const passes = A.passesPerOpenDay;
  let reads, invocations, passWallMs, isolation, contention;
  const perClient = A.readsPerClientPass;
  switch (arch) {
    case 'cohortes_fijas_10': { const c = Math.ceil(n / A.maxMembersPerCohort); reads = passes * (c * A.fixedReadsPerPass + n * perClient); invocations = passes * c; passWallMs = Math.ceil(n / A.maxMembersPerCohort / 5) * (A.maxMembersPerCohort / A.concurrency) * perClient * A.readLatencyMs; isolation = 'por cohorte'; contention = 'alta: 1 lock/época por cohorte'; break; }
    case 'particion_por_cliente': { reads = passes * (n * (1 + perClient)); invocations = passes * Math.ceil(n / A.shardSize); passWallMs = (A.shardSize / A.concurrency) * (1 + perClient) * A.readLatencyMs; isolation = 'por cliente (doc de autorizacion propio)'; contention = 'baja: sin lock compartido'; break; }
    case 'grupos_dinamicos': { const g = Math.ceil(n / A.groupSize); reads = passes * (g * A.fixedReadsPerPass + n * perClient); invocations = passes * g; passWallMs = (A.groupSize / A.concurrency) * perClient * A.readLatencyMs; isolation = 'por grupo'; contention = 'media'; break; }
    case 'individual_autorizado': { reads = passes * n * (A.fixedReadsPerPass + perClient); invocations = passes * n; passWallMs = (A.fixedReadsPerPass + perClient) * A.readLatencyMs; isolation = 'por cliente'; contention = 'baja'; break; }
    case 'barridos_por_lotes': { reads = passes * (A.fixedReadsPerPass + n * perClient); invocations = passes * Math.ceil(n / A.shardSize); passWallMs = (A.shardSize / A.concurrency) * perClient * A.readLatencyMs; isolation = 'por lote'; contention = 'media'; break; }
    case 'basado_en_eventos': { const ev = n * A.sessionsPerClientDay; reads = ev * (A.fixedReadsPerPass + perClient); invocations = ev; passWallMs = (A.fixedReadsPerPass + perClient) * A.readLatencyMs; isolation = 'por evento/cliente'; contention = 'baja'; break; }
  }
  const writes = n * A.decisionsPerClientDay * A.writesPerDecision;
  const usd = reads / 1e5 * A.usdPer100kReads + writes / 1e5 * A.usdPer100kWrites;
  const heapMb = Math.round((n * 4800) / 1048576 * 10) / 10; // ~4.8 kB/client in memory (measured order of magnitude, engine-scale-experiment)
  return { clients: n, arch, readsPerDay: Math.round(reads), writesPerDay: Math.round(writes), invocationsPerDay: Math.round(invocations),
    passWallSeconds: Math.round(passWallMs / 100) / 10, usdPerDayEstimate: Math.round(usd * 1000) / 1000, heapMbEstimate: heapMb, isolation, contention,
    recoveryNote: arch === 'basado_en_eventos' ? 'requiere barrido de recuperación para eventos perdidos' : 'el siguiente barrido recupera' };
}
const ARCHS = ['cohortes_fijas_10', 'particion_por_cliente', 'grupos_dinamicos', 'individual_autorizado', 'barridos_por_lotes', 'basado_en_eventos'];
const SIZES = [25, 50, 100, 250, 500, 1000];
if (require.main === module) console.log(JSON.stringify(SIZES.flatMap(n => ARCHS.map(a => model(n, a)))));
module.exports = { model, ARCHS, SIZES, A };
