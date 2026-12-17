// Synthetic fixtures for Antigravity T969-T985 UX, accessibility, performance and E2E verification.
// Strictly fictitious synthetic athletes/coaches/plans — zero real PII, phone numbers or production data.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const { importLikeCoach } = require(path.join(ROOT, 'tests', 'helpers', 'coach-plan-import.js'));

export const UX_COACH = {
  uid: 'ux-coach-01',
  email: 'coach.ux.demo@example.test',
  displayName: 'Coach Demo UX',
  whatsapp: '0000000000',
  role: 'coach',
};

function makeSets(count, reps, rir, restSeconds = 90, extra = {}) {
  return Array.from({ length: count }, (_, setIndex) => ({
    setIndex,
    repsTarget: reps,
    rirTarget: rir,
    load: 0,
    restSeconds,
    ...extra,
  }));
}

export function buildComprehensivePlan(coachId, clientId, { idPrefix = 'ux-pid', weeks = 4, loadUnit = 'KG' } = {}) {
  const motorPlan = {
    weeks,
    daysPerWeek: 3,
    musclePriorities: { PRIORITARIO: ['pectoral', 'dorsal_ancho'], NO_PRIORITARIO: ['gemelos'] },
    days: [
      {
        dayIndex: 0,
        label: 'Día 1 — Empuje Integral y Técnicas',
        exercises: [
          {
            exerciseName: 'Press inclinado con barra en banco de 30 grados (agarre medio controlado)',
            muscleGroup: 'pectoral',
            equipmentType: 'barbell',
            technique: 'straight',
            repsRange: { min: 8, max: 10 },
            sets: makeSets(3, '8-10', 2, 120),
            notes: 'Controla 3 segundos en excéntrica, pausa breve cerca del pecho sin rebotar y empuja en línea estable manteniendo escápulas retraídas durante toda la serie.',
            substitution: 'Press inclinado con mancuernas 30°',
          },
          {
            exerciseName: 'Remo unilateral en polea baja sentado (agarre neutro)',
            muscleGroup: 'dorsal_ancho',
            equipmentType: 'cable',
            technique: 'straight',
            unilateral: true,
            repsRange: { min: 10, max: 12 },
            sets: makeSets(3, 10, 1, 75),
            notes: 'Completa primero el brazo más débil sin torsión lumbar y aplica la misma marca por lado.',
          },
          {
            exerciseName: 'Extensión de tríceps en cuerda',
            muscleGroup: 'triceps',
            equipmentType: 'cable',
            technique: 'biserie',
            supersetWith: 'Curl martillo alterno con mancuernas',
            repsRange: { min: 12, max: 15 },
            sets: makeSets(2, 12, 1, 60),
            notes: 'Pasa inmediatamente al segundo ejercicio de la biserie antes de descansar.',
          },
          {
            exerciseName: 'Curl martillo alterno con mancuernas',
            muscleGroup: 'braquial',
            equipmentType: 'dumbbell',
            technique: 'biserie',
            repsRange: { min: 10, max: 12 },
            sets: makeSets(2, 12, 1, 60),
          },
          {
            exerciseName: 'Elevación lateral en máquina de placa guiada (dropset final)',
            muscleGroup: 'delt_lateral',
            equipmentType: 'machine',
            technique: 'dropset',
            repsRange: { min: 12, max: 15 },
            sets: makeSets(2, 15, 0, 90),
            notes: 'En la última serie reduce 20-25% la carga sin descanso hasta completar el drop.',
          },
          {
            exerciseName: 'Fondos en paralelas con lastre progresivo',
            muscleGroup: 'pectoral',
            equipmentType: 'bodyweight',
            weightedBodyweight: true,
            technique: 'rest-pause',
            repsRange: { min: 8, max: 10 },
            sets: makeSets(2, 8, 1, 105),
          },
          {
            exerciseName: 'Zona 2 en bicicleta estática (recuperación cardiovascular)',
            exerciseType: 'cardio',
            duracionMin: 20,
            sets: [],
            notes: 'Mantén cadencia cómoda de 75-85 rpm con respiración nasal predominante.',
          },
        ],
      },
      {
        dayIndex: 1,
        label: 'Día 2 — Tracción y Cadena Posterior',
        exercises: [
          {
            exerciseName: 'Peso muerto rumano con mancuernas (peso corporal + mancuernas)',
            muscleGroup: 'isquiosural',
            technique: 'straight',
            repsRange: { min: 8, max: 10 },
            sets: makeSets(3, 8, 2, 120),
          },
          {
            exerciseName: 'Dominadas pronas con peso corporal o lastre',
            muscleGroup: 'dorsal_ancho',
            equipmentType: 'bodyweight',
            technique: 'straight',
            repsRange: { min: 6, max: 10 },
            sets: makeSets(3, 8, 2, 120),
          },
        ],
      },
      {
        dayIndex: 2,
        label: 'Día 3 — Pierna Unilateral y Core',
        exercises: [
          {
            exerciseName: 'Prensa horizontal unilateral en máquina',
            muscleGroup: 'cuadriceps',
            equipmentType: 'machine',
            unilateral: true,
            technique: 'superset',
            repsRange: { min: 10, max: 12 },
            sets: makeSets(3, 10, 2, 90),
          },
        ],
      },
    ],
  };

  const imported = importLikeCoach(motorPlan, { idPrefix });
  // Preserve real metadata & coach notes carried on synthetic prescription exercises
  (imported.days || []).forEach((day, di) => {
    const srcDay = motorPlan.days[di] || {};
    (day.exercises || []).forEach((ex, ei) => {
      const srcEx = (srcDay.exercises || [])[ei] || {};
      if (srcEx.equipmentType) ex.equipmentType = srcEx.equipmentType;
      if (srcEx.unilateral) ex.unilateral = true;
      if (srcEx.weightedBodyweight) ex.weightedBodyweight = true;
      if (srcEx.notes) {
        ex.coachNote = srcEx.notes;
        ex.techniqueNote = srcEx.notes;
      }
    });
  });
  return {
    ...imported,
    schema: 'vdsen-plan-v2',
    coachId,
    clientId,
    status: 'active',
    loadUnit,
    unidad: loadUnit,
    generatedBy: 'import',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  };
}

