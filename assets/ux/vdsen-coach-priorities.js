/* VDSEN Coach Priorities Queue (T1186)
 * Decoupled, read-only view-model builder & renderer from existing client/renewal/sync state.
 * Never marks a client inactive automatically, never alters commercial status, never emits clinical alerts.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_COACH_PRIORITIES = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var SEVERITY_ORDER = { high: 0, medium: 1, info: 2 };
  var CATEGORY_META = {
    renovacion_vencida: { label: 'Renovación vencida', severity: 'high', action: 'Renovar' },
    sync_pendiente: { label: 'Sincronización pendiente', severity: 'high', action: 'Revisar sync' },
    revision_pendiente: { label: 'Revisión pendiente', severity: 'medium', action: 'Abrir ficha' },
    renovacion_proxima: { label: 'Renovación próxima', severity: 'medium', action: 'Preparar envío' },
    plan_pendiente: { label: 'Sin plan activo', severity: 'medium', action: 'Asignar plan' },
    sin_actividad_reciente: { label: 'Sin registro reciente', severity: 'info', action: 'Ver expediente' },
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function buildPriorityQueue(clients, nowMs) {
    var list = Array.isArray(clients) ? clients : [];
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var items = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i] || {};
      if (c.archived === true) continue;
      var cid = String(c.id || c.uid || ('c_' + i));
      var name = String(c.displayName || c.name || c.email || 'Cliente');
      var flags = [];

      if (c.renewalOverdue === true || c.validityCode === 'VENCIDA') {
        flags.push({ kind: 'renovacion_vencida', detail: c.validUntil ? ('Venció ' + c.validUntil) : 'Vigencia vencida' });
      } else if (c.renewalDueSoon === true || c.validityCode === 'PROXIMA') {
        flags.push({ kind: 'renovacion_proxima', detail: c.validUntil ? ('Vence ' + c.validUntil) : 'Próxima a vencer' });
      }
      if (c.hasSyncIssue === true || Number(c.pendingWrites || 0) > 0) {
        flags.push({ kind: 'sync_pendiente', detail: (Number(c.pendingWrites || 0) || 1) + ' cambio(s) sin confirmar' });
      }
      if (c.hasPendingReview === true || c.renewalResponseReceived === true) {
        flags.push({ kind: 'revision_pendiente', detail: 'Respuesta o seguimiento listo para revisar' });
      }
      if (c.hasPlan === false || (!c.activePlanId && c.planState === 'NO_PLAN')) {
        flags.push({ kind: 'plan_pendiente', detail: 'Expediente sin plan asignado' });
      }
      var lastMs = Number(c.lastLogAtMs || 0);
      if (lastMs > 0 && (now - lastMs) > 7 * 86400000 && c.hasPlan !== false) {
        var days = Math.floor((now - lastMs) / 86400000);
        flags.push({ kind: 'sin_actividad_reciente', detail: 'Último registro hace ' + days + ' días (solo informativo)' });
      }

      for (var j = 0; j < flags.length; j++) {
        var meta = CATEGORY_META[flags[j].kind] || CATEGORY_META.sin_actividad_reciente;
        items.push({
          clientId: cid,
          clientName: name,
          kind: flags[j].kind,
          label: meta.label,
          severity: meta.severity,
          actionLabel: meta.action,
          detail: flags[j].detail,
        });
      }
    }

    items.sort(function (a, b) {
      var sa = SEVERITY_ORDER[a.severity] ?? 9;
      var sb = SEVERITY_ORDER[b.severity] ?? 9;
      if (sa !== sb) return sa - sb;
      return a.clientName.localeCompare(b.clientName);
    });
    return items;
  }

  function renderPriorityQueueHtml(items, filterKind) {
    var list = (Array.isArray(items) ? items : []).filter(function (it) {
      return !filterKind || filterKind === 'all' || it.kind === filterKind;
    });
    if (!list.length) {
      return '<div class="ux-prio-item" data-severity="info"><div><strong>Sin asuntos pendientes</strong><div class="ux-gym-dock-sub">Todos los expedientes visibles están al día.</div></div></div>';
    }
    return '<div class="ux-prio-list" role="region" aria-label="Prioridades accionables del Coach">' +
      list.map(function (it) {
        return '<div class="ux-prio-item" data-severity="' + escapeHtml(it.severity) + '" data-cid="' + escapeHtml(it.clientId) + '" data-kind="' + escapeHtml(it.kind) + '">' +
          '<div>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
              '<span class="ux-prio-tag">' + escapeHtml(it.label) + '</span>' +
              '<strong>' + escapeHtml(it.clientName) + '</strong>' +
            '</div>' +
            '<div class="ux-gym-dock-sub" style="margin-top:4px">' + escapeHtml(it.detail) + '</div>' +
          '</div>' +
          '<button type="button" class="ux-gym-btn vdsen-touch-44" data-prio-open="' + escapeHtml(it.clientId) + '" data-prio-kind="' + escapeHtml(it.kind) + '">' +
            escapeHtml(it.actionLabel) +
          '</button>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  return {
    CATEGORY_META: CATEGORY_META,
    buildPriorityQueue: buildPriorityQueue,
    renderPriorityQueueHtml: renderPriorityQueueHtml,
  };
});
