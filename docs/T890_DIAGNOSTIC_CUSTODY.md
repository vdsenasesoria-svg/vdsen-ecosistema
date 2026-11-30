# T890 — custodia y límites del diagnóstico

El repositorio es público. Los artefactos ordinarios de Actions no constituyen un canal cuya restricción al propietario haya sido acreditada para identificadores de clientes, planes y PID. El diagnóstico queda deliberadamente bloqueado antes de obtener credenciales y su acción no publica artefactos. No habilitarlo hasta aprobar una vía de custodia privada y su control de acceso y retención, sin ampliar IAM ni exponer secretos.

La cobertura `PARTIAL` identifica ausencia de cliente, incompatibilidad de coach, plan ausente, extracción incompleta o evidencia histórica insuficiente. `COMPLETE` describe únicamente la comparación de los miembros retenidos; no demuestra la legitimidad ni causa del cambio. La causa permanece `UNKNOWN`.

El código de Coach puede registrar `clients/{clientId}/plan_activations/{activationId}` cuando la activación autoritativa está habilitada y crear `plans_backup/{previousId}__replaced_by__{newId}` en ciertas sustituciones. Esas rutas no prueban por sí solas una edición de PID ni su legitimidad, y su existencia para este caso no está comprobada. El diagnóstico actual no las consulta. Un registro ausente o sin vinculación suficiente no acredita pérdida ni cambio legítimo.
