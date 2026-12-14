# VDSEN Ecosistema — Contexto para Claude Code

## Stack

- HTML single-file (sin bundler, sin framework)
- Tailwind CSS vía CDN
- Firebase SDK modular v10.12.0 vía CDN (gstatic)
- Firebase Auth (email/password)
- Firebase Firestore (proyecto: vdsen-ecosistema)
- jsPDF + PDF.js para exportación y lectura de PDFs
- Vercel para deploy estático

## Archivos principales

- `vdsen-coach.html` — app del coach (sidebar desktop, bottom nav mobile)
- `vdsen-cliente.html` — app del cliente (máquina de estados de workout)
- `vercel.json` — routing con rewrites `/coach` → `/vdsen-coach.html` y `/cliente` → `/vdsen-cliente.html`
- `firestore.rules` — reglas de seguridad Firestore

## Colecciones Firestore

- `coaches/{uid}` — doc del coach (displayName, email, role)
- `clients/{uid}` — clientes (coachId, activePlanId, nutritionPlan, nutritionRaw, supplementPlan, supplementsRaw, pharmacoPlan)
  - `nutritionPlan`: `{ calorias, proteina, carbos, grasas, texto }` (formato display)
  - `nutritionRaw`: objeto `nutricion` completo del schema `vdsen-plan-v2` (con comidas[], calculos, monitoreo)
  - `supplementPlan`: `{ texto }` (formato display)
  - `supplementsRaw`: objeto `suplementacion` completo del schema `vdsen-plan-v2` (con tiers[])
  - `pharmacoPlan`: objeto `farmacologia` del schema `vdsen-plan-v2` (solo clientes PED)
- `exercises/{id}` — catálogo de ejercicios por coach (name, motorPattern, equipment, muscleType, fatigueCost, resistanceCurve, coachId)
- `plans/{id}` — planes de entrenamiento `{ weeks, daysPerWeek, days:[{dayIndex, label, exercises:[{exerciseName, sets:[{setIndex, repsTarget, rirTarget, load, restSeconds}]}]}], coachId, clientId, status, generatedBy, createdAt }`
- `logs/{uid}` — registros de entrenamiento del cliente (ID = UID del cliente) `{ entries: {key: value}, currentWeek }`
- `compendio/{coachId}` — texto extraído del PDF del compendio
- Renovaciones (T897, vigencia comercial, nunca el mesociclo): `advisory/{clientId}` y `renewals/{id}` (privadas del coach, historial sin borrado), `renewal_links/{token}` + `renewal_responses/{token}` (ficha individual en `/renovacion#token`: se lee una a una, se contesta una sola vez), `clients/{uid}/renewal_photos/{id}` (solo el coach). Lógica en `assets/renewals.js` y `assets/coach-renewals.js`.

## Estructura LOGS (cliente)

