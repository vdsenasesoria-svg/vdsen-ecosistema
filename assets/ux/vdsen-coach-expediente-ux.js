/* VDSEN T1183-T1185 & T1193 Coach Expediente State Clarity, Decoupled EngineStage Slot & >=44px Touch Helper
 * Never reads production authority directly, never alters client ownership/commercial status/Mateo fixes.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_COACH_EXPEDIENTE_UX = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function classifyClientExpedienteStates(c) {
    var src = c || {};
    var badges = [];
    if (src.archived === true) badges.push({ code: 'ARCHIVED', label: 'Archivado', tone: 'muted' });
    if (src.hasPlan === false || (!src.activePlanId && src.planState === 'NO_PLAN')) {
      badges.push({ code: 'NO_PLAN', label: 'Sin plan activo', tone: 'warn' });
    } else if (src.planReplaced === true) {
      badges.push({ code: 'REPLACED_PLAN', label: 'Plan reemplazado', tone: 'info' });
    } else {
      badges.push({ code: 'ACTIVE_PLAN', label: 'Plan vigente', tone: 'ok' });
    }
    if (src.partialLogbook === true) badges.push({ code: 'PARTIAL_LOGBOOK', label: 'Bitácora parcial', tone: 'warn' });
    if (src.pendingRenewal === true) badges.push({ code: 'PENDING_RENEWAL', label: 'Pendiente de renovar', tone: 'warn' });
    if (src.noRecentActivity === true) badges.push({ code: 'NO_RECENT_ACTIVITY', label: 'Sin actividad reciente', tone: 'muted' });
    if (Number(src.historyWeeks || 0) >= 12) badges.push({ code: 'EXTENSIVE_HISTORY', label: 'Expediente extenso (' + Number(src.historyWeeks) + ' sem)', tone: 'info' });
    return badges;
  }

  function renderEngineStagePresentation(viewModel) {
    var vm = viewModel || null;
    if (!vm || !vm.stageCode) {
      return '<div class="ux-comp-strip" data-engine-stage-slot="empty">Estado de motor: <strong>Sin vista previa sintética cargada</strong> (lectura directa deshabilitada).</div>';
    }
    return '<div class="ux-comp-strip" data-engine-stage-slot="' + escapeHtml(vm.stageCode) + '">' +
      '<div><strong>Etapa del motor:</strong> ' + escapeHtml(vm.stageLabel || vm.stageCode) + '</div>' +
      (vm.summary ? '<div class="ux-gym-dock-sub">' + escapeHtml(vm.summary) + '</div>' : '') +
    '</div>';
  }

  function enforceCoachTouchTargets(rootEl) {
    var host = rootEl || (typeof document !== 'undefined' ? document : null);
    if (!host || !host.querySelectorAll) return 0;
    var updated = 0;
    var selectors = [
      '#clientModal .modal-box > div:first-child button',
      '#clientListClear',
      '#viewClientes button[onclick*="_diagnoseClientList"]',
      '#evaluacion > div:first-child button.btn-secondary',
      '#viewClientes [data-cid] button',
      '#inicioClients button',
    ];
    var els = host.querySelectorAll(selectors.join(','));
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.classList.contains('vdsen-touch-44')) {
        el.classList.add('vdsen-touch-44');
        updated++;
      }
    }
    return updated;
  }

  return {
    classifyClientExpedienteStates: classifyClientExpedienteStates,
    renderEngineStagePresentation: renderEngineStagePresentation,
    enforceCoachTouchTargets: enforceCoachTouchTargets,
  };
});
