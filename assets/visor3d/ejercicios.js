/* T1498: 3D models by exact exercise name (T1499: every exercise of a full seven-day plan), shared by the Client and Coach apps. The viewer (three.js included) is only
 * downloaded when a card with one of these exercises is opened. Library: MIT, see LICENSE.txt; gym machines: MIT,
 * see datos/equipment/gym3d-LICENSE.txt; three.js: MIT, see three-LICENSE.txt. */
(function (root) {
  'use strict';
  var EJERCICIOS = {
    'seated-leg-curl': { musculos: [1.0, 0.3], nombres: ["Curl Femoral Sentado", "Curl femoral sentado bilateral", "Curl Femoral Sentado en Máquina", "Leg curl sentado", "Curl femoral sentado Matrix", "Curl de isquiosurales sentado (cadera flexionada)", "Femoral sentado"] },
    'machine-leg-extension': { musculos: [1.0], nombres: ["Extension de Cuadriceps", "Extensión de rodilla bilateral", "Extensión de cuádriceps", "Extensión de Cuádriceps en Máquina", "Extension de cuadriceps en maquina ROM completo", "Extensión de rodilla", "Extensión de rodilla en máquina", "Leg Extension ROM Completo", "Extensiones de cuádriceps"] },
    'cable-low-single-arm-lateral-raise': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevaciones laterales en polea", "Elevación lateral en polea", "Elevación lateral en polea o máquina", "Elevaciones laterales en polea baja", "Elevación lateral en cable", "Elevación lateral en cable desde abajo (1 brazo)", "Elevación lateral en polea baja (1 brazo)", "Elevacion Lateral Cable", "Elevaciones laterales polea baja unilateral", "Elevación lateral en polea baja, un brazo", "Elevación lateral en polea, un brazo"] },
    'neutral-grip-lat-pulldown': { musculos: [1.0, 0.7, 0.8, 0.4], nombres: ["Jalón al pecho agarre neutro", "Jalón agarre neutro", "Jalón al pecho bilateral agarre neutro", "Jalón neutro al pecho", "Jalón al pecho neutro", "Jalón agarre neutro o dominada asistida", "Pulldown en Polea Agarre Neutro", "Jalón al pecho agarre neutro ancho", "Jalón al pecho con agarre neutro"] },
    'cable-bar-pushdown': { musculos: [1.0, 0.25], nombres: ["Extensión de Tríceps en Polea", "Extensión de tríceps bilateral en polea", "extensión de tríceps en polea alta", "Pushdown de tríceps", "Extensión tríceps polea", "Jalón de Tríceps Press Down en Polea", "Jalón de tríceps con barra"] },
    'standing-calf-raise-machine': { musculos: [1.0], nombres: ["Elevación de Talones de Pie en Máquina", "Gemelo de pie", "Elevación de talones de pie", "Gemelos de pie", "Pantorrilla de pie en máquina", "Calf Raise de Pie", "Elevación de Gemelos de Pie"] },
    'lying-leg-curl': { musculos: [1.0, 0.35, 0.3], nombres: ["Curl Femoral Acostado", "Curl femoral tumbado bilateral", "curl femoral acostado en máquina", "Curl de isquiosurales tumbado", "Curl Femoral Tumbado", "Femoral acostado"] },
    'kneeling-cable-crunch': { musculos: [1.0, 0.3], nombres: ["Crunch en polea", "Crunch en cable", "Crunch en polea alta", "Crunch en polea alta de rodillas"] },
    'machine-seated-calf-raise': { musculos: [1.0], nombres: ["Calf raise maquina sentado (soleo)", "Gemelo sentado", "Elevación de talones sentado", "elevación de talones sentado en máquina", "Elevación de gemelos sentado", "Gemelos sentado", "Elevación de talones sentada", "Calf Raise Sentado"] },
    'machine-hip-abduction': { musculos: [1.0, 0.8], nombres: ["Abduccion de cadera en maquina", "Abducción en máquina", "Abducción de cadera en máquina", "Abductora Matrix", "Abducción de cadera en máquina sentada", "Abducción en máquina inclinada", "Abductor en máquina", "Hip Abductor Máquina"], parecidos: {"3D Multi-Abductor Booty Builder": "Máquina de abducción sentada, parecida. La tuya también extiende la cadera."} },
    'machine-neutral-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo en máquina con pecho apoyado, agarre neutro"] },
    'chest-supported-t-bar-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo T con pecho apoyado, agarre abierto"] },
    'single-arm-lat-pulldown': { musculos: [1.0, 0.7, 0.6, 0.3], nombres: ["Jalón unilateral en polea hacia la cadera"] },
    'cable-rope-pullover': { musculos: [1.0, 0.4, 0.3, 0.3, 0.3], nombres: ["Pullover en polea con cuerda"] },
    'cable-low-to-high-fly': { musculos: [0.9, 0.8], nombres: ["Cruces en polea de abajo hacia arriba"] },
    'dumbbell-incline-curl': { musculos: [1.0, 0.5], nombres: ["Curl con mancuernas en banco inclinado"] },
    'machine-hip-thrust': { musculos: [1.0, 0.7, 0.3, 0.3], nombres: ["Hip thrust en máquina Booty Builder"] },
    'pendulum-squat-v-squat': { musculos: [1.0, 0.75, 0.35], nombres: ["V Squat Booty Builder, pies a media plataforma"] },
    'machine-45-degree-back-extension': { musculos: [1.0, 0.9, 0.8], nombres: ["Extensión de espalda Booty Builder, sesgo glúteo"] },
    'glute-kickback-machine': { musculos: [1.0, 0.6], nombres: ["Patada en Kick Back Booty Builder"] },
    'incline-machine-chest-press': { musculos: [0.9, 0.8, 0.6], nombres: ["Press inclinado 30° en máquina convergente"] },
    'dumbbell-bench-press': { musculos: [1.0, 0.6, 0.6], nombres: ["Press plano con mancuernas"] },
    'cable-rope-overhead-tricep-extension': { musculos: [1.0], nombres: ["Extensión de tríceps en polea por encima de la cabeza"] },
    'cable-rope-pushdown': { musculos: [1.0, 0.25], nombres: ["Jalón de tríceps con cuerda"] },
    'machine-pec-fly': { musculos: [1.0, 0.5], nombres: ["Aperturas en pec deck", "Aperturas en máquina o polea"] },
    'selectorized-overhead-press-machine': { musculos: [1.0, 0.7, 0.7, 0.3], nombres: ["Press de hombro en máquina"] },
    'machine-lateral-raise': { musculos: [1.0, 0.3, 0.4], nombres: ["Elevación lateral en máquina"] },
    'dumbbell-shrug': { musculos: [1.0, 0.4, 0.3], nombres: ["Encogimientos con mancuernas"] },
    'dumbbell-lateral-raise': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevación lateral con mancuernas"] },
    'dumbbell-laying-reverse-fly': { musculos: [1.0, 0.7, 0.4, 0.4], nombres: ["Pájaros con mancuernas, pecho en banco inclinado"] },
    'machine-hack-squat': { musculos: [1.0, 0.75, 0.35], nombres: ["Hack squat"] },
    'machine-leg-press': { musculos: [1.0, 0.8, 0.4, 0.35], nombres: ["Prensa 45°, pies a media plataforma"] },
    'machine-hip-adduction': { musculos: [1.0], nombres: ["Costurera: cierre (aductor)"] },
    'dumbbell-incline-bench-press': { musculos: [0.9, 0.8, 0.6], nombres: ["Press inclinado 45° con mancuernas"] },
    'cable-seated-single-arm-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo bajo unilateral en máquina o polea"] },
    'wide-grip-seated-cable-row': { musculos: [1.0, 0.8, 0.8, 0.5, 0.5], nombres: ["Remo sentado en polea, agarre abierto"] },
    'cable-rope-hammer-curl': { musculos: [0.9, 0.8], nombres: ["Curl martillo con cuerda"] },
    'ez-bar-curl': { musculos: [1.0, 0.5], nombres: ["Curl con barra Z"] },
    'reverse-pec-deck': { musculos: [1.0, 0.7, 0.4], nombres: ["Pec deck invertido"] },
    'smith-machine-standing-shrugs': { musculos: [1.0, 0.4, 0.3], nombres: ["Encogimientos en Smith"] },
    'hanging-leg-raise': { musculos: [1.0, 0.9, 0.3], nombres: ["Elevación de piernas colgado o en silla"] },
    'incline-treadmill-walk': { musculos: [0.8, 0.8, 0.7, 0.9], nombres: ["Caminata en inclinación (Zona 2)"] },
    'barbell-romanian-deadlift': { musculos: [1.0, 0.9, 0.65, 0.4, 0.35, 0.3], nombres: [], parecidos: {"Peso muerto rumano en Smith": "Mismo movimiento con barra libre. Tú hazlo en Smith."} },
    'dumbbell-reverse-lunge': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3, 0.3], nombres: [], parecidos: {"Zancada atrás en máquina Booty Builder": "Mismo movimiento con mancuernas. Tú hazlo en la máquina."} },
    'standing-cable-hip-abduction': { musculos: [1.0, 0.7], nombres: [], parecidos: {"Abducción de pie Booty Builder": "Mismo movimiento en polea. Tú hazlo en la máquina."} },
    'calf-press': { musculos: [1.0], nombres: [], parecidos: {"Elevación de talones en prensa de peso integrado": "Mismo movimiento en prensa de discos. Tú hazlo en la de peso integrado."} }
  };
  var base = '/assets/visor3d/';

  // Exact name only (accents, case and punctuation aside): a near match would show another movement.
  function clave(texto) {
    return String(texto == null ? '' : texto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // `parecidos`: same movement on another machine. It shows the model with its note, so nobody takes it for the prescribed machine (T1499).
  var porNombre = {}, notas = {};
  Object.keys(EJERCICIOS).forEach(function (id) {
    EJERCICIOS[id].nombres.forEach(function (n) { porNombre[clave(n)] = id; });
    var p = EJERCICIOS[id].parecidos || {};
    Object.keys(p).forEach(function (n) { porNombre[clave(n)] = id; notas[clave(n)] = p[n]; });
  });

  function idDe() {
    for (var i = 0; i < arguments.length; i++) {
      var k = clave(arguments[i]);
      if (k && Object.prototype.hasOwnProperty.call(porNombre, k)) return porNombre[k];
    }
    return '';
  }

  function notaDe(nombre) {
    var k = clave(nombre);
    return Object.prototype.hasOwnProperty.call(notas, k) ? notas[k] : '';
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
  function montar(caja, id, sexo, nombre) {
    var cerrado = false, visor = null, nota = notaDe(nombre);
    caja.textContent = 'Cargando modelo 3D…';
    var listo = import(base + 'visor.js').then(function (m) {
      if (cerrado) return null;
      return m.montar(caja, { id: id, sex: sexo, data: base + 'datos', muscles: EJERCICIOS[id].musculos });
    }).then(function (v) {
      if (cerrado) { if (v) v.dispose(); return; }
      visor = v;
      if (!nota) return;
      var aviso = document.createElement('div');
      aviso.textContent = nota;
      aviso.style.cssText = 'margin-top:8px;font-size:13px;line-height:1.4';
      caja.appendChild(aviso);
    }).catch(function () {
      if (!cerrado) caja.textContent = 'No se pudo mostrar el modelo 3D en este dispositivo.';
    });
    return { listo: listo, dispose: function () { cerrado = true; if (visor) { visor.dispose(); visor = null; } } };
  }

  var api = { EJERCICIOS: EJERCICIOS, idDe: idDe, notaDe: notaDe, cuerpo: cuerpo, montar: montar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.VDSEN_3D = api;
})(typeof window !== 'undefined' ? window : null);
