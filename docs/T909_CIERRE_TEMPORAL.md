# Cierre temporal del motor (T909)

## Instante que decide
Una escritura es legítima si, dentro de su transacción y después de todas sus lecturas, el reloj del servidor todavía está antes de cada límite
vigente (liberación, cerca numérica, lista de liberación, ventana de cohorte). Una liberación ligada a una operación deja de admitir escrituras nuevas
5 segundos antes de su fin, para que la confirmación caiga dentro. Si no, la transacción devuelve `WINDOW_CLOSED_BEFORE_COMMIT` sin escribir.

Límite conocido: Firestore no permite condicionar la confirmación a la hora. Una confirmación que tardara más que ese margen quedaría registrada después
del fin; se detecta comparando la hora de actualización de los documentos con el fin de la ventana al auditar.

## Alcance de una liberación
- Con alcance (`releaseScope`): cohorte, operación, época de STOP, inicio y fin (máximo 24 h). Sin cohorte, o con otra, está cerrada.
- Además la ventana registrada de esa cohorte debe coincidir en operación y fechas.
- Sin alcance: liberación permanente emitida por el flujo protegido; su contrato no cambió.

## Dos cierres distintos
- **Efectivo:** al vencer, ninguna escritura nueva pasa aunque el documento STOP siga diciendo liberado.
- **Operativo:** el documento STOP vuelve a detenido. El ejecutor lo escribe (época + 1, `RELEASE_WINDOW_LAPSED`) en la siguiente solicitud o barrido
  autenticado que reciba después del vencimiento. Con el Scheduler en pausa y sin tráfico, esa escritura puede no ocurrir: hasta leer el documento no se
  puede afirmar que STOP fue reactivado. El cierre por el flujo protegido sigue siendo el paso de cierre de toda ventana.

## Pruebas
`tests/t909-temporal-matrix.test.js` (antes de abrir, al abrir, dentro, en el fin, después, inicio antes y proceso después, revocación, época,
generación, runtime, reinicio y reintento).
