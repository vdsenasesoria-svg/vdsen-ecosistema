/* T1409-T1416: LOAD CONTRACT of an exercise's implement -- what the number the athlete types MEANS. Pure and deterministic.
 *
 * The increment grid (equipment-context.js) says which numbers exist. This module says what a number refers to:
 *   PER_HAND        one dumbbell / one handle (the logged load is ONE implement)
 *   TOTAL           the sum of both implements (the logged load is the total moved)
 *   PER_SIDE        plates on ONE side of a bar (bar weight excluded or included is declared separately)
 *   BAR_TOTAL       bar + plates, total on the bar
 *   STACK_DISPLAY   the number shown on a selectorized stack (never the real force)
 *   BODYWEIGHT_ADDED  ballast added to the body (belt, vest, plate); the body itself is not in the number
 *   ASSISTANCE      counterweight that REDUCES the load (a higher number is EASIER)
 * Precedence (highest PRESENT wins; an invalid higher level blocks, it never falls through):
 *   client+exercise exception > exercise > gym equipment > shared equipment > unconfirmed.
 * Nothing is defaulted from the equipment type, label, brand or the other hand/side, EXCEPT the explicit OWNER_DECISIONS (lowest level). An unconfirmed contract blocks LOAD
 * application and the answer says what to confirm.
 */
