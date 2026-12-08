'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { coachSandbox } = require('./helpers/coach-plan-import.js');
const { fnSrc, harness, newPlans, backups } = require('./helpers/coach-assign-harness.js');

const ROOT = path.resolve(__dirname, '..');
const COACH_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-coach.html'), 'utf8');
const CLIENT_HTML = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');

function extractClientFn(name) {
  let i = CLIENT_HTML.indexOf('async function ' + name + '(');
  if (i < 0) i = CLIENT_HTML.indexOf('function ' + name + '(');
  assert.ok(i >= 0, 'Missing client fn: ' + name);
  let d = 0, q = null, esc = false;
  for (let k = CLIENT_HTML.indexOf('{', i); k < CLIENT_HTML.length; k++) {
    const c = CLIENT_HTML[k];
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
    if (c === '/' && CLIENT_HTML[k + 1] === '/') { k = CLIENT_HTML.indexOf('\n', k); continue; }
    if (c === '/' && CLIENT_HTML[k + 1] === '*') { k = CLIENT_HTML.indexOf('*/', k) + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') d++;
    else if (c === '}' && --d === 0) return CLIENT_HTML.slice(i, k + 1);
  }
  throw new Error('Unbalanced client fn: ' + name);
}

function makeV2Plan(overrides = {}) {
  return {
    schema: 'vdsen-plan-v2',
    clientId: overrides.clientId || 'client-source-A',
    weeks: 6,
    daysPerWeek: 1,
    rirByWeek: { 1: 3, 2: 3, 3: 2, 4: 2, 5: 1, 6: 4 },
    entrenamiento: {
      days: [{
        dayIndex: 0,
        label: 'Día 1 — Fuerza + SST',
        exercises: [
          {
            exerciseName: 'Press Banca Barra',
            prescriptionExerciseId: 'pid-source-A-1',
            technique: 'rest_pause',
            techniqueFromWeek: 3,
            sets: [
              { setIndex: 0, repsTarget: 8, rirTarget: 2, load: 80, restSeconds: 150 },
              { setIndex: 1, repsTarget: 999, rirTarget: 0, load: 70, restSeconds: 120 },
            ],
          },
          {
            exerciseName: 'Prensa 45',
            prescriptionExerciseId: 'pid-source-A-2',
            technique: 'sst_riv',
            techniqueFromWeek: 2,
            sets: [
              { setIndex: 0, repsTarget: 'SST-PROTOCOL', rirTarget: 0, load: 160, restSeconds: 90 },
              { setIndex: 1, repsTarget: 'SST-RIV-PROTOCOL', rirTarget: 0, load: 140, restSeconds: 45 },
            ],
          },
        ],
      }],
    },
    nutricion: { calorias: 2600, proteina: 180, carbos: 300, grasas: 75, comidas: [] },
    suplementacion: { tiers: [{ nombre: 'Base', items: [{ nombre: 'Creatina', dosis: '5g' }] }] },
    ...overrides,
  };
}

function makeModalHarness(initDocs = {}, opts = {}) {
  const h = harness(initDocs, opts);
  const els = {
    _importPlanTa: { value: '' },
    _importPlanPreview: { innerHTML: '' },
    _importPlanStatus: { textContent: '' },
    planBuilder: { innerHTML: '' },
    parsedPlanPreview: { innerHTML: '' },
    jsonPlanStatus: { innerHTML: '' },
    planClientSelect: { value: opts.selected || 'cl1' },
  };
  h.els = els;
  h.ctx.document = {
    getElementById: (id) => els[id] || null,
    querySelector: () => ({ disabled: false, textContent: 'Guardar y activar plan' }),
    createElement: () => ({ style: {}, remove() {}, querySelector: () => ({}), appendChild() {} }),
    body: { appendChild() {} },
  };
  h.ctx._escH = (s) => String(s ?? '');
  h.ctx._detailClientId = opts.selected || 'cl1';
  h.ctx.parsePlanText = () => null;
  h.ctx._nutritionJsonToPlan = (n) => ({ calorias: String(n.calorias || ''), texto: 'ok' });
  h.ctx._supplementsJsonToPlan = (s) => (s && Array.isArray(s.tiers) ? 'Creatina 5g' : null);
  h.ctx._runPreWritePlanGate = () => (opts.gateResult || { status: 'PASS', blockers: [], warnings: [] });
  h.ctx.window._runPreWritePlanGate = h.ctx._runPreWritePlanGate;
  const assignFns = [
    '_extractOutermostJson', '_extractJsonBlocks', '_classifyBlocks',
    '_validateImportTrainingBlock', '_mergeV2TrainingMeta', '_normalizeTrainingPlan',
    '_renderPlanEngineSyncStatus',
  ];
  const lenientSrc = COACH_HTML.slice(COACH_HTML.indexOf('function _lenientJson(str)'), COACH_HTML.indexOf('// String-aware:'));
  vm.runInContext(
    lenientSrc + '\n' +
    assignFns.map(fnSrc).join('\n') + '\n' +
    COACH_HTML.slice(COACH_HTML.indexOf('window._previewModalImportJson ='), COACH_HTML.indexOf('window._modalImportPlan =')) + '\n' +
    COACH_HTML.slice(COACH_HTML.indexOf('window._submitModalImport = async function'), COACH_HTML.indexOf('//  T176-179')),
    h.ctx
  );
  return h;
}

test('T890-JSON-1: Modal preview + submit preserve vdsen-plan-v2 metadata, SST-PROTOCOL, SST-RIV-PROTOCOL, 999, techniqueFromWeek, and rest_pause', async () => {
  const init = {
    'clients/clB': { coachId: 'c1', displayName: 'Client B', activePlanId: 'pB0', nutritionPlan: { calorias: '2000' }, nutritionRaw: { calorias: 2000 } },
    'plans/pB0': { coachId: 'c1', clientId: 'clB', status: 'active', weeks: 4, days: [{ label: 'Old B', exercises: [{ exerciseName: 'Remo', prescriptionExerciseId: 'pid-B-old' }] }], updatedAt: '2026-09-01T00:00:00.000Z' },
  };
  const h = makeModalHarness(init, { selected: 'clB' });
  h.els._importPlanTa.value = JSON.stringify(makeV2Plan({ clientId: 'client-source-A' }));

  h.ctx.window._previewModalImportJson('clB');
  assert.match(h.els._importPlanStatus.textContent, /Estructura validada/);
  assert.match(h.els._importPlanPreview.innerHTML, /Vista previa lista/);

  await h.ctx.window._submitModalImport('json', 'clB');
  const np = newPlans(h);
  assert.equal(np.length, 1);
  const newPlan = h.st.data[np[0]];
  assert.equal(newPlan.clientId, 'clB');
  assert.deepEqual(newPlan.rirByWeek, { 1: 3, 2: 3, 3: 2, 4: 2, 5: 1, 6: 4 });
  assert.equal(newPlan.rirByWeekSource, 'generator');
  const ex0 = newPlan.days[0].exercises[0];
  const ex1 = newPlan.days[0].exercises[1];
  assert.equal(ex0.technique, 'rest-pause');
  assert.equal(ex0.techniqueFromWeek, 3);
  assert.equal(ex0.sets[0].repsTarget, 8);
  assert.equal(ex0.sets[1].repsTarget, 999);
  assert.equal(ex1.techniqueFromWeek, 2);
  assert.equal(ex1.sets[0].repsTarget, 'SST-PROTOCOL');
  assert.equal(ex1.sets[1].repsTarget, 'SST-RIV-PROTOCOL');
  // Foreign client's PIDs must NEVER be reused for Client B
  assert.notEqual(ex0.prescriptionExerciseId, 'pid-source-A-1');
  assert.notEqual(ex1.prescriptionExerciseId, 'pid-source-A-2');
  // Backup of outgoing plan keeps Client B's ORIGINAL nutrition, not incoming nutrition
  const bk = h.st.data[backups(h)[0]];
  assert.equal(bk.nutritionDisplay.calorias, '2000');
  // Post-save client doc receives incoming nutrition & supplements
  assert.equal(h.st.data['clients/clB'].nutritionPlan.calorias, '2600');
  assert.equal(h.st.data['clients/clB'].supplementPlan, 'Creatina 5g');
});

test('T890-JSON-2: Invalid or incompatible JSON in modal is rejected with ZERO Firestore writes (no nutrition partial write)', async () => {
  const init = {
    'clients/cl1': { coachId: 'c1', activePlanId: 'p0', nutritionPlan: { calorias: '1900' } },
    'plans/p0': { coachId: 'c1', clientId: 'cl1', status: 'active', weeks: 4, days: [] },
  };
  for (const badInput of [
    '{not valid json',
    JSON.stringify(makeV2Plan({
      entrenamiento: {
        days: [{ dayIndex: 0, label: 'Día 1', exercises: [{ exerciseName: 'Sentadilla', sets: [{ repsTarget: 8, rirTarget: 9, load: -10 }] }] }],
      },
    })),
  ]) {
    const h = makeModalHarness(init, { selected: 'cl1' });
    h.els._importPlanTa.value = badInput;
    h.ctx.window._previewModalImportJson('cl1');
    assert.match(h.els._importPlanPreview.innerHTML, /JSON inválido|JSON incompatible/);
    await h.ctx.window._submitModalImport('json', 'cl1');
    assert.match(h.els._importPlanStatus.textContent, /JSON rechazado/);
    assert.equal(newPlans(h).length, 0);
    assert.equal(h.st.log.commits, 0);
    assert.equal(h.st.data['clients/cl1'].nutritionPlan.calorias, '1900');
    assert.equal(h.st.data['clients/cl1'].activePlanId, 'p0');
  }
});

test('T890-JSON-3: Modal aborts nutrition/supplements writes when saveImportedPlan returns false (declined or LOG_INIT_PENDING)', async () => {
  const init = {
    'clients/cl1': { coachId: 'c1', activePlanId: 'p0', nutritionPlan: { calorias: '2100' } },
    'plans/p0': { coachId: 'c1', clientId: 'cl1', status: 'active', weeks: 4, days: [] },
  };
  // Case A: Coach declines replace confirm
  const hDecline = makeModalHarness(init, { selected: 'cl1', confirm: false });
  hDecline.els._importPlanTa.value = JSON.stringify(makeV2Plan());
  await hDecline.ctx.window._submitModalImport('json', 'cl1');
  assert.equal(newPlans(hDecline).length, 0);
  assert.equal(hDecline.st.data['clients/cl1'].nutritionPlan.calorias, '2100');
  assert.match(hDecline.els._importPlanStatus.textContent, /Guardado sin confirmar/);

  // Case B: LOG_INIT_PENDING after commit
  const hPend = makeModalHarness(init, { selected: 'cl1' });
  hPend.ctx._initNewPlanWeekOne = async () => 'PENDING';
  hPend.els._importPlanTa.value = JSON.stringify(makeV2Plan());
  await hPend.ctx.window._submitModalImport('json', 'cl1');
  assert.equal(newPlans(hPend).length, 1);
  assert.equal(hPend.st.data['clients/cl1'].nutritionPlan.calorias, '2100');
  assert.match(hPend.els._importPlanStatus.textContent, /Guardado sin confirmar — plan asignado con bitácora pendiente de revisión/);
});

test('T890-JSON-4: Retry after LOG_INIT_PENDING or lost ACK keeps window._importedPlan unmutated and creates ZERO duplicates', async () => {
  const init = {
    'clients/cl1': { coachId: 'c1', activePlanId: 'p0' },
    'plans/p0': { coachId: 'c1', clientId: 'cl1', status: 'active', weeks: 4, days: [] },
  };
  const h = makeModalHarness(init, { selected: 'cl1' });
  const plan = coachSandbox('retry')._normalizeTrainingPlan(makeV2Plan({ clientId: 'client-source-A' }).entrenamiento);
  plan._sourceClientId = 'client-source-A';
  h.ctx.window._importedPlan = plan;
  const beforeStr = JSON.stringify(plan);

  // First attempt: transaction commits, log initialization returns PENDING -> throws LOG_INIT_PENDING
  h.ctx._initNewPlanWeekOne = async () => 'PENDING';
  h.ctx._recoverAmbiguousLogInitialization = async () => 'PENDING';
  assert.equal(await h.ctx.saveImportedPlan('cl1'), false);
  assert.equal(JSON.stringify(h.ctx.window._importedPlan), beforeStr, 'window._importedPlan must not be mutated on failed/pending save');
  assert.equal(h.ctx.window._lastImportSaveState.status, 'LOG_INIT_PENDING');
  const firstPlans = newPlans(h);
  assert.equal(firstPlans.length, 1);

  // Second attempt while still PENDING -> recognizes ALREADY_ASSIGNED, does NOT mint new plan
  assert.equal(await h.ctx.saveImportedPlan('cl1'), false);
  assert.deepEqual(newPlans(h), firstPlans);
  assert.equal(backups(h).length, 1);

  // Third attempt once log initialization recovers -> READY, ALREADY_ASSIGNED, 0 duplicates
  h.ctx._recoverAmbiguousLogInitialization = async () => 'READY';
  assert.equal(await h.ctx.saveImportedPlan('cl1'), true);
  assert.deepEqual(newPlans(h), firstPlans);
  assert.equal(backups(h).length, 1);
  assert.ok(h.toasts.some(t => /ya estaba asignado.*no se duplicó/i.test(t.m)));
});

test('T890-JSON-5: Two clients in the same group with pasted JSON keep isolated plans, PIDs, and history', async () => {
  const init = {
    'clients/clA': { coachId: 'c1', activePlanId: 'pA0' },
    'plans/pA0': { coachId: 'c1', clientId: 'clA', status: 'active', weeks: 4, days: [{ label: 'Old A', exercises: [{ exerciseName: 'Press Banca Barra', prescriptionExerciseId: 'pid-A-keep' }] }] },
    'clients/clB': { coachId: 'c1', activePlanId: 'pB0' },
    'plans/pB0': { coachId: 'c1', clientId: 'clB', status: 'active', weeks: 4, days: [{ label: 'Old B', exercises: [{ exerciseName: 'Remo', prescriptionExerciseId: 'pid-B-keep' }] }] },
  };
  const h = makeModalHarness(init, { selected: 'clA' });
  const sharedJson = JSON.stringify(makeV2Plan({ clientId: 'clA', entrenamiento: {
    days: [{ dayIndex: 0, label: 'Día 1', exercises: [{ exerciseName: 'Press Banca Barra', prescriptionExerciseId: 'pid-A-keep', sets: [{ repsTarget: 8, rirTarget: 2, load: 80 }] }] }],
  } }));

  // Import for Client A (own plan -> keeps pid-A-keep)
  h.els._importPlanTa.value = sharedJson;
  await h.ctx.window._submitModalImport('json', 'clA');
  const planAId = h.st.data['clients/clA'].activePlanId;
  assert.equal(h.st.data['plans/' + planAId].days[0].exercises[0].prescriptionExerciseId, 'pid-A-keep');

  // Paste same JSON for Client B -> mints fresh PID for Client B, never touches Client A
  h.els._importPlanTa.value = sharedJson;
  await h.ctx.window._submitModalImport('json', 'clB');
  const planBId = h.st.data['clients/clB'].activePlanId;
  assert.notEqual(planBId, planAId);
  assert.notEqual(h.st.data['plans/' + planBId].days[0].exercises[0].prescriptionExerciseId, 'pid-A-keep');
  assert.equal(h.st.data['clients/clA'].activePlanId, planAId);
  assert.equal(h.st.data['plans/pA0'].status, 'superseded');
  assert.equal(h.st.data['plans/pB0'].status, 'superseded');
});

test('T890-JSON-6: All 6 App Coach UI integration & save states are distinct and truthful', async () => {
  const init = { 'clients/cl1': { coachId: 'c1' } };
  // 1. JSON rechazado (modal)
  const h1 = makeModalHarness(init);
  h1.els._importPlanTa.value = '{bad';
  await h1.ctx.window._submitModalImport('json', 'cl1');
  assert.match(h1.els._importPlanStatus.textContent, /JSON rechazado/);

  // 2. Guardado no realizado (gate BLOCK)
  const h2 = makeModalHarness(init, { gateResult: { status: 'BLOCK', blockers: ['sin series'], warnings: [] } });
  h2.ctx.window._importedPlan = coachSandbox('g')._normalizeTrainingPlan(makeV2Plan().entrenamiento);
  assert.equal(await h2.ctx.saveImportedPlan('cl1'), false);
  assert.equal(h2.ctx.window._lastImportSaveState.status, 'NOT_SAVED');
  assert.match(h2.els.jsonPlanStatus.innerHTML, /Guardado no realizado/);

  // 3. Guardado sin confirmar (ambiguous network error)
  const h3 = makeModalHarness(init);
  h3.st.hooks.failCommit = Object.assign(new Error('timeout'), { code: 'deadline-exceeded' });
  h3.ctx.window._importedPlan = coachSandbox('u')._normalizeTrainingPlan(makeV2Plan().entrenamiento);
  assert.equal(await h3.ctx.saveImportedPlan('cl1'), false);
  assert.equal(h3.ctx.window._lastImportSaveState.status, 'UNCONFIRMED');

  // 4. Plan asignado con bitácora pendiente
  const h4 = makeModalHarness(init);
  h4.ctx._initNewPlanWeekOne = async () => 'PENDING';
  h4.ctx.window._importedPlan = coachSandbox('l')._normalizeTrainingPlan(makeV2Plan().entrenamiento);
  assert.equal(await h4.ctx.saveImportedPlan('cl1'), false);
  assert.equal(h4.ctx.window._lastImportSaveState.status, 'LOG_INIT_PENDING');
  assert.match(h4.els.jsonPlanStatus.innerHTML, /bitácora pendiente/);

  // 5. Plan activo con autorización pendiente
  const h5 = makeModalHarness(init);
  h5.ctx._syncPlanEngineAfterActivation = async () => ({ status: 'AUTHORIZATION_PENDING', engineState: 'AUTHORIZATION_PENDING', numericApplyAuthorized: false });
  h5.ctx.window._importedPlan = coachSandbox('p')._normalizeTrainingPlan(makeV2Plan().entrenamiento);
  assert.equal(await h5.ctx.saveImportedPlan('cl1'), true);
  assert.equal(h5.ctx.window._lastImportSaveState.status, 'ACTIVE_AUTH_PENDING');
  assert.match(h5.els.planBuilder.innerHTML, /Plan activo · Autorización pendiente/);
  assert.ok(h5.toasts.some(t => /Autorización del motor pendiente/.test(t.m)));

  // 6. Plan activo e integración confirmada
  const h6 = makeModalHarness(init);
  h6.ctx._syncPlanEngineAfterActivation = async () => ({ status: 'RENEWED_VERIFIED', engineState: 'MOTOR_INTEGRATED_AUTHORIZED', numericApplyAuthorized: true });
  h6.ctx.window._importedPlan = coachSandbox('ok')._normalizeTrainingPlan(makeV2Plan().entrenamiento);
  assert.equal(await h6.ctx.saveImportedPlan('cl1'), true);
  assert.equal(h6.ctx.window._lastImportSaveState.status, 'ACTIVE_INTEGRATED');
  assert.match(h6.els.planBuilder.innerHTML, /Plan activo · Motor integrado y autorizado/);
});

test('T890-JSON-7: _matchingInitializedLogs handles Firestore Timestamps and ignores sts differences in entries while rejecting real divergence', () => {
  const ctx = { Object, Array, Number };
  vm.createContext(ctx);
  vm.runInContext(fnSrc('_matchingInitializedLogs'), ctx);
  const ts1 = { seconds: 1700000000, nanoseconds: 111000000 };
  const ts2 = { seconds: 1700000000, nanoseconds: 222000000 };
  const root = { planId: 'p1', currentWeek: 2, entries: { log_1_0_0_s0: { done: true, carga: 80, reps: 8, sts: ts1 } }, exerciseHistory: {}, exerciseUnits: {} };
  const meso = { planId: 'p1', currentWeek: 2, entries: { log_1_0_0_s0: { done: true, carga: 80, reps: 8, sts: ts2 } }, exerciseHistory: {}, exerciseUnits: {} };
  assert.equal(ctx._matchingInitializedLogs(root, meso, 'p1'), true);

  const mutated = structuredClone(meso);
  mutated.entries.log_1_0_0_s0.carga = 85;
  assert.equal(ctx._matchingInitializedLogs(root, mutated, 'p1'), false);

  const withCustomTs = { ...root, entries: { log_1_0_0_s0: { done: true, carga: 80, customTs: ts1 } } };
  const withCustomTsDiff = { ...meso, entries: { log_1_0_0_s0: { done: true, carga: 80, customTs: ts2 } } };
  assert.equal(ctx._matchingInitializedLogs(withCustomTs, withCustomTsDiff, 'p1'), false);
  assert.equal(ctx._matchingInitializedLogs(withCustomTs, structuredClone(withCustomTs), 'p1'), true);
});

test('T890-JSON-8: _hasVerifiedLogPredecessor supports bounded multi-hop tenant-verified chains and draft_approved active plans', async () => {
  const plans = {
    pA: { coachId: 'c1', clientId: 'u1', status: 'superseded', supersededBy: 'pB' },
    pB: { coachId: 'c1', clientId: 'u1', status: 'superseded', supersededBy: 'pC' },
    pC: { coachId: 'c1', clientId: 'u1', status: 'active' },
    pC_draft: { coachId: 'c1', clientId: 'u1', status: 'draft_approved' },
    pB_foreign: { coachId: 'c2', clientId: 'u1', status: 'superseded', supersededBy: 'pC' },
    pCycle1: { coachId: 'c1', clientId: 'u1', status: 'superseded', supersededBy: 'pCycle2' },
    pCycle2: { coachId: 'c1', clientId: 'u1', status: 'superseded', supersededBy: 'pCycle1' },
  };
  const ctx = {
    Set, db: {}, doc: (_db, coll, id) => coll + '/' + id,
  };
  vm.createContext(ctx);
  vm.runInContext(fnSrc('_hasVerifiedLogPredecessor'), ctx);
  const tx = {
    get: async (ref) => {
      const id = ref.split('/')[1];
      return { exists: () => Boolean(plans[id]), data: () => plans[id] };
    },
  };
  assert.equal(await ctx._hasVerifiedLogPredecessor(tx, 'u1', 'c1', 'pA', 'pC'), true);
  plans.pB.supersededBy = 'pC_draft';
  assert.equal(await ctx._hasVerifiedLogPredecessor(tx, 'u1', 'c1', 'pA', 'pC_draft'), true);
  plans.pA.supersededBy = 'pB_foreign';
  assert.equal(await ctx._hasVerifiedLogPredecessor(tx, 'u1', 'c1', 'pA', 'pC'), false);
  assert.equal(await ctx._hasVerifiedLogPredecessor(tx, 'u1', 'c1', 'pCycle1', 'pC'), false);
});

test('T890-JSON-9: App Cliente _selectLogAuthority + _logsPlanChanged isolate new confirmed mesocycle and preserve prior history', () => {
  const ctx = {};
  vm.createContext(ctx);
  ['_logDocHasEvidence', '_isLegacyUnboundLog', '_selectLogAuthority', '_logsPlanChanged'].forEach(n => {
    vm.runInContext(extractClientFn(n), ctx);
  });
  const oldRoot = { planId: 'plan-old', currentWeek: 4, entries: { log_4_0_0_s0: { done: true, carga: 90 } }, exerciseHistory: { 'Press Banca Barra': [{ load: 90, reps: 8 }] } };
  const newMeso = { planId: 'plan-new', currentWeek: 1, entries: {}, exerciseHistory: oldRoot.exerciseHistory, exerciseUnits: {}, updatedAt: Date.now() };
  assert.equal(ctx._selectLogAuthority(null, oldRoot, 'plan-new'), null);
  assert.equal(ctx._selectLogAuthority(newMeso, oldRoot, 'plan-new'), newMeso);
  assert.equal(ctx._logsPlanChanged(newMeso, 'plan-new', false, 'plan-old'), true);
  const populatedNew = { ...newMeso, entries: { log_1_0_0_s0: { done: true, carga: 80 } } };
  assert.equal(ctx._logsPlanChanged(populatedNew, 'plan-new', true, 'plan-old'), false);
});