export function buildRichNutritionPlan() {
  const texto = [
    'COMIDA 1 — DESAYUNO ENERGÉTICO (07:30 · 640 kcal)',
    '• Claras de huevo pasteurizadas: 250 g [SUST: 160 g pechuga de pavo a la plancha | 35 g proteína isolate sin lactosa]',
    '• Avena integral en hojuelas: 80 g [SUST: 75 g crema de arroz cocida | 240 g papa cocida sin grasa]',
    '• Plátano maduro: 120 g [SUST: 150 g frutos rojos | 1 manzana mediana]',
    'Preparación: Cocina la avena con agua y canela; agrega el plátano en rodajas al servir.',
    '',
    'COMIDA 2 — COMIDA PRINCIPAL POST-ENTRENO (14:00 · 860 kcal)',
    '• Pechuga de pollo a la plancha: 190 g [SUST: 180 g lomo de res magro | 210 g filete de pescado blanco | 200 g tofu firme sellado]',
    '• Arroz blanco cocido: 280 g [SUST: 260 g camote horneado | 210 g pasta integral cocida]',
    '• Aguacate Hass: 50 g [SUST: 10 g aceite de oliva virgen | 20 g nuez natural]',
    'Preparación: Sazona el pollo con limón, ajo y pimienta; acompaña con ensalada verde libre.',
    '',
    'COMIDA 3 — CENA LIGERA RECUPERADORA (20:30 · 540 kcal)',
    '• Salmón fresco al horno: 160 g [SUST: 170 g atún en agua + 10 g aceite de oliva]',
    '• Ensalada verde con limón y sal: 200 g',
  ].join('\n');

  return {
    calorias: 2550,
    proteina: 185,
    carbos: 295,
    grasas: 70,
    nota: 'Hidratación mínima 3.0 L/día y sal en comida pre-entreno.',
    calculos: { ea_kcal_kg_lbm: 42 },
    texto,
    comidas: [
      {
        numero: 1,
        nombre: 'Desayuno energético',
        horario_sugerido: '07:30',
        kcal: 640,
        alimentos: [
          {
            nombre: 'Claras de huevo pasteurizadas [SUST: 160 g pechuga de pavo a la plancha | 35 g proteína isolate sin lactosa]',
            cantidad: '250 g',
            proteina_g: 27,
            carbohidratos_g: 2,
            grasa_g: 0,
          },
          {
            nombre: 'Avena integral en hojuelas [SUST: 75 g crema de arroz cocida | 240 g papa cocida sin grasa]',
            cantidad: '80 g',
            proteina_g: 10,
            carbohidratos_g: 54,
            grasa_g: 6,
          },
          {
            nombre: 'Plátano maduro [SUST: 150 g frutos rojos | 1 manzana mediana]',
            cantidad: '120 g',
            proteina_g: 1,
            carbohidratos_g: 28,
            grasa_g: 0,
          },
        ],
        preparacion: 'Cocina la avena con agua y canela; agrega el plátano en rodajas al servir.',
        suplementos_con_comida: [{ nombre: 'Creatina monohidratada', dosis: '5 g' }],
      },
      {
        numero: 2,
        nombre: 'Comida principal post-entreno',
        horario_sugerido: '14:00',
        kcal: 860,
        alimentos: [
          {
            nombre: 'Pechuga de pollo a la plancha [SUST: 180 g lomo de res magro | 210 g filete de pescado blanco | 200 g tofu firme sellado]',
            cantidad: '190 g',
            proteina_g: 44,
            carbohidratos_g: 0,
            grasa_g: 4,
          },
          {
            nombre: 'Arroz blanco cocido [SUST: 260 g camote horneado | 210 g pasta integral cocida]',
            cantidad: '280 g',
            proteina_g: 6,
            carbohidratos_g: 78,
            grasa_g: 1,
          },
          {
            nombre: 'Aguacate Hass [SUST: 10 g aceite de oliva virgen | 20 g nuez natural]',
            cantidad: '50 g',
            proteina_g: 1,
            carbohidratos_g: 4,
            grasa_g: 8,
          },
        ],
        preparacion: 'Sazona el pollo con limón, ajo y pimienta; acompaña con ensalada verde libre.',
      },
      {
        numero: 3,
        nombre: 'Cena ligera recuperadora',
        horario_sugerido: '20:30',
        kcal: 540,
        alimentos: [
          {
            nombre: 'Salmón fresco al horno [SUST: 170 g atún en agua + 10 g aceite de oliva]',
            cantidad: '160 g',
            proteina_g: 34,
            carbohidratos_g: 0,
            grasa_g: 16,
          },
        ],
      },
    ],
  };
}

