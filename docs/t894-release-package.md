# T893 + T894 — release consolidado (preparado, no autorizado)

Estado: **nada desplegado ni ejecutado en producción.** Las cifras de producción salen de un diagnóstico de solo lectura del
2026-12-12. Orden decidido: **release → recuperación de cohortes → W3 sobre el runtime definitivo.** W3 no se ejecuta sobre
los lectores productivos actuales.

`<SHA>` = punta de `codex/client-app-next` que incluye este documento, con Release Check en verde sobre ese commit exacto.

## 1. Estado productivo leído

| Control | Valor |
|---|---|
| STOP lógico | activo, `stopEpoch` 2 |
| Numeric Apply global | OFF |
| Lock numérico | IDLE, sin cola, versión 11 |
| Scheduler `vdsen-operational-progression-sweep` | PAUSED |
| Runtime operacional | `7cde0d6cc3a150e74fa1b8078a36be90c9845cac` / `dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj` |
| Cloud Run | revisión `00006-wps`, imagen `sha256:ed3011a72614ddc3c3a098d1cad3c445bed43a0a9ef3bb373b5b44130a2b470e`, Numeric Apply `false` |
| Cohortes | 01 (9 miembros, gen 5), 02 (10, gen 11), 03 (5, gen 10); fences y canary cerrados |
| Envelopes / estado de ventana T894 | ninguno |
| Registros del motor en mesociclos activos | ninguno en los 24 miembros |
| Política operacional | **solo cohort-02**, vigente 2026-12-04 → 2027-01-04 |

### Los 24 miembros

| Cohorte | Espejo válido hoy (producción) | Válido con el candidato | Bloqueo real restante |
|---|---|---|---|
| 01 | 6/9 | 8/9 | 1 miembro con registros del plan anterior en la bitácora activa (§4.2) |
| 02 | 7/10 | 10/10 | ninguno |
| 03 | 3/5 | 4/5 | 1 miembro con integración de mesociclo pendiente (§4.1) |

Los inválidos que el candidato resuelve son cardio y sustituciones. Además las ventanas de cohort-01 y cohort-03 están
ligadas a runtimes anteriores (`8942631`, `8799e97`): requieren `realign-cohort-operational`.

## 2. Qué se publica

| Componente | Cambia | Cómo |
|---|---|---|
| Vercel: `vdsen-coach.html` (T893, sustituciones, adopción de mesociclo ya entrenado), reintento de transacción cerrada, `api/_numericPilotContract.js`, `api/_autonomousProgression.js`, fence de renovación cargado por la API | Sí | `vdsen-numeric-pilot.yml`, recovery STAGE/PROMOTE |
| Cloud Run `vdsen-operational-executor` | Sí (carga `scripts/pilot` y `api`) | Cloud Shell del propietario (§3.C) |
| Runtime operacional y política | Sí | `provision-operational-controls` |
| Acciones protegidas (`release-operational-stop` ligado a ventana, `shorten-…`, `realign-…`, `remove/restore-plan-carryover`) | Sí | se ejecutan desde `codex/client-app-next`; no requieren despliegue |
| App Cliente, Firestore Rules, índices, `sw.js`, `main` | No | — |

Cambios de autoridad temporal de este release:

- Una liberación de STOP con ventana temporal pendiente en la época vigente debe nombrarla (`windowOperationId`), ocurrir dentro
  de `[startsAt, expiresAt)` y queda **acotada**: solo esa cohorte y solo hasta el vencimiento. Volver a enganchar STOP la borra.
- Las ventanas de épocas anteriores son historia: ni exigen ni bloquean nada.
- **Los lectores anteriores ignoran ese acotamiento.** Por eso STOP no se libera hasta que Vercel *y* Cloud Run estén en `<SHA>`.

## 3. Secuencia productiva

Invariantes en todas las transiciones: STOP activo, Numeric Apply OFF, Scheduler PAUSED, renovación desactivada, tres cohortes
cerradas. Con STOP activo ninguna ruta de activación escribe (`V2_STOP_ACTIVE`), en el código viejo y en el nuevo; la
materialización exige fences habilitados. Vercel y Cloud Run no son atómicos: mientras difieran, el documento de runtime no
coincide con uno de los dos y la autoridad operacional de ese componente falla cerrada.