Claves en `entries`:
- `log_{W}_{D}_{E}_s{S}` — set registrado `{ carga, reps, unit, done, rir, rir_real, ics, pump, ts }`
- `done_{W}_{D}` — sesión completada (boolean)
- `exnotepid_{W}_{PID}` (T549) — nota del alumno por semana `{ planId, prescriptionExerciseId, week, day, exerciseIndex, exerciseNameSnapshot, text, updatedAt }`; identidad = planId + PID + semana (NUNCA por nombre ni posición); semanas previas = historial de solo lectura. Espejo Coach-legible: `exnote_{W}_{D}_{E}` (string). `exnote_{D}_{E}` = legado sin semana, solo lectura.
- Semana previa (T550/T551): referencia = misma planId + MISMO PID + EXACTAMENTE semana-1 (sin nombre/posición/índice, sin agregar semanas, sin otros planes). `ÚLTIMA SEMANA` = solo lectura (series estándar ejecutadas, RIR observado, sin nota); `USAR CARGA/REPS` = acción explícita por serie, solo carga+reps como borrador, nunca RIR/ICS/Pump/prescripción, nunca autoguarda.
- `postsession_{W}_{D}` — check-in post-sesión `{ eimd, articular, patron, sleep, rpe }`
- `progrec_{W}_{D}` — recomendaciones de progresión generadas `{ recommendations:[], deloadTriggers:[] }`
- `ci_sem_{W}` — check-in semanal `{ peso, hrv, who5 }`
- Express (T546): `exexpress_{W}_{D}_{E}` + `log_*` sintéticos. Valores prescritos NUNCA son observados: RIR/ICS/Pump sólo existen si el atleta los tocó (ausente ≠ 8/1). S1..S(n-1) = `express:true` sin observaciones; la última serie = `expressFinal:true` con las observaciones explícitas (serie representativa). `rir` = RIR prescrito; `rir_real` = observado.
- `plans/{id}.updatedAt` (T546) = timestamp ISO-string de la ÚLTIMA REVISIÓN DE PRESCRIPCIÓN (campo de seguridad de progresión: sin él o no-string → `PLAN_TIMESTAMP_MISSING`, fail-closed; nunca fallback a `createdAt`). Todo plan nuevo lleva `createdAt`+`updatedAt` del mismo evento; una edición que cambia la prescripción lo actualiza; ejecución del atleta/lecturas/logs/materializador/activación nunca lo tocan.

## Algoritmo de progresión VDSEN v3.1

- ICS (1-10): calidad de serie por set. <7 = técnica mala → bajar carga
- Pump (1-3): 1=bueno, 2=ok, 3=bajo
- EIMD post-sesión (1-3): dolor muscular
- Articular: si/no + patrón afectado
- Sleep: horas
- RPE sesión: 1-10
- Deload reactivo (no por calendario): se activa cuando `deloadTriggers.length >= 2` (WHO-5<52, RPE>9, sueño<6h, HRV descendente, energía baja). La última semana del mesociclo NO fuerza deload por sí sola.
- Recomendaciones guardadas en `progrec_{W}_{D}` → coach las ve en panel de monitoreo

## Schemas JSON (Motor VDSEN)

### vdsen-plan-v2 — Output del Motor (1 JSON unificado)
El Motor VDSEN genera **1 solo bloque JSON** con `"schema": "vdsen-plan-v2"`. La app coach lo parsea con `_classifyBlocks()` y distribuye cada sección a Firestore.

```
{
  "schema": "vdsen-plan-v2",
  "entrenamiento": { "weeks", "daysPerWeek", "days": [{dayIndex, label, exercises:[{exerciseName, technique, supersetGroup, sets:[{setIndex, repsTarget, rirTarget, load, restSeconds}]}]}] },
  "nutricion":     { "calorias", "proteina", "carbos", "grasas", "comidas": [...], "calculos": {...}, "monitoreo": {...} },
  "suplementacion":{ "tiers": [{nombre, items:[{nombre, dosis, timing, nota}]}] },
  "farmacologia":  { "protocolo", "compuestos": [...], "ancilares": [...], "biomarcadores_basales": [...], "monitoreo": [...], "pct": {...} }  // solo si perfil=PED
}
```

Campos de rendimiento (T544): `exerciseType` (fuerza|calistenia|cardio|estacion|circuito; alias legado `tipo`, gana `exerciseType`) y la prescripción por ejercicio (`duracionMin`, `fcZonaMin/Max`, `dosis`, `rpeTarget`, `estructura`, `timeCapMin`, `movimientos`…; set-level `dosis`, `rpeTarget`) pasan por una whitelist explícita en el Coach (`_perfCarryEx`/`_perfCarrySet`); cardio/circuito pueden llevar `sets: []`. Lo demás se descarta. Ver `docs/CLIENT_DESIGN_SYSTEM_V3.md`.

Compatibilidad v1: si no hay `schema`, `_classifyBlocks()` cae a detección por shape (days[] → entrenamiento, tiers[] → suplementación, calorias → nutrición).

### vdsen-ficha-v2 — Ficha unificada del cliente (1 JSON)
Exporta / importa todos los datos del cliente en un solo objeto con `"schema": "vdsen-ficha-v2"`.

