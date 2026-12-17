# T1002 · Observación individual

El adaptador experimental exige un grant de etapa 1 y permiso exclusivo MATERIALIZE. El principal autenticado, el cliente, la revisión, el digest del plan, PID permitidos, runtime, deployment, generación y época STOP se leen en cada transacción. Numeric Apply debe estar apagado. La confirmación exige el commit original del servidor antes del fin de ventana y autoridad todavía válida. El control de pertenencia de la cohorte sigue activo.

Dos clientes sintéticos comparten la cohorte en la prueba. Sólo el sujeto nombrado en el grant puede registrar o confirmar la observación. La misma persona tampoco puede usar una observación después de STOP, revocación, cambio de plan o fin de ventana. Los registros se conservan.

W3 operativo observa el flujo de producción bajo un alcance aprobado por cohorte y ventana. La futura observación individual podría subdelimitar sujeto y PID dentro de ese marco. Para desplegarla harían falta productor de cierre verificable, integración de autenticación y reglas, registro auditable de grants y revocación, compatibilidad de cohortes cerradas y ejercicio independiente de cierre. La prueba de concepto no abre una cohorte real.

[Prueba de Firestore](../../tests/t986-t1005/observation-emulator.cjs)