| Paso | Acción | Comprobación para continuar | Abortar si |
|---|---|---|---|
| A | `audit-status` (fleet) + diagnóstico de solo lectura | igual a §1; CI verde en `<SHA>` | cualquier diferencia no explicada |
| B1 | fijar `VDSEN_V2_RECOVERY_APPROVED_SHA=<SHA>`; `prepare-runtime`, `FLEET:RECOVERY-STAGE`, `recover_closed_v2`, deployment actual `dpl_GccSi…` | candidato staged atesta `<SHA>` | falla la atestación o una cohorte aparece abierta |
| B2 | `prepare-runtime`, `FLEET:RECOVERY-PROMOTE` (misma variable, `recovery_stage_run_id` de B1) | alias sirve `<SHA>`; anotar `<DPL>` | alias distinto del staged |
| C | Cloud Run (bloques de abajo): build, revisión sin tráfico, verificar, mover tráfico | `/readyz` devuelve `<SHA>` y `<DPL>` | readiness ≠ 200, SHA/DPL distintos |
| D | `provision-operational-controls` con la política de 3 cohortes | runtime = `<SHA>`/`<DPL>`; `stopEpoch` 3; STOP activo | `CONTROL_PROVISION_*` |
| E1 | Expediente → «Recuperar integración» (§4.1) | raíz ligada al plan activo, series intactas | «Bitácora pendiente de revisión» |
| E2 | `remove-plan-carryover`: `dry-run`, comparar, `commit` (§4.2) | `REMOVED`; espejo válido | `BLOCKED` con cualquier código |
| F | `realign-cohort-operational` 01, 02, 03 | `ALIGNED_CLOSED` en cada una | rechazo (no forzar; diagnosticar) |
| G | `audit-status` + diagnóstico de flota | 24/24 espejos válidos, 3 cohortes cerradas, runtime ligado | cualquier miembro inválido |
| H | Acreditar estado seguro final | STOP activo, apply OFF, Scheduler PAUSED | — |

`provision-operational-controls` sube `stopEpoch` y reescribe STOP como detenido. No se emiten grants de migración ni de
rollback: las tres cohortes ya están marcadas.

**Ampliación de autoridad que contiene D:** la política pasa de cohort-02 a las tres cohortes (mismos miembros actuales, mismas
fechas, sin extender el envelope). Sin ella no puede activarse nadie de cohort-01 ni cohort-03. El payload con identificadores
está fuera del repositorio (`t894-release/PRIVADO-provision-policy-3-cohortes.json`).

`realign`: `pilot_uid=COHORT:cohort-0N`, `operation_id` = operación vigente, `migration_id` = operación nueva,
`target_generation` = 5 / 11 / 10. Operaciones vigentes: `t890-v2-cohort-01-04`,
`v2-activation-a4b99281eff0495ec58b481ca9c856b95466b6d95b0b81b125ad9665ae787730`, `t890-v2-cohort-03-03`. No acepta fechas ni
espejos relajados.

Cada acción protegida conserva su aprobación criptográfica ligada a SHA, deployment, operación y payload; la autorización
consolidada cubre emitirlas, no las sustituye.

### 3.C Cloud Run (Cloud Shell, cuenta del propietario)

Reproduce el build histórico (Cloud Build `cd5abdab`, un paso `docker build -f services/operational-executor/Dockerfile`),
desde una exportación limpia del commit exacto.

```bash
SHA=<SHA>; DPL=<DPL>
git clone --quiet https://github.com/vdsenasesoria-svg/vdsen-ecosistema.git vdsen-build
mkdir export-$SHA && git -C vdsen-build archive $SHA | tar -x -C export-$SHA
gcloud builds submit export-$SHA --config export-$SHA/services/operational-executor/cloudbuild.yaml \
  --project vdsen-ecosistema --substitutions _SHA=$SHA
IMG=us-central1-docker.pkg.dev/vdsen-ecosistema/vdsen-executors/vdsen-operational-executor
DIGEST=$(gcloud artifacts docker images describe $IMG:$SHA --project vdsen-ecosistema --format='value(image_summary.digest)')
echo $DIGEST
```

