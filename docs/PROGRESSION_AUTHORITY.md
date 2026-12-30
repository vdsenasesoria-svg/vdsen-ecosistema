# VDSEN — Estado de autoridad de progresión (T480–T495)

Documento de continuidad. Describe qué es canónico, qué sigue siendo legado y qué decisiones de producto/ciencia
siguen abiertas. Las pruebas T475–T495 fijan todo lo marcado como CANÓNICO.

## Autoridad vigente desde T586/T599

La arquitectura actual incluye el ejecutor autenticado del servidor y el ciclo `PENDING → APPLIED → CONSUMED`.
Los flags numéricos del navegador siguen en `false`: leer un overlay confirmado mediante `canonicalOverlayRead` no autoriza a escribirlo.
LOAD/REPS/SETS/REST pueden continuar desde una aplicación consumida; FREEZE y DELOAD rigen su exposición exacta.
RIR solo cambia como componente autorizado de DELOAD desde `rirByWeek`. Historial y copia del registro no son aplicación.
Los controles de servidor, allowlist, canario, PID, plan, seguridad y exposición siguen siendo obligatorios.
Ver [T586](T586_AUTONOMOUS_AUTHORITY.md) y [auditoría T599](T599_REAL_PROGRESSION.md) para el estado y la evidencia actual.
Las secciones T480–T535 siguientes describen estados históricos y no niegan las transiciones incorporadas posteriormente.

## T599-R · Invariantes de autoridad (auditoría T600, D-01/D-02/D-07/D-08)

- **Un overlay invalidado antes de iniciar su exposición no recupera autoridad.** `evaluateOverlay` compara el ORDEN de eventos persistidos: una revisión del plan o una decisión exacta del Coach
  anterior (o simultánea) a la primera serie de trabajo del PID en esa exposición lo invalida (`TARGET_INVALIDATED` / `COACH_OVERRIDE`) aunque después se ejecute; una posterior no es retroactiva.
  Sin marca de tiempo en las series iniciadas, o con empate, falla cerrado. `consumeOverlayTransaction` repite la evaluación dentro de su transacción (plan, cliente y bitácora re-leídos): un recibo,
  incluso reintentado tarde, nunca convierte en CONSUMED un overlay invalidado. Límite conocido: el orden se infiere de relojes (plan/Coach vs. dispositivo del atleta).
- **La recomendación `progrec` del Cliente es solo el disparador.** Una recomendación `maintain` sin delta ya no corta la evaluación: la política canónica decide (reglas C y E). El record sale de
  REJECTED/NO_NUMERIC_DELTA solo si la política produce un candidato elegible o una revisión del Coach; sin nada que ajustar se conserva el rechazo (sin incrementos inventados).
- **`record.dimension` es la dimensión de la decisión canónica** (lo que cambiará el overlay); la que insinúa la acción heredada queda en `record.legacyDimension`; la acción original sigue en `record.action`.
- **El Cliente informa el estado real**: `AUTOAJUSTE APLICADO`, `AUTOAJUSTE CONSUMIDO`, `PENDIENTE`, `REVISIÓN REQUERIDA`, `BLOQUEADO`, `Sin autoajuste aplicado`; la hoja del ejercicio no se rotula «Coach» cuando los valores vienen del Motor; el motivo se expresa en lenguaje claro.
- **El recibo llega al servidor**: tras escribir el recibo el Cliente vuelve a avisar al ejecutor (y una solicitud recibida con otra en vuelo se recuerda en lugar de descartarse).
- Sin cambios: Numeric Apply OFF en el navegador y en producción; el Coach no prescribe kg/lb; no existe un segundo Motor.

## Flujo histórico T480–T495 (shadow)

LOGS (ejecución real) → evidencia comparable por PID → política canónica (`assets/progression-magnitude-policy.js`)
→ registro shadow en `logs/{uid}/mesos/{planId}.progressionApplications[*].magnitude`
→ (dry-run) consumidor de overlay (`assets/progression-application-consumer.js`) → auditoría en el Monitor del Coach.

