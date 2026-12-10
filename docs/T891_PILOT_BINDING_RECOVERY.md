# T891 — Recuperación protegida de vinculación de plan (`recover-pilot-plan-binding`)

Nivel: A2 (código, pruebas, PR). Ejecutar la transacción en producción es A4: requiere la aprobación del propietario sobre el SHA canónico exacto.

## 1. Qué repara (y solo eso)

Forma del incidente, que se vuelve a demostrar dentro de la transacción en cada ejecución:

- `clients/{uid}.activePlanId` es `null`.
- El último plan de la cadena `supersededBy` sigue `active`, pertenece al cliente y al coach y tiene PIDs únicos.
- `logs/{uid}` y `logs/{uid}/mesos/{nuevo}` están ligados al plan nuevo y forman un par espejo válido. Sin embargo, contienen registros del mesociclo anterior.
- Cada uno de esos registros ya existe en el archivo `logs/{uid}/mesos/{archivo}`, que es igual o más rico (por ejemplo, conserva la sesión parcial `done_2_1: {partial:true}`).
- El plan nuevo no se ha entrenado: ningún registro ni ninguna entrada `__pid__` de `exerciseHistory` usa sus PIDs, y no hay registros fuera del archivo.

Si alguna condición falla, la acción devuelve `BLOCKED` con códigos `PBR_*` y no escribe nada.

## 2. Escrituras (una transacción, tres documentos)

| Documento | Campos (máscara) | Valor | Precondición |
|---|---|---|---|
| `clients/{uid}` | `activePlanId` | plan nuevo | `updateTime` exacto leído en la transacción |
| `logs/{uid}` | `entries`, `currentWeek`, `updatedAt` | `{}`, `1`, hora de commit | `updateTime` exacto |
| `logs/{uid}/mesos/{nuevo}` | `entries`, `currentWeek`, `updatedAt` | `{}`, `1`, hora de commit | `updateTime` exacto |

Estos datos no se escriben y se comprueba que quedan idénticos: `planId`, `exerciseHistory`, `exerciseUnits`, `clientId`, `seguimientoRequests`, `seguimientoSummary`, el resto de campos del cliente, los planes de la cadena, el archivo, los otros mesociclos y todos los documentos `releaseControl/*` más `coaches/{coach}` (autorizaciones de cohorte y canario).

`exerciseHistory` no se reescribe. App Cliente solo lee entradas `__pid__` (T553), y ninguna corresponde al plan nuevo. Las entradas heredadas por nombre (en el piloto, 1 de 45 coincide con un nombre del plan nuevo) son memoria inerte y no alimentan la progresión. Las recomendaciones `progrec_*` del mesociclo anterior dejan la bitácora operativa y permanecen en su archivo.

## 3. Gobierno

- Workflow `vdsen-numeric-pilot.yml`, entorno `Production`, concurrencia `vdsen-production`, rama `codex/client-app-next`, `workflow_dispatch`, sin reruns, identidad WIF canónica y CI canónica verde sobre el SHA.
- Requiere `VDSEN_NUMERIC_PILOT_RELEASE_ENABLED`, `VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED` y `VDSEN_V2_PROTECTED_RENEWAL_ENABLED` en `false`.
- La solicitud viaja en `control_payload_json` con el esquema `vdsen-pilot-binding-recovery-request-v1`. Por defecto `mode: "dry-run"`: abre una transacción de solo lectura.
- `mode: "commit"` exige que `expected` contenga las versiones y digests exactos del dry-run aprobado. También exige la variable `VDSEN_PILOT_BINDING_RECOVERY_APPROVAL`:

  ```
  pbr1|<SHA>|recover-pilot-plan-binding|<operation_id>|<sha256 de la solicitud>|github-owner_258960859|<nonce>|<expiresAt ≤24h>
  ```

  El actor debe ser el propietario acreditado. El digest se calcula con `computeRequestDigest(action, operationId, request)`.
- Idempotencia: si se reintenta una operación completada, el resultado es `ALREADY_RECOVERED` sin escrituras. Si el plan ya se entrenó tras recuperar, el resultado es `BLOCKED`.
- Barreras productivas, leídas DENTRO de la misma transacción que los documentos que se escriben (dry-run, prepare, commit y rollback). Cualquier barrera fuera de estado devuelve `BLOCKED`. Un control ausente nunca cuenta como cerrado:
  - STOP activo y renovación automática OFF: `releaseControl/autoCohortRenewalControl` con `stopped: true` y `enabled: false`.
  - Numeric Apply GLOBAL OFF: `releaseControl/autonomousProgression.enabled === false` y `.release/vdsen-client.json` con `numeric_apply_enabled === false`, ambos explícitos. La cerca retirada `releaseControl/numericPilot` (ausente en producción) solo puede faltar o no estar habilitada.
  - Cohortes cerradas: exactamente `cohort-01`, `cohort-02` y `cohort-03`. Para cada una deben existir sus tres cercas con `enabled: false` explícito: `autonomousProgression_cohort_<id>`, `numericPilot_cohort_<id>` y `coaches/<coach>.autoApplyCanary.cohorts.<id>`. Además, `autoApplyCanary.enabled === false`.
  - Lock numérico: `releaseControl/numericPilotGlobalLock` debe existir con `status: "IDLE"`, `activeOperationId: null`, `pendingQueue: []` y `leaseExpiresAt: null`, todos explícitos.
