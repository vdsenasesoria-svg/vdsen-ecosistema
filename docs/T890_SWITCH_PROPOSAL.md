# T890 — propuesta de gestión del switch numérico

Estado: propuesta pendiente de revisión; no autoriza crear ni activar variables.

El workflow `vdsen-numeric-pilot.yml` lee `vars.VDSEN_NUMERIC_PILOT_RELEASE_ENABLED` en el job protegido `Production`. `invocation()` exige `true` para `prepare-runtime` y `arm-fences`; ausente, vacío o cualquier otro valor bloquea esas acciones. La evidencia de Fase B registró el switch `false` al cierre. Las consultas accesibles posteriores no lo mostraron en Production ni en el repositorio; la consulta de auditoría devolvió 404, por lo que no establece eliminación ni su causa.

Propuesta para revisión: fijar el ámbito en Environment `Production`, valor inicial explícito `false`; operador autorizado y revisor independiente verifican identidad, permisos, SHA y ventana aprobada antes de activar. Limitar la activación al intervalo de la operación autorizada y verificar el valor antes de cada prepare y ARM. Al concluir o fallar, cerrar a `false` sin demoras, verificar lectura y registrar tiempos, actor, runs y evidencia de cierre. Si la lectura o cierre es ambiguo, detener nuevas mutaciones y escalar; no sustituir el switch ni asumir OFF. La duración exacta y el mecanismo administrativo requieren aprobación en la revisión del procedimiento. Numeric Guard global permanece OFF independientemente de este switch.