- En aquella fase: `NUMERIC_APPLY_ENABLED=false` en los tres módulos; no existía estado APPLIED; nada modificaba carga/reps/series/RIR/descanso.
- `vdsen-plan-v2` es prescripción base inmutable. Una aplicación futura es un overlay aditivo de UNA exposición exacta.
- Precedencia futura: SAFETY > override exacto del Coach > overlay canónico elegible > plan base.
- Identidad = `prescriptionExerciseId`; nombre y posición nunca son identidad de mutación.

## Módulos

| Módulo | Rol |
|---|---|
| `progression-auto-apply-shadow.js` | Ciclo de vida shadow (PENDING/REJECTED/STALE), idempotencia, guardas de contexto |
| `progression-magnitude-policy.js` | Reglas A–E (nivel C, heurísticas VDSEN/Ehrenstein-derivadas), ≥2 exposiciones comparables, dirección confirmada, conflicto de seguridad |
| `progression-equipment-resolver.js` | Carga deseada → carga físicamente realizable; sin metadatos de incremento ⇒ `UNRESOLVED_EQUIPMENT_INCREMENT` |
| `progression-application-consumer.js` | Planificador dry-run + transacción idempotente (rechaza mientras el flag esté apagado) |

## Cortafuegos (tests)

- T490: ninguna salida del motor legado (`progrec`, `newLoad`, `newReps`, `newSets`, `substituteExercise`…) puede llegar a un sink operativo
  de LOAD, REPS, SETS, RIR, REST, EXERCISE o FRECUENCIA/SPLIT, en ninguna de las dos apps.
- T482/T487: no existe escritor a `plans/` derivado de recomendaciones; solo autoría/edición explícita del Coach.
- T483/T484/T485/T488: sin prefill, sin reducción de series, sin base de calentamiento y sin arrastre de series desde recomendaciones o historia.

## Matriz de autoridad final (T507)

| Dimensión | Autoridad operativa | Evidencia / candidato canónico | Aplicación futura | Garantía (tests) |
|---|---|---|---|---|
| LOAD | Bitácora individual del atleta; Coach prescribe estructura, no KG/LB | última ejecución válida por PID + registro shadow canónico (Regla A) + resolvedor de equipo | overlay exacto de próxima exposición (inactivo) | t483, t485, t493, t503, t597 |
| REPS | Plan del Coach (rango) | Regla A (reps dentro del rango) | overlay (inactivo) | t483, t493 |
| SETS | Plan del Coach (+ lo ya registrado hoy) | solo revisión del Coach (Regla B) | ninguna (estructural no autorizado) | t484, t488, t497, t499 |
| RIR | RIR del Coach (`rirByWeek`/sets); RIR observado separado | señales legadas solo informativas | ninguna | t496 |
| REST | Plan del Coach | Regla C (+30 s) | overlay (inactivo) | t493, t507 |
| EXERCISE | Coach; la sustitución del atleta es ejecución (sin PID) | ninguna | ninguna | t506 |
| FREQUENCY / SPLIT | Coach | ninguna | ninguna | t482, t490 |

Restos operativos CONTENIDOS (T515): **Temporizador de descanso** (`fatigueCost`) y los valores de visualización (RIR 2 / descanso 90 s cuando el Coach los omitió) son solo respaldo de UI: el conversor los marca (`rirDefaulted`/`restDefaulted`), un `restSeconds` o RIR de 0 escrito por el Coach se preserva (antes un descanso 0 de superserie se mostraba como 90), el RIR prescrito solo se registra en el log si lo escribió el Coach, el historial ya no guarda el RIR prescrito como observado y nada de esto se persiste como prescripción.

## Política de producto cerrada (T523)