- `exerciseUnits` se indexa por posición (`<día>_<ejercicio>`). El plan nuevo no está entrenado, así que cualquier clave en la raíz o en el meso nuevo proviene de otro plan y se aplicaría a otro ejercicio. Por eso bloquea con `PBR_EXERCISE_UNITS_FOREIGN_POSITIONS`. En producción hay 0 claves.
  - Numeric Guard DISARMED: entorno de producción de Vercel evaluado con `evaluateProductionEnv`, sondeado entre las lecturas transaccionales y el commit.

## 4. Custodia y rollback

- Un commit son tres pasos del mismo job:
  1. PREPARE, de solo lectura. Prueba READY con todas las barreras. Cifra con age la preimagen REST exacta al destinatario aprobado (`FINGERPRINT` de `drift-custody.cjs`). Sella `pilot-binding-precommit.json`, que contiene el material de rollback completo, el marcador planificado `updatedAt`, las versiones esperadas y la procedencia (run, SHA, digest de la solicitud).
  2. Publicación del artefacto `pilot-binding-custody-<run>` (90 días), ANTES de cualquier escritura.
  3. COMMIT. Corre solo si el artefacto existe. Antes de abrir la transacción de escritura, verifica por API que el artefacto pertenece a este run y a este SHA, que no expiró y que su digest es el de la subida; además comprueba el SHA-256 del cifrado local. Después relee todo, exige que la preimagen sea exactamente la custodiada y escribe con el marcador planificado.
- `pilot-binding-rollback-material.json` de la evidencia es solo un recibo opcional con las versiones post-commit. No incluye valores de entrenamiento: las entradas se reconstruyen desde el archivo, que permanece intacto, y se verifican por digest.
- Rollback: acción `rollback-pilot-plan-binding` con aprobación independiente (`VDSEN_PILOT_BINDING_ROLLBACK_APPROVAL`).
  - Procedencia: el run de recuperación debe ser de este repositorio, workflow y rama, `workflow_dispatch`, y estar `completed` con cualquier conclusión; un commit acreditado seguido de una postverificación fallida termina en `failure`. La custodia se descarga de ese run por nombre exacto y debe coincidir con su SHA y su run.
  - Escritura demostrada por el propio estado: el marcador planificado en ambas bitácoras y una única versión de commit en los tres documentos. Sin marcador, devuelve `PBR_ROLLBACK_RECOVERY_WRITE_NOT_PROVEN`; con marcador pero versiones distintas, `PBR_ROLLBACK_ACTIVITY_SINCE_RECOVERY`.
  - En modo commit exige `expectedPost` (versiones del dry-run de rollback). Si hay recibo, debe coincidir con el estado. También exige bitácora vacía en semana 1, archivo intacto y reconstrucción por digest. Restaura la preimagen byte a byte con precondiciones exactas.

## 5. Pruebas

- `tests/t891-pilot-binding-recovery.test.js`: 20 casos (T891.20 controles ausentes ≠ cerrados, T891.21 exerciseUnits posicional, T891.17 barreras, T891.18 custodia publicada antes de escribir, T891.19 rollback tras postverificación fallida y escritura no demostrada). Cubren recuperación válida, cambio tras el dry-run, plan reemplazado antes y durante, registros concurrentes, archivo incompleto o en conflicto, digest erróneo, historial incompatible, reintento, fallo parcial y custodia, rollback exacto y rechazado, gobierno, separación historial/progresión, validación, custodia y contrato del workflow.
- `tests/t891-pilot-binding-emulator.cjs`: 3 casos (incluye barreras reales y rollback desde custodia) sobre el Firestore Emulator real, con el mismo transporte REST de producción. Cubren atomicidad multidocumento (una precondición obsoleta rechaza el commit completo), recuperación, reintento, rollback exacto y escritura concurrente sin pérdida.

## 6. Checkpoint T890/T891 (2026-12-09)

- Producción sirve `c1daa20` (`dpl_9VmNNP9VHV9mf4Qu9mUdKmnq4neR`). `4ac7899` está fusionado y sin publicar. RECOVERY-STAGE 48441909153 falló por `RECOVERY_V2_AUTHORIZATION_DRIFT`.
- FLEET:AUDIT 48447078505 dio éxito. Único `outOfRosterClients`: la cuenta piloto, excluida por `NO_ACTIVE_PLAN_ID`, que es exactamente lo que esta acción repara.
- Barreras: Numeric Apply GLOBAL OFF, Numeric Guard DISARMED, STOP activo, tres cohortes cerradas y renovación automática OFF. No se modificaron IAM, Rules ni autorizaciones.
- Siguiente paso:
  1. Fusionar este PR.
  2. Ejecutar el dry-run protegido sobre el SHA canónico resultante.
  3. Obtener la aprobación A4 del commit.
  4. Recuperar y verificar.
  5. Ejecutar FLEET:AUDIT; si el inventario queda en 24 elegibles, decidir RECOVERY-STAGE con el nuevo SHA canónico.
