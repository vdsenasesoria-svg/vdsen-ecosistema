# T1004/T1005 · Integración

El PR #396 conserva exactamente `08f33ef2127886ce5ed6b853df26c9bed901c0a8`, en borrador. Sus tres módulos compartidos limitan causalidad del log, impiden mezclar unidades y propagan UNIT_MISMATCH. El diff preserva contratos persistidos y no requiere migración. Se volvió a comprobar el árbol de integración con canónica y se contrastaron archivos visibles de #400 y #401. La rama de Antigravity toca la interfaz y el historial de Claude toca App Cliente. El paquete A3 añade módulos aislados, ganchos en simulación y diagnóstico de pruebas de navegador; los HTML y workflows permanecen fuera de su diff propio.

El incidente inicial REST2 tuvo regla E por falta de RIR y no se reprodujo en A/B de A2. La causa de la ausencia sigue indeterminada. El artefacto T599-R ahora captura una serie sintética en cuatro fronteras: control UI tras selección, control antes de guardar y persistencia en raíz y mesociclo. La señal de reemplazo de nodo permite distinguir evento UI, asincronía, espejo de bitácora y fallo posterior de política. El fixture y sus aserciones se conservan.

Orden recomendado. Primero revisión e integración independiente de A2. Después revalidar o retargetear A3 contra esa entrega y la canónica del momento. Resolver cualquier conflicto de productor de cierre con los responsables de App Cliente. Las alternativas científicas permanecen experimentales. Integrar código no concede despliegue, W3 ni piloto. Para publicación posterior se requiere transferencia explícita, CI acreditada, procedencia protegida y autorización específica.

[PR A2](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/pull/396) · [Continuidad](A3-ENGINE-RECOVERY.md) · [Aceptación](A3-NUMERIC-PILOT-READINESS.md)