Decisiones del director (política de producto VDSEN; **no** reglas científicas ni de Ehrenstein): **D/E → `COACH_REVIEW_REQUIRED`** (sin candidato numérico; no se reduce
carga, reps objetivo, series ni RIR); **C→E**: primera ocurrencia comparable → REST +30 s únicamente, si la misma condición persiste en la siguiente exposición
comparable → revisión del Coach; **serie representativa = última serie de trabajo ESTÁNDAR válida** (T528: se excluyen calentamiento, autofill, express, series de descenso planificadas y otras series de intensificación SOLO cuando una etiqueta explícita lo establece — nunca por bajada de carga ni por nombre; siguen siendo trabajo de entrenamiento en LOGS; sin
sustituir series faltantes), procedencia `VDSEN_PRODUCT_POLICY_LAST_STANDARD_WORKING_SET`. La guía histórica A.12 de "serie extra" es `LEGACY_REFERENCE_NON_AUTHORITATIVE` (no se
edita ni se restaura). Windows T478 es `NON_BLOCKING_TECHNICAL_PENDING`. Los tres huecos históricos (`RULE_D_E_ALTERNATIVE_NOT_DEFINED`, `RULE_C_E_PRECEDENCE_NOT_DEFINED`,
`REPRESENTATIVE_SET_NOT_DEFINED`) ya no bloquean: se conservan solo como procedencia (`PRODUCT_POLICIES[].resolves`). `SCIENCE_POLICY_UNRESOLVED` sigue disponible para una rama
futura genuinamente desconocida.

## Estado pre-activación (T508–T516)

| Eje | Estado |
|---|---|
| Autoridad operativa legada | 0 |
| Autoridad de mutación por nombre | 0 (los nombres son etiquetas; identidad = PID / ids exactos) |
| Autoridad de prescripción del atleta | 0 |
| Progresión canónica / ruta de aplicación canónica | 1 / 1 (única escritura `tx.set` de overlays y estados de ciclo de vida: `_commitLifecycle`, en el consumidor) |
| Aplicación numérica real | APAGADA (`NUMERIC_APPLY_ENABLED=false` en 4 módulos; `APPLIED` inalcanzable) |
| Ciclo de vida PENDING→APPLIED→CONSUMED/OVERRIDDEN/REVERTED/STALE (T529–T535) | READY_BEHIND_DISABLED_FLAG — `docs/APPLIED_LIFECYCLE_AUDIT.md` |
| Frontera de escritura canónica de Firestore (T536–T537) | PASS / READY en el repositorio (`docs/FIRESTORE_WRITE_BOUNDARY.md`): el atleta escribe ejecución + recibos append-only; el estado canónico solo el Coach dueño; PENDING lo materializa el Coach. **Reglas no desplegadas.** |
| Aislamiento por inquilino de Firestore (T538) | PASS / READY en el repositorio: un coach solo accede a datos privados de sus clientes; ver `docs/FIRESTORE_WRITE_BOUNDARY.md` §10. **Reglas e índice no desplegados.** |
| Prescripción efectiva (cliente) | plan base + overlay elegible; SEGURIDAD > override exacto del Coach > overlay > base (`progression-effective-prescription.js`) |
| Identidad de equipo | 39 de 41 grupos con id canónico (69 de 71 ejercicios; T517 asigna cada máquina Impulse/Matrix por `exerciseId` exacto, sin fusionar por marca); sin resolver: "Máquina" genérica y el accesorio de polea (no es implemento de carga) — `docs/EQUIPMENT_INCREMENT_INVENTORY.md` |
| Incrementos de equipo | solo valores escritos por el Coach; ninguno en el repositorio. Modelo: ejercicio > sede+equipo > equipo compartido > sin resolver, en `coaches/{uid}.equipmentIncrements` y `exercises/{id}.loadIncrement` |
| Cola de equipos del Coach | modal "Equipos" + `docs/EQUIPMENT_ACTIVATION_READINESS.md` |
| Candidato listo (sintético) | `READY_BUT_DISABLED`; con la bandera forzada en un sandbox → `EXECUTABLE` (T513) |
| Guardia de activación | 19 verificaciones independientes; `canApply` exige `guard.ok` |
| Reproducción en sombra | `docs/SHADOW_REPLAY_REPORT.md` (15 escenarios sintéticos, motivos de bloqueo) |
| Ciencia sin resolver | solo bloquea ramas D/E (`SCIENCE_POLICY_UNRESOLVED`); Reglas A y C independientes; serie representativa = supuesto global provisional |

Falta antes de activar: (1) el Coach carga incrementos reales de equipo (`docs/EQUIPMENT_DATA_REQUIRED_NEXT.md`), (2) decisión explícita del director de cambiar la bandera y activar el canario. Las decisiones D/E, C→E y serie representativa (última serie de trabajo ESTÁNDAR) están cerradas como política de producto; el runner de Windows es `NON_BLOCKING_TECHNICAL_PENDING`.