export const RENEWAL_TOKENS = {
  valid: 'a'.repeat(64),
  expired: 'b'.repeat(64),
  revoked: 'c'.repeat(64),
  used: 'd'.repeat(64),
};

export function buildAllFixtures() {
  const coachUid = UX_COACH.uid;
  const planActive = buildComprehensivePlan(coachUid, 'ux-client-active', { idPrefix: 'ux-act', weeks: 4 });
  const planInProg = buildComprehensivePlan(coachUid, 'ux-client-inprogress', { idPrefix: 'ux-inp', weeks: 4 });
  const planWeekDone = buildComprehensivePlan(coachUid, 'ux-client-weekdone', { idPrefix: 'ux-wkd', weeks: 4 });
  const planRenewal = buildComprehensivePlan(coachUid, 'ux-client-renewal', { idPrefix: 'ux-ren', weeks: 4 });
  const planCompleted = buildComprehensivePlan(coachUid, 'ux-client-completed', { idPrefix: 'ux-cmp', weeks: 4 });
  const planLb = buildComprehensivePlan(coachUid, 'ux-client-lb', { idPrefix: 'ux-lb', weeks: 4, loadUnit: 'LB' });

  const nowTs = Date.parse('2026-12-16T15:00:00.000Z');
  const activePids = planActive.days[0].exercises.map((e) => e.prescriptionExerciseId);

  // Prior exposures for active client (Week 1 done + extensive log entries for Sparkline/History testing)
  const activeEntries = {
    done_1_0: true,
    done_1_1: true,
    postsession_1_0: { sessionRPE: 7, sleepQuality: 'Buena', notes: 'Buena congestión pectoral' },
    postsession_1_1: { sessionRPE: 8, sleepQuality: 'Regular', notes: 'Grip firme' },
  };
  planActive.days[0].exercises.forEach((ex, ei) => {
    if (!ex.sets || !ex.sets.length) return;
    ex.sets.forEach((_, si) => {
      activeEntries[`log_1_0_${ei}_s${si}`] = {
        done: true,
        carga: ei === 0 ? '82.5' : ei === 1 ? '45' : '22.5',
        reps: ei === 0 ? '9' : '11',
        unit: 'KG',
        rir: 2,
        rir_real: 2,
        ics: 7,
        pump: 1,
        exerciseNameSnapshot: ex.exerciseName,
        prescriptionExerciseId: activePids[ei],
        ts: nowTs - 7 * 86400000 + ei * 300000 + si * 90000,
      };
    });
  });

  // In-progress client has partial sets logged in week 2 day 0 (first set done, remaining pending)
  const inpPids = planInProg.days[0].exercises.map((e) => e.prescriptionExerciseId);
  const inpEntries = {
    ...activeEntries,
    log_2_0_0_s0: {
      done: true,
      carga: '85',
      reps: '9',
      unit: 'KG',
      rir: 2,
      rir_real: 2,
      ics: 8,
      pump: 1,
      exerciseNameSnapshot: planInProg.days[0].exercises[0].exerciseName,
      prescriptionExerciseId: inpPids[0],
      ts: nowTs - 180000,
    },
  };

  // Pending-recommendation client (has shadow/suggestion overlay — NEVER auto-applied while NUMERIC_APPLY=false)
  const pendingOverlays = {
    [activePids[0]]: {
      prescriptionExerciseId: activePids[0],
      dimension: 'LOAD',
      previousValue: 82.5,
      appliedValue: 85,
      candidateValue: 85,
      unit: 'KG',
      status: 'PENDING_COACH_REVIEW',
      reasonCode: 'RIR_SURPLUS_OBSERVED',
      autoApplied: false,
    },
  };

  // Renewal-due & post-completion client
  const weekDoneEntries = { ...activeEntries, done_2_0: true, done_2_1: true, done_2_2: true };
  const completedEntries = { ...activeEntries };
  for (let w = 1; w <= 4; w++) {
    for (let d = 0; d < 3; d++) {
      completedEntries[`done_${w}_${d}`] = true;
    }
  }

  const nutrition = buildRichNutritionPlan();

  const docs = {
    [`coaches/${coachUid}`]: {
      displayName: UX_COACH.displayName,
      email: UX_COACH.email,
      whatsapp: UX_COACH.whatsapp,
      role: 'coach',
      autoApplyCanary: { enabled: false, clientIds: [], prescriptionExerciseIds: [] },
    },
    'releaseControl/numericApply': {
      enabled: false,
      globalOff: true,
      mode: 'OBSERVATION_ONLY',
      updatedAt: '2026-12-16T00:00:00.000Z',
    },
    'releaseControl/autonomousProgression': {
      schema: 'vdsen-autonomous-release-v1',
      enabled: false,
      clientIds: [],
    },
    // Synthetic clients covering states (wholly fictitious names & 0000000000 phone; onboarded ones carry phoneConfirmedAt)
    'clients/ux-client-active': {
      displayName: 'Atleta Activo UX',
      email: 'atleta.activo.ux@example.test',
      phone: '+520000000000',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-active',
      role: 'client',
      status: 'active',
      objetivo: 'Hipertrofia / Recomposición',
      peso: 76.4,
      lbm: 64.2,
      grasa: 16.0,
      experiencia: 'Intermedio',
      dias: 3,
      comidas: 3,
      currentWeightKg: 76.4,
      targetWeightKg: 78.0,
      nutritionPlan: nutrition,
      nutritionRaw: nutrition,
      supplementPlan: { texto: 'Creatina 5g/día\nMagnesio bisglicinato 300mg antes de dormir' },
      coachInterventions: [],
      updatedAt: '2026-12-16T12:00:00.000Z',
    },
    'plans/ux-plan-active': { ...planActive, id: 'ux-plan-active' },
    'logs/ux-client-active': {
      planId: 'ux-plan-active',
      currentWeek: 2,
      entries: activeEntries,
      nextExposureOverlays: pendingOverlays,
    },
    'logs/ux-client-active/mesos/ux-plan-active': {
      planId: 'ux-plan-active',
      currentWeek: 2,
      entries: activeEntries,
      nextExposureOverlays: pendingOverlays,
    },

    'clients/ux-client-empty': {
      displayName: 'Nuevo SinPlan UX',
      email: 'atleta.nuevo.ux@example.test',
      coachId: coachUid,
      activePlanId: null,
      role: 'client',
      status: 'active',
      coachInterventions: [],
    },

    'clients/ux-client-inprogress': {
      displayName: 'Progreso Sesion UX',
      email: 'atleta.progreso.ux@example.test',
      phone: '+520000000001',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-inprog',
      role: 'client',
      nutritionPlan: nutrition,
      coachInterventions: [],
    },
    'plans/ux-plan-inprog': { ...planInProg, id: 'ux-plan-inprog' },
    'logs/ux-client-inprogress': { planId: 'ux-plan-inprog', currentWeek: 2, entries: inpEntries },
    'logs/ux-client-inprogress/mesos/ux-plan-inprog': { planId: 'ux-plan-inprog', currentWeek: 2, entries: inpEntries },

    'clients/ux-client-weekdone': {
      displayName: 'Semana Lista UX',
      email: 'atleta.semdone.ux@example.test',
      phone: '+520000000002',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-weekdone',
      role: 'client',
      coachInterventions: [],
    },
    'plans/ux-plan-weekdone': { ...planWeekDone, id: 'ux-plan-weekdone' },
    'logs/ux-client-weekdone': { planId: 'ux-plan-weekdone', currentWeek: 2, entries: weekDoneEntries },
    'logs/ux-client-weekdone/mesos/ux-plan-weekdone': { planId: 'ux-plan-weekdone', currentWeek: 2, entries: weekDoneEntries },

    'clients/ux-client-renewal': {
      displayName: 'Renovacion Pend UX',
      email: 'atleta.renovacion.ux@example.test',
      phone: '+520000000003',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-renewal',
      renewalDue: true,
      role: 'client',
      coachInterventions: [],
    },
    'plans/ux-plan-renewal': { ...planRenewal, id: 'ux-plan-renewal' },
    'logs/ux-client-renewal': { planId: 'ux-plan-renewal', currentWeek: 4, entries: completedEntries },

    'clients/ux-client-completed': {
      displayName: 'Bloque Final UX',
      email: 'atleta.completado.ux@example.test',
      phone: '+520000000004',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-completed',
      role: 'client',
      coachInterventions: [],
    },
    'plans/ux-plan-completed': { ...planCompleted, id: 'ux-plan-completed' },
    'logs/ux-client-completed': { planId: 'ux-plan-completed', currentWeek: 4, entries: completedEntries },

    'clients/ux-client-lb': {
      displayName: 'Libras Demo UX',
      email: 'atleta.lb.ux@example.test',
      phone: '+520000000005',
      phoneConfirmedAt: '2026-12-10T00:00:00.000Z',
      coachId: coachUid,
      activePlanId: 'ux-plan-lb',
      role: 'client',
      preferredUnit: 'LB',
      coachInterventions: [],
    },
    'plans/ux-plan-lb': { ...planLb, id: 'ux-plan-lb' },
    'logs/ux-client-lb': { planId: 'ux-plan-lb', currentWeek: 1, exerciseUnits: { '0_0': 'LB', '1_0': 'LB' }, entries: {} },
    'logs/ux-client-lb/mesos/ux-plan-lb': { planId: 'ux-plan-lb', currentWeek: 1, exerciseUnits: { '0_0': 'LB', '1_0': 'LB' }, entries: {} },

    // Renewal links (matching firestore.rules & renovacion.html 64-hex token expectations)
    [`renewal_links/${RENEWAL_TOKENS.valid}`]: {
      coachId: coachUid,
      greeting: 'Atleta',
      revoked: false,
      createdAt: { __uxTs: new Date(nowTs - 86400000).toISOString() },
      expiresAt: { __uxTs: new Date(Date.now() + 14 * 86400000).toISOString() },
    },
    [`renewal_links/${RENEWAL_TOKENS.expired}`]: {
      coachId: coachUid,
      greeting: 'Atleta Expirado',
      revoked: false,
      createdAt: { __uxTs: '2024-12-01T12:00:00.000Z' },
      expiresAt: { __uxTs: '2025-01-01T00:00:00.000Z' },
    },
    [`renewal_links/${RENEWAL_TOKENS.revoked}`]: {
      coachId: coachUid,
      greeting: 'Atleta Revocado',
      revoked: true,
      createdAt: { __uxTs: new Date(nowTs - 86400000).toISOString() },
      expiresAt: { __uxTs: new Date(Date.now() + 14 * 86400000).toISOString() },
    },
    [`renewal_links/${RENEWAL_TOKENS.used}`]: {
      coachId: coachUid,
      greeting: 'Atleta Enviado',
      revoked: false,
      createdAt: { __uxTs: new Date(nowTs - 172800000).toISOString() },
      expiresAt: { __uxTs: new Date(Date.now() + 14 * 86400000).toISOString() },
      submittedAt: { __uxTs: new Date(nowTs - 3600000).toISOString() },
    },
    [`renewal_responses/${RENEWAL_TOKENS.used}`]: {
      coachId: coachUid,
      submittedAt: { __uxTs: new Date(nowTs - 3600000).toISOString() },
      answers: {
        objetivo_proximo_bloque: 'Seguir subiendo en empuje horizontal sin fatiga lumbar',
        adherencia_entreno: '95% de las sesiones completadas',
        adherencia_nutricion: 'Cumplimiento sólido entre semana, ajuste ligero en fin de semana',
        fatiga_y_recuperacion: 'Buena recuperación, 7.5 h de sueño',
        molestias_o_dolor: 'Ninguna molestia articular',
        sueno_y_estres: 'Sueño estable, estrés laboral moderado',
        ejercicios_que_funcionan: 'Press inclinado con barra y remo polea unilateral',
        ejercicios_a_cambiar: 'Mantener todo igual',
        peso_corporal_actual: '76.4 kg',
        circunferencias_si_aplica: 'Cintura 79 cm',
        dias_disponibles_nuevo_bloque: '4 días por semana',
        horario_preferido: 'Mañanas 07:00',
        ajustes_comidas_o_horarios: 'Desayuno rápido entre semana',
        comentarios_para_coach: 'Listo para siguiente bloque',
      },
    },
  };

  return { coach: UX_COACH, docs };
}
