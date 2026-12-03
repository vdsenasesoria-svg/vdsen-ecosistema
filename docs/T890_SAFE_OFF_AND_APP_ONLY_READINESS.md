# T890 — Acreditación `SAFE_OFF_BASELINE`, Preparación `APP-ONLY` y Transición Secuencial V1→V2

## 1. Acreditación del ancla `SAFE_OFF_BASELINE` y contrato de separación de roles

- **Ancla `SAFE_OFF_BASELINE` acreditada (OFF inmutable en producción)**:
  - Deployment: `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`
  - Runtime SHA: `ba751d1c55cd983a8a94ec1f0750418b38e59959`
  - Run oficial `vdsen-app-release-prod.yml`: `46331280748` (`status: completed`, `conclusion: success`, `head_branch: codex/client-app-next`)
  - Artefacto oficial: `app-release-result-46331280748` (ID `15338745683`, `expired: false`, expira `2027-02-28T00:50:28Z`, `digest: sha256:c14b0970d1850c01761f11f87471ba9878138b0cd2d4f5e34e8d80fa572c083f`)
  - Estado live en Vercel (diagnóstico de solo lectura `47222897820`): **HTTP 200 `READY`**, `Numeric Guard: DISARMED`, `NUMERIC_APPLY_ENABLED=false`.
- **Anclas históricas retiradas de la retención de Vercel (HTTP 404 en `47222897820`)**:
  - `dpl_4H91D85NYxvq4FSaJRvtdzRH3bcT` (run `44662166798`, `af2629a8e6f9f4473bd583005d5ed2a5f2be9d5f`)
  - `dpl_6MGQMrVHCm9WtQ5AbZ9pEM6zm8Z3` (run `46095085499`, `220b63f0fd04e492a0fee6e672816fc8108ba488`)
- **Separación contractual de roles**:
  - `scripts/release/app-live.cjs` rota `SAFE_OFF_BASELINE` a `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP` siguiendo el precedente exacto de T854.
  - `.release/vdsen-client.json` conserva `production_deployment` (`dpl_t5jw...`) distinto de `rollback_deployment` (`dpl_4H91...`) antes de la nueva publicación `APP-ONLY`, porque `scripts/release/lib.cjs` (`expectedDeploymentId`) y `tests/release-infrastructure.test.js` exigen `production_deployment !== rollback_deployment` y `runtime_sha !== rollback_runtime_sha`.
  - Durante la publicación `APP-ONLY` del nuevo candidato `<NEW_SHA>`, Vercel genera un `dpl_<NEW>` estrictamente distinto de `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`. En la sincronización de procedencia post-release, `production_deployment` pasa a `dpl_<NEW>` y `rollback_deployment` / `safe_recovery_deployment` quedan alineados a `dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`, momento en que `verifyReviewedRollback` pasa a `PASS` (HTTP 200).
  - `verifySafeOffAnchor` en `scripts/release/rollback-readiness.cjs` verifica en solo lectura (`GET`-only) la disponibilidad HTTP 200 `READY` del `SAFE_OFF_BASELINE` acreditado sin relajar ni desactivar `verifyReviewedRollback`.

---

## 2. Procedimiento controlado de publicación `APP-ONLY`

1. **Pre-requisito de acreditación en vivo (solo lectura)**:
   - Integrar el PR A2 en `codex/client-app-next`.
   - Ejecutar `.github/workflows/vdsen-app-diagnostics.yml` en modo solo lectura y confirmar:
     - `safe_off_baseline_check.status === "PASS"` y `http_status === 200`.
     - Listado `live_production_deployments` limpio (HTTP 200 tras corregir `&teamId=`).
2. **Ejecución de `.github/workflows/vdsen-app-release-prod.yml`**:
   - Habilitar temporalmente `CLIENT_APP_RELEASE_ENABLED=true` en GitHub Environment `Production` exclusivamente para la ejecución autorizada.
   - Mantener `NUMERIC_APPLY_ENABLED=false`, todas las compuertas cerradas, cero escrituras a `windowInventory`, cero mutaciones de Firestore Rules/Docs y cero bloqueo de registro ordinario del atleta.
   - Despachar `vdsen-app-release-prod.yml` contra el SHA exacto aprobado en `codex/client-app-next` (promoción `staged_production` → verificación de 46 superficies HTTP + 47 rutas Git/export).
3. **Cierre y sincronización post-release**:
   - Restablecer inmediatamente `CLIENT_APP_RELEASE_ENABLED=false`.
   - Abrir PR de sincronización de procedencia actualizando `.release/vdsen-client.json` (`production_deployment = dpl_<NEW>`, `runtime_sha = <NEW_SHA>`, `rollback_deployment = safe_recovery_deployment = dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`, `rollback_runtime_sha = ba751d1c55cd983a8a94ec1f0750418b38e59959`) y `.release/deployed-product.json` (`<NEW_SHA>`).
   - Ejecutar `vdsen-app-diagnostics.yml` y confirmar `reviewed_rollback_check.status === "PASS"` (HTTP 200).
