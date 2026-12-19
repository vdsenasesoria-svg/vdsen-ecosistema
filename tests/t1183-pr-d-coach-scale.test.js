import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const exp = require('../assets/ux/vdsen-coach-expediente-ux.js');

test('T1183-T1185 classifies all 8 Coach client states & renders decoupled engineStage slot', () => {
  const badges = exp.classifyClientExpedienteStates({
    archived: true,
    hasPlan: true,
    planReplaced: true,
    partialLogbook: true,
    pendingRenewal: true,
    noRecentActivity: true,
    historyWeeks: 24,
  });
  const codes = badges.map((b) => b.code);
  assert.deepEqual(codes, ['ARCHIVED', 'REPLACED_PLAN', 'PARTIAL_LOGBOOK', 'PENDING_RENEWAL', 'NO_RECENT_ACTIVITY', 'EXTENSIVE_HISTORY']);
  assert.match(exp.renderEngineStagePresentation(null), /lectura directa deshabilitada/);
  assert.match(exp.renderEngineStagePresentation({ stageCode: 'SYNTHETIC_READY', stageLabel: 'Listo (sintético)' }), /Listo \(sintético\)/);
});
