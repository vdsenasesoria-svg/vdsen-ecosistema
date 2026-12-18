# T993/T996 · Última serie y magnitud

La política vigente elige la última serie estándar en orden de prescripción. Repeticiones `13,10,8` frente a objetivo 10 dan 0,8 con última y 1,3 con mejor. `8,8,12` da 1,2 con última y 0,8 con mediana. Con las tres series objetivo, todas coinciden. `compareSeries` calcula además cumplimiento integral con RIR, ponderación de slots y pérdida dentro de la sesión.

| Situación | Lectura experimental |
|---|---|
| Pérdida esperada, descanso menor o final al fallo | Mostrar pérdida y RIR por serie. La última sola puede sobreponderar esfuerzo local. El descanso real ausente se declara. |
| Última serie interrumpida, dropset o rest-pause | Excluir una serie no comparable etiquetada. Si queda incompleta una exposición requerida, devolver revisión. |
| Top set, back-off, descarga y pesos distintos | Comparar cumplimiento por objetivo y por tipo de serie. Una media de cargas de tipos distintos no representa un objetivo. |
| Editada tras cerrar | Congelar evidencia por cierre, conservar registro corregido como otra evidencia, y revisar si se intenta cambiar la decisión emitida. |
| Saltos, discos, poleas, lado, lastre y asistencia | El resolutor usa rejilla y unidad verificadas. La equivalencia por lado, cambio de máquina o asistencia no se infiere. |

Se conservan las barreras de mezcla de unidad y carga histórica. La recuperación v1 admite sólo fuerza ordinaria en la unidad declarada. Las perspectivas mejor/mediana sirven para comparar; ninguna sustituye la prescripción vigente. Pendiente validar reposo real, técnica, asistencia, máquina y contexto unilateral.

`node --test tests/t990-engine-experiments.test.js`
