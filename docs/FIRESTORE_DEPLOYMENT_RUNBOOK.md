# Runbook de despliegue: reglas e índices de Firestore + aplicación + API (NO EJECUTADO)

Estado: **preparado, no desplegado.** Este documento describe la secuencia para una aprobación posterior. Nada de esto se ejecutó ni contactó producción o staging.

## Identificación de proyectos (encontrada en el repositorio)

| Entorno | Identificador | Fuente |
|---|---|---|
| PRODUCCIÓN | `vdsen-ecosistema` | `firebaseConfig.projectId` en `vdsen-coach.html` y `vdsen-cliente.html` |
| STAGING | `vdsen-ecosistema-staging` (alias `staging`, `.firebaserc`) | Creado en T540: Firestore nativo `nam5` (misma ubicación que producción), Auth solo Email/Password, app web «VDSEN Staging»; config del SDK en `config/firebase-staging.config.json`. **Vacío; reglas e índices aún NO desplegados.** |
| Otro proyecto de la cuenta | `vdsen-planes` | Fuera de alcance: nunca se toca |

`firebase.json` declara ahora `firestore.rules`, `firestore.indexes.json` y `auth.providers.emailPassword`. No hay proyecto por defecto: usar SIEMPRE `--project staging` / `--project production` (o el id explícito).

## Orden obligatorio (por qué)

La app nueva funciona con las reglas antiguas; la app antigua NO funciona con las reglas nuevas (el cliente antiguo escribía registros canónicos y el Coach antiguo hacía consultas sin filtrar). Además el API endurecido exige `apiAccessEnabled`. Por eso:

1. **Preflight** (local, sin tocar nada)
   - `git rev-parse HEAD` = commit aprobado; `git status` limpio; `node --test tests/*.test.js`; `node scripts/test-auto-apply-emulator.cjs` (todas las suites en verde); `git diff --check`.
   - Confirmar el proyecto destino: `firebase projects:list` y `firebase use` → debe imprimir **exactamente** `vdsen-ecosistema` (o el id de staging en el ensayo). Ante cualquier duda, detenerse. Pasar siempre `--project <id>` explícito.
   - Guardar la referencia de rollback: en Firebase Console → Firestore → Reglas → historial, anotar la versión vigente y su fecha; exportar su texto (`Copiar`) a un archivo fechado. Referencia en el repositorio: `git show 3019bda:firestore.rules` (última versión previa a T537).
2. **Conceder el entitlement** a los coaches aprobados ANTES de activar el API endurecido (de lo contrario pierden la generación con IA): `node scripts/admin-coach-api-access.cjs --project <id> --uid <coachUid> --grant --yes` por cada UID aprobado (`--dry-run` primero).
3. **Índices**: `firebase deploy --only firestore:indexes --project <id>`. Esperar a que `plans_backup (coachId, clientId, backedUpAt)` pase de *Building* a *Enabled* (Console → Índices). No continuar hasta que esté *Enabled*.
4. **Aplicación + API** (Vercel): desplegar el commit aprobado. Verificar que `/coach` y `/cliente` cargan y que el service worker `vdsen-v13` instala los módulos de progresión.
5. **Reglas**: `firebase deploy --only firestore:rules --project <id>`.
6. **Smoke posterior** (cuentas de prueba, sin datos personales reales):
   - Atleta: inicia sesión, lee su cliente, guarda una serie (log normal) → OK; intenta escribir `progressionApplications` → denegado.
   - Coach dueño: lista sus clientes, abre Monitor, edita equipo (`equipmentIncrements`), restaura un respaldo de plan (sin error de índice), cambia la semana de un cliente → OK.
   - Otro coach / coach autocreado: leer o escribir un cliente ajeno, sus logs, fichas → denegado; reclamar un cliente huérfano → denegado.
   - API: coach sin entitlement → 403; con entitlement → respuesta normal; token inválido → 401.
7. **Aserciones de seguridad** (deben cumplirse): `NUMERIC_APPLY_ENABLED` sigue en `false`; no existen registros `APPLIED`; `coaches/*.apiAccessEnabled` solo en UIDs aprobados; ningún coach puede escribir `apiAccessEnabled`.

## Rollback