Estado detallado y verificable: `docs/AUTO_APPLY_READINESS.md`, `docs/AUTO_APPLY_ACTIVATION_CHECKLIST.md` (T522), búsqueda de fuentes `docs/PROGRESSION_SCIENCE_SOURCE_SEARCH.md` y opciones de producto `docs/PROGRESSION_PRODUCT_DECISIONS_PENDING.md` (T521).

## Guardia de activación (T513)

`verifyActivationPreconditions` re-verifica 19 hechos directamente (cliente exacto, plan activo exacto, PID exacto, exposición origen válida,
exposición destino exacta, destino no iniciado, plan sin cambios, sin override del Coach, sin conflicto de seguridad, evidencia elegible,
dirección consistente, magnitud resuelta, identidad de equipo, incremento resuelto, unidad compatible, carga físicamente realizable,
clave de idempotencia válida, contexto de transacción vigente). `canApply` exige `guard.ok` además de la bandera y de no tener bloqueos;
los tests con la bandera forzada en un sandbox garantizan que ningún hecho faltante puede saltarse la guardia.

## Matriz de preparación de aplicación (T504)

`planApplication(...).readiness` lista 12 compuertas en orden fijo: IDENTITY, FRESHNESS, TARGET_EXPOSURE, COACH_OVERRIDE, SAFETY,
EVIDENCE_COUNT, DIRECTION_CONSISTENCY, MAGNITUDE_BRANCH, EQUIPMENT_IDENTITY, EQUIPMENT_INCREMENT, UNIT, TARGET_STARTED. `readiness.state` = BLOCKED | READY_BUT_DISABLED | EXECUTABLE. La ciencia sin definir se LOCALIZA (T512): `SCIENCE_POLICY_UNRESOLVED` solo bloquea ramas D/E; las Reglas A y C no se bloquean; la serie representativa es un supuesto global provisional (`globalProvisional`). Cada compuerta es PASS / BLOCKED /
NOT_EVALUATED / NOT_APPLICABLE con códigos explícitos (`EVIDENCE_COUNT_INSUFFICIENT`, `DIRECTION_CONFLICTING`, `DIRECTION_UNCONFIRMED`,
`POLICY_BRANCH_REQUIRES_RESOLUTION` + reglas sin resolver, `UNRESOLVED_EQUIPMENT_INCREMENT`, ...). Un candidato es ejecutable solo si todas
pasan Y la bandera está activa (`executable=false` mientras `NUMERIC_APPLY_ENABLED=false`).

## Decisiones abiertas (no resueltas a propósito)

