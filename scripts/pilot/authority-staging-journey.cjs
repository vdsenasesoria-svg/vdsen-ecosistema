'use strict';
// T917: the whole path on an isolated store with synthetic data, reusing the engine's own materializer and application
// transaction: event -> authority -> evaluation -> recommendation -> materialisation -> persistence -> confirmation ->
// application -> confirmation -> audit. It is not part of any served surface and cannot reach a real record.
const A = require('./authority-grant.cjs');
const shadow = require('../../assets/progression-auto-apply-shadow.js');
const consumer = require('../../assets/progression-application-consumer.js');
const equipment = require('../../assets/progression-equipment-resolver.js');
const { resultClassOf } = require('../../api/_progressionDiagnostics.js');

const PID = 'pid-synthetic-1';
const sameSet = (value) => ({ done: true, carga: '100', reps: '10', unit: 'KG', rir: 2, rir_real: 4, ics: 7.5, prescriptionExerciseId: PID, ts: value });

// A client the engine would evaluate: two weeks of logged sets and the recommendation the client app computed from them.
function syntheticWorld(clientId, planId, at) {
  const entries = {};
  [1, 2].forEach((week) => [0, 1, 2].forEach((set) => { entries['log_' + week + '_0_0_s' + set] = sameSet(at - (3 - week) * 7 * 86400000 + set); }));
  entries.progrec_2_0 = { calculatedAt: new Date(at - 60000).toISOString(), weekNum: 2, deloadTriggers: [], recommendations: [{
    exerciseName: 'Synthetic press', prescriptionExerciseId: PID, executionExerciseId: PID, isSubstitution: false, authorizedSubstitution: true,
    action: 'maintain', newLoad: 100, newSets: 3, newReps: 12, prescribedRIR: 1, observedRIR: 4, observedICS: 7.5, observedPump: null,
    repRangeTarget: { low: 8, high: 12 }, rirTarget: 0, setMetrics: { validSetCount: 3, minRIR: 4, maxRIR: 4, setsWithinRirBand: 0, setsAtTopRange: 0, setCompletionRate: 1 } }] };
  const plan = { schema: 'vdsen-plan-v2', clientId, coachId: 'coach-synthetic', status: 'active', weeks: 4, daysPerWeek: 1,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    days: [{ dayIndex: 0, label: 'Synthetic', exercises: [{ prescriptionExerciseId: PID, exerciseName: 'Synthetic press', technique: 'straight',
      repsRange: { min: 8, max: 12 }, sets: [0, 1, 2].map((setIndex) => ({ setIndex, repsTarget: 10, rirTarget: 2, load: 0, restSeconds: 90 })) }] }] };
  return { ['doc-plan:' + clientId]: plan, ['client:' + clientId]: { activePlanId: planId, coachInterventions: [] },
    ['meso:' + clientId]: { planId, entries, progressionApplications: {}, nextExposureOverlays: {} } };
}

const snapshot = (value) => ({ exists: () => value !== undefined, data: () => value });

const materialise = (now) => ({
  read: async (tx, request, principal) => {
    const id = principal.identityKey;
    const meso = await tx.get('meso:' + id), plan = await tx.get('doc-plan:' + id), client = await tx.get('client:' + id);
    if (!meso || !plan || !client) return { refuse: ['SOURCE_MISSING'] };
    const out = shadow.materializeRecords({ clientId: id, planId: request.planRef.planId, activePlanId: client.activePlanId, plan,
      interventions: [], entries: meso.entries, records: meso.progressionApplications, overlays: meso.nextExposureOverlays,
      structural: true, at: new Date(now()).toISOString(), isStarted: consumer.targetStarted });
    return { meso, out };
  },
  write: (tx, data, request, principal) => {
    tx.set('meso:' + principal.identityKey, Object.assign({}, data.meso, { progressionApplications: data.out.records }));
    return { created: data.out.created.length };
  },
});

// The engine's own application transaction, fed with the ledger's transaction. Its writes are buffered until commit.
const apply = (recordKey, now) => ({
  read: async (tx, request, principal) => {
    const id = principal.identityKey, meso = await tx.get('meso:' + id), plan = await tx.get('doc-plan:' + id), client = await tx.get('client:' + id);
    const docs = { meso, plan, client };
    let next = null;
    const adapter = { get: async (ref) => snapshot(docs[ref]), set: (ref, data) => { if (ref === 'meso') next = Object.assign({}, meso, data); } };
    // Same resolution the runtime falls back to when no equipment is configured.
    const record = meso?.progressionApplications?.[recordKey];
    const equipmentResolution = record ? equipment.resolveAdvisoryLoad({ magnitude: record.magnitude }) : null;
    const out = await consumer.applyOverlayTransaction(adapter, { meso: 'meso', plan: 'plan', client: 'client' }, { recordKey,
      context: { clientId: id, planId: request.planRef.planId, equipmentResolution, now: new Date(now()).toISOString(), resolveNextExposure: shadow.resolveNextExposure,
        canaryScope: { enabled: true, clientIds: [id], prescriptionExerciseIds: [PID] } } }, { trustedServerNumericApply: true });
    return out.written ? { next, out } : { refuse: ['APPLY_' + String(out.reason || 'DECLINED')] };
  },
  write: (tx, data, request, principal) => {
    tx.set('meso:' + principal.identityKey, data.next);
    return { overlayKey: data.out.overlayKey };
  },
});

// Returns one entry per stage, with sanitised outcomes only.
async function runJourney({ ledger, principal, grantId, planRef, now, runId = 'journey' }) {
  const steps = [];
  const request = (kind, suffix) => ({ requestId: (runId + '-' + suffix).padEnd(8, '0'), kind, grantId, planRef,
    operation: { week: 2, day: 0, changes: kind === 'APPLY_NUMERIC' ? [{ pid: PID }] : [] } });
  const record = (stage, ok, detail) => { steps.push(Object.assign({ stage, ok }, detail)); return ok; };

  const seen = await ledger.evaluate(request('EVALUATE', 'evaluate'), principal);
  if (!record('evaluation', seen.allow, { reasons: seen.reasons })) return { ok: false, steps };

  async function write(stage, kind, suffix, effect) {
    const asked = request(kind, suffix);
    const reserved = await ledger.reserve(asked, principal);
    if (!record(stage + ':reserved', reserved.allow, { reasons: reserved.reasons })) return null;
    const done = await ledger.execute(asked, principal, effect);
    const declined = (done.reasons || []).some((r) => r.startsWith('APPLY_'));
    const trace = { outcome: done.allow ? 'MATERIALIZED' : declined ? 'SOURCE_INVALID' : 'OUT_OF_ALLOWLIST', created: done.confirmation?.summary?.created || 0,
      applied: kind === 'APPLY_NUMERIC' && done.allow ? 1 : 0 };
    if (!record(stage + ':persisted', done.allow, { reasons: done.reasons, resultClass: resultClassOf(trace) })) return null;
    const usable = await ledger.confirm(asked.requestId, principal);
    return record(stage + ':confirmed', usable.usable, { state: usable.state, reasons: usable.reasons }) ? done : null;
  }

  const made = await write('materialisation', 'MATERIALIZE', 'material', materialise(now));
  if (!made) return { ok: false, steps };
  return { ok: true, steps, apply: (recordKey) => write('application', 'APPLY_NUMERIC', 'apply', apply(recordKey, now)) };
}

module.exports = { runJourney, syntheticWorld, materialise, apply, PID, A };