- **Reglas**: en Console → Reglas → historial, publicar de nuevo la versión anotada en el preflight (o `firebase deploy --only firestore:rules` con el texto exportado). La app nueva sigue funcionando con reglas antiguas.
- **Índices**: son aditivos; no requieren rollback.
- **API**: revertir el despliegue de Vercel al anterior; el campo `apiAccessEnabled` es inocuo para el API antiguo.
- **Aplicación**: revertir en Vercel. Si se revierte la app pero no las reglas, el cliente antiguo dejaría de poder crear registros de progresión (solo afecta al modo sombra, no al registro de entrenamiento).

## Cambios de comportamiento que el operador debe conocer

- Los registros PENDING del modo sombra los crea el Coach dueño al abrir el Monitor (ya no el atleta).
- Recuperar clientes legacy sin coach: solo `scripts/admin-recover-client.cjs`.
- Herramientas de reparación de la app Coach ya no listan clientes ajenos.
- Registro de coach abierto: una cuenta nueva no obtiene API de pago hasta que se le conceda.

## Reconciliación protegida de despachos de renovación V1 y V2

El intento se registra en `releaseControl/numericPilot/operations/{operationId}/dispatchAttempts/{attemptId}` junto con la reserva del lock. El vencimiento del lease no habilita otro despacho mientras el intento esté pendiente.

| Estado | Comportamiento |
| --- | --- |
| `PREPARED` | El POST todavía no está habilitado. La reconciliación puede cerrar el intento en la misma transacción que impide enviar. |
| `SENDING` o `INDETERMINATE` | Conservar la reserva hasta obtener evidencia. Una consulta vacía, incompleta o fallida no permite reintentar. |
| `ACCEPTED` | El envío está confirmado. Correlacionar el run y dejar que el mismo ejecutor reclame el intento. |
| `CLAIMED` | Un solo run autenticado queda ligado al intento y a la generación del lock. |
| `REJECTED` | Conserva el intento cerrado. Puede haber un nuevo intento si la ventana y las precondiciones siguen vigentes. |

Con autorización A4 específica, usar `vdsen-numeric-pilot.yml` en `codex/client-app-next`, Environment `Production`, con `action=reconcile-renewal-dispatch`, el `runtime_sha` canónico exacto, `operation_id`, `renewal_dispatch_id`, `pilot_uid=COHORT:cohort-NN` y el Coach autorizado. Mantener deshabilitados los switches de activación y renovación. La aprobación temporal es `VDSEN_RENEWAL_DISPATCH_RECONCILIATION_APPROVAL` con `SHA:operation_id:renewal_dispatch_id`. Retirarla al cierre.

Consultar el artefacto `numeric-pilot-evidence-<run>` y su `renewal-dispatch-reconciliation.json`. La evidencia de GitHub vincula el título, workflow, rama, evento, intento y actor de la App. Un rechazo directo confirmado o un paso de renovación expresamente omitido permiten cerrar la reserva con esa evidencia. Si el resultado sigue indeterminado, conservarla y escalar con el UUID del intento y el run si existe. Repetir la reconciliación cuando haya evidencia nueva. Las reservas históricas sin UUID requieren investigación de procedencia. Esta acción no invoca renovaciones ni sustituye a `reconcile-v2-lock`.

Un lease vencido permite recuperar la coordinación de un worker solo si su reclamación `CLAIMED` está vinculada al run y a la generación persistidos. No habilita un segundo envío de esa operación. El ejecutor asíncrono no construye ni promueve a partir de una reserva sin esa reclamación. Para una reserva histórica `REQUESTED` o `QUEUED` sin UUID, conservar operación, historial y lock y escalar a reconciliación protegida con evidencia afirmativa. La acción por UUID no puede cerrar una reserva histórica sin identidad correlacionable. `reconcile-v2-lock` sigue limitado a renovaciones V2 verificadas.

## Validación en staging

Solo con un proyecto de staging explícito y credenciales que lo identifiquen sin ambigüedad. Staging existe y está vacío (0 usuarios). Falta el ensayo: desplegar reglas e índices con `--project staging`, apuntar una copia de la app a `config/firebase-staging.config.json` y ejecutar el smoke con cuentas sintéticas.