```bash
gcloud run services update vdsen-operational-executor --region us-central1 --project vdsen-ecosistema \
  --image $IMG@$DIGEST --update-env-vars VDSEN_NUMERIC_PILOT_RUNTIME_SHA=$SHA,VERCEL_DEPLOYMENT_ID=$DPL \
  --no-traffic --tag candidate
TAGGED=$(gcloud run services describe vdsen-operational-executor --region us-central1 --project vdsen-ecosistema \
  --format=json | python3 -c "import json,sys;print([t['url'] for t in json.load(sys.stdin)['status']['traffic'] if t.get('tag')=='candidate'][0])")
curl -s -H "Authorization: Bearer $(gcloud auth print-identity-token)" $TAGGED/readyz
```

Solo si `/readyz` responde `ready:true` con `<SHA>` y `<DPL>`:

```bash
gcloud run services update-traffic vdsen-operational-executor --region us-central1 --project vdsen-ecosistema --to-tags candidate=100
```

`update-env-vars` y `--image` conservan service account, resto de variables, recursos (1 CPU, 512Mi), concurrencia 4, timeout
30 s, ingress e IAM. No se toca IAM.

### Candidato del contenedor: qué se validó

Sin Docker en el equipo de desarrollo, **no se construyó la imagen**. Se reprodujo su sistema de archivos (exactamente lo que
copia el Dockerfile, `npm ci --omit=dev --ignore-scripts`) y se arrancó contra el emulador: `/healthz` 200 con el SHA y Numeric
Apply `false`; `/readyz` 200; `/v1/execute` y `/v1/sweep` sin token → 401; sin configuración, con kill switch o runtime
inválido → 503. Sin credenciales en los archivos copiados. Diferencias: Node 24 local frente a `node:22-alpine`.
`_planActivationSync.js` requiere `.release/commercial-roster-t876.json`, que la imagen no copia (igual que la actual): es un
`require` diferido, fuera de las rutas del ejecutor, y falla cerrado.

## 4. Recuperaciones

### 4.1 Integración de mesociclo pendiente (cohort-03, prioridad)

El plan activo sustituyó al anterior (`supersededBy` correcto) y la bitácora raíz sigue ligada al anterior, cuyo archivo la
preserva. El 2026-12-12 el cliente ya entrenó el plan nuevo (25 series en su mesociclo) antes de integrarlo. En ese estado la
Coach App desplegada responde `PENDING NEW_MESO_EXISTS_ROOT_NOT_ROTATED` sin ninguna salida, y la recuperación de vínculo
T891 lo rechaza (plan nuevo entrenado). Le ocurre a cualquier cliente que entrene un plan antes de que se integre.

Este release añade la adopción en el flujo habitual: la raíz pasa al mesociclo ya entrenado solo si el plan anterior está
verificado y preservado, el mesociclo contiene únicamente registros del plan nuevo y no hay copias del anterior. Las series
del cliente no se reescriben; el historial por ejercicio es la unión, y manda el más reciente.

Con la función real ejecutada en memoria sobre los documentos reales (solo lectura): `READY`, espejo válido, 25 series
idénticas, 274 claves de historial previas sin cambios más 6 de la sesión, archivo y planes intactos; después cohort-03 queda
`ALIGNED_CLOSED`.

Exige publicar (B) primero. Paso del coach en la Coach App nueva: abrir el expediente y pulsar **«Recuperar integración»**. No
hay reintento automático en este caso: el plan nuevo no tiene operación de activación y el servidor responde 404 (verificado en
solo lectura con el manejador real), por lo que la app muestra «Integración sin estado verificable.» y el botón. No se sustituye
el plan ni se crean registros. Después, F para cohort-03. El cliente puede seguir entrenando.

