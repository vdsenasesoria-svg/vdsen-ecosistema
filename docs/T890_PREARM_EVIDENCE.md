# T890 — comparación pre-ARM (borrador offline)

`scripts/pilot/prearm-evidence.cjs` compara entradas ya adquiridas: universo elegible, miembros por cohorte y sus ventanas y planes. Detecta asignaciones duplicadas, ausentes o ajenas, registros huérfanos, identidad incompatible, PID inválidos o repetidos y drift respecto de autorización. No depende de `enabled`; no modifica `exactCoverageVerified`. `INPUTS_MATCH` solo describe los conjuntos proporcionados y nunca autoriza ARM.

El resultado distingue calidad de evidencia (`evidenceStatus`), correspondencia de membresía (`membershipStatus`) y correspondencia de autorización (`authorizationStatus`). Una autorización obsoleta con conjuntos válidos se expresa como `DRIFT`, no como ausencia de datos. Estas etiquetas describen únicamente las entradas recibidas; no acreditan exhaustividad real ni elegibilidad para ARM.

Las marcas `sources` son afirmaciones del proveedor, no una prueba criptográfica o Firestore. Este módulo no obtiene datos ni acredita transacción, exhaustividad, pertenencia inversa, permisos, integridad del origen o actualidad. Por ello no está conectado a un workflow ni debe ejecutarse con datos productivos. Un lector futuro debe verificar en una sola transacción de solo lectura el universo comercial completo y su alcance de coach, listas íntegras de release/coach/ventanas por cohorte y planes de los clientes autorizados, detectar identidades ajenas antes de leer datos sensibles y documentar cómo evita leer información de otro coach. No usar `fsList('clients')` global. Fallar cerrado ante permisos, consultas incompletas, paginación, errores o inconsistencia. Las listas completas pueden contener información fuera del alcance aprobado: requiere revisión específica del alcance y permisos, sin ampliación implícita de IAM.

Para impedir que una coincidencia entre entradas suministradas se interprete como cobertura real, el resultado incluye siempre `coverageStatus: PARTIAL` y `exactCoverageVerified: false`, incluso cuando `status` indica `INPUTS_MATCH`. Esas constantes no establecen el contrato futuro de inventario ni se convierten en evidencia por declarar completas las fuentes.

La función `classifyTransition` verifica que un evento aportado vincule cliente, coach, plan anterior, plan nuevo y fecha. Un evento coincidente no demuestra autorización; devuelve siempre `UNKNOWN`. En Coach las activaciones autoritativas pueden registrar `clients/{clientId}/plan_activations/{activationId}` con esos campos y ciertas sustituciones crean `plans_backup/{old}__replaced_by__{new}`. La ausencia de evento no prueba que no existiera una modificación. Consultar esos registros requiere un lector protegido acotado, validación de propiedad previa y revisión de acceso; no se implementa aquí ni se declara disponible.

Una integración futura debe reutilizar la custodia cifrada de T890, incluir solamente el detalle cifrado y evidencia pública agregada, probar transacción y concurrencia en emulador, y requerir revisión protegida y autorización específica antes de cualquier lectura productiva. No se modifica Firestore, IAM, switches ni Numeric Apply con este módulo puro.

## Inventario de ventanas: propuesta pendiente

`scripts/pilot/window-inventory-proposal.cjs` es una utilidad offline para revisar una propuesta determinista con `bindingVersion: 2`, coach, cohorte, operación y `fenceGeneration`, compatibles en nombre con la propuesta de fence V2 aún no aprobada. Ordena y valida identificadores, calcula un digest de esos campos y compara una segunda lista suministrada con el mismo alcance. La comparación detecta cambios de identidad o generación, pero no prueba que la segunda lista proceda de una fuente independiente, que sea exhaustiva ni que ambos conjuntos pertenezcan a una instantánea coherente. Devuelve siempre cobertura `PARTIAL` y no autoriza ARM. No obtiene documentos, no se conecta a workflows ni crea o modifica campos persistidos. Las listas contienen identificadores privados y deben tratarse bajo la custodia protegida aplicable; los tests usan solo datos ficticios.

El documento `releaseControl/numericPilot_cohort_{id}` contiene `windows` como mapa de UID a datos de autorización. Las máscaras existentes leen ventanas concretas después de verificar al cliente; no enumeran las claves desconocidas. La lista de clientes de release y la de Coach permiten comparar membresía entre ellas, pero ninguna demuestra que el mapa no contenga claves adicionales. La igualdad del mapa mediante consulta indexada no es una prueba concluyente por los límites de indexación de Firestore; no debe usarse como gate para ARM.

