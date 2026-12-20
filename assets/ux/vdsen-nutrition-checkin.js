/* VDSEN T1179-T1182 & T1187 Nutrition Meal Clarity, Check-in Comparison & Renewal Photo Request
 * Zero macro recalculation, zero diet generation, zero prescription edits, zero storage rule changes.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.VDSEN_NUTRITION_CHECKIN = api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function sanitizeClientFacingNutritionTitle(title) {
    return String(title == null ? '' : title).replace(/\s*[—\-–]\s*GAP\s*\d+/ig, '').trim();
  }

  function parseFoodAndAlternatives(rawLine) {
    var s = String(rawLine == null ? '' : rawLine).trim();
    var m = s.match(/^(.*?)\[SUST:\s*([^\]]+)\](.*)$/i);
    if (!m) {
      return { original: s, alternatives: [], hasAlternatives: false };
    }
    var orig = (m[1] + ' ' + (m[3] || '')).trim();
    var alts = m[2].split(/\s*\|\s*|\s*;\s*|\s+o\s+/i).map(function (x) { return x.trim(); }).filter(Boolean);
    return {
      original: orig,
      alternatives: alts,
      hasAlternatives: alts.length > 0,
    };
  }

  function renderFoodAlternativesHtml(rawLine) {
    var parsed = parseFoodAndAlternatives(rawLine);
    if (!parsed.hasAlternatives) return '<div class="ux-meal-orig">' + escapeHtml(parsed.original) + '</div>';
    return '<div class="ux-meal-orig"><strong>Original:</strong> ' + escapeHtml(parsed.original) + '</div>' +
      '<div class="ux-meal-alt-box"><strong>Alternativas prescritas:</strong> ' +
        parsed.alternatives.map(function (a) { return '<span>' + escapeHtml(a) + '</span>'; }).join(' · ') +
      '</div>';
  }

  function buildCheckinComparison(prev, current) {
    var p = prev || {};
    var c = current || {};
    var fields = [
      { key: 'peso', label: 'Peso', unit: 'kg' },
      { key: 'sueno', label: 'Sueño', unit: 'h' },
      { key: 'recuperacion', label: 'Recuperación', unit: '' },
      { key: 'energia', label: 'Energía', unit: '' },
      { key: 'adherencia', label: 'Adherencia', unit: '' },
    ];
    return fields.map(function (f) {
      var pv = p[f.key] !== undefined && p[f.key] !== '' ? (String(p[f.key]) + (f.unit ? ' ' + f.unit : '')) : 'Sin registro previo';
      var cv = c[f.key] !== undefined && c[f.key] !== '' ? (String(c[f.key]) + (f.unit ? ' ' + f.unit : '')) : 'Pendiente';
      return { key: f.key, label: f.label, previous: pv, current: cv };
    });
  }

  function ensureWhatsAppPhotoRequest(messageText) {
    var msg = String(messageText == null ? '' : messageText).trim();
    if (/fotograf|fotos/i.test(msg) && /frente|perfil|espalda/i.test(msg)) return msg;
    var photoClause = '\n\nPara tu reevaluación visual, por favor envía también tus 3 fotografías actualizadas (frente, perfil y espalda) directamente por este chat de WhatsApp (el formulario web no sube fotos directamente).';
    return msg + photoClause;
  }

  return {
    sanitizeClientFacingNutritionTitle: sanitizeClientFacingNutritionTitle,
    parseFoodAndAlternatives: parseFoodAndAlternatives,
    renderFoodAlternativesHtml: renderFoodAlternativesHtml,
    buildCheckinComparison: buildCheckinComparison,
    ensureWhatsAppPhotoRequest: ensureWhatsAppPhotoRequest,
  };
});
