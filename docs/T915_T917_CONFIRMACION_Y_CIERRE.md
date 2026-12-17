# Confirmación verificable, cierre persistido y autoridad aislada (T915–T917)

## Escritura confirmada frente a efecto utilizable
Firestore no permite exigir que una transacción confirme antes de una hora. La comprobación previa a escribir
(`api/_stopControl.js`, margen de 5 s) reduce el riesgo, no lo elimina.

En el modelo de autoridad (staging, no conectado a producción) una aplicación escribe además un sello cuyo instante
de creación lo asigna la base. `confirm()` juzga sobre ese dato:

| Situación | Resultado |
|---|---|
| Confirmada dentro de la ventana, autoridad no revocada | CONFIRMED (utilizable) |
| Confirmada al terminar la ventana o después | VOID (escrita, nunca utilizable) |
| Revocada antes de confirmar | VOID |
| STOP de emergencia | retenida, se puede reevaluar |
| STOP escrito porque la ventana terminó | no invalida lo confirmado dentro |
| Respuesta perdida o reinicio | `pending()` + `confirm()`; no se aplica dos veces |

Las recomendaciones materializadas bajo una ventana ya llevan el instante del servidor (T926): ver
`T926_T939_CONFIRMACION_CIERRE_Y_ETAPAS.md`. El sello de aplicación descrito arriba sigue solo en staging.

## Cierre
1. **Efectivo**: por la hora, sin que nadie actúe.
2. **Persistido**: `close-window-stop` en el carril protegido espera el fin y escribe STOP; también lo escribe el
   ejecutor en la siguiente solicitud autenticada. Se da por hecho solo tras releer el documento.
3. Cerrar cohortes, restaurar vigencia y auditar siguen siendo pasos propios.

`close-window-stop` se lanza al abrir la ventana con `expires_at` igual al fin de la ventana y
`pilot_uid=FLEET:CONTROL-PLANE`. Solo puede cerrar.

## Testigo de la cabeza del registro
`scripts/pilot/authority-witness-logging.cjs` publica la cabeza en Cloud Logging. Detecta un historial restaurado a
una copia anterior y falla cerrado si no puede leerse. Retención: la del depósito de registros (30 días por defecto).
