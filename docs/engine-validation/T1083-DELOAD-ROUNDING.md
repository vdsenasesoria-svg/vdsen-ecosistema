# T1083 · Redondeo de la carga en la descarga (deload)

Estado: **auditoría y propuesta**. El comportamiento publicado NO cambia. Pruebas: `tests/t1083-deload-rounding-audit.test.js` (7/7).

## Qué hace hoy la regla S-DELOAD
Con 2 o más señales de fatiga: series = max(1, round(n/2)) y carga objetivo = carga × 0.90, expresada en la rejilla
genérica de visualización (0.5 kg o 1 lb, sin depender del equipo). Desde #414 el redondeo va **hacia la carga actual**
(`ceil`); antes era al más cercano (`round`).

## Distinciones
| Tema | Tipo | Conclusión |
|---|---|---|
| Que el resultado sea menor que la carga actual y no nulo | integridad matemática | ya garantizado: si la rejilla no puede bajar, no se emite componente de carga (solo series) |
| Dirección del redondeo (más cercano vs hacia la carga actual) | **metodología** | no se cambia; propuesta abajo |
| Rejilla del equipo (incremento real de máquina, mancuerna, barra, lastre, unilateral) | alcance | el componente de carga de la descarga es informativo: la descarga no se aplica numéricamente (dimensión DELOAD no autorizada) y no pasa por el resolutor de equipo. No se inventa equivalencia entre equipo y rejilla genérica |

## Comparación (600 cargas de 0.5 a 300 kg, 660 de 1 a 660 lb)
| | Más cercano | Hacia la carga actual (publicado) |
|---|---|---|
| Cargas en que la bajada real supera el 10 % pedido | 240 de 600 (KG), 264 de 660 (LB) | 0 |
| Error medio absoluto respecto al 10 % (puntos de % de la carga) | 0.28 (KG), 0.26 (LB) | 0.45 (KG), 0.41 (LB) |
| Cargas sin movimiento representable | 5 | 9 (cargas muy ligeras; se omite el componente de carga) |

Ejemplos (carga → objetivo; % real):
| Carga | Más cercano | Hacia la actual | Ideal ×0.90 |
|---|---|---|---|
| 5 kg | 4.5 (−10.0 %) | 4.5 (−10.0 %) | 4.5 |
| 6 kg | 5.5 (−8.3 %) | 5.5 (−8.3 %) | 5.4 |
| **9 kg** | **8.0 (−11.1 %)** | **8.5 (−5.6 %)** | 8.1 |
| 20 kg | 18.0 | 18.0 | 18.0 |
| 100 kg | 90.0 | 90.0 | 90.0 |
| 25 lb | 23 (−8.0 %) | 23 (−8.0 %) | 22.5 |
| 135 lb | 122 (−9.6 %) | 122 (−9.6 %) | 121.5 |

Acumulado en tres descargas sucesivas desde 60 kg (ideal 54 → 48.6 → 43.74): más cercano 54 → 48.5 → 43.5;
hacia la actual 54 → 49 → 44.5. Cada dirección deriva hacia un lado, nunca más de una rejilla por paso.

## Lectura
- En cargas ≥ 20 kg ambas estrategias coinciden casi siempre; la diferencia vive en cargas ligeras (aislamientos, laterales, curl).
- "Más cercano" minimiza el error pero puede bajar más de lo configurado; "hacia la actual" nunca baja más del 10 %, a costa de quedarse corto hasta una rejilla (en 9 kg, 5.6 % en vez de 10 %).
- Ninguna es un defecto matemático. Es una decisión sobre qué error prefiere la metodología.

## Propuesta para revisión del Coach (sin implementar)
1. Mantener "hacia la actual" (conservador, sin cambio de producción), **o**
2. Volver a "más cercano" con tope: bajar al más cercano pero nunca por debajo de ×0.90 menos media rejilla, o
3. Usar la rejilla real del equipo cuando exista (cuando la descarga pase a poder aplicarse numéricamente).
La opción 1 queda vigente hasta decisión. Con STOP activo y Numeric Apply apagado ninguna opción tiene efecto en clientes.
