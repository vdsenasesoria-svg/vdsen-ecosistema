# T958–T961 · Progresión, fatiga, volumen y microciclos

## Casos reproducidos

| Defecto | Reproducción en el SHA inicial | Corrección y evidencia |
|---|---|---|
| Una recomendación para el día 0 podía calcularse con el día 4 | Con día 2 como siguiente objetivo y día 4 ya registrado por entrenamiento fuera de orden, el motor tomó el rendimiento del día 4 para la recomendación del día 0. | Acoté las series usadas por magnitud y volumen estructural al slot fuente o anteriores. La prueba verifica igualdad de la magnitud original y tardía. |
| Una exposición con KG y LB se consideraba comparable | La unidad salía de la última serie y las demás entraban juntas al cálculo. Excluir la exposición más reciente sin más permitía decidir con el peso previo. | La exposición mixta se excluye y no puede sustituirse por una anterior cuando es la última exposición real. Una nueva exposición homogénea restablece la evaluación. |

Las dos reproducciones fallaron antes del cambio. [Pruebas RED/GREEN](../../tests/t956-t968/causal.test.js)

El Release Check inicial detectó un cambio en la matriz de aplicación. El bloqueo de la política por unidades mezcladas ocurre antes de llegar al resolutor de equipo. El consumidor conserva ese motivo explícito y marca la compuerta UNIT como BLOCKED. T504.7 exige el mismo resultado con su fixture original. [Matriz T504](../../tests/t504-readiness-matrix.test.js)

## Matriz ejecutada

| Tarea | Cobertura ejecutada | Cobertura pendiente |
|---|---|---|
| T958 | Techo, déficit, mantenimiento, series desiguales, RIR más alto o bajo, pérdida persistente, unidades, rejilla de cargas, peso corporal, asistencia negativa, carga externa positiva, calentamiento, intensificación y series sin completar. T758 aporta historial independiente de variante y autorización. | Cambios de máquina dentro del mismo PID, asimetría unilateral, técnicas discontinuas y máximos por equipo. T873 permite un aumento con la última serie favorable y una exposición. Cualquier política que exija consistencia adicional requiere revisión del Coach. |
| T959 | Señales de sueño, post-sesión parcial/auto-cerrada, dos señales de fatiga, ausencia, dolor y veto de recuperación. El deload gana precedencia y produce una sola candidatura. | Enfermedad, regreso tras pausa, señales local/sistémica concurrentes y dos entrenamientos cercanos requieren entradas explícitas. El motor carece de clasificación clínica. |
| T960 | Prototipo aislado contabiliza volumen prescrito y realizado. Aplica directas 1, indirectas 0.5, estabilización 0, y compara ponderación indirecta 0, 0.5 y 1. Deduplica sets con identidad estable y retiene conteo de conflictos. Excluye segmentos intensificados etiquetados del conteo experimental. | Los proveedores de evidencia deben definir la identidad de un set unilateral, la relación entre segmentos y series, y cómo agrupar superseries. La función canónica `weeklyVolume` usa un proxy mixto y conserva su contrato. |
| T961 | Calendario de las siete topologías, 3–7 slots por semana, salto al próximo microciclo, última semana y día posterior registrado fuera de orden. El slot prescrito se conserva con distintos offsets y cambios de mes/año en la entrada del motor. | Quedan zonas horarias con cambio horario del dispositivo, descansos desplazados, semanas omitidas y la transición deload/mesociclo en emulador. |

[Pruebas dirigidas](../../tests/t956-t968/progression.test.js) · [Comparador experimental de volumen](../../scripts/engine-validation/volume.cjs)

El límite causal usa coordenadas de la bitácora. Una fuente sin su log propio aún puede evaluarse con historial anterior. Sigue pendiente decidir el criterio para secuencias en las que un slot anterior se guarda después de la recomendación y para señales mensuales o semanales introducidas a destiempo. Los registros históricos se conservan.
