# T890 — Runbook del Runner Protegido V1→V2, Custodia T890 e Inicialización Vacía

## 1. Componentes Implementados (A2 — Cero Mutaciones Productivas)

- **Runner protegido V2**: [v2-transition-runner.cjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t676-recuperado/scripts/pilot/v2-transition-runner.cjs)
  - `createFirestoreRestTxDb`: cliente transaccional REST real (`beginTransaction` / `get?transaction=` / `commit` / `rollback`) compatible con WIF en producción y emulador local.
  - `initializeEmptyLogbooksTransaction`: inicialización atómica e idempotente de espejos vacíos Semana 1 (`planId: activePlanId`, `currentWeek: 1`, `entries: {}`, `exerciseHistory: {}`, `exerciseUnits: {}`) bajo validación de UID completo (nunca por sufijo), pertenencia al único coach, elegibilidad comercial, plan activo, ausencia real de bitácora raíz + mesociclo + historial previo, y bloqueo ante cambio concurrente de plan.
  - `acquireProtectedT890CustodyReceipt`: adquisición transaccional del `snapshotVersion` + `evaluateIndependentWindowInventory` + cifrado `age` (`drift-custody.cjs`) + validación estricta de recibo `t890-encrypted-custody-receipt-v1` (prohíbe recibos simulados en producción).
  - `createProtectedV2DeploymentAdapters`: adaptadores reales `buildCandidate`, `probeCandidate` (OIDC + `/api/autonomous-progression-trigger?check=cohort-shard`), `verifyPromotion`, proveedor de evidencia de Vercel y `checkNumericGuardDisarmed` (`NUMERIC_APPLY_ENABLED=false`).
  - `executeProtectedV1ToV2Transition`: orquestador completo `precondiciones -> baseline antes -> createV2Request con claim e init opcional -> custodia T890 -> verifyAndUpgradeV2CoverageTransaction -> runProtectedV2RenewWorkflow -> compareLogbookBaseline -> verificación independiente post-lectura`.
- **Workflow y switches**: [.github/workflows/vdsen-numeric-pilot.yml](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t676-recuperado/.github/workflows/vdsen-numeric-pilot.yml), [numeric-pilot-ops.cjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t676-recuperado/scripts/pilot/numeric-pilot-ops.cjs) y [numeric-cohort-ops.cjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t676-recuperado/scripts/pilot/numeric-cohort-ops.cjs).
  - Acciones expuestas: `v1-to-v2-transition` y `initialize-empty-logbooks`.
  - Switch requerido: `VDSEN_V2_PROTECTED_RENEWAL_ENABLED` (predeterminado `'false'`; ausente, vacío o distinto de `'true'` bloquea con `V2_PROTECTED_WORKFLOW_DISABLED`).

---

## 2. Procedimiento Exacto de Apertura Temporal, Transición Secuencial y Cierre Seguro

1. **Apertura temporal del switch (solo tras autorización productiva explícita)**:
   - Crear/habilitar `VDSEN_V2_PROTECTED_RENEWAL_ENABLED=true` en GitHub Environment `Production` exclusivamente para la ventana autorizada.
   - Mantener `NUMERIC_APPLY_ENABLED=false`, `PRODUCTION_RELEASE_ENABLED=false`, `CLIENT_APP_RELEASE_ENABLED=false` y `VDSEN_NUMERIC_PILOT_RELEASE_ENABLED=false`.
2. **Secuencia obligatoria (`cohort-01` → `cohort-02` → `cohort-03`)**:
   - **Paso A (`cohort-01`)**: despachar `vdsen-numeric-pilot.yml` con `action=v1-to-v2-transition`, `pilot_uid=COHORT:cohort-01`, `runtime_sha=94429f0946fa13ab4d5f56362a182ef5068156ca`, `allow_empty_logbook_init=false`. Verificar `V1_TO_V2_TRANSITION_PASS`, `bindingVersion: 2`, `windowInventory`, `RENEWED_VERIFIED`, `LOGBOOKS_PRESERVED` (`INTACT_UNCHANGED`/`LEGITIMATE_APPEND`), Barbara Orihuela y Augusto Zelaya Castro.
   - **Paso B (`cohort-02`)**: despachar `vdsen-numeric-pilot.yml` con `action=v1-to-v2-transition`, `pilot_uid=COHORT:cohort-02`, `runtime_sha=94429f0946fa13ab4d5f56362a182ef5068156ca`, `allow_empty_logbook_init=true` (inicializa únicamente los espejos vacíos Semana 1 de los 2 clientes elegibles verificados sin bitácora previa, con UID completo y cero datos fabricados). Verificar `V1_TO_V2_TRANSITION_PASS` y `LOGBOOKS_PRESERVED`.
   - **Paso C (`cohort-03`)**: despachar `vdsen-numeric-pilot.yml` con `action=v1-to-v2-transition`, `pilot_uid=COHORT:cohort-03`, `runtime_sha=94429f0946fa13ab4d5f56362a182ef5068156ca`, `allow_empty_logbook_init=false`. Verificar `V1_TO_V2_TRANSITION_PASS`, Ayrton VD y `LOGBOOKS_PRESERVED`.
