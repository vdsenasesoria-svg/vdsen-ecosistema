# T986/T989/T1001 · Recuperación de una exposición

El navegador ejecuta `calculateProgression` antes de `_confirmSessionDone`. Si el cálculo falla, puede persistir `done_W_D` y `postsession_W_D` sin `progrec_W_D`. Si cierra antes del commit, el servidor puede encontrar series sin cierre. El backend actual materializa a partir de `progrec`.

El prototipo puro `reconstruct.cjs` admite un cierre sellado `vdsen-recovery-observation-v1`. El emulador demuestra un productor servidor que lee el logbook persistido y sella en transacción revisión, hash del plan, instante de cierre y hash de series y señales elegibles. Un trabajador posterior relee identidad, estado operativo y autorización. Usa los slots y los tiempos hasta el cierre y conserva la siguiente exposición del PID. Al encontrar una recomendación existente, incluida una lista vacía que llegó tras el sello, la conserva. Escribe una observación identificada por cliente, plan, revisión, semana y día. Por diseño no escribe `progrec`, overlays, aplicación ni prescripción. La confirmación tiene la hora del commit de Firestore.

| Entrada | Fuente y tratamiento |
|---|---|
| Identidad, revisión, objetivo, PID y semana/día | Plan y revisión vigentes vinculados al cierre. Una revisión anterior conserva historial; queda fuera de la decisión vigente. |
| Carga, reps, RIR real, unidad, RIR objetivo y descanso | Series ejecutadas de identidad exacta y prescripción del mismo slot. Valores ausentes, mezcla KG/LB o sets incompletos generan revisión. El descanso observado suele faltar, por lo que la regla C sólo usa el descanso prescrito. |
| Historial y check-in | Snapshot limitado al cierre. Check-ins sin tiempo de registro quedan fuera. La revisión y la unidad siguen pasando los filtros canónicos. |
| Cierre | Marcador real `done` con tiempo, post-sesión coherente y registro autenticado. Auto-cierre, historial reconstruido, dolor, sincronización incierta o evidencia de variante llevan a espera o revisión. |
| Contratos excluidos de v1 | Sustitución, técnicas, series efectivas de overlays y cambios de máquina; exigen un snapshot de la prescripción efectiva y metadatos adicionales. |

## Matriz de interrupción

| Punto | Qué puede sobrevivir | Recuperación permitida |
|---|---|---|
| 1 antes de registrar y 2 tras guardado local | Sólo estado local o nada | Esperar a sincronizar. El servidor no infiere una serie. |
| 3 guardado remoto, 4 antes y 5 después de cerrar ejercicio | Series parciales o un ejercicio completo | Aún hace falta el cierre de sesión. |
| 6 antes y 7 después del cierre | Antes puede faltar el snapshot y después el cierre sellado basta | Releer las series preservadas. Autocierre o registro parcial requiere revisión. |
| 8 antes de `progrec` | Cierre y evidencia | Reconstruir observación si pertenece a la ventana. |
| 9 `progrec` persistida y 10 antes de materializar | Original en bitácora | Respetar el original y dejar su ruta canónica. |
| 11 inicio, 12 respuesta perdida, 13 confirmación | Cierre y quizá observación | Transacción, ID estable y confirmación independiente. Una segunda instancia puede comprobar lo escrito. |
| 14 plan reemplazado y 15 revocación | Historial anterior | Denegar la observación operativa y conservar datos. |

El corte de navegador se ensaya desacoplando el productor y reconstruyendo en otro proceso lógico. El escenario de dispositivos y sincronización usa emulador. Ventanas y RIR se prueban también en navegador de la CI heredada. Un corte físico exacto entre acciones de DOM y commit requiere instrumentación adicional.

El ensayo de desfase reprodujo que un reloj de trabajador adelantado podía bloquear un cierre válido cuando se usaba para fecharlo. El sello toma el tiempo de actualización de la bitácora asignado por Firestore. El orden entre esa versión y el commit del sello se verifica con horas de la misma base de datos. La vigencia, STOP y revocación se siguen releyendo antes de registrar o confirmar.

**Modelo de integración propuesto.** Evento de cierre versionado más barrido idempotente y procesamiento diferido. El barrido puede recuperar un acuse perdido. Reconciliar al reabrir puede ayudar al cliente offline, con latencia dependiente del regreso. Una cola externa aumenta infraestructura y seguimiento sin resolver por sí sola la autenticidad del cierre. El prototipo usa sólo Firestore Emulator y mantiene aislado el futuro productor real.

[Evaluador puro](../../scripts/engine-continuity/reconstruct.cjs) · [Adaptador de emulador](../../scripts/engine-continuity/observation.cjs)
