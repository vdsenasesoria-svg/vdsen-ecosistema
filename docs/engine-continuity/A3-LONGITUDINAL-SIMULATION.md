# T999 · Simulación ampliada

`node scripts/engine-continuity/longitudinal.cjs experiment`

A2 conserva los resultados originales con el comando `node scripts/engine-validation/simulate.cjs 20 956`. El motor y sus constantes permanecen fijos. Los ganchos opcionales observan resultados y permiten ensayar otras admisiones sobre la misma función.

La versión ampliada evaluó 10.080 escenarios base de desarrollo, 10 perfiles y 1–3 exposiciones por semana en 4, 6, 8, 12, 16 y 24 semanas. Se usaron semillas desde 986. Cada variante utiliza una muestra de desarrollo y el mismo holdout independiente desde 100986, 1.800 escenarios por variante. El simulador introduce una pérdida de capacidad sintética a medio bloque. Ni la pérdida sintética ni las medidas de respuesta acreditan eficacia en personas.

| Modelo | Alzas | Bajas | Inversiones | Sin resolver | Caída atendida en el primer slot |
|---|---:|---:|---:|---:|---:|
| A2 | 9168 | 7487 | 8314 | 915 | 309 |
| Histéresis | 7621 | 7435 | 6620 | 984 | 302 |
| Exposiciones sucesivas | 4844 | 7280 | 4519 | 1050 | 295 |
| Media | 6796 | 7399 | 5946 | 1030 | 304 |
| Mediana | 6875 | 7397 | 6184 | 1036 | 304 |
| Ponderación por calidad | 6821 | 7401 | 5988 | 1030 | 304 |
| Combinada | 4055 | 7242 | 3733 | 1141 | 295 |

La combinada minimizó inversiones a costa de alzas y más estados sin resolver. La histéresis ofrece un recorte más moderado. Todas protegen las reducciones de seguridad al tomar cada decisión; el feedback posterior cambia cuántas aparecen. Ninguna se recomienda para activación con evidencia sintética sola.

En los 10.080 escenarios base hubo 210.881 evaluaciones, 24.319 ausencias/sustituciones sin evidencia, 10.072 reenvíos posibles y cero duplicados o ajustes sin regla. Ocho escenarios carecieron de una exposición apta anterior al último slot para reenvío. No hubo autorizaciones ni escrituras reales. El modelo representa sustituciones como discontinuidad de evidencia. No simula equivalencia de máquinas ni latencia de red; esos límites se revisan mediante pruebas separadas.
