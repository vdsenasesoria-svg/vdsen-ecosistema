# A3 · T986–T1005

- Rama propia `codex/t986-t1005-engine-continuity`, basada en `08f33ef2127886ce5ed6b853df26c9bed901c0a8` del PR #396, que sigue en borrador. Release Check 50041581211 y T599 50041581260 constan en PASS.
- Canónica observada `f50e4b7e1e276ff27a5048f3b5475ae6d8a75f7f`. #400 y #401 modifican App Cliente. El carril A3 trabaja fuera de pantallas, workflows y herramientas de producción.
- El comando original del simulador A2 conserva semilla, parámetros y resultados. En 1.000 escenarios se reprodujeron 480 eventos sin resolver, 4.024 cambios de dirección, 30 elegibles con una exposición y 1.000 reenvíos sin duplicados.
- Conciliación A2: 479 propuestas sin próximo slot y un incremento no realizable. De las inversiones, 3.170 cambian de dimensión y 2.710 involucran descarga. Las 30 decisiones se dividen en 15 alzas y 15 reducciones de precaución.
- A3: reconstrucción pura y persistencia experimental sólo en el emulador, con cierre sellado, generación, STOP y reintento idempotente. Suite inicial 7/7 en Firestore, T817 y T926 4/4. La simulación ampliada completó 10.080 escenarios base y evaluación reservada para siete modelos.
- Coordinación posterior: canónica `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3`; #401 se integró y #403 actualizó la procedencia. Los activos públicos consultados coinciden con `09bc416`. El run protegido 50057872858 observó 24 miembros operativos, 817 PID y tres cohortes cerradas en su readback; la consulta de los tres interruptores GitHub confirmó false.
- PR #404 abierto en borrador. #396 sigue separado. El sello ahora lee la bitácora persistida en Firestore y el ejecutor vuelve a comprobar si llegó la recomendación original. La primera validación amplia dirigida tuvo 31 casos unitarios y 29 en emulador, incluida reversión T532.