(function(root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_EQUIPMENT_LOAD_CONTRACT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  'use strict';

  var CONTRACTS = Object.freeze({ PER_HAND: 'PER_HAND', TOTAL: 'TOTAL', PER_SIDE: 'PER_SIDE', BAR_TOTAL: 'BAR_TOTAL', STACK_DISPLAY: 'STACK_DISPLAY',
    BODYWEIGHT_ADDED: 'BODYWEIGHT_ADDED', ASSISTANCE: 'ASSISTANCE' });
  var UNITS = { KG: true, LB: true };
  var SCOPES = Object.freeze({ CLIENT_EXERCISE: 'CLIENT_EXERCISE', EXERCISE: 'EXERCISE', GYM_EQUIPMENT: 'GYM_EQUIPMENT', SHARED_EQUIPMENT: 'SHARED_EQUIPMENT', OWNER_DECISION: 'OWNER_DECISION' });
  // T1431: DECISIONS the owner has recorded for a whole canonical equipment (lowest precedence: any Coach confirmation above it wins). Only what the owner stated, nothing derived:
  //   2026-12-20 -- dumbbells: the athlete logs the load PER HAND (the logged number is ONE dumbbell). Increments are on that per-hand number; no increment is invented where none is configured.
  var OWNER_DECISIONS = Object.freeze({ 'functional-dumbbells': Object.freeze({ contract: 'PER_HAND', unit: null, confirmedAt: '2026-12-20T20:11:00-06:00', confirmedBy: 'owner-decision' }) });
  var STATUS = Object.freeze({ CONFIRMED: 'CONFIRMED', DEDUCIBLE: 'DEDUCIBLE', AMBIGUOUS: 'AMBIGUOUS', NO_INFO: 'NO_INFO' });

  function _own(o, k) { return !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== null && o[k] !== undefined; }

  // One stored entry: { contract, unit?, confirmedAt, confirmedBy?, note? }. `confirmedAt` is what makes it a CONFIRMATION by the Coach.
  function validateEntry(e) {
    if (!e || typeof e !== 'object') return 'LOAD_CONTRACT_INVALID';
    if (!_own(CONTRACTS, e.contract)) return 'LOAD_CONTRACT_UNKNOWN';
    if (e.unit !== undefined && e.unit !== null && !_own(UNITS, String(e.unit).toUpperCase())) return 'LOAD_CONTRACT_UNIT';
    if (typeof e.confirmedAt !== 'string' || !Number.isFinite(Date.parse(e.confirmedAt))) return 'LOAD_CONTRACT_NOT_CONFIRMED';
    return null;
  }

  // inventory: { shared:{[equipmentId]:entry}, gyms:{[gymId]:{[equipmentId]:entry}}, exercises:{[exerciseId]:entry}, clients:{[clientId]:{[exerciseId]:entry}} }
  function emptyInventory() { return { shared: {}, gyms: {}, exercises: {}, clients: {} }; }

  // -> { contract, unit, scope, reason }
  function resolveContract(input) {
    input = input || {}; var inv = input.inventory || emptyInventory(), levels = [];
    if (input.clientId && input.exerciseId && _own(inv.clients && inv.clients[input.clientId], input.exerciseId)) levels.push([SCOPES.CLIENT_EXERCISE, inv.clients[input.clientId][input.exerciseId]]);
    if (input.exerciseId && _own(inv.exercises, input.exerciseId)) levels.push([SCOPES.EXERCISE, inv.exercises[input.exerciseId]]);
    if (input.gymId && input.equipmentId && _own(inv.gyms && inv.gyms[input.gymId], input.equipmentId)) levels.push([SCOPES.GYM_EQUIPMENT, inv.gyms[input.gymId][input.equipmentId]]);
    if (input.equipmentId && _own(inv.shared, input.equipmentId)) levels.push([SCOPES.SHARED_EQUIPMENT, inv.shared[input.equipmentId]]);
    if (input.equipmentId && _own(OWNER_DECISIONS, input.equipmentId)) levels.push([SCOPES.OWNER_DECISION, OWNER_DECISIONS[input.equipmentId]]);
    if (!levels.length) return { contract: null, unit: null, scope: null, reason: 'LOAD_CONTRACT_UNCONFIRMED' };
    var top = levels[0], bad = validateEntry(top[1]);
    if (bad) return { contract: null, unit: null, scope: top[0], reason: bad };
    return { contract: top[1].contract, unit: top[1].unit ? String(top[1].unit).toUpperCase() : null, scope: top[0], reason: null };
  }

  var EXPLAIN = {
    LOAD_CONTRACT_UNCONFIRMED: 'Falta confirmar qué significa la carga de este equipo (por mancuerna, total, por lado, pila, lastre o asistencia). No se aplica ningún cambio de carga hasta que el Coach lo confirme.',
    LOAD_CONTRACT_INVALID: 'La confirmación guardada del contrato de carga es inválida. Se bloquea la carga hasta corregirla.',
    LOAD_CONTRACT_UNKNOWN: 'El contrato de carga guardado no es uno de los admitidos. Se bloquea la carga hasta corregirlo.',
    LOAD_CONTRACT_UNIT: 'La unidad del contrato de carga guardado no es KG ni LB. Se bloquea la carga hasta corregirla.',
    LOAD_CONTRACT_NOT_CONFIRMED: 'El contrato de carga existe pero no está confirmado por el Coach. Se bloquea la carga hasta confirmarlo.',
    LOAD_CONTRACT_UNIT_MISMATCH: 'La unidad registrada por el atleta no coincide con la unidad del contrato confirmado. No se convierte ni se infiere; se bloquea la carga.',
    LOAD_CONTRACT_DIRECTION: 'En asistencia, subir el número hace el ejercicio MÁS FÁCIL: una progresión de carga no puede aumentarlo. Se bloquea.'
  };
  function explain(reason) { return EXPLAIN[reason] || 'Motivo desconocido; se bloquea la carga.'; }

  // Can a LOAD change on this exercise be applied given the contract? candidate: { direction: 'UP'|'DOWN', recordedUnit }.
  function gateLoad(input) {
    input = input || {}; var r = resolveContract(input);
    if (r.reason) return { allowed: false, reason: r.reason, scope: r.scope, explain: explain(r.reason) };
    if (r.unit && input.recordedUnit && String(input.recordedUnit).toUpperCase() !== r.unit) return { allowed: false, reason: 'LOAD_CONTRACT_UNIT_MISMATCH', scope: r.scope, explain: explain('LOAD_CONTRACT_UNIT_MISMATCH') };
    // ASSISTANCE: the progression engine raises effective demand by LOWERING the number; it must never be asked for "more load" as a larger number.
    if (r.contract === CONTRACTS.ASSISTANCE && input.direction === 'UP_NUMBER') return { allowed: false, reason: 'LOAD_CONTRACT_DIRECTION', scope: r.scope, explain: explain('LOAD_CONTRACT_DIRECTION') };
    return { allowed: true, reason: null, scope: r.scope, contract: r.contract, unit: r.unit, explain: null };
  }

  // Classification of ONE exercise for the owner's inventory view.
  // input: { exerciseId?, equipmentId? (resolved identity or null), equipmentCandidates? [ids when the label is ambiguous], incrementValid: bool,
  //          contract: resolveContract result, deducibleFrom?: string (explicit, auditable evidence such as "same machine id as exercise X") }
  function classify(input) {
    input = input || {}; var c = input.contract || { reason: 'LOAD_CONTRACT_UNCONFIRMED' };
    if (Array.isArray(input.equipmentCandidates) && input.equipmentCandidates.length > 1 && !input.equipmentId)
      return { status: STATUS.AMBIGUOUS, missing: ['equipmentIdentity'], reason: 'EQUIPMENT_AMBIGUOUS', candidates: input.equipmentCandidates.slice().sort() };
    if (!input.equipmentId && !input.exerciseId) return { status: STATUS.NO_INFO, missing: ['equipmentIdentity', 'increment', 'loadContract'], reason: 'NO_EQUIPMENT_INFO' };
    var missing = [];
    if (!input.equipmentId) missing.push('equipmentIdentity');
    if (!input.incrementValid) missing.push('increment');
    if (c.reason) missing.push('loadContract');
    if (!missing.length) return { status: STATUS.CONFIRMED, missing: [], reason: null };
    if (input.deducibleFrom && typeof input.deducibleFrom === 'string') return { status: STATUS.DEDUCIBLE, missing: missing, reason: 'DEDUCIBLE_PENDING_CONFIRMATION', evidence: input.deducibleFrom };
    return { status: missing.length === 3 ? STATUS.NO_INFO : STATUS.AMBIGUOUS, missing: missing, reason: missing.length === 3 ? 'NO_EQUIPMENT_INFO' : 'PARTIAL_INFO' };
  }

  // rows: [{ exerciseId?, name, day?, equipmentId?, classification }]. Returns counts + the MINIMAL list of questions, deduplicated by equipment.
  var QUESTION = { equipmentIdentity: 'qué equipo exacto se usa', increment: 'qué incrementos reales de carga existen (cargas disponibles o paso)', loadContract: 'qué significa el número de carga (por mancuerna, total, por lado, pila, lastre o asistencia)' };
  function pendingView(rows) {
    var counts = { CONFIRMED: 0, DEDUCIBLE: 0, AMBIGUOUS: 0, NO_INFO: 0 }, byKey = {};
    (rows || []).forEach(function(r) {
      var cl = r.classification || {}; if (counts[cl.status] !== undefined) counts[cl.status]++;
      if (cl.status === STATUS.CONFIRMED) return;
      var key = r.equipmentId || ('ex:' + (r.exerciseId || r.name));
      var q = byKey[key] = byKey[key] || { key: key, equipmentId: r.equipmentId || null, exercises: [], missing: {} };
      q.exercises.push(r.name); (cl.missing || []).forEach(function(m) { q.missing[m] = true; });
    });
    var questions = Object.keys(byKey).sort().map(function(k) {
      var q = byKey[k], miss = Object.keys(q.missing).sort();
      return { key: q.key, equipmentId: q.equipmentId, exercises: q.exercises.slice().sort(), missing: miss, ask: miss.map(function(m) { return QUESTION[m]; }) };
    });
    return { counts: counts, total: (rows || []).length, questions: questions };
  }

  return { CONTRACTS: CONTRACTS, OWNER_DECISIONS: OWNER_DECISIONS, SCOPES: SCOPES, STATUS: STATUS, emptyInventory: emptyInventory, validateEntry: validateEntry, resolveContract: resolveContract,
    gateLoad: gateLoad, classify: classify, pendingView: pendingView, explain: explain };
});
