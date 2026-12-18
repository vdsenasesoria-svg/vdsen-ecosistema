# VDSEN · T1000–T1020

- Rama de trabajo `codex/t1000-engine-overnight-hardening`.
- Base canónica verificada `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3`.
- PR #396 antes de sincronizar `08f33ef2127886ce5ed6b853df26c9bed901c0a8`. Merge normal de canónica `c3a60219c1dc1d90fd97ed86b94d072c2f6f8077`.
- B1 implementado. 74 casos de frontera y 573 pruebas focalizadas anteriores en verde. Validación de la base aislada en curso.
- B2 implementado. 6,144 casos generativos con semilla `1566445573`, regresiones de ciclo sombra y 1,127 pruebas focalizadas en verde.
- #396 sincronizado por fast-forward remoto al merge `c3a60219`, con 3,127 PASS, 0 FAIL y un SKIP de Windows. Críticas más T956–T968, 316 PASS.
- B3 implementado. Simulación de 120 atletas, 24 semanas y 13,497 sesiones ejecutadas. Reproducción del exceso de descarga por redondeo y comprobación de igualdad de decisiones al reutilizar la selección de series.
- B4 implementado. 35 casos dorados, paridad en VM, bloqueo de escritura OFF y regresión de identidad de variante. La ronda completa corrigió dos incompatibilidades de T523 y T849B.
- Compuerta final y referencias de GitHub se verifican sobre el commit de B4. Comandos y métricas en `docs/engine-validation/CODEX-OVERNIGHT-REPORT.md`.
- Alcance sintético en Node. Autorización productiva y W3 fuera del alcance.