La alternativa estructural mínima para revisión es añadir al mismo documento de control un inventario explícito de UID de ventanas, actualizado atómicamente con el mapa por **todas** las rutas de creación, renovación y cierre que lo alteren. El lector podría proyectar solo ese inventario, cotejarlo con las listas de release y Coach y leer cada ventana mediante máscara después de verificar identidad. El inventario solo sería autoritativo si sus escritores aseguran igualdad exacta con las claves del mapa en toda transición; un arreglo independiente o una escritura no atómica no prueba ausencia de huérfanos. Deben revisarse consumidores, concurrencia, control de versiones, límites de tamaño, reglas, compatibilidad legacy y pruebas de fallo antes de adoptar el contrato.

Los documentos actuales sin inventario verificable permanecen `PARTIAL`; añadir un inventario no demuestra retrospectivamente que coincida con un mapa ya existente. Su inicialización necesitaría un procedimiento protegido, revisión de alcance y autorización específica, sin ampliar IAM ni divulgar datos ajenos. Esta propuesta no cambia el almacenamiento ni autoriza una migración o recuperación productiva.

### Procedimiento propuesto para revisión, no autorizado

1. Inventariar todos los escritores de `windows`, incluidos ARM, renovación, STOP y recuperación; probar con datos ficticios que cada transición mantiene inventario y mapa iguales en una única transacción y que lectores legacy ignoran el campo adicional. Si algún escritor no puede actualizarse, el inventario no es autoritativo.
2. Antes de introducirlo en documentos existentes, acreditar un mecanismo protegido que obtenga las claves reales del mapa sin recibir valores de clientes no autorizados. El padrón, la lista de Coach o la lista de release no son fuente independiente de esas claves. Las máscaras documentadas de Firestore requieren rutas conocidas; ninguna enumeración solo de claves está acreditada para este contrato. Si no se dispone de ese mecanismo, detener la inicialización y conservar `PARTIAL`.
3. En un entorno sintético, capturar versión de documento, validar pertenencia por identidad, detectar claves incompatibles y comparar inventario candidato con claves reales. Ante discrepancia, no escribir ni reparar automáticamente. Probar modificación concurrente entre lectura y escritura y exigir precondición exacta de versión.
4. Toda inicialización real requeriría revisión protegida y autorización específica del alcance y procedimiento, respaldo cifrado verificable y escritura condicional mediante workflow autorizado. No está autorizada aquí. Un resultado incierto no habilita ARM.
5. La reversión propuesta consistiría en deshabilitar el uso del campo nuevo por lectores y conservar el mapa y las autorizaciones originales; cualquier retirada del campo o restauración de datos requeriría un procedimiento independiente revisado, con control de versión y autorización aplicable. No asumir que un respaldo antiguo puede sobrescribir escrituras posteriores.

Una lista añadida a posteriori solo se convierte en fuente autoritativa tras probar la igualdad inicial mediante una fuente independiente y mantenerla atómicamente. Hasta entonces, ni una instantánea coherente ni la coincidencia entre listas derivadas de los mismos miembros prueban que no existan ventanas huérfanas.

La implementación existente de `armCohort` construye `ledgerWindows` y `windowsMap` a partir de la misma cohorte y los escribe en el mismo `fsCommit`. Esto aporta procedencia de la creación inicial, pero no acredita por sí mismo la igualdad actual: STOP, renovación y recuperación utilizan rutas adicionales y el ledger no es una lectura independiente de las claves presentes hoy. Tampoco acredita que se hayan conservado todas las precondiciones desde entonces. El diseño debe inventariar y revisar esos escritores y no tratar el ledger histórico como sustituto automático de la inspección inicial.

## Inicialización protegida y rollback (`window-inventory-proposal.cjs`)

