# Persistencia e idempotencia · T963

La bitácora de mesociclo conserva los registros del plan; la raíz sirve como proyección de App Cliente. La escritura del primer destino y la propagación de la raíz se pueden separar temporalmente. La actualización de raíz revalida el plan antes de escribir, por lo que una operación diferida puede quedar solamente en el mesociclo correcto. El motor opera con estado de decisión y overlay persistidos y verifica la identidad de su exposición.

| Escenario | Evidencia dirigida | Resultado |
|---|---|---|
| Peticiones repetidas y disparo concurrente | T817 en Firestore Emulator | El ciclo termina en CONSUMED una vez. Solicitudes posteriores escriben cero aplicaciones. |
| Respuesta perdida, nuevo proceso y reintento | T926 en Firestore Emulator | Se conserva la identidad de decisión y el instante original del servidor. El reintento devuelve NO_CHANGE. |
| Confirmación tardía | T926 en Firestore Emulator | La escritura tardía conserva su evidencia, queda STALE y produce cero overlays. |
| Dos dispositivos, activo reemplazado y operación diferida entre raíz y mesociclo | T891 en Firestore Emulator | El dispositivo anterior no reetiqueta la raíz del plan nuevo. El historial anterior continúa en su propio mesociclo. |
| Offline/reconexión, cambios de plan y clausura de sesión | ICS8 y T891 en Firestore Emulator | Reenvío cercado y registro histórico preservado en los caminos ejercitados. |
| Petición previa pendiente y revisión de autoridad | T909/T915/T917 unitarias | Revisión y STOP se verifican antes de reconocer autorización. |
| Ocho reservas concurrentes, dos instancias del ledger, cuatro ejecutores y STOP concurrente | T906 en Firestore Emulator | Una reserva y una aplicación. Una operación que vuelve a leer tras STOP no aplica. |
| Commit admitido que cruza el fin de ventana y cierre persistido | T915/T916 en Firestore Emulator | El recibo tardío queda inutilizable. El proceso de cierre protegido persiste STOP y eleva la época. |
| Grant individual, doble ejecución y cambio de revisión tras reservar | T965 en Firestore Emulator | Un efecto sintético, confirmación del servidor y denegación al releer STOP. Ante cambio de revisión se conserva el aborto histórico y no se escribe el efecto. |
| Cierre antes de persistir la recomendación | T956 synthetic con el motor real | Sin progrec persistido el trigger/sweep no puede materializar desde las series disponibles. |

La fixture conectada al emulador simula respuestas perdidas y dispositivos. Un doble clic físico, terminación del navegador entre acknowledgements, corte de energía y orden arbitrario de todos los eventos quedan pendientes de una prueba de navegador con fallos inyectados. Verificar convergencia entre raíz y mesociclo tras esos cortes sin sustituir deliberadamente ningún registro anterior.

[Mapa del flujo](ENGINE-ARCHITECTURE.md) · [Herramienta de aceptación](ENGINE-ACCEPTANCE.md)
