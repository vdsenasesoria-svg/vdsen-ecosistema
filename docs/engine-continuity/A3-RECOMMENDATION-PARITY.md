# T987/T988 · Paridad de recomendación

En App Cliente, `calculateProgression` depende de la vista activa, selección interna del plan, catálogo, historial, estado de motor, RIR por semana y medias de series. La política del servidor se basa en la última serie estándar, la identidad canónica y sus reglas estructurales. Los dos algoritmos tienen diferencias de decisión por diseño. En T599-R, un `maintain` de Cliente puede generar REST por regla C del servidor si la última serie incumple el objetivo con el RIR previsto. Con el RIR ausente corresponde revisión por E. El ensayo diferencial no interpreta esas dos decisiones como magnitudes intercambiables.

La prueba de paridad carga el mismo módulo UMD experimental en un contexto JavaScript de navegador y en Node. Compara el JSON completo con la misma entrada, incluyendo versión, unidad, PID, revisión, coordenadas, motivos, dimensiones y destino. El evaluador usa las funciones canónicas sin copiar las tablas. La función de simulación A2 reutiliza la misma política de magnitud con un generador sintético y otra retroalimentación. Sus métricas no constituyen paridad de un flujo real.

| Comparación | Resultado |
|---|---|
| Módulo experimental navegador/servidor con la misma evidencia congelada | Identidad y decisión iguales |
| Recuperación y evaluación del snapshot | Igual política de magnitud y precedencia estructural, con origen identificado |
| Navegador productivo histórico frente a recuperación | Paridad plena pendiente. Excluir dependencias del DOM y capturar prescripción efectiva antes de comparar la misma versión |
| Decisión de simulador con retroalimentación | Ejercicio del mismo núcleo. Es preciso comparar en modo de entradas congeladas para atribuir diferencias a la política |

Las diferencias de tiempo de confirmación son de procedencia. Las diferencias de regla, magnitud, destino, identidad o unidad requieren revisión antes de cualquier efecto.

`node --test tests/t986-engine-recovery.test.js`
