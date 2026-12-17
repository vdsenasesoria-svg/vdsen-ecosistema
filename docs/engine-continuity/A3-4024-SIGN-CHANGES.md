# T991 · Qué midieron las 4.024 inversiones

A2 cuenta un cambio entre dos ajustes ejecutados de dirección UP/DOWN. Pueden existir mantenimientos, descansos, rechazos o ausencias entre ambos. Cada uno de los 1.000 escenarios simula un PID. Hubo 18.400 oportunidades, 16.506 evaluaciones y 8.362 ajustes direccionales. Hubo 24,38 inversiones por 100 evaluaciones.

- 2.083 DOWN→UP y 1.941 UP→DOWN. Las transiciones directas a HOLD fueron 263 desde UP y 65 desde DOWN, y 188/387 en sentido inverso.
- 3.170 cambian de dimensión. 2.710 involucran una descarga. Las categorías se pueden solapar.
- 2.432 inversiones ocurrieron en slots consecutivos, 381 atravesaron un slot sin evidencia de ejecución y cero ocurrieron sin un slot nuevo.
- Dentro de una sola dimensión hubo 809 inversiones de series y 45 de carga. Las amplitudes acumuladas de ambos deltas fueron 1.618 series y 682,5 kg. Los huecos máximos fueron 10 y 13 slots respectivamente.

Cero inversiones reutilizaron un slot. La suficiencia científica de cada inversión requiere revisar el estado individual y no admite un total causal a partir de estas trazas. La combinación de dimensiones y descargas hace inadecuado interpretar 4.024 como regresiones de carga. El simulador identifica sustituciones sin evidencia del PID y su relación temporal con inversiones. Un movimiento sintético de rendimiento no identifica por sí solo una causa fisiológica.

`node scripts/engine-continuity/longitudinal.cjs audit`
