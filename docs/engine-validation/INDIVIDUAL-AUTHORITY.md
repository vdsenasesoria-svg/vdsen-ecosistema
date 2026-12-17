# Autoridad individual · T965

El evaluador aislado `scripts/engine-validation/individual-authority.cjs` reutiliza la decisión de `scripts/pilot/authority-grant.cjs`. Exige contexto local de emulador y proyecto demo, sujeto único en el carril sintético, identidad de grant, plan/revisión, objetivo, deployment, unidad y PID. El contrato base comprueba runtime, generación, ventana, revocación, STOP y clave de solicitud. Los límites delimitan magnitud por dimensión; una segunda mutación para el mismo PID y dimensión se rechaza. La API ofrece una huella determinista a quien deba persistir el ledger.

| Etapa | Acción mínima | Evidencia |
|---|---|---|
| 0 | EVALUATE. Datos sintéticos, cero deltas | Rechazo de cambios en el evaluador |
| 1 | MATERIALIZE. Grant independiente y evidencia vigente | Prueba aislada de autorización y materialización sin deltas |
| 2 | APPLY_NUMERIC. Una propuesta acotada, por plan, PID, unidad y objetivo | Decisión pura permitida/denegada. T817 ejerce aplicación reversible mediante el contrato existente, en carril separado |
| 3 | CONSUME. APPLIED confirmado, época, runtime y siguiente exposición coincidentes | Confirmación incompleta, tardía o con otro delta denegada; T817 acredita el consumo canónico separado |
| 4 | CONTINUE. Precondiciones vigentes y evidencia de continuidad | Evaluador aislado exige continuidad. Auditoría longitudinal de operación autorizada pendiente |

Los fixtures de etapas 2–4 no están conectados a rutas ni jobs de producción. Una futura integración tendría que resolver autenticación de quién emite el grant y la continuidad, persistencia de la huella con lease y exclusión mutua, validez del registro de confirmación obtenido del servidor, idempotencia de la mutación con recibo exclusivo, revocación y prueba de rollback. Los indicadores de un contexto sintético nunca dan autoridad para poblar un grant real. La presencia comercial o un plan activo no conceden autoridad.

[Contrato temporal](AUTHORITY-MATRIX.md) · [Fases de avance](AUTONOMY-ROADMAP.md)