- `evaluateIndependentWindowInventory` exige una fuente independiente transaccional (`acquiredUnderTransaction: true`, `derivedFromKnownMembersOnly: false`, `snapshotVersion`), rechaza listas derivadas solo de miembros conocidos (`INDEPENDENT_SOURCE_REQUIRED`) y calcula `orphanWindows`, `omittedClients` y `membershipDrift`.
- `initializeWindowInventoryTransaction` exige recibo de custodia cifrada T890 (`t890-encrypted-custody-receipt-v1`) vinculado a `acquiredUnderTransaction: true`, `source: 'T890_PROTECTED_DIAGNOSTIC'`, `coachId`, `cohortId`, `operationId`, `snapshotVersion` y `windowsDigest`, verifica `expectedDocVersion === snapshotVersion(numSnap)` dentro de la transacción de Firestore, inspecciona las claves reales de `windows` contra `release`, `coach` y (si es V2) `op.scope.clientIds`, aborta con 0 escrituras ante cualquier huérfano/omitido/drift/conflicto de versión (sin exponer UIDs en el resumen público) y escribe únicamente `windowInventory` preservando `windows` intacto.
- `rollbackWindowInventoryTransaction` verifica `expectedDocVersion` y retira únicamente `windowInventory` conservando `windows`.
- **Prohibición productiva**: ninguna ejecución productiva está autorizada sin aprobación explícita del propietario y verificación de paridad de todos los escritores; la inicialización mantiene `coverageStatus: PARTIAL`, `exactCoverageVerified: false` y `armAuthorized: false`.

## Auditoría de Paridad de Escritores de `windows`

| Escritor / Ruta | Archivo y función | Fuente autoritativa | Comportamiento transaccional | Inventario (`windowInventory`) | Generación | Errores / Compatibilidad |
|---|---|---|---|---|---|---|
| Creación legacy de cohorte | `scripts/pilot/numeric-cohort-ops.cjs` (`armCohort`) | Padrón T876 + `loadLiveRoster` | `fsCommit` atómico con `currentDocument: { exists: false }` en ledger | **Bloqueado** (`LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT`) si ya existe `windowInventory` o `bindingVersion === 2` | N/A (V1) | Falla cerrado; preserva registros V1 |
| Renovación legacy por workflow | `scripts/pilot/numeric-cohort-ops.cjs` (`rearmCohortFences` en `executeRenewCohortOperation`) | Ledger persistido + `readDoc` + lock | `fsCommit` con `updateMask` + `currentDocument.updateTime` | **Bloqueado** (`LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT`) si `windowInventory` o `bindingVersion === 2` | `lockVersion` | Bloquea ops V2 (`VERSIONED_RENEWAL_WORKFLOW_NOT_READY`) |
| Renovación inline legacy | `api/_planActivationSync.js` (`makeHandler` Step 6E) | Padrón + `planDoc` + `clientDoc` | `db.runTransaction` (rel/num/coach/op) | **Bloqueado** (`LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT`) si `curNum.windowInventory` o `bindingVersion === 2` | N/A (V1) | Falla cerrado; no sobrescribe V2 |
| STOP de cohortes | `scripts/pilot/numeric-cohort-ops.cjs` (`stopCohorts`) | `discoverOpenCohortIds` + `fsCommit` | `updateMask` (`enabled`, `stoppedAt`, `stopReason`) | No modifica `windows` ni `windowInventory`; mantiene paridad intacta | N/A | Conserva autorizaciones históricas |
| Rollback de renovación | `scripts/pilot/numeric-cohort-ops.cjs` (`executeRenewCohortOperation` catch) | `prevFenceSnapshot.num` pre-rearm | Restaura snapshot previo solo si no hubo promoción más nueva | Restaura documento íntegro (incluyendo `windowInventory` previo si existía) | `lockVersion` | Marca `ROLLBACK_REQUIRED` si falla |
| Rearmado V2 protegido | `scripts/pilot/renewal-fence-v2.cjs` (`rearmV2Transaction`) | Operación V2 + lock + clientes + planes + bitácoras | `db.runTransaction` único sobre rel/num/coach/op | **Actualiza atómicamente** `windowInventory` junto con `windows` | `fenceGeneration` monotónica | Rechaza `oldNum.windows` no vacíos sin contrato de transición |
| Inicialización / Rollback inventario | `scripts/pilot/window-inventory-proposal.cjs` (`initializeWindowInventoryTransaction` / `rollbackWindowInventoryTransaction`) | Claves reales de `numDoc.windows` + `rel` + `coach` + `op` | `db.runTransaction` con `expectedDocVersion` exacto | Escribe o retira únicamente `windowInventory`; `windows` intacto | `scope.fenceGeneration` | Aborta con `INVENTORY_VERSION_CONFLICT` o `MISMATCH` sin escrituras |
| Flujos legacy single-client | `scripts/pilot/numeric-pilot-ops.cjs`, `ayrton-window-ops.cjs`, `numeric-stop-recovery.cjs` | `releaseControl/numericPilot` (doc único, no cohorte) | `fsCommit` sobre `releaseControl/numericPilot` | No escriben en `numericPilot_cohort_{id}` | N/A | Compatibles e independientes |

