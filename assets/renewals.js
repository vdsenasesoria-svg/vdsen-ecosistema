// VDSEN advisory renewals: pure logic shared by App Coach, the athlete's renewal page and the tests.
// The advisory validity (commercial) is independent from the training mesocycle.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VDSENRenewals = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_NOTICE_DAYS = 7;
  var LINK_DAYS = 14;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  // What the athlete may answer. Every field is optional. Keys must match renewal_responses in firestore.rules.
  var ANSWER_FIELDS = [
    { key: 'dias_semana', label: 'Días que puedes entrenar por semana', type: 'choice', options: ['1', '2', '3', '4', '5', '6', '7'] },
    { key: 'horarios', label: '¿Cambiaron tus horarios o tu disponibilidad?', type: 'text' },
    { key: 'adherencia', label: '¿Cuánto del plan pudiste cumplir?', type: 'choice', options: ['Casi todo', 'La mayor parte', 'Como la mitad', 'Poco'] },
    { key: 'rendimiento', label: '¿Cómo sentiste tu rendimiento?', type: 'choice', options: ['Mejoró', 'Se mantuvo', 'Bajó'] },
    { key: 'recuperacion', label: '¿Cómo te recuperaste entre sesiones?', type: 'choice', options: ['Bien', 'Regular', 'Mal'] },
    { key: 'sueno', label: 'Calidad de tu sueño', type: 'choice', options: ['Buena', 'Regular', 'Mala'] },
    { key: 'fatiga', label: 'Nivel de fatiga del periodo (1 baja, 5 muy alta)', type: 'choice', options: ['1', '2', '3', '4', '5'] },
    { key: 'molestias', label: 'Molestias o lesiones (opcional)', type: 'long' },
    { key: 'preferencias', label: 'Ejercicios que quieres mantener o cambiar', type: 'long' },
    { key: 'dificultades', label: '¿Qué se te dificultó en este periodo?', type: 'long' },
    { key: 'cambios', label: '¿Hubo algún cambio importante que deba saber?', type: 'long' },
    { key: 'objetivos', label: 'Tu objetivo para el siguiente periodo', type: 'long' },
    { key: 'comentarios', label: 'Algo más que quieras contarme', type: 'long' },
    { key: 'fotos', label: 'Fotografías de reevaluación (voluntarias)', type: 'choice', options: ['Las enviaré por el canal privado', 'Prefiero no enviarlas'] }
  ];
  var MAX_ANSWER = 1500;

  function pad(n) { return n < 10 ? '0' + n : String(n); }
  // Local calendar day: a validity is a date the coach reads on their own calendar, not an instant.
  function dayOf(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function dayNumber(day) {
    var p = day.split('-');
    return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
  }
  // T899: the owner's commercial classification. No answer is stored as "pending": nobody is classified by default.
  var COMMERCIAL = { ACTIVO: 'Activo confirmado', INACTIVO: 'Inactivo confirmado' };
  function commercialState(status) {
    return COMMERCIAL[status] ? { code: status, label: COMMERCIAL[status] } : { code: 'PENDIENTE', label: 'Pendiente de clasificación' };
  }

  function isDay(v) { return typeof v === 'string' && DAY_RE.test(v) && dayOfUtc(dayNumber(v)) === v; }
  function dayOfUtc(n) { return new Date(n * 86400000).toISOString().slice(0, 10); }
  function noticeDaysOf(v) {
    var n = Math.round(Number(v));
    return n >= 1 && n <= 60 ? n : DEFAULT_NOTICE_DAYS;
  }

  function validityState(validUntil, todayDay, noticeDays) {
    if (!isDay(validUntil)) return { code: 'SIN_FECHA', label: 'Sin fecha de vigencia', days: null };
    var days = dayNumber(validUntil) - dayNumber(todayDay);
    if (days < 0) return { code: 'VENCIDO', label: 'Vencido', days: days };
    if (days <= noticeDaysOf(noticeDays)) return { code: 'PROXIMO', label: 'Próximo a renovar', days: days };
    return { code: 'VIGENTE', label: 'Vigente', days: days };
  }

  // Next validity suggested on completion: one calendar month after the later of today and the current validity.
  function nextValidUntil(validUntil, todayDay, months) {
    var base = isDay(validUntil) && validUntil > todayDay ? validUntil : todayDay;
    var p = base.split('-'), y = +p[0], m = +p[1] - 1 + (months || 1), d = +p[2];
    var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
  }

  function isOpen(r) { return !!r && !r.completedAt && !r.cancelledAt; }
  // The open renewal of a client, or the last completed one.
  function currentRenewal(list) {
    var sorted = (list || []).filter(function (r) { return r && !r.cancelledAt; })
      .sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    return sorted.filter(isOpen)[0] || sorted[0] || null;
  }

  function processState(r) {
    if (!r || r.cancelledAt) return { code: 'SIN_PROCESO', label: 'Sin renovación en curso' };
    if (r.completedAt) return { code: 'COMPLETADA', label: 'Renovación completada' };
    if (r.reevaluation === 'PENDIENTE') return { code: 'REEVALUACION', label: 'Reevaluación pendiente' };
    if (r.reevaluation === 'COMPLETADA') return { code: 'LISTA', label: 'Lista para el nuevo plan' };
    if (r.receivedAt) return { code: 'RECIBIDA', label: 'Ficha recibida' };
    if (r.sentAt) return { code: 'ENVIADA', label: 'Ficha enviada' };
    return { code: 'PENDIENTE', label: 'Renovación pendiente' };
  }

  // One notice per client, the most urgent one. severity 0 = now, 1 = soon, 2 = waiting on the athlete.
  function notice(validity, renewal) {
    var open = isOpen(renewal) ? renewal : null;
    var state = processState(open).code;
    var until = validity.days === null ? '' : validity.days < 0 ? 'venció hace ' + (-validity.days) + ' d'
      : validity.days === 0 ? 'vence hoy' : 'vence en ' + validity.days + ' d';
    var withUntil = function (text) { return until && validity.code !== 'VIGENTE' ? text + ' · ' + until : text; };
    if (state === 'RECIBIDA') return { severity: 0, detail: withUntil('Ficha de renovación recibida'), cta: 'Revisar ficha' };
    if (state === 'REEVALUACION') return { severity: 1, detail: withUntil('Reevaluación pendiente'), cta: 'Reevaluar' };
    if (state === 'LISTA') return { severity: 1, detail: withUntil('Reevaluación lista: preparar el nuevo plan'), cta: 'Abrir renovación' };
    if (validity.code === 'VENCIDO') return { severity: 0, detail: 'Asesoría vencida · ' + until + (state === 'ENVIADA' ? ' · ficha sin respuesta' : ''), cta: 'Renovar' };
    if (state === 'ENVIADA') return { severity: 2, detail: withUntil('Ficha enviada, sin respuesta'), cta: 'Reenviar' };
    if (validity.code === 'PROXIMO') return { severity: 1, detail: 'Renovación pendiente · ' + until, cta: 'Enviar ficha' };
    return null;
  }

  function firstName(displayName) {
    var first = String(displayName || '').trim().split(/\s+/)[0] || '';
    return first.indexOf('@') >= 0 ? '' : first.slice(0, 40);
  }

  function newToken(cryptoApi) {
    var bytes = new Uint8Array(32);
    cryptoApi.getRandomValues(bytes);
    return Array.prototype.map.call(bytes, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }
  // The token travels in the fragment, which the browser never sends to the server (no access log can hold it).
  function linkUrl(origin, token) { return origin + '/renovacion#' + token; }

  function message(name, link, coachName) {
    return 'Hola' + (name ? ', ' + name : '') + '. Ya nos toca renovar tu asesoría VDSEN.\n\n' +
      'Te comparto tu ficha de renovación para actualizar tu información, revisar cómo te ha ido durante este periodo y preparar los ajustes de tu siguiente plan.\n\n' +
      link + '\n\n' +
      'Recuerda enviarme también tus fotografías actualizadas para la reevaluación visual, si estás de acuerdo, con ropa deportiva habitual y por nuestro canal privado.\n\n' +
      'Avísame cuando hayas completado la ficha.\n\n' +
      ['Coach', firstName(String(coachName || '').replace(/^\s*coach\b\s*/i, ''))].join(' ').trim() + ' | VDSEN';
  }

  // Keeps only known, non-empty, bounded text answers.
  function cleanAnswers(raw) {
    var out = {};
    ANSWER_FIELDS.forEach(function (f) {
      var v = String((raw && raw[f.key]) || '').trim();
      if (v) out[f.key] = v.slice(0, MAX_ANSWER);
    });
    return out;
  }

  return {
    DEFAULT_NOTICE_DAYS: DEFAULT_NOTICE_DAYS, LINK_DAYS: LINK_DAYS, MAX_ANSWER: MAX_ANSWER, ANSWER_FIELDS: ANSWER_FIELDS,
    dayOf: dayOf, isDay: isDay, noticeDaysOf: noticeDaysOf, validityState: validityState, nextValidUntil: nextValidUntil,
    isOpen: isOpen, commercialState: commercialState, currentRenewal: currentRenewal, processState: processState, notice: notice, firstName: firstName,
    newToken: newToken, linkUrl: linkUrl, message: message, cleanAnswers: cleanAnswers
  };
});