3. **Cierre seguro inmediato**:
   - Restablecer inmediatamente `VDSEN_V2_PROTECTED_RENEWAL_ENABLED=false` al concluir (o ante cualquier fallo) y confirmar vía API de GitHub Environment `Production`.
4. **Activación posterior de integración dinámica**:
   - Solo después de acreditar las 3 cohortes en `bindingVersion: 2`, solicitar autorización separada para habilitar `VDSEN_SINGLE_COACH_DYNAMIC_COHORTS=true` en Vercel Production (sin habilitar `NUMERIC_APPLY_ENABLED`).

---

## 3. Plan de Recuperación y Rollback

- **Fallo pre-promoción**: `executeV2RenewCohortOperation` marca la operación `FAILED`, no promueve alias y no escribe `windowInventory`; `Numeric Guard` permanece `DISARMED`.
- **Promoción V1, V2 asíncrona y V2 directa.** El ledger y el lock guardan `PROMOTING` y la identidad del ejecutor reclamado antes del POST. Se conserva el par de deployments, el SHA del destino de rollback, la solicitud autorizada y su evidencia terminal. Un acuse HTTP exitoso o la lectura del alias no demuestran que el trabajo haya finalizado.
- **Evidencia y compensación.** El adaptador debe obtener un identificador del trabajo del POST original y consultar por ese identificador un resultado terminal autenticado. También verifica la acción, el origen y el destino. Un rechazo de autenticación del POST original es evidencia afirmativa de que esa solicitud fue rechazada. El lock solo se libera tras verificar el destino y resolver las barreras con su propietario y generación. Un acuse perdido o una evidencia ausente, sustituida, incompatible o indeterminada conserva `ROLLBACK_REQUIRED` incluso con lease vencido.
- **Recuperación protegida.** Con autorización A4 explícita, usar `vdsen-numeric-pilot.yml` con `action=reconcile-renewal-dispatch`, el ID de operación, UUID del intento, Coach, cohorte y SHA canónico del código. La aprobación temporal `VDSEN_RENEWAL_DISPATCH_RECONCILIATION_APPROVAL` debe vincular `SHA:operación:intento`, con los switches exigidos en `false`. Un nuevo run verifica que terminó el ejecutor anterior y reclama la reconciliación. Solo consulta evidencia y compensa, sin reconstruir ni enviar otra promoción. Repetir después de `ROLLED_BACK_VERIFIED` devuelve el resultado persistido.
- **Límites de Vercel.** `GET /v9/projects/{idOrName}?rollbackInfo=true` consulta `lastAliasRequest` para diagnóstico y para detectar trabajos pendientes. El SDK documenta los acuses exitosos de promoción y rollback sin identificador de trabajo, y el CLI consulta el último trabajo del proyecto. El adaptador productivo bloquea nuevos POST de renovación hasta que exista correlación verificable. Los registros anteriores vinculados solo por acción, deployments y hora tampoco acreditan resolución. [Consulta de proyecto](https://github.com/vercel/sdk/blob/main/docs/models/getprojectlastaliasrequest.md), [SDK de promoción](https://github.com/vercel/sdk/blob/main/src/funcs/projectsRequestPromote.ts), [SDK de rollback](https://github.com/vercel/sdk/blob/main/src/funcs/projectsRequestRollback.ts), [Estado en CLI](https://github.com/vercel/vercel/blob/main/packages/cli/src/commands/promote/status.ts).
- **Emergencia operativa**: despachar `vdsen-numeric-pilot.yml` con `action=stop` (`FLEET:ALL` o `COHORT:<id>`) y `action=restore-off-runtime` hacia `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`.