## Procedimiento Productivo Revisable de Inicialización de Inventario (NO EJECUTADO)

1. **Precondiciones**:
   - PR #271, PR #272 y PR #267 revisados e integrados con CI en verde; `NUMERIC_APPLY_ENABLED=false`; `Numeric Guard` en `DISARMED`; sin operaciones `PROMOTING` o `ROLLBACK_REQUIRED` activas en `releaseControl/numericPilotGlobalLock`.
   - Paridad de todos los escritores verificada (`LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT` desplegado antes de inicializar cualquier cohorte).
2. **Alcance**:
   - Exclusivamente `releaseControl/numericPilot_cohort_{cohortId}` para cohortes autorizadas explícitamente por el propietario; cero modificaciones a `plans`, `clients`, `logs`, `firestore.rules` o IAM.
3. **Dry-run y Evidencia Cifrada T890**:
   - Ejecutar diagnóstico protegido de solo lectura bajo WIF en `vdsen-numeric-pilot.yml` obteniendo en transacción de lectura: `expectedDocVersion`, claves reales de `windows`, miembros de `release`, `coach` y `op.scope.clientIds`, y generar artefacto cifrado T890 (`t890-encrypted-custody-receipt-v1`) con `acquiredUnderTransaction: true`, `source: 'T890_PROTECTED_DIAGNOSTIC'`, `snapshotVersion` y `windowsDigest`.
   - Verificar `evaluateIndependentWindowInventory(...) === 'EXACT_MATCH_UNATTESTED'` (0 huérfanos, 0 omitidos, 0 drift).
4. **Operación exacta**:
   - Con autorización explícita del propietario, ejecutar `initializeWindowInventoryTransaction` en workflow protegido con `expectedDocVersion` y `custodyReceipt`. Solo agrega el campo `windowInventory` conservando `windows` bit a bit.
5. **Postcondiciones**:
   - Releer `numericPilot_cohort_{cohortId}` y confirmar `windows` idéntico al previo, `windowInventory.digest` coincidente, `coverageStatus: PARTIAL`, `exactCoverageVerified: false`, `armAuthorized: false` hasta revisión final.
6. **Rollback**:
   - Ejecutar `rollbackWindowInventoryTransaction` con el `snapshotVersion` actualizado para retirar únicamente `windowInventory` preservando `windows` intacto.
7. **Criterios de interrupción**:
   - Abortar inmediatamente ante `INVENTORY_VERSION_CONFLICT`, `MISMATCH` (cualquier huérfano, omitido o drift), error de custodia T890, lock activo o cambio concurrente de membresía.

## Secuencia Segura y Reversible de Transición V1→V2 y PARTIAL→EXACT (NO EJECUTADO — PENDIENTE DE AUTORIZACIÓN ESPECÍFICA DE ESCRITURA PRODUCTIVA)

> **Regla crítica de no-bloqueo**: **NO inicializar `windowInventory` sobre una cohorte V1 activa mientras `VDSEN_V2_PROTECTED_RENEWAL_ENABLED` siga apagado (`false`) o el flujo V2 de esa cohorte no pueda procesar renovaciones legítimas**, ya que `LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT` bloquea intencionalmente a los escritores legacy en cuanto `windowInventory` existe.

1. **Estado previo**:
   - `NUMERIC_APPLY_ENABLED=false` (GLOBAL OFF); `Numeric Guard` en `DISARMED`; PR #272 y PR #267 integrados en `codex/client-app-next` con contrato canónico unificado (`proposeInventory` === `computeWindowInventoryDigest` y `validateCustodyReceipt` compartido).
2. **Documentos y campos afectados**:
   - Únicamente `releaseControl/numericPilot_cohort_{cohortId}` (campo `windowInventory` y, en transición V2→V2, `fenceGeneration`, `bindingVersion: 2`, `windows`) y `releaseControl/numericPilot/operations/{operationId}` (estado V2). Cero cambios a `plans`, `clients`, `logs`, `firestore.rules` o IAM.
3. **Evidencia cifrada T890 (solo lectura)**:
   - Ejecutar `vdsen-numeric-pilot.yml` (`action=audit-status`, `pilot_uid=FLEET:ALL`) y `action=diagnose-scoped-drift` (`cohort-01`, custodia cifrada `age`) bajo WIF en `Environment: Production` para capturar `snapshotVersion`, claves reales de `windows` y recibo `t890-encrypted-custody-receipt-v1`.