Secciones: `base` (datos personales/biométricos), `entrenamiento` (nivel/días/objetivo), `biomecanica`, `prioridades`, `preferencias`, `nutricion`, `suplementacion`, `farmacologia` (null si natural), `fotometria` (circunferencias + pliegues).

## Reglas de edición

- NUNCA reescribir archivos completos. Usar str_replace quirúrgico.
- Editar solo el bloque afectado.
- Push directo a main sin PR (flujo acordado con el usuario).

## Estado actual — funcionalidades implementadas

### App Coach (`vdsen-coach.html`)
- Login con Firebase Auth, crea doc `coaches/{uid}` si no existe
- Lista de clientes con auto-vinculación de clientes huérfanos
- Crear cliente: modal con nombre/email/contraseña, crea Auth + Firestore
- Si email ya existe en Auth → recupera UID e intenta vincular
- Ver cliente: modal con plan, nutrición y suplementación
- Editar plan: editor por día/ejercicio (nombre, series, reps, RIR) + guardar en Firestore
- Eliminar plan: quita `activePlanId` del cliente y borra el doc de `plans/`
- Nutrición: editor con campos Kcal, Proteína, Carbohidratos, Grasas + texto libre
- Suplementación: textarea libre
- Importar plan desde texto (copiar/pegar) con parser flexible — soporta `vdsen-plan-v2` (JSON unificado) y v1 (3 bloques separados)
- Importar plan desde PDF con PDF.js + mismo parser
- Generar plan automático con Motor VDSEN (API claude-sonnet-5) → emite `vdsen-plan-v2`
- Catálogo de ejercicios: crear con muscleType/fatigueCost/resistanceCurve, eliminar
- Panel de monitoreo: selecciona cliente → muestra semana, RIR objetivo, alertas de deload, recomendaciones de `progrec`
- Extracción inteligente de compendio PDF (filtra farmacología/nutrición/bibliografía)

### App Cliente (`vdsen-cliente.html`)
- Login con Firebase Auth (proyecto vdsen-ecosistema)
- `loadPlan`: lee `clients/{uid}` → `activePlanId` → `plans/{activePlanId}`, convierte al formato del renderer
- Si sin plan → pantalla de espera
- Registro de series: carga, reps, RIR real, ICS (1-10), Pump (1-3)
- Botón `=` en serie 2+: copia carga/reps/RIR/ICS/Pump de la serie anterior
- Unidad KG/LB por ejercicio (toggle independiente por ejercicio)
- Completar sesión → modal post-sesión (EIMD, dolor articular, sueño, RPE)
- Algoritmo progresión: calcula recomendaciones por ejercicio y las guarda en logs
- Deload reactivo por señales de fatiga acumuladas (no automático por semana fija — ver algoritmo de progresión arriba)
- Tabs: Resumen, Entrenamiento, Nutrición, Check-in, Perfil
- Logs guardados en `logs/{uid}` (por UID, no por email)

## Deploy

- GitHub repo: vdsenasesoria-svg/vdsen-ecosistema (privado)
- Vercel conectado al repo, auto-deploy en push a main
- URLs: https://vdsen-ecosistema.vercel.app/vdsen-coach.html
- URLs amigables: /coach y /cliente
- Push directo a main (sin PRs)

## Estado del Client (cierre T557)

- CLIENT TRAINING = FEATURE_COMPLETE (congelado: solo cambios por defecto real de producción, problema de uso concreto del Coach / atleta, o fase explícitamente autorizada). CLIENT NUTRITION / SUPPLEMENTS = DISPLAY_ONLY. AUTO-APPLY, EQUIPMENT INCREMENTS y el GENERATOR son fases / sistemas separados. Ver `docs/CLIENT_MODULE_STATUS.md`.
- El cardio NUNCA se infiere por nombre de ejercicio: solo `exerciseType` / `tipo` explícito selecciona el renderer de cardio.
- Modo detallado (un formulario por serie) y temporizador de descanso: activos por defecto; se apagan en Perfil.
