# Confirmación de servidor, cierre ligado a la ventana y autoridad por etapas (T926–T939)

## T926 · Qué se garantiza y qué no

Cada recomendación creada bajo una ventana lleva `confirmation`:
`{ schema: 'vdsen-decision-confirmation-v1', committedAt, windowStartsAt, windowEndsAt, cohortId, generation,
stopEpoch, windowOperationId, operationId, runtimeSha }`.
`committedAt` lo asigna la base al confirmar la transacción. `windowEndsAt` es el fin más temprano entre la cohorte,
la valla de liberación y la liberación de STOP.

`decisionStanding(record)`:

| Valor | Significado | Se puede aplicar |
|---|---|---|
| CONFIRMED | la base confirmó dentro de la ventana | sí (si además hay autoridad) |
| LATE | confirmó al terminar la ventana o después | nunca |
| UNPROVEN | tiene sello pero no se puede juzgar | nunca |
| UNBOUND | sin sello: anterior al contrato o generada en el navegador del Coach | solo fuera de una liberación acotada |

Un registro LATE no cuenta como pendiente, la vista del Coach lo muestra como descartado y la siguiente
materialización lo deja `STALE / LATE_CONFIRMATION`, conservando el sello como evidencia.

**Se garantiza:** una confirmación tardía nunca es utilizable ni aparece como pendiente válida.
**No se garantiza:** que la escritura no ocurra. Firestore no permite condicionar el commit a una hora; la
comprobación previa (margen de 5 s) lo hace improbable y el sello lo hace inofensivo.

Compatibilidad: los registros sin `confirmation` se leen igual que antes. No hay migración.

## T927 · Cierre
- **Efectivo:** la hora. Pasado el fin, toda transacción de autoridad lo rechaza sin que nadie escriba nada.
- **Persistido:** `close-window-stop` (flujo protegido) o cualquier solicitud autenticada al ejecutor, incluido ahora
  el conteo de intentos de acceso. El cierre programado nombra su ventana (`expires_at`): una ventana distinta aún
  vigente devuelve `RELEASE_CHANGED` sin escribir; una ya vencida se cierra siempre.
- **Verificación:** `CLOSED_VERIFIED` solo tras releer STOP.

Límite: sin solicitudes y sin GitHub Actions, el STOP persistido puede tardar; la autoridad ya está cerrada por hora.
Un programador dedicado sería un recurso persistente nuevo y queda como propuesta del propietario.

## T931 · Traza causal
`VDSEN_ISOLATED_EXECUTOR` incluye el identificador de solicitud. La traza del servicio añade la autoridad evaluada
(cohorte, generación, `stopEpoch`, ventana), cuántos registros quedaron confirmados, tardíos o sin prueba y hasta diez
identificadores técnicos de registro. Sin identificadores de personas. Una clase `LATE_CONFIRMATION` marca el caso.

## T939 · Autoridad por etapas

| Etapa | Alcance | Estado |
|---|---|---|
| 0 | simulación fuera de línea | en uso |
| 1 | generar recomendaciones sin tocar la prescripción (W3) | implementada, sin autorización de apertura |
| 2 | aplicar un cambio aislado y reversible con autorización explícita | solo sintético y emulador |
| 3 | aplicar en la siguiente exposición con controles | solo sintético y emulador |
| 4 | autonomía graduada | no iniciada |

Pasar de etapa exige: evidencia de la anterior, autorización propia, `NUMERIC_APPLY_ENABLED` en ambas capas y revisión
de límites de magnitud. La ciencia de progresión no cambia entre etapas.

**Autoridad por cliente sin ventanas manuales (propuesta, no implementada):** STOP global se mantiene; se añade una
concesión por cliente `{ clientId, planRevision, etapa, expiresAt, revocationEpoch }` leída dentro de la misma
transacción que escribe. Se revoca sola al cambiar el plan, vencer la vigencia comercial o subir `revocationEpoch`.
La clasificación comercial o importar un plan nunca crean la concesión.

## T938 · Avisos de dependencias
- `semver` (ReDoS): actualizado a 7.8.6 en el lockfile.
- 8 avisos restantes: todos nacen de `uuid < 11.1.1` (límites de búfer en v3/v5/v6 cuando se pasa `buf`), heredado por
  `firebase-admin@13` → `gaxios`, `google-gax`, `teeny-request`. Esas tres solo llaman a `uuid.v4`, así que el fallo no
  es alcanzable. Corregirlo de raíz exige `firebase-admin@14` (cambio mayor), que se evalúa aparte.
