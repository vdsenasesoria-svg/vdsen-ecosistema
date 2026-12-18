# T962 · Simulación longitudinal

```sh
node scripts/engine-validation/simulate.cjs 20 956
```

Ejecuta **1.000 escenarios** con 10 perfiles, 5 duraciones (4, 6, 8, 12 y 16 semanas) y 20 semillas consecutivas desde 956. Dos oportunidades de exposición por semana para un PID. Reutiliza la política canónica de magnitud, la política estructural que ésta invoca y el resolutor de equipo. Los perfiles varían rendimiento, descanso, carga de fatiga, adherencia, sustituciones, prioridad o prescripción según corresponda. Las sustituciones frecuentes se modelan como evidencia excluida para el PID original. T758 prueba la ruta de la identidad autorizada por separado.

| Métrica | Resultado |
|---|---:|
| Carga sube / baja | 789 / 515 |
| Repeticiones suben / bajan | 262 / 0 |
| Series suben / bajan | 3861 / 715 |
| Descanso / mantenimiento | 23 / 1213 |
| Descargas sintéticas | 2220 |
| Rechazadas / sin resolver | 6428 / 480 |
| Sin exposición registrada | 1894 |
| Elegibles sin exposición previa comparable | 30 |
| Cambios de signo entre ajustes direccionales | 4024 |
| Máxima racha de aumentos | 7 |
| Resultados con más de una candidatura | 0 |
| Reintentos de materialización / registros nuevos por reintento | 1000 / 0 |
| Máximos finales en el modelo | 150 kg / 5 series |

Las oscilaciones cuentan un cambio entre ajustes UP y DOWN, incluso con mantenimientos intermedios. Es una señal para comparar políticas ante recuperación irregular. Al aplicar retroalimentación sintética, los descansos, las series, las reps y las cargas resolubles se incorporan al siguiente paso. En una descarga compuesta sólo se simula el componente de series. La carga tiene rejilla y techo artificiales, por lo que el máximo observado no establece un límite general del motor. Una prueba independiente de cada escenario reenvía la primera recomendación en el materializador sin introducir retroalimentación adicional. El flujo no simula personas reales, aprobación, red o Firestore.
