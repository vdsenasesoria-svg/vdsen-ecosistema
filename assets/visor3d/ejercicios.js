/* T1498 / T1501: 3D models of the exercises that have the same movement in the library, shared by the Client and Coach apps. The viewer (three.js included) is only
 * downloaded when a card with one of these exercises is opened. Library: MIT, see LICENSE.txt; gym machines: MIT,
 * see datos/equipment/gym3d-LICENSE.txt; three.js: MIT, see three-LICENSE.txt. */
(function (root) {
  'use strict';
  var EJERCICIOS = {
    'seated-leg-curl': { musculos: [1.0, 0.3], nombres: ["Curl Femoral Sentado", "Curl femoral sentado bilateral", "Curl Femoral Sentado en Máquina", "Leg curl sentado", "Curl femoral sentado Matrix", "Curl de isquiosurales sentado (cadera flexionada)"] },
    'machine-leg-extension': { musculos: [1.0], nombres: ["Extension de Cuadriceps", "Extensión de rodilla bilateral", "Extensión de cuádriceps", "Extensión de Cuádriceps en Máquina", "Extension de cuadriceps en maquina ROM completo", "Extensión de rodilla", "Extensión de rodilla en máquina", "Leg Extension ROM Completo", "Extensiones de cuádriceps", "Extensión de rodilla reclinada", "Extension de cuadriceps recostado", "Extensión de rodilla (respaldo reclinado)", "Extensiones recostado"] },
    'cable-low-single-arm-lateral-raise': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevaciones laterales en polea", "Elevación lateral en polea", "Elevación lateral en polea o máquina", "Elevaciones laterales en polea baja", "Elevación lateral en cable", "Elevación lateral en cable desde abajo (1 brazo)", "Elevación lateral en polea baja (1 brazo)", "Elevacion Lateral Cable", "Elevaciones laterales polea baja unilateral", "Elevación Lateral Polea Baja Cruzada", "Elevacion lateral en polea baja — brazo cruzado por delante", "Elevaciones Laterales en Polea Baja Cruzando", "Elevacion lateral en polea baja — brazo cruzado"] },
    'neutral-grip-lat-pulldown': { musculos: [1.0, 0.7, 0.8, 0.4], nombres: ["Jalón al pecho agarre neutro", "Jalón agarre neutro", "Jalón al pecho bilateral agarre neutro", "Jalón neutro al pecho", "Jalón al pecho neutro", "Jalón agarre neutro o dominada asistida", "Pulldown en Polea Agarre Neutro", "Jalón al pecho agarre neutro ancho", "Jalón al pecho agarre neutro cerrado", "Jalón en polea agarre neutro (V-bar)"] },
    'cable-bar-pushdown': { musculos: [1.0, 0.25], nombres: ["Extensión de Tríceps en Polea", "Extensión de tríceps bilateral en polea", "extensión de tríceps en polea alta", "Pushdown de tríceps", "Extensión tríceps polea", "Jalón de Tríceps Press Down en Polea", "Extensión de tríceps en polea con barra"] },
    'standing-calf-raise-machine': { musculos: [1.0], nombres: ["Elevación de Talones de Pie en Máquina", "Gemelo de pie", "Elevación de talones de pie", "Gemelos de pie", "Pantorrilla de pie en máquina", "Calf Raise de Pie", "Elevación de Gemelos de Pie", "Elevación de talones de pie en Smith o máquina", "Elevación de Talones en Maquina", "Gemelo en máquina"] },
    'lying-leg-curl': { musculos: [1.0, 0.35, 0.3], nombres: ["Curl Femoral Acostado", "Curl femoral tumbado bilateral", "curl femoral acostado en máquina", "Curl de isquiosurales tumbado", "Curl Femoral Tumbado"] },
    'kneeling-cable-crunch': { musculos: [1.0, 0.3], nombres: ["Crunch en polea", "Crunch en cable", "Crunch en polea alta", "Crunch en polea alta de rodillas"] },
    'machine-seated-calf-raise': { musculos: [1.0], nombres: ["Calf raise maquina sentado (soleo)", "Gemelo sentado", "Elevación de talones sentado", "elevación de talones sentado en máquina", "Elevación de gemelos sentado", "Gemelos sentado", "Elevación de talones sentada", "Calf Raise Sentado"] },
    'machine-hip-abduction': { musculos: [1.0, 0.8], nombres: ["Abduccion de cadera en maquina", "Abducción en máquina", "Abducción de cadera en máquina", "Abductora Matrix", "Abducción de cadera en máquina sentada", "Abducción en máquina inclinada", "Abductor en máquina", "Hip Abductor Máquina", "Abducción de cadera en máquina (tronco inclinado al frente)", "Abductora Fija"] },
    'reverse-pec-deck': { musculos: [1.0, 0.7, 0.4], nombres: ["Reverse pec deck", "Reverse fly", "deltoide posterior en máquina", "Peck-deck inverso", "pec fly invertido (reverse pec deck)", "Reverse pec deck Matrix", "Pájaro en máquina (reverse pec deck)", "Pec deck inverso", "Pájaro en pec deck invertido", "Aperturas posteriores en máquina (pec deck invertido)"] },
    'machine-chest-press': { musculos: [1.0, 0.6, 0.6], nombres: ["Press de pecho en máquina", "Press horizontal en máquina", "Press de pecho en máquina con respaldo", "Press plano en máquina"] },
    'machine-hip-thrust': { musculos: [1.0, 0.7, 0.3, 0.3], nombres: ["Hip thrust en maquina", "Hip thrust en Smith o máquina", "Hip thrust en máquina de glúteo", "Hip thrust máquina", "Hip thrust en máquina (o barra)", "Hip Thrust en Máquina ROM Profundo", "Hip thrust en Smith o máquina (pausa 2 s arriba)"] },
    'machine-hack-squat': { musculos: [1.0, 0.75, 0.35], nombres: ["Hack squat máquina", "Hack Squat en Máquina", "Hack Squat", "Sentadilla hack", "Sentadilla hack o péndulo (alternativa prensa 45°)", "Hack Squat Profunda", "Sentadilla hack (o Smith con pies adelantados)", "Hack squat profundo, pies bajos"] },
    'dumbbell-incline-bench-press': { musculos: [0.9, 0.8, 0.6], nombres: ["Press inclinado con mancuernas", "Press inclinado con mancuernas 30 grados", "Press con Mancuernas Banco Inclinado 30 Grados", "Press inclinado con mancuernas (30°)", "Press inclinado 45° mancuernas"] },
    'dumbbell-lateral-raise': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevaciones laterales con mancuernas", "Elevaciones laterales", "Elevaciones laterales con mancuerna", "Elevacion lateral mancuerna ROM completo", "Elevacion lateral con mancuerna bilateral", "Elevación Lateral con Mancuerna", "Elevación lateral con mancuernas"] },
    'cable-bar-curl': { musculos: [1.0, 0.5], nombres: ["Curl de bíceps en polea", "curl en polea baja", "Curl de bíceps en polea baja", "Curl de bíceps en cable", "Curl bíceps polea", "Curl de bíceps en polea baja de pie", "Curl en Polea Baja de Pie"] },
    'dumbbell-incline-curl': { musculos: [1.0, 0.5], nombres: ["Curl inclinado con mancuernas", "Curl inclinado con mancuernas 45°", "Curl Biceps Banco Inclinado 45 grados", "Curl Inclinado 45 Grados con Mancuerna", "Curl banco inclinado mancuernas"] },
    'machine-lateral-raise': { musculos: [1.0, 0.3, 0.4], nombres: ["Elevación lateral en máquina", "Elevaciones laterales en máquina", "Elevación Lateral en Máquina Cam"] },
    'machine-leg-press': { musculos: [1.0, 0.8, 0.4, 0.35], nombres: ["Prensa de pierna", "Prensa 45°", "Prensa 45° sesgo cuádriceps", "Prensa 45° Pies Altos", "Prensa bilateral", "Prensa de piernas", "Leg press angulo estandar", "Prensa Matrix VS-S70", "Leg Press ROM Completo", "Prensa inclinada", "Prensa 45° pies medios", "Prensa de piernas 45°", "Prensa 45° (pies a la altura media)", "Prensa 45 grados", "Prensa 45° pies bajos", "Prensa de piernas sesgo cuádriceps", "Prensa inclinada sesgo cuádriceps", "Prensa pies altos"] },
    'machine-crunch': { musculos: [1.0, 0.3], nombres: ["Crunch en máquina", "Crunch en máquina de abdomen", "Crunch abdominal en máquina", "Crunch abdominal Matrix", "Crunch Maquina"] },
    'cable-rope-face-pulls': { musculos: [1.0, 0.8, 0.7, 0.3], nombres: ["Face pull en polea", "Remo Cara en Polea", "Face pull en polea con cuerda", "Face pull en polea (cuerda)", "Face Pulls Polea Alta", "Face Pulls Superserie", "Face Pull en Polea Alta", "Face pulls cuerda alta"] },
    'selectorized-overhead-press-machine': { musculos: [1.0, 0.7, 0.7, 0.3], nombres: ["Press de hombro en máquina", "Press de hombro en máquina agarre neutro", "Press de hombro en máquina bilateral", "Press de hombros en máquina"] },
    'barbell-romanian-deadlift': { musculos: [1.0, 0.9, 0.65, 0.4, 0.35, 0.3], nombres: ["Peso muerto rumano con barra (RDL)", "Peso Muerto Rumano", "Peso muerto rumano con barra", "RDL Isquiosurales", "RDL ligero", "RDL con énfasis excéntrico 3 s"] },
    'incline-machine-chest-press': { musculos: [0.9, 0.8, 0.6], nombres: ["Press inclinado en máquina"] },
    'ez-bar-preacher-curl': { musculos: [1.0, 0.5], nombres: ["Curl predicador", "Curl Predicador (Scott)"] },
    'straight-arm-lat-pulldown': { musculos: [1.0, 0.4, 0.3, 0.3, 0.3], nombres: ["Pullover en polea alta", "Pullover en polea", "Pullover bilateral en cable"] },
    'cable-kickback': { musculos: [1.0, 0.6], nombres: ["Patada de gluteo en polea", "Patada de glúteo en cable"] },
    'lat-pulldown': { musculos: [1.0, 0.7, 0.6, 0.4, 0.4, 0.3], nombres: ["Jalon al pecho", "Jalón vertical prono", "Jalón al pecho bilateral", "jalón al pecho con barra", "Jalon frontal en polea alta", "Jalón al frente", "Jalón al Pecho en Polea"] },
    'cable-rope-overhead-tricep-extension': { musculos: [1.0], nombres: ["Extensión de tríceps sobre cabeza en polea", "Extension de triceps en polea sobre la cabeza", "Extensión de tríceps overhead en polea", "Extensión de tríceps sobre la cabeza en polea", "Extension Triceps Sobre Cabeza Cable", "Extensión Tríceps Polea Overhead con Cuerda", "Extensiones tríceps polea overhead"] },
    'machine-seated-cable-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo sentado en polea", "Remo en polea baja agarre neutro", "Remo Gironda", "Remo en polea sentado — elongacion axial completa", "Remo en polea baja", "Remo en polea sentada", "Remo en Polea Sentado con Elongación Axial", "Remo en polea baja sentado (agarre neutro)", "Remo sentado en polea agarre neutro"] },
    'machine-neutral-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo en maquina", "Remo en máquina estable"] },
    'calf-press': { musculos: [1.0], nombres: ["Elevación de talones en prensa", "Gemelo en prensa bilateral", "Calf raise en prensa — dorsiflexion maxima sostenida", "Gemelos en prensa", "Pantorrilla en prensa (ROM completo)", "Calf Raise en Prensa ROM Completo", "Elevación de talones en prensa (pausa 2 s abajo)"] },
    'dumbbell-bulgarian-split-squat': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3, 0.3], nombres: ["Sentadilla bulgara con mancuernas", "Sentadilla búlgara con mancuernas (tronco 30–40°)"] },
    'standing-cable-hip-abduction': { musculos: [1.0, 0.7], nombres: ["Abduccion de cadera en polea", "Abduccion de cadera en polea baja", "Abducción de cadera en polea de pie", "Cable Hip Abduction", "Abducción de cadera en polea o máquina"] },
    'machine-preacher-curl': { musculos: [1.0, 0.5], nombres: ["Curl Predicador en Máquina", "Preacher curl en máquina de bíceps", "Curl predicador máquina", "Curl de bíceps en máquina predicador"] },
    'belt-squat': { musculos: [1.0, 0.8, 0.5, 0.3], nombres: ["Belt Squat", "Belt squat enfasis cuadriceps ROM profundo"] },
    'machine-pec-fly': { musculos: [1.0, 0.5], nombres: ["Pec Deck (Máquina de aperturas)", "Pec Deck Paloma", "pec deck (aducción horizontal)", "Pec deck", "Aperturas en máquina (pec deck)", "Aperturas en pec deck", "Aperturas en máquina con pausa en estiramiento"] },
    'dumbbell-single-arm-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo con Mancuerna Unilateral", "remo con mancuerna", "Remo con mancuerna a 1 brazo", "Remo con mancuerna a una mano (apoyo en banco)", "Remo con Mancuerna a un Brazo"] },
    'dumbbell-hammer-curl': { musculos: [0.9, 0.8], nombres: ["Curl martillo", "Curl de martillo con mancuernas"] },
    'machine-hip-adduction': { musculos: [1.0], nombres: ["Aducción de cadera en máquina", "Aductora Matrix", "Aductores en máquina", "Aducción en máquina"] },
    'ez-bar-curl': { musculos: [1.0, 0.5], nombres: ["Curl con barra EZ", "Curl con barra Z (EZ)", "Curl de bíceps con barra EZ"] },
    'single-arm-lat-pulldown': { musculos: [1.0, 0.7, 0.6, 0.3], nombres: ["Jalón unilateral en polea (cadera contraria)", "Jalón unilateral", "Jalón unilateral en polea hacia cadera", "Jalón unilateral cable hacia cadera contraria", "Jalón unilateral en polea"] },
    'dumbbell-seated-overhead-press': { musculos: [1.0, 0.7, 0.7, 0.3], nombres: ["Press de hombro con mancuernas", "Press de hombro sentada con mancuernas", "Press militar sentado mancuernas"] },
    'barbell-hip-thrust': { musculos: [1.0, 0.7, 0.3, 0.3], nombres: ["Hip thrust con barra", "Hip thrust", "Hip Thrust con Pausa", "Hip thrust con barra — pie estrecho (gluteo medio)", "Hip thrust con barra ROM profundo completo", "Hip Thrust Barra con Pausa", "Hip thrust con pausa de 1 s arriba"] },
    'front-plank-on-elbows': { musculos: [1.0, 0.4, 0.3, 0.3], nombres: ["Plancha abdominal", "Plancha con lastre 45 s + rueda abdominal"] },
    'cable-seated-single-arm-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo unilateral en polea"] },
    'cable-pallof-press': { musculos: [1.0, 0.9, 0.3], nombres: ["Pallof Press"] },
    'dead-bug': { musculos: [1.0, 0.5, 0.2], nombres: ["Dead bug"] },
    'cable-low-to-high-fly': { musculos: [0.9, 0.8], nombres: ["Cruce de poleas bajo", "Cruce en polea baja (cable fly)"] },
    'cable-rope-hammer-curl': { musculos: [0.9, 0.8], nombres: ["Curl martillo en polea", "Curl en polea con agarre neutro", "Curl martillo polea con cuerda"] },
    'hanging-leg-raise': { musculos: [1.0, 0.9, 0.3], nombres: ["Elevación de Piernas Colgado", "Rueda abdominal + elevaciones de piernas colgado"] },
    'wide-grip-lat-pulldown': { musculos: [1.0, 0.9, 0.5, 0.5, 0.3], nombres: ["Jalón al pecho agarre amplio", "Jalón al pecho barra agarre ancho", "Jalón al pecho en polea (agarre prono ancho)", "Jalon Polea Agarre Ancho", "Jalón agarre prono amplio (o dominada asistida)"] },
    'barbell-squat': { musculos: [1.0, 0.9, 0.5, 0.4, 0.35], nombres: ["Sentadilla con barra", "Sentadilla libre", "Sentadilla con barra (back squat)", "Sentadilla Barra Alta Profunda"] },
    'dumbbell-curl': { musculos: [1.0, 0.5], nombres: ["Curl de Bíceps con Mancuernas", "curl alternado con mancuernas"] },
    'cable-high-to-low-fly': { musculos: [1.0, 0.4], nombres: ["Cruce de poleas alto", "Cruces polea alta a baja"] },
    'bayesian-curl': { musculos: [1.0, 0.5], nombres: ["Curl Bayesian (polea detrás)", "Curl bayesian en polea", "Curl bayesiano en polea"] },
    'pull-ups': { musculos: [1.0, 0.8, 0.7, 0.4, 0.5, 0.3], nombres: ["Dominadas", "Dominadas agarre prono", "Dominadas agarre ancho (lastradas o asistidas)"] },
    'glute-kickback-machine': { musculos: [1.0, 0.6], nombres: ["Patada de glúteo en máquina", "Patada de glúteo en máquina con apoyo", "Patada de glúteo Matrix VS-S78", "Maquina Patada de Gluteo"] },
    'cable-rope-pushdown': { musculos: [1.0, 0.25], nombres: ["Pushdown polea cuerda tríceps", "Extensión de tríceps con cuerda", "Extensión de tríceps en polea alta con cuerda", "Press down en polea alta (cuerda)", "Extensión de tríceps en polea con cuerda", "Pushdown con cuerda"] },
    'reverse-crunch': { musculos: [1.0, 0.4], nombres: ["Crunch inverso", "Reverse crunch"] },
    'machine-45-degree-back-extension': { musculos: [1.0, 0.9, 0.8], nombres: ["Extensión de cadera en banco 45°", "Extensión de cadera a 45° - sesgo glúteo", "Extensión de cadera a 45°", "Extensión de cadera en banco de 45°", "Extensión de cadera 45° sesgo glúteo"] },
    'dumbbell-seated-overhead-tricep-extension': { musculos: [1.0], nombres: ["Extensión de Tríceps sobre Cabeza con Mancuerna", "Extensión de tríceps sobre cabeza (mancuerna)"] },
    'parallel-bar-dips': { musculos: [1.0, 0.9, 0.6], nombres: ["Fondos en paralelas", "Fondos en paralelas lastrados, torso inclinado"] },
    'ez-bar-skullcrusher': { musculos: [1.0], nombres: ["Press francés (skull crusher)"] },
    'hammer-strength-single-arm-iso-lateral-row': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo unilateral en máquina"] },
    'bulgarian-split-squat': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3], nombres: ["Sentadilla búlgara", "Sentadilla búlgara con énfasis en glúteo", "Sentadilla Búlgara sesgo cuádriceps", "Sentadilla búlgara tibia vertical", "Sentadilla Búlgara sesgo glúteo"] },
    'machine-horizontal-leg-press': { musculos: [1.0, 0.75, 0.4, 0.3], nombres: ["Prensa horizontal"] },
    'arnold-press': { musculos: [1.0, 0.7, 0.7, 0.3], nombres: ["Press Arnold", "Press Arnold con mancuernas", "Press Arnold con mancuerna"] },
    'smith-machine-squat': { musculos: [1.0, 0.85, 0.4, 0.3], nombres: ["sentadilla en máquina Smith", "Sentadilla en Smith"] },
    'dumbbell-step-up-high': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3], nombres: ["Step-up con Mancuernas", "Step-up con mancuernas (caja 50 cm)"] },
    'dumbbell-laying-reverse-fly': { musculos: [1.0, 0.7, 0.4, 0.4], nombres: ["Vuelos posteriores en banco inclinado", "Vuelos Posteriores en Banco Inclinado (Pájaros)"] },
    'cable-pec-fly': { musculos: [1.0, 0.5], nombres: ["Aperturas en polea"] },
    'bodyweight-reverse-lunge': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3], nombres: ["Desplante reverso sesgo glúteo", "Zancada reversa con apoyo", "Desplante inverso sesgo glúteo"] },
    'hanging-knee-raises': { musculos: [1.0, 0.8, 0.3], nombres: ["Elevacion de rodillas en barra", "Elevación de rodillas colgada o en silla romana"] },
    'single-arm-incline-lateral-raise': { musculos: [1.0, 0.3, 0.3], nombres: ["Elevaciones laterales con mancuerna en banco inclinado", "Elevaciones Laterales en Banco Inclinado", "Elevaciones laterales mancuerna en banco inclinado"] },
    'barbell-behind-the-back-30-degree-shrug': { musculos: [1.0, 0.7, 0.4], nombres: ["Encogimientos con barra tras espalda", "Encogimientos en barra tras-muslo o en Smith"] },
    'cable-single-arm-rope-pushdown': { musculos: [1.0, 0.25], nombres: ["Extensión unilateral de tríceps en polea", "Pressdown unilateral o con cuerda"] },
    'elbow-side-plank': { musculos: [1.0, 0.9, 0.4, 0.5], nombres: ["Plancha lateral"] },
    'barbell-incline-bench-press': { musculos: [0.9, 0.8, 0.6], nombres: ["Press inclinado con barra"] },
    'cable-rope-pullover': { musculos: [1.0, 0.4, 0.3, 0.3, 0.3], nombres: ["Pullover en polea alta con cuerda", "Pullover en polea alta (cuerda)"] },
    'hammer-strength-high-row': { musculos: [1.0, 0.9, 0.6, 0.6], nombres: ["Remo alto en máquina con pecho apoyado", "Remo Ascendente Diagonal Prono Hammer"] },
    'bodyweight-step-up': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3], nombres: ["Step-up", "Step-up bajo", "Step Up sesgo glúteo"] },
    'nordic-hamstring-curl': { musculos: [1.0, 0.4, 0.3, 0.3], nombres: ["Curl nordico"] },
    'dumbbell-reverse-lunge': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3, 0.3], nombres: ["Desplante inverso con mancuernas"] },
    'machine-tricep-extension': { musculos: [1.0], nombres: ["Extensión de tríceps en máquina"] },
    'band-hip-abduction': { musculos: [1.0, 0.7], nombres: ["Abducción de cadera con banda elástica"] },
    'dumbbell-chest-fly': { musculos: [1.0, 0.5, 0.25], nombres: ["Aperturas con mancuernas"] },
    'bird-dog': { musculos: [1.0, 0.8, 0.7, 0.4], nombres: ["Bird dog modificado"] },
    'spider-curl': { musculos: [1.0, 0.5], nombres: ["Curl araña con mancuerna"] },
    'alternating-hammer-curl': { musculos: [0.9, 0.8], nombres: ["Curl martillo alterno con mancuerna"] },
    'dumbbell-preacher-curl': { musculos: [1.0, 0.5], nombres: ["Curl predicador con mancuerna a un brazo"] },
    'dead-bug-weighted': { musculos: [1.0, 0.5, 0.2], nombres: ["Dead Bug cargado"] },
    'cable-crossover-rear-delt-fly': { musculos: [1.0, 0.7, 0.4, 0.4], nombres: ["Deltoide Posterior en Polea", "Pájaros en poleas"] },
    'bench-dips': { musculos: [1.0, 0.6, 0.4], nombres: ["Dips en banco"] },
    'captains-chair-knee-raise': { musculos: [1.0, 0.8], nombres: ["Elevación de rodillas en banco o silla romana"] },
    'dumbbell-seated-lateral-raises': { musculos: [1.0, 0.4, 0.4], nombres: ["Elevaciones laterales con mancuernas sentado", "Elevaciones laterales sentado con respaldo"] },
    'dumbbell-shrug': { musculos: [1.0, 0.4, 0.3], nombres: ["Encogimiento de Trapecio con Mancuernas", "Encogimientos con mancuernas"] },
    'machine-back-extension': { musculos: [1.0, 0.6, 0.4], nombres: ["Extensión lumbar en máquina"] },
    'trap-bar-deadlift': { musculos: [1.0, 0.95, 0.6, 0.5, 0.5, 0.4], nombres: ["Peso muerto con barra hexagonal"] },
    'machine-45-degree-single-leg-press': { musculos: [1.0, 0.8, 0.4, 0.35], nombres: ["Prensa unilateral - sesgo glúteo"] },
    'dumbbell-bench-press': { musculos: [1.0, 0.6, 0.6], nombres: ["Press banca plano mancuernas"] },
    'barbell-close-grip-bench-press': { musculos: [1.0, 0.7, 0.5], nombres: ["Press de banca agarre cerrado"] },
    'barbell-bench-press': { musculos: [1.0, 0.6, 0.6], nombres: ["Press de banca plano con barra"] },
    'barbell-overhead-press': { musculos: [1.0, 0.7, 0.7, 0.3], nombres: ["Press militar con barra (de pie)"] },
    'barbell-glute-bridge': { musculos: [1.0, 0.7, 0.3, 0.3], nombres: ["Puente de Glúteo con Barra"] },
    'machine-lat-pullover': { musculos: [1.0, 0.4, 0.3, 0.4], nombres: ["Pullover en máquina"] },
    'incline-push-up': { musculos: [1.0, 0.8, 0.7, 0.4], nombres: ["Push-up en banco"] },
    'landmine-t-bar-rows': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo en T o remo barra a 45° (sin ficha)", "Remo en T o remo barra a 45°"] },
    'dumbbell-row-bilateral': { musculos: [1.0, 0.9, 0.6, 0.6, 0.5, 0.4], nombres: ["Remo inclinado con mancuernas"] },
    'cable-wood-chopper': { musculos: [1.0, 0.9, 0.4, 0.3], nombres: ["Rotación diagonal en polea"] },
    'cable-external-rotation': { musculos: [1.0, 0.5], nombres: ["Rotación externa en polea baja (1 brazo)"] },
    'dumbbell-goblet-squat': { musculos: [1.0, 0.85, 0.5, 0.35], nombres: ["Sentadilla goblet"] },
    'dumbbell-thruster': { musculos: [1.0, 0.8, 0.8, 0.6, 0.5, 0.4], nombres: ["Thruster con mancuernas"] },
    'dumbbell-walking-lunges': { musculos: [1.0, 0.9, 0.45, 0.4, 0.3, 0.3], nombres: ["Zancadas con Mancuernas"] }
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