El éxito de E1 es la bitácora raíz ligada al plan activo con las series intactas, **no** el texto de la app: con STOP activo la
activación posterior se rechaza antes de escribir (`assertStopAllows` dentro de la transacción de reserva) y es esperable ver
«integración pendiente» o «integración requiere revisión». Aborta solo «Bitácora pendiente de revisión (motivo)».

Probado en Chrome con la Coach App real, el manejador de estado real y las reglas del repositorio contra emuladores: adopción
`OK`, 3 series conservadas; el caso con copias del plan anterior queda sin ninguna escritura.

### 4.2 Registros del plan anterior en la bitácora activa (cohort-01)

51 series y 9 marcas de sesión (`done`, post-sesión, recomendaciones) de la semana 1 del plan anterior quedaron en `logs/{uid}`
y en el mesociclo activo; las 60 son **copias idénticas** de las del archivo del plan anterior. El plan nuevo no tiene series en
esa semana. La Coach App solo responde `PENDING FOREIGN_PLAN_EXECUTION_IN_LOGBOOK`: no hay flujo habitual que lo repare, y
bloquea la realineación de toda la cohort-01.

`remove-plan-carryover` (`control_payload_json`):

```json
{"schema":"vdsen-plan-carryover-request-v1","mode":"dry-run","clientId":"<uid>","coachId":"<coach>","planId":"<plan activo>",
 "archivePlanId":"<plan anterior>","recoveryId":"carryover-cohort01-01"}
```

Simulación con los datos reales: `READY`, 51 series, 9 marcas, 55 entradas propias que quedan,
`keysDigest` `2c06d16d7c0d4e7b4337b7f32c42bd240329abe8bc89a3b04f7539eb7031c302`.
Para `commit`: `mode: "commit"`, ese `keysDigest`, `expected.rootUpdateTime` y `expected.mesoUpdateTime` de la simulación del
workflow, y aprobación en `VDSEN_PLAN_CARRYOVER_REMOVE_APPROVAL`. Una transacción: quita esas claves de los dos documentos y
guarda los valores originales en `releaseControl/numericPilot/carryoverRecoveries/{recoveryId}`. No escribe archivo, planes,
cliente ni historial. Inversa: `restore-plan-carryover` (no pisa registros posteriores).

Riesgo residual: un dispositivo del cliente con caché antigua podría volver a subir claves; G lo detecta.

## 5. Rollback

Restaurar software **no** restaura autoridad. Siempre: primero `stop` (sube época, borra el alcance), después software.

| Fallo en | Software | Autoridad / datos |
|---|---|---|
| B1 | nada que deshacer (staged, sin alias) | — |
| B2 | Instant Rollback en Vercel a `dpl_GccSi…` (propietario) | ninguna escritura todavía |
| C | `gcloud run services update-traffic … --to-revisions vdsen-operational-executor-00006-wps=100` | — |
| D | B y C atrás | repetir `provision-operational-controls` con el runtime restaurado; la política ampliada **no** se revierte sola: reaprovisionar con solo cohort-02 |
| E1 | — | no tiene inversa automática; el plan anterior sigue archivado. No revertir: el estado es válido con el código viejo |
| E2 | — | `restore-plan-carryover` |
| F | B y C atrás | `realign-cohort-operational` otra vez contra el runtime restaurado (generación nueva) |
| Ventana temporal ya escrita | cualquier rollback | las fechas reducidas están en la cohorte: el software viejo también las respeta para materializar, pero **no** impide que una renovación las amplíe. Mantener STOP; devolver la autoridad original solo con `shorten-… RESTORE` (aprobación nueva, no supera el envelope) |

Nunca se borran documentos para simular una restauración. `cohortWindows`, `windowEnvelopes` y `carryoverRecoveries` son
aditivos y el runtime anterior los ignora. El rollback de F y de B2 contra `dpl_GccSi…` está razonado y probado sin red, **no
ensayado en producción**.

## 6. W3 (no ejecutar hasta completar A–H)

Una cohorte abierta cada vez, ventana `TEMPORARY` de máximo 120 min, Numeric Apply OFF, solo actividad habitual y registros
auténticos; sin sesiones extra ni cambios de prescripción.