4. **Plan de rollback `APP-ONLY`**:
   - Reversión automática o controlada al `SAFE_OFF_BASELINE` (`dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP` @ `ba751d1c55cd983a8a94ec1f0750418b38e59959`) mediante `POST /v1/projects/{projectId}/rollback/{deploymentId}` dentro de `vdsen-app-release-prod.yml`, con cero mutaciones en Firestore ni en `main`.

---

## 3. Estado de los 2 clientes elegibles sin bitácora raíz ni mesociclo activo

Inspección en memoria de las salidas cifradas `age` del diagnóstico `47223192686` (`cohort-02`):
- Cliente 1 (`cohort-02`, `uidSuffix: Da72`): `planChanged: false`, `planUpdatedAt: 2026-11-10T17:56:10.555Z`, `32` PIDs, `rootExists: false`, `activeMesoExists: false`, `historicalMesoCount: 0`.
- Cliente 2 (`cohort-02`, `uidSuffix: kel1`): `planChanged: false`, `planUpdatedAt: 2026-11-16T13:21:22.668Z`, `37` PIDs, `rootExists: false`, `activeMesoExists: false`, `historicalMesoCount: 0`.

**Clasificación**: Ausencia legítima de registros de ejecución + inicialización inicial de bitácora Semana 1 pendiente (planes activados antes de la inicialización atómica introducida en PR #271, sin sesiones registradas por los atletas). No existe pérdida de datos ni se deben fabricar registros; al registrar su primera sesión o al ejecutarse `_recoverActivePlanIntegration` de forma segura, la bitácora de Semana 1 se inicializa sin inventar ejecuciones.

---

## 4. Línea base de preservación de bitácoras y activación dinámica para el único Coach

- **Línea base agregada verificada sobre los 25 clientes elegibles** (`aggregateBaselineSha256: 0903a07bb5fae8d472e55bfd54d059e5ce7188eed41203d47c350e921f049c0a`):
  - `23` bitácoras raíz, `23` mesociclos activos, `24` mesociclos históricos, `5283` entradas activas, `4473` entradas históricas, `8085` registros en `exerciseHistory`.
  - Clientes prioritarios verificados: Barbara Orihuela (`cohort-01`, `30` PIDs, `544` `exerciseHistory`, `5` mesos históricos), Augusto Zelaya Castro (`cohort-01`, `34` PIDs, `29` entradas activas, `324` `exerciseHistory`, `2` mesos históricos) y Ayrton VD (`cohort-03`, `36` PIDs, `109` entradas activas, `1524` `exerciseHistory`, `12` mesos históricos).
  - Regla de comparación post-paso: `compareLogbookBaseline` solo acepta `INTACT_UNCHANGED` o `LEGITIMATE_APPEND`.
- **Activación dinámica de clientes nuevos (`SINGLE_COACH_MULTI_CLIENT`)**:
  - En `api/_planActivationSync.js`, cuando el onboarding dinámico (`VDSEN_SINGLE_COACH_DYNAMIC_COHORTS=true`) se habilita tras la transición V2, el único Coach puede crear y activar clientes nuevos en App Coach con asignación automática de cohorte (`cohort-01..10`, máximo `10` por cohorte, tope `100` clientes) y creación de solicitud V2 sin depender de listas estáticas en `.release/commercial-roster-t876.json`.
  - Exclusiones estrictas permanentes: los `4` clientes `COMMERCIAL_INACTIVE` (`roster.inactiveSet`) siempre son rechazados (`BLOCKED_COMMERCIAL`), y los `40` registros históricos `COMMERCIAL_UNCONFIRMED` nunca se activan en lote (en modo OFF actual `dynamicOnboarding` permanece `false`).

---

## 5. Secuencia posterior de transición V1→V2 (`cohort-01` → `cohort-02` → `cohort-03`)

Se ejecuta **únicamente después** de completar `APP-ONLY` + sincronización de procedencia + `verifyReviewedRollback === PASS` (HTTP 200), y bajo autorización explícita separada por paso:
1. Por cada cohorte en orden estricto (`cohort-01`, luego `cohort-02`, luego `cohort-03`):
   - Pre-verificación de drift cifrado y línea base de bitácoras.
   - Ejecución controlada mediante workflows protegidos (`STOP` → inicialización `windowInventory` V2 → `ARM`).
   - Post-verificación: `audit-status`, `diagnose-scoped-drift` y `compareLogbookBaseline` (`INTACT_UNCHANGED` o `LEGITIMATE_APPEND`), validando explícitamente a Barbara Orihuela y Augusto Zelaya Castro (`cohort-01`), los 10 clientes de `cohort-02` y Ayrton VD (`cohort-03`).
2. **Plan de rollback V1→V2**: `STOP` inmediato + `RESTORE` al `SAFE_OFF_BASELINE` acreditado (`dpl_t5jwPtXWFT5jRs6KXY9R1W3JNoXP`).
3. Nota de evidencia: `SIMULATED_MIRROR_DRY_RUN_PASS` acredita únicamente el mecanismo sobre espejo sintético y nunca sustituye evidencia productiva real.
