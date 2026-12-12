# T894 — paquete de release (preparado, no autorizado)

Estado: **nada de esto está desplegado ni ejecutado**. Producción: runtime `7cde0d6cc3a150e74fa1b8078a36be90c9845cac`,
deployment `dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj`. Las referencias a producción salen del repositorio y de registros previos;
no se leyó producción al preparar este documento.

## 1. Contenido

| PR | Qué aporta | Necesita desplegar |
|---|---|---|
| #323 | Liberación gobernada del STOP | No (workflow) |
| #324 / #325 | T893: metadatos de la raíz de bitácora no bloquean la integración | Vercel (Coach) |
| #326 | Espejo de bitácora admite cardio | No (workflow) |
| #328 | Sustituciones legítimas en el espejo | Vercel (Coach y api), Cloud Run |
| #327 | Ventana temporal / restauración, envelope, estado de ventana | Workflow ya; protección en runtime: Vercel y Cloud Run |
| realineación | `realign-cohort-operational` para cohortes marcadas | No (workflow) |

Producto que cambia frente a producción: `api/_numericPilotContract.js`, `vdsen-coach.html` y, con #327,
`scripts/pilot/renewal-fence-v2.cjs` (cargado por `api/`). Sin cambios en App Cliente, Firestore Rules ni índices.
El SHA candidato es la punta de `codex/client-app-next` tras fusionar los PR, con Release Check en verde.

## 2. Matriz de compatibilidad (runtime actual frente a ventanas temporales)

| Pregunta | Runtime actual (`7cde0d6`) | Candidato | Base |
|---|---|---|---|
| Lee las fechas de la ventana | Sí | Sí | código |
| Bloquea materialización tras `expiresAt` | Sí | Sí | emulador; la ruta de materialización no cambia |
| Una activación amplía la ventana | No: hereda las fechas vigentes | No | código / emulador |
| Protege renovaciones contra salirse de una ventana temporal | **No** | Sí | código |
| Mismo plan en una ventana nueva | **`ALREADY_EXISTS`** si ese plan y revisión ya se activaron por la vía operacional | Operación nueva | código / emulador |
| Reintentos idempotentes y grants | Sí | Sí | emulador |

Las acciones protegidas (GitHub Actions) se ejecutan con el código canónico sobre el runtime verificado: no requieren despliegue.
Vercel y Cloud Run son despliegues independientes; ambos cargan `renewal-fence-v2.cjs`.
Cloud Run no se reconstruyó al publicar `7cde0d6`: conserva la imagen `sha256:ed3011a7…470e` (solo cambiaron variables).
El registro de entonces indica que el código usado por el ejecutor no difería desde `c1daa20`; no se ha vuelto a comprobar.

## 3. Secuencia A — W3 sin desplegar producto (cohort-02)

Condiciones: runtime de ventana igual al de producción, planes sin cambios, y el miembro a activar sin activación operacional previa
de ese mismo plan y revisión. Si no se cumple la última, la activación devolverá `ALREADY_EXISTS` y hace falta la secuencia B.

1. `audit-status` (fleet): STOP activo, apply global OFF, lock IDLE, tres cohortes cerradas.
2. `shorten-cohort-window-operational`, `TEMPORARY`, máximo 24 h (recomendado: 120 min), con el envelope declarado.
3. Desde `startsAt`: `release-operational-stop` con el `stopEpoch` vigente.
4. Sesión habitual del cliente; activación desde Coach; observación B-PRE/B0/B1/FINAL.
5. `stop` y `audit-status`. La expiración del servidor cierra la autoridad aunque el paso 5 se retrase.
6. Opcional: `shorten-cohort-window-operational` `RESTORE` para devolver el envelope original.

Criterios: PASS MOTOR (registro `progressionApplications` en `PENDING`), PASS CLIENTE (sesión normal), NO_CHANGE, INDETERMINATE, FAIL.

## 4. Secuencia B — release del producto

1. Preflight: CI en verde sobre el SHA; STOP activo; tres cohortes cerradas; guardar `dpl` y revisión de Cloud Run actuales;
   confirmar que la entrada de baseline del deployment actual existe (existe para `dpl_GccSi…`).
2. Vercel: `FLEET:RECOVERY-STAGE` → verificar el candidato → `FLEET:RECOVERY-PROMOTE`.
3. Cloud Run: el owner construye desde `services/operational-executor/Dockerfile` en el mismo SHA y despliega sin cambiar
   service account, variables ni IAM. **El comando de construcción no está en el repositorio: prepararlo y verificarlo antes.**
4. `provision-operational-controls`: sincroniza `numericOperationalRuntime` (sube `stopEpoch`).
5. `realign-cohort-operational` por cohorte (el runtime de las ventanas cambia).
6. `audit-status` con sonda del ejecutor. STOP sigue activo.

Rollback: alias al `dpl` anterior; tráfico de Cloud Run a la revisión anterior (`00006-wps` en el último registro);
repetir 4 y 5 contra el runtime restaurado. No hay migraciones destructivas: los documentos nuevos
(`windowEnvelopes`, `cohortWindows`) son aditivos y el runtime anterior los ignora.

Abortar si: CI no está en verde en el SHA exacto, algún preflight difiere, el lock no está IDLE, una cohorte aparece abierta,
el candidato no atesta, o la realineación rechaza una cohorte (no forzar: diagnosticar).

## 5. Recuperación por cohorte

| Cohorte | Bloqueo conocido | Ruta protegida |
|---|---|---|
| cohort-01 | runtime de ventana anterior; miembros con sustituciones | `realign-cohort-operational` (con #328) → ventana temporal |
| cohort-02 | ninguno para la ventana; miembros con sustituciones | ventana temporal; `realign` tras un release |
| cohort-03 | plan activo reemplazado | exige espejo de bitácora del plan nuevo → `realign` → ventana temporal |

`realign` no acepta fechas ni espejos relajados y no escribe planes, bitácoras ni clientes. Si el plan nuevo no tiene mesociclo
inicializado, se rechaza: hay que completar primero la integración habitual desde Coach.

## 6. No verificado

- Estado real de las bitácoras y cohortes en producción tras #328 (hace falta un diagnóstico de solo lectura autorizado).
- Construcción y despliegue de Cloud Run.
- El caso del cliente sin documento (`huérfano`) queda fuera: no se interviene.

## 7. Estado de seguridad que debe conservarse

STOP activo, Numeric Apply global OFF, Scheduler PAUSED, renovación automática desactivada, tres cohortes cerradas, `main` sin cambios.
