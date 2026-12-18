# Explicación de decisiones · T966

`scripts/engine-validation/explain.cjs` transforma un registro de motor en `vdsen-decision-explanation-v1`. El resultado tiene mensaje Coach, mensaje Cliente y evidencia de auditoría. Usa estados, motivos y reglas enumerados por el motor, coordenadas de fuente, destino y evidencia, revisión y magnitudes extraídas cuando existen. Un cambio propuesto incluye dimensión y valores previo, candidato y resuelto, sujetos a evidencia de la exposición declarada.

| Audiencia | Contrato |
|---|---|
| Coach | Enunciado de la acción, estado pendiente/confirmado/bloqueado y revisión cuando la regla lo exige. Los datos disponibles permiten inspeccionar la razón sin atribuir causas que la regla no conoce. |
| Cliente | Instrucción prudente basada en prescripción visible. Si falta confirmación, consultar la prescripción. |
| Auditoría | Códigos, estado procesal, evidencia de la exposición, dirección/tendencia, revisión y propuesta numérica si es trazable. Se excluyen texto libre e identificadores del cliente, plan y PID de la salida. |

La selección del ejercicio debe ocurrir en un adaptador de audiencia que ya verificó acceso al registro. El estado técnico no constituye un vínculo de autorización. Las pruebas comprueban exposición incoherente, motivo desconocido, fuga de texto infiel, mantenimiento y confirmación. La integración posterior debe usar registros autenticados y controles de acceso; la API de prueba no consulta Firestore ni pinta pantallas.

[Mapa de decisiones](ENGINE-ARCHITECTURE.md)
