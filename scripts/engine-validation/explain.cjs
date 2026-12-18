'use strict';
const { REASONS } = require('../../assets/progression-magnitude-policy.js');
const shadow = require('../../assets/progression-auto-apply-shadow.js');

const CODES = new Set([...Object.values(REASONS), ...Object.values(shadow.REASONS)]);
const STATES = new Set(Object.values(shadow.STATES));
const DIMENSIONS = new Set(['LOAD', 'REPS', 'SETS', 'REST', 'FREEZE', 'DELOAD']);
const RULES = new Set(['A', 'B', 'C', 'D', 'E', 'C+E', 'D+E', 'A+E', 'DP', 'MAINTAIN',
  'S-DELOAD', 'S-ICS-LT6', 'S-ICS-LT7', 'S-EIMD3', 'S-FREEZE-ZERO', 'S-FREEZE-HARD', 'S-HARD-TWICE', 'S-ADD']);
const DIRECTIONS = new Set(['UP', 'DOWN', 'HOLD', 'REST', 'UNKNOWN']);
const SIGNALS = new Set(['CONSISTENT', 'CONFLICTING', 'UNCONFIRMED', 'NOT_APPLICABLE']);
const copyNumber = n => typeof n === 'number' && Number.isFinite(n) ? n : null;

function coordinates(value) {
  return Number.isSafeInteger(value?.week) && value.week > 0 &&
    Number.isSafeInteger(value.dayIndex) && value.dayIndex >= 0
    ? { week: value.week, dayIndex: value.dayIndex } : null;
}

function explain(record) {
  if (!record || !STATES.has(record.state)) return {
    schema: 'vdsen-decision-explanation-v1', outcome: 'INDETERMINATE',
    coach: 'Falta un registro de decisión válido.', client: 'Consulta tu prescripción actual.',
    audit: { state: null, reasons: [] },
  };
  const magnitude = record.magnitude;
  const evidence = magnitude?.evidence;
  const reasons = [...new Set([record.reasonCode, ...(Array.isArray(magnitude?.reasonCodes) ? magnitude.reasonCodes : [])]
    .filter(code => CODES.has(code)))];
  const source = coordinates(record.source), evidenceSlot = coordinates(evidence);
  const evidenceMismatch = JSON.stringify(source) !== JSON.stringify(evidenceSlot);
  const validEvidence = !!source && !evidenceMismatch;
  const rule = RULES.has(magnitude?.ruleId) ? magnitude.ruleId : null;
  const standing = shadow.decisionStanding(record);
  const status = record.state;
  const candidate = magnitude?.candidates?.[0];
  const proposal = validEvidence && DIMENSIONS.has(candidate?.dimension) ? {
    dimension: candidate.dimension, previous: copyNumber(candidate.previousValue), proposed: copyNumber(candidate.rawCandidate),
    resolved: copyNumber(candidate.finalCandidate),
  } : null;
  let outcome = 'INDETERMINATE', coach = 'La evidencia disponible requiere revisión.';
  let client = 'Consulta tu prescripción actual.';
  if (status === 'REJECTED' && record.action === 'maintain' && record.reasonCode === 'NO_NUMERIC_DELTA') {
    outcome = 'NO_CHANGE';
    coach = 'La recomendación registrada conserva la prescripción.';
    client = 'Mantén la prescripción indicada.';
  } else if (status === 'STALE' || status === 'REJECTED' || status === 'REVERTED') {
    outcome = 'BLOCKED';
    coach = 'La decisión quedó fuera del flujo de aplicación. Consulta el estado y motivo registrados.';
  } else if (validEvidence && rule === 'MAINTAIN' && !proposal && reasons.includes('NO_ADJUSTMENT_NEEDED')) {
    outcome = 'NO_CHANGE';
    coach = 'El motor registró mantenimiento para la exposición evaluada.';
    client = 'Mantén la prescripción indicada.';
  } else if (validEvidence && magnitude?.coachReviewRequired) {
    outcome = 'REVIEW';
    coach = 'La regla del motor requiere revisión del Coach.';
  } else if (validEvidence && proposal) {
    if (standing === 'CONFIRMED' && ['APPLIED', 'CONSUMED'].includes(status)) {
      outcome = status;
      coach = 'La decisión figura en el registro con confirmación del servidor.';
    } else {
      outcome = 'PENDING';
      coach = 'El motor registró una propuesta para revisión o confirmación.';
    }
  }
  return {
    schema: 'vdsen-decision-explanation-v1', outcome, coach, client,
    audit: { state: status, standing, rule, source, evidenceSlot, nextExposure: coordinates(record.nextExposure),
      direction: DIRECTIONS.has(magnitude?.direction) ? magnitude.direction : null,
      trend: SIGNALS.has(magnitude?.directionConsistency) ? magnitude.directionConsistency : null,
      evidence: validEvidence ? {
        reps: copyNumber(evidence.repsExecuted), target: copyNumber(evidence.repsTarget),
        rir: copyNumber(evidence.rirObserved), prescribedRir: copyNumber(evidence.rirPrescribed),
        unit: ['KG', 'LB'].includes(evidence.unit) ? evidence.unit : null,
      } : null,
      reasons, proposal, revision: Number.isSafeInteger(record.revision) ? record.revision : null,
    },
  };
}

module.exports = { explain };
