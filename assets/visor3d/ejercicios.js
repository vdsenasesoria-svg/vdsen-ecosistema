/* T1498: 3D trial for ten exercises, shared by the Client and Coach apps. The viewer (three.js included) is only
 * downloaded when a card with one of these exercises is opened. Library: MIT, see LICENSE.txt; gym machines: MIT,
 * see datos/equipment/gym3d-LICENSE.txt; three.js: MIT, see three-LICENSE.txt. */
(function (root) {
  'use strict';
  var EJERCICIOS = {
    'seated-leg-curl': { musculos: [1.0, 0.3], nombres: ["Curl Femoral Sentado", "Curl femoral sentado bilateral", "Curl Femoral Sentado en Máquina", "Leg curl sentado", "Curl femoral sentado Matrix", "Curl de isquiosurales sentado (cadera flexionada)"] },
    'machine-leg-extension': { musculos: [1.0], nombres: ["Extension de Cuadriceps", "Extensión de rodilla bilateral", "Extensión de cuádriceps", "Extensión de Cuádriceps en Máquina", "Extension de cuadriceps en maquina ROM completo", "Extensión de rodilla", "Extensión de rodilla en máquina", "Leg Extension ROM Completo", "Extensiones de cuádriceps"] },
    'cable-low-single-arm-lateral-raise': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevaciones laterales en polea", "Elevación lateral en polea", "Elevación lateral en polea o máquina", "Elevaciones laterales en polea baja", "Elevación lateral en cable", "Elevación lateral en cable desde abajo (1 brazo)", "Elevación lateral en polea baja (1 brazo)", "Elevacion Lateral Cable", "Elevaciones laterales polea baja unilateral"] },
    'neutral-grip-lat-pulldown': { musculos: [1.0, 0.7, 0.8, 0.4], nombres: ["Jalón al pecho agarre neutro", "Jalón agarre neutro", "Jalón al pecho bilateral agarre neutro", "Jalón neutro al pecho", "Jalón al pecho neutro", "Jalón agarre neutro o dominada asistida", "Pulldown en Polea Agarre Neutro", "Jalón al pecho agarre neutro ancho"] },
    'cable-bar-pushdown': { musculos: [1.0, 0.25], nombres: ["Extensión de Tríceps en Polea", "Extensión de tríceps bilateral en polea", "extensión de tríceps en polea alta", "Pushdown de tríceps", "Extensión tríceps polea", "Jalón de Tríceps Press Down en Polea"] },
    'standing-calf-raise-machine': { musculos: [1.0], nombres: ["Elevación de Talones de Pie en Máquina", "Gemelo de pie", "Elevación de talones de pie", "Gemelos de pie", "Pantorrilla de pie en máquina", "Calf Raise de Pie", "Elevación de Gemelos de Pie"] },
    'lying-leg-curl': { musculos: [1.0, 0.35, 0.3], nombres: ["Curl Femoral Acostado", "Curl femoral tumbado bilateral", "curl femoral acostado en máquina", "Curl de isquiosurales tumbado", "Curl Femoral Tumbado"] },
    'kneeling-cable-crunch': { musculos: [1.0, 0.3], nombres: ["Crunch en polea", "Crunch en cable", "Crunch en polea alta", "Crunch en polea alta de rodillas"] },
    'machine-seated-calf-raise': { musculos: [1.0], nombres: ["Calf raise maquina sentado (soleo)", "Gemelo sentado", "Elevación de talones sentado", "elevación de talones sentado en máquina", "Elevación de gemelos sentado", "Gemelos sentado", "Elevación de talones sentada", "Calf Raise Sentado"] },
    'machine-hip-abduction': { musculos: [1.0, 0.8], nombres: ["Abduccion de cadera en maquina", "Abducción en máquina", "Abducción de cadera en máquina", "Abductora Matrix", "Abducción de cadera en máquina sentada", "Abducción en máquina inclinada", "Abductor en máquina", "Hip Abductor Máquina"] }
  };
  var base = '/assets/visor3d/';

  // Exact name only (accents, case and punctuation aside): a near match would show another movement.
  function clave(texto) {
    return String(texto == null ? '' : texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  var porNombre = {};
  Object.keys(EJERCICIOS).forEach(function (id) { EJERCICIOS[id].nombres.forEach(function (n) { porNombre[clave(n)] = id; }); });

  function idDe() {
    for (var i = 0; i < arguments.length; i++) {
      var k = clave(arguments[i]);
      if (k && Object.prototype.hasOwnProperty.call(porNombre, k)) return porNombre[k];
    }
    return '';
  }

  // The apps write H = hombre, M = mujer (some records use F or the whole word). Unknown: male body.
  function cuerpo() {
    for (var i = 0; i < arguments.length; i++) {
      var s = clave(arguments[i]);
      if (/^(m|f|mujer|femenino|female)$/.test(s)) return 'female';
      if (/^(h|hombre|masculino|male)$/.test(s)) return 'male';
    }
    return 'male';
  }

  /** Puts the viewer of one exercise inside `caja`. The returned handle always disposes, also while still loading. */
  function montar(caja, id, sexo) {
    var cerrado = false, visor = null;
    caja.textContent = 'Cargando modelo 3D…';
    var listo = import(base + 'visor.js').then(function (m) {
      if (cerrado) return null;
      return m.montar(caja, { id: id, sex: sexo, data: base + 'datos', muscles: EJERCICIOS[id].musculos });
    }).then(function (v) {
      if (cerrado && v) v.dispose(); else visor = v;
    }).catch(function () {
      if (!cerrado) caja.textContent = 'No se pudo mostrar el modelo 3D en este dispositivo.';
    });
    return { listo: listo, dispose: function () { cerrado = true; if (visor) { visor.dispose(); visor = null; } } };
  }

  var api = { EJERCICIOS: EJERCICIOS, idDe: idDe, cuerpo: cuerpo, montar: montar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.VDSEN_3D = api;
})(typeof window !== 'undefined' ? window : null);