1. ~~RIR prescrito~~ — **CERRADA (T496)**: el RIR prescrito es el del Coach (`plan.rirByWeek`/sets). `getAdjustedRIR` devuelve el RIR del Coach sin cambios (sin calendario, sin +2 reactivo, sin piso de barra libre); el RIR 0 se preserva. El estado de deload sigue como aviso informativo (`_computeDeloadTriggers`). RIR observado (`rir_real`) permanece separado.
2. ~~`_maybeSuggestExtraSet`~~ — **CERRADA (T497)**: eliminado (junto con `_showAddSetSuggestion`/`addExtraSetNow`). El conteo de series es prescripción estructural (Coach o futura política estructural canónica explícita); ICS/pump/RIR observado quedan solo como evidencia registrada. (`_maybeSuggestExtraSet` ya no existe.)
3. ~~Historial por nombre~~ — **CERRADA (T498)**: con `prescriptionExerciseId`, `_getExerciseHistoryEntry` y `_getPrevWeekData` usan solo historial/logs por PID (sin fallback por nombre ni posicional). El historial por nombre (`_getExerciseHistoryEntry`) se lee solo cuando el PID genuinamente no existe (planes legados). Los rellenos exprés (sets `autoFilled`) ya no escriben en el historial.
4. ~~Motor de progresión del cliente~~ — **DEGRADADO (T500)**: `calculateProgression` sigue generando `progrec_*` solo como evidencia/compatibilidad/diagnóstico. El atleta ya no ve recomendaciones legadas (sin bloque HOY, encabezado, referencia por serie, banner add_sets/deload, historial ni filas de resumen; solo señales de fatiga INFORMATIVAS). El Coach las ve únicamente como evidencia legada colapsada; la recomendación primaria es el registro canónico shadow. `_getProgRecForExercise` queda como adaptador de compatibilidad sin consumidores de UI.
5. **Metadatos de incremento por equipo** — **CAMINO CONECTADO (T501–T503), DATOS PENDIENTES**: el repositorio no contiene ningún incremento explícito (ver `docs/EQUIPMENT_INCREMENT_INVENTORY.md`, 0 de 28 equipos). El Coach puede configurarlo por ejercicio (editor "Incr.", `loadIncrement` en `exercises/{id}`, fuente `COACH_CONFIGURED`); el dry-run resuelve `carga deseada → carga realizable` con `resolveForCandidate` o bloquea con `UNRESOLVED_EQUIPMENT_INCREMENT` / `UNIT_MISMATCH` / `DIRECTION_NOT_REALIZABLE` / `EQUIPMENT_OUT_OF_RANGE`. Sin datos configurados nada es accionable.
6. **Ciencia sin resolver (T505)** — búsqueda en `docs/CONTEXTO_GENERADOR.md`, `docs/CONTEXTO_MAESTRO.md` y `references/*`: la "double progression" (reps primero, luego carga; §8) rige la progresión hacia ARRIBA (Regla A) y no elige entre reps y carga para D/E; nada define la precedencia C/E ni qué serie representa una exposición. Quedan explícitos y NO inventados (`SCIENCE_GAPS` en la política; `readiness.activationPrerequisites`): `RULE_D_E_ALTERNATIVE_NOT_DEFINED`, `RULE_C_E_PRECEDENCE_NOT_DEFINED`, `REPRESENTATIVE_SET_NOT_DEFINED`. Deben cerrarse por decisión del director antes de activar `NUMERIC_APPLY_ENABLED`.
7. ~~`exmod_*`~~ — **CERRADA (T499)**: el atleta ya no puede redefinir series/reps objetivo/RIR prescritos (editor `showExModModal`/`saveExMod`/`clearExMod` eliminado; ningún lector de `exmod_*`). Los `exmod_*` ya guardados en `logs/{uid}` se conservan sin borrar pero no se leen. El atleta sigue registrando ejecución (carga/reps/RIR observado), notas (`exnote_`), omisiones (`exskip_`) y unidad.
8. Validación del runner de emulador en Windows: pendiente.

## T597 · Referencia individual de carga

El Coach no prescribe cargas en KG/LB. La primera carga de trabajo la registra el atleta; desde ese guardado, Cliente muestra la **última ejecución válida** del mismo `prescriptionExerciseId` como referencia editable. `EXERCISE_HISTORY.last` es la referencia operativa y `EXERCISE_HISTORY.personalBest` se conserva por separado: una PR no puede sustituir una carga de trabajo posterior más baja. Al cargar logs del plan se reconcilia ese caché por PID, y una corrección o anulación lo reconstruye. Sin evidencia válida se muestra “SIN HISTORIAL”, nunca una cifra inventada ni una carga del Coach. El Motor sigue siendo la única fuente de recomendación/progresión; con `NUMERIC_APPLY_ENABLED=false` una decisión `PENDING` no se vuelve prescripción efectiva.

## T582 · El equipamiento es información OPCIONAL (decisión del propietario)

La sobrecarga progresiva depende del rendimiento registrado en la bitácora y de las reglas VDSEN, no de conocer la máquina, su marca ni su incremento exacto. Contrato vigente:

