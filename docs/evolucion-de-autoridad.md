# Evolución de la autoridad del motor (diseño; nada de esto está activo)

## Hoy
La autoridad para operar sobre un cliente exige, a la vez: pertenecer a una cohorte del padrón privado, vigencia
de la cohorte, STOP liberado para esa ventana, aprobación de un solo uso del propietario y, para cambiar números,
el interruptor global de Numeric Apply (apagado). Un plan importado o un guardado correcto no conceden nada.

## Etapas propuestas
Cada etapa se abre solo con autorización específica y después de acreditar la anterior. Ninguna se salta.

| Etapa | Alcance | Se acredita cuando | Se deshace |
|---|---|---|---|
| 1. Sombra | Recomienda y registra; no aplica | Traza completa en una ventana real (W3) | STOP |
| 2. Aplicar un cliente | Un canario, una sesión, ventana acotada | APPLIED consumido u omitido por el atleta, sin efecto fuera de la ventana | Revertir antes de empezar la sesión; STOP |
| 3. Aplicar una cohorte | Una cohorte, semanas completas | Ningún rechazo de autoridad inesperado y reversiones coherentes | Revertir; cerrar la cohorte |
| 4. Varias cohortes | Las tres, con renovación automática de vigencia | Renovación y expiración probadas en producción | STOP global |

## Lo que no cambia en ninguna etapa
- La clasificación comercial no concede autoridad, y la autoridad no clasifica.
- La membresía solo cambia con autorización del propietario; el tope por cohorte se mantiene.
- Toda aprobación caduca y se usa una vez; STOP no la necesita.
- El motor nunca cambia la prescripción base: su efecto vive en el registro de la sesión y es reversible mientras no se haya entrenado.

## Condiciones para pasar de 1 a 2
Numeric Apply en emulador en verde (ya en CI), W3 con PASS de al menos un cliente y revisión del propietario de
las recomendaciones registradas.

## Estado de implementación (T904)
Modelo verificable en `scripts/pilot/authority-grant.cjs` con pruebas `tests/t904-authority-grant.test.js` (identidades sintéticas, almacén en memoria).
Es un modelo: no está conectado a producción ni concede nada. Cubre autoridad explícita, alcance por identidad y por revisión de plan, ventana con caducidad,
revocación desde un instante (no retroactiva), vínculo a runtime y época de STOP, pertenencia y generación de cohorte, separación entre evaluar y aplicar números
(aplicar exige etapa ≥ 2 y el interruptor global), un solo uso por concesión de etapa 2, idempotencia por identificador de petición y registro encadenado por hash.
Siguiente paso (con autorización específica): leerlo desde el ejecutor aislado en staging, detrás de bandera apagada.

## T906 (correcciones y staging)
- Un reintento nunca convierte un «sí» antiguo en permiso: la autoridad se juzga en el momento, con el estado leído en la misma transacción y la hora del servidor.
- La clave idempotente queda ligada a identidad autenticada, concesión, plan, revisión, operación y contenido.
- Aplicar es reservar y ejecutar; efecto, consumo y registro se confirman juntos. Autorizado no significa aplicado.
- El registro lleva cabeza autenticada con una clave que no vive en el almacén y se contrasta con anclas guardadas fuera.
- `services/authority-staging/server.cjs`: entrada aislada (no forma parte de la imagen del ejecutor), apagada por defecto, rechaza el proyecto productivo y solo evalúa.
- Límite conocido: el efecto tiene que escribirse en la misma base transaccional que el registro; un efecto externo no está soportado.

## T910 (staging real y ancla externa)
- `scripts/pilot/authority-staging-acceptance.cjs` corre contra la base transaccional del proyecto de staging (rechaza cualquier otro), con identidades
  sintéticas, colección propia que borra al terminar y cuatro procesos a la vez: una sola reserva, una sola aplicación persistida, reintento sin segundo efecto.
- El registro admite un testigo externo (`trustedAnchor`): si la historia almacenada retrocede o se vacía respecto al testigo, se niega.
- No acreditado: el testigo no está conectado a un depósito externo permanente y la entrada de staging no está desplegada como servicio.