1. `shorten-cohort-window-operational` `TEMPORARY` (digests con `window-inventory-proposal.cjs` en ese momento).
2. Desde `startsAt`: `release-operational-stop` con
   `{"expectedStopEpoch":N,"releaseReason":"W3_…","windowOperationId":"<operación del paso 1>"}`.
3. Activación desde Coach; B-PRE / B0 / B1 / FINAL; captura de trazas.
4. `stop` obligatorio y `audit-status`. El servidor vence la autoridad aunque el cierre se retrase.

Candidatos (revisar el día): el motor necesita historial del mismo PID. Con más datos hoy: cohort-02 miembros en semana 3–5;
cohort-01 el miembro en semana 3. Semana 6 (descarga) no aporta. El miembro recién integrado de cohort-03 estará en semana 1:
esperar `NO_CHANGE` o `INDETERMINATE`.

Cada decisión del motor se guarda como un registro en `progressionApplications` del mesociclo activo (`action`, `state`,
`reasonCode`, `createdAt`, `source.week`/`dayIndex`), también cuando decide mantener.

| Resultado | Criterio |
|---|---|
| PASS CLIENTE | registro nuevo en el mesociclo de **ese** cliente, `createdAt` dentro de la ventana, de la semana/día de su sesión auténtica y con PID autorizado. Una sesión completada por sí sola no lo acredita |
| PASS MOTOR | al menos un PASS CLIENTE (o NO_CHANGE persistido) de un miembro autorizado |
| NO_CHANGE | registro persistido cuya decisión es mantener (`action` `maintain`, `REJECTED` / `NO_NUMERIC_DELTA`). Es una decisión válida y se informa aparte, sin contarla como cambio |
| INDETERMINATE | sin sesión en la ventana, o sin registro nuevo (el estado `NO_CHANGE` de la materialización no se persiste: solo consta en trazas) |
| FAIL | evaluación rechazada (`OUT_OF_*`, `PLAN_MISMATCH`, error), registro fuera de ventana o PID, o cualquier aplicación numérica (`APPLIED`) |

## 7. Verificado y no verificado

- Implementado y probado sin producción: autoridad temporal, realineación, sustituciones, cardio, retirada/restauración.
- Ensayado en memoria con datos reales (solo lectura): realineación — 02 pasa tal cual; 01 pasa tras §4.2; 03 pasa tras §4.1;
  en las tres se conservan miembros, planes y vencimiento, ventanas cerradas. El doble en memoria no es Firestore: el paso F
  puede aún rechazar.
- Puertas de datos de `FLEET:RECOVERY-STAGE` ejecutadas en solo lectura con los datos del 2026-12-12: roster de 3 cohortes y 24
  clientes y proyección cerrada V2 construida, cero escrituras. Los tres artefactos del release anterior existen hasta 2027-03.
  `VDSEN_NUMERIC_PILOT_RELEASE_ENABLED` está en `false`, como exige.
- No verificado: build real de la imagen, despliegues, el sondeo de atestación contra el deployment vigente y el guard de
  Vercel que STAGE comprueba al ejecutarse, rollback en producción.
- Transacción cerrada bajo contención (`INVALID_ARGUMENT`, que el SDK no reintenta): causa de INT-08 (3 de 25 rondas), de
  una prueba de renovación T890 (2 de 30) y de T709 en CI (6 de 30), las tres reproducidas **en el emulador**. No está
  comprobado que Firestore de producción emita ese mensaje; el reintento no actúa si no aparece. Se reintenta en el motor y
  en la base de datos que usan la API y el ejecutor (`api/_retryClosedTransactions.js`): 0 en 50, 60 y 30 rondas. Las
  acciones protegidas del workflow no llevan el envoltorio: ante ese error se vuelven a ejecutar tras leer el estado.
- Otra prueba de migración T890 falló una vez con el equipo cargado sin dejar el error; no se reproduce (20/20). Causa no
  confirmada.
- Fuera de alcance: cliente sin documento (huérfano), PR #290, `main`.
- Tras publicar `<DPL>`, añadir su entrada de baseline en `closed-v2-recovery-evidence.cjs` antes de otro STAGE.