4. **Dry-run sin mutación**:
   - Ejecutar `evaluateIndependentWindowInventory(...)` offline sobre la evidencia capturada para acreditar `EXACT_MATCH_UNATTESTED` (0 huérfanos, 0 omitidos, 0 drift).
5. **Compatibilidad de escritores y renovaciones pendientes (sin dependencia circular)**:
   - `verifyAndUpgradeV2CoverageTransaction` promueve la operación `REQUESTED` de `PARTIAL` a `EXACT` (`exactCoverageVerified: true`, `transitionFromV1: true`) leyendo en transacción los mapas reales, verificando `EXACT_MATCH_UNATTESTED` y vinculando el recibo de custodia cifrada T890 **sin escribir todavía `windowInventory` en `numericPilot_cohort_{cohortId}`**, evitando disparar `LEGACY_WRITER_BLOCKED_ON_INVENTORIED_COHORT` antes del rearmado V2.
   - Verificar que no queden renovaciones pendientes de clientes prioritarios (incluidas Barbara Orihuela y Augusto Zelaya Castro, ya confirmadas por el propietario, y Ayrton Vázquez) atrapadas en un estado intermedio.
6. **Inicialización y transición atómica V1→V2**:
   - Con autorización explícita de escritura productiva del propietario, ejecutar `runProtectedV2RenewWorkflow` con `v2ProtectedWorkflowEnabled: true` y `coverageEvidence` (`transitionMode: 'V1_TO_V2_ATOMIC'`). `rearmV2Transaction` escribe **atómicamente en una sola transacción** `bindingVersion: 2`, `fenceGeneration: 1`, `windows` y `windowInventory` (con `initializedFromVersion` y `custodyDigest`).
7. **Postcondiciones**:
   - `windows` intacto, `windowInventory.digest` verificado, `fenceGeneration` monotónico, `RENEWED_VERIFIED` y atestación de runtime servido antes de abrir cualquier ventana.
8. **Rollback inmediato**:
   - Si falla antes del rearmado V2: el documento V1 de la cohorte permanece sin `windowInventory` y sin bloqueo legacy.
   - Si falla tras `rearmV2Transaction` o requiere reversión controlada: ejecutar `rollbackV1ToV2TransitionTransaction` con `expectedDocVersion` para restaurar la cohorte V1 cerrada (`enabled: false`, sin `windowInventory`, `bindingVersion` ni `fenceGeneration`); ante fallo en promoción V2, `executeV2RenewCohortOperation` revierte alias y cierra fences (`ROLLED_BACK_VERIFIED`).
9. **Validación posterior de bitácoras**:
   - Confirmar que `logs/{uid}`, `logs/{uid}/mesos/{planId}`, mesociclos históricos, `exerciseHistory`, entradas, cardio, `progressionApplications`, `nextExposureOverlays`, `consumptionReceipts` y `progressionApplicationSummary` conservan sus entradas históricas intactas sin pérdidas ni duplicaciones (distinguiendo nuevas entradas legítimas posteriores mediante `compareLogbookBaseline`).

## Clasificación estricta de evidencia y límites del dry-run (`v1-to-v2-dry-run.cjs`)

- **Evidencia productiva adquirida**: únicamente lecturas reales obtenidas bajo WIF en transacción `READ_ONLY_TRANSACTION` o API oficial (`audit-status`, `diagnose-scoped-drift`, `app-diagnostics`).
- **Datos sintéticos**: prescripciones, PIDs, bitácoras espejo, `snapshotVersion`, ventanas y recibos generados por `buildCohortMirrorFromEvidence`.
- **Comportamiento probado en simulación**: `SIMULATED_MIRROR_DRY_RUN_PASS` acredita únicamente la lógica de transición/rollback del mecanismo sobre un espejo simulado; **no acredita preservación bit a bit de las bitácoras productivas reales**.
- **Integridad productiva verificada**: requiere comparación de instantáneas reales (`rootLog`, `activeMeso`, `historicalMesos[]`) capturadas en producción antes y después.
- **Atestaciones simuladas vs reales**: `validateCustodyReceipt`, `verifyAndUpgradeV2CoverageTransaction` y `validateAuthoritativeCoverageEvidence` rechazan por defecto recibos marcados con `simulated: true`, `admissibleAsProductionEvidence: false` u `operationId` `DRYRUN-*` (`T890_SIMULATED_RECEIPT_REJECTED`); solo el runner offline explícito habilita `allowSimulated: true` fuera de GitHub Actions. Las atestaciones simuladas nunca sustituyen respuestas reales de Vercel o Firestore.
