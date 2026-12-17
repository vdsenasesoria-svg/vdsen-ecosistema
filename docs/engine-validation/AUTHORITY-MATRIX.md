# Matriz de autoridad temporal · T964

La autoridad operativa se vincula a la cohorte y a su generación, al plan/revisión, a los PID, al runtime y al STOP de la operación. La ventana es semiabierta [inicio, término). Existe un margen de admisión cerca del cierre y, además, un commit real puede quedar después del término. La evidencia del servidor decide si esa escritura se puede usar. La confirmación de una materialización y la autorización de la siguiente aplicación o consumo son comprobaciones independientes.

| Condición | Decisión esperada | Evidencia |
|---|---|---|
| Antes del inicio | Denegar | T909, T965 |
| Inicio exacto | Admitir bajo los demás controles | T909, T965 |
| Fin exacto o vencido | Denegar | T909, T965 |
| Cerca del fin | Aplicar margen de admisión cuando la ruta lo exige | T909, T926 |
| Commit posterior al término tras admisión | Preservar evidencia, excluir de PENDING efectivo y no permitir overlay | T926 emulador |
| Runtime, deployment o revisión diferentes | Denegar la autoridad individual | T965 |
| stopEpoch, generación o PID fuera de contrato | Denegar | T909, T965 |
| STOP, cierre persistido o autorización revocada | Denegar | T909, T915, T917 y T965; T906/T916 en emulador para STOP concurrente y cierre persistido |
| Duplicado, nuevo proceso o acuse perdido | Reutilizar identidad/evidencia de la operación y sus resultados | T817, T906 y T926 emulador |
| Ventana anterior contra sucesora | La evidencia anterior conserva identidad y vigencia propias | T909, T965 y revisión del ledger |
| Restauración | Requiere prueba de pertenencia, identidad del runtime y procedencia de una transición protegida | Diseño y pruebas unitarias T910; restauración productiva fuera del ejercicio |

Las pruebas de la tabla mezclan pruebas puras y eventos persistidos en emulador, identificados por separado. El control de autorización vigente conserva la última palabra cuando una ventanilla se cierra después de materializar. Todavía se requiere evidencia de proceso completo en W3 y prueba de revocación en cualquier futuro ejecutor individual conectado.

[Persistencia](PERSISTENCE-REPORT.md) · [Autoridad individual](INDIVIDUAL-AUTHORITY.md)