- **LOAD sin datos de equipo:** el ejecutor de confianza ya no retiene LOAD por falta de identidad o incremento verificado. Si el equipo verificado resuelve (`RESOLVED`), se usa la carga exacta de la máquina; en cualquier otro caso (sin id, sin incremento, empate en la rejilla, límite configurado, unidad distinta, metadatos inválidos) la carga objetivo es **orientativa**: el candidato crudo de la política (última carga ejecutada × regla) ordenado a un grano genérico (0,5 KG / 1 LB). El overlay lleva `equipmentId: null`, `equipmentSnapshot.source: ADVISORY_GENERIC` y la unidad.
- **El atleta adapta y registra:** la carga realmente ejecutada en la bitácora es la evidencia de la siguiente evaluación (no la sugerida). Un aumento sugerido nunca obliga a superar la capacidad del atleta.
- **Único bloqueo de datos de LOAD que queda:** `ADVISORY_LOAD_UNAVAILABLE` (unidad desconocida, carga ejecutada no positiva o dirección desconocida); se clasifica `BLOCKED_LOAD_DATA`.
- **Sin cambios:** seguridad (dolor/SAFETY), evidencia mínima (2 exposiciones comparables), dirección consistente, decisiones del Coach, idempotencia, allowlist + canary, aislamiento por cliente y banderas OFF => cero escrituras numéricas.
- **REPS:** el Coach conserva el `repsRange` {min,max} cuando la fuente (Motor) lo declara y concuerda con las repeticiones por serie; nunca se inventa un rango para repeticiones fijas.
- **Identidad:** el historial se asocia por `prescriptionExerciseId`; `exerciseId` del catálogo es opcional y solo mejora la precisión de la carga cuando el Coach configuró incrementos.

## T584 · Volumen ≠ bloqueo, y doble progresión en el techo del rango

Dos discrepancias confirmadas con el Cliente real (T583) y su causa exacta:
1. **ICS ≥ 8.** El algoritmo del Cliente da prioridad al volumen (`add_sets`, y con ello no recomienda subir carga en esa sesión); el servidor rechazaba `add_sets` con `UNSUPPORTED_ACTION` en `assess()` antes de que la política mirase la evidencia, así que LOAD/REPS válidos quedaban fuera. **Ahora:** `add_sets` ya no rechaza; el registro queda `PENDING` y la **política** decide, con las mismas reglas, si hay un candidato LOAD/REPS (misma evidencia mínima, dirección confirmada y seguridad). Las series nunca se aplican automáticamente (siguen siendo del Coach; la recomendación sigue visible en el monitor). `deload`, `reduce_sets`, `freeze_load` y demás acciones de fatiga/estructura **siguen sin soportarse**.
2. **Techo del rango.** Con repeticiones en el techo y el esfuerzo previsto la política solo conocía "mantener", y con RIR objetivo 1 proponía un paso de REPS imposible (bloqueado). **Ahora (reps primero, luego carga; CONTEXTO_GENERADOR §8):** con el set representativo EN el techo (`reps ≥ range.max`) no hay margen de repeticiones, y la progresión pasa a LOAD con la **magnitud de la propia Regla A** (+2,5 % por punto de RIR; +2,5 % si el esfuerzo fue exactamente el prescrito, regla `DP`, solo con un rango REAL `min < max`). Sin umbrales nuevos. Con repeticiones fijas no se inventa rango: "en objetivo" sigue siendo mantener; con RIR más fácil y sin margen de reps se mueve por LOAD. Una sola sesión no basta: la dirección debe confirmarse con la exposición previa.

**Una única autoridad:** el servidor decide dimensión y magnitud; la recomendación del Cliente (`progrec`) es una compuerta y una nota para el Coach. Divergencias que se mantienen por diseño y quedan documentadas: la magnitud del Cliente (alfa por catálogo, tope en kg) difiere de la del servidor (Regla A); el Cliente deriva su techo de las series, no del `repsRange` del plan; los overlays son **por exposición**: el overlay de REPS de una exposición no se arrastra a la siguiente (la exposición siguiente parte del objetivo base del plan; con planes del Motor donde `repsTarget` = techo, la base ya es el techo).

## RIR 0 prescrito con margen (T1486, decisión del propietario, 2026-12-29)

Si el plan pide RIR 0 y el atleta reporta reps en reserva con las reps cumplidas, el objetivo se considera superado y aplica la regla A igual que con RIR 1: primero reps, y carga en el techo del rango. Los topes del permiso no cambian.
Sustituye la política anterior (rama sin definir, a revisión del Coach). Los registros antiguos con `RULE_A_TARGET_RIR_UNDEFINED` no se reescriben.
