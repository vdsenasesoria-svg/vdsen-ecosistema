# Permisos y progresión automáticos

Estado: fase B implementada en rama, **sin publicar**. No hay ningún mandato escrito en ningún entorno real.

## Como quedó implementado

- Código: `api/_standingMandate.js`. El ejecutor deriva el permiso al materializar (cierre de sesión), en su propia transacción, justo antes de evaluar.
- Topes fijos en código (`HARD_CAPS`): +10 %, +4 kg, resultado máximo 40 kg por mano, múltiplos de 2 kg, solo carga, `PER_HAND`, carga representable. Un documento más amplio se rechaza.
- Un mandato por atleta. El atleta debe ser del Coach (`client.coachId`), comprobado al emitir y en cada uso (fase C, T1489).
- "Versión de política" = huella de `progression-magnitude-policy.js` y `progression-structural-policy.js`. Cualquier cambio en esos archivos (incluso un comentario) exige emitir el mandato de nuevo.
- Un cambio de carga por ejercicio y semana objetivo, guardado en `releaseControl/numericPilot/mandateLedger/{id}` junto con lectura y regla usadas.
- Un permiso emitido a mano que todavía se puede usar no se reemplaza.
- Apagar: el botón de revocar del panel del Coach apaga permiso, carril y mandato a la vez. Solo una emisión nueva lo vuelve a activar.
- Canal: el mismo secreto y la misma acción protegida `issue-individual-permit`, sin cambios en el workflow. Cuerpo: `{"kind":"STANDING_MANDATE" | "MANDATE_RESTAMP" | "MANDATE_REVOKE","clientId":"..."}`.

## Al publicar

1. Publicar por la cadena protegida (imagen nueva del ejecutor y web).
2. Tras `provision`: emitir el mandato una vez (`STANDING_MANDATE`). En publicaciones posteriores, `MANDATE_RESTAMP` como último paso.
3. La herramienta privada de publicación todavía no hace el paso 2 sola: hay que añadirlo.

## Objetivo

El Coach no decide permisos ni parámetros en cada ciclo. Autoriza **una vez** una regla con topes y el sistema emite, renueva y aplica dentro de ella. Puede apagarla en un solo paso.

Alcance original: solo la cuenta de atleta del propio Coach. La extensión a sus clientes se autorizó aparte el 2026-12-30 (fase C).

## Qué es manual hoy

| Paso manual | Por qué ocurre |
| --- | --- |
| Emitir el permiso | Se arma a mano una solicitud (secreto de GitHub) y se lanza el canal protegido |
| Reemitir tras cada publicación | El permiso y el carril quedan atados a la época de STOP y al runtime publicado |
| Reemitir cada ciclo | Vigencia máxima de 14 días y, en la práctica, una sola aplicación y un solo ejercicio |
| Elegir semanas objetivo | La solicitud fija el rango a mano; un rango corto puede no alcanzar (subir exige dos lecturas coherentes) |

La evaluación en sí ya es automática: al finalizar la sesión, la App Cliente llama al disparador y el ejecutor materializa, aplica y consume dentro del carril individual.

## Propuesta: mandato permanente

Un documento `releaseControl/numericPilot/standingMandates/{id}`, que **solo escribe el canal protegido**:

- `enabled`, `revokedAt`: interruptor.
- `clientId`, `ownerId`: una sola cuenta.
- `limits`: `maxLoadPct 10`, `maxLoadAbs 4`; solo dimensión `LOAD`.
- `requiredLoadContract: PER_HAND`, `requireRepresentable: true`.
- `eligibility`: ejercicios del plan activo con ejercicio vinculado, lista de cargas conocida y contrato de carga confirmado. No es una lista fija de identificadores: un plan nuevo entra solo si cumple.
- `approvedStopEpoch`, `approvedRuntime`: los sella el canal protegido.
- `policyVersion`: si la política de magnitud cambia de versión, el mandato deja de valer hasta revisarlo.

Los pasos de 2 kg y el techo de 40 kg por mano siguen saliendo de la lista de cargas disponibles del Coach, como hoy.

## Cómo se deriva un permiso

Dentro de la misma transacción que evalúa, si no hay permiso vigente y el mandato es válido:

1. Se lee el plan vivo (revisión y huella), como en la emisión actual.
2. `targetRange`: desde la semana siguiente hasta un máximo de 5. La semana 6 (descarga) queda fuera siempre.
3. Vigencia: 14 días como máximo (el límite actual no cambia).
4. El permiso derivado pasa por `verifyPermit` sin cambios.

Reglas nuevas que hacen falta:

- **Una subida por ejercicio y semana objetivo.** El contador pasa a ser por ejercicio y semana, no un total del permiso.
- **Registro** de cada derivación y aplicación: ejercicio, carga anterior, nueva, regla y lecturas usadas. El panel del Coach lo muestra; informa, no pide aprobación.

## Lo que sigue frenando todo

- `enabled: false` o revocación del mandato.
- Cambio de época de STOP fuera de una publicación: el mandato queda sin efecto.
- Runtime distinto del sellado.
- Plan inactivo, ejercicio sin contrato o sin lista de cargas, dolor o fatiga según la política actual.
- `NUMERIC_APPLY_ENABLED` sigue en `false`; cohortes y programador no se tocan.

No cambia la metodología: la política de magnitud (incluida la exigencia de dos lecturas coherentes) queda igual.

## Publicaciones

La autorización de publicar ya la da el dueño. El último paso de la publicación vuelve a sellar el mandato con la época y el runtime nuevos, sin otra pregunta. Si la publicación falla o hay reversa, no se sella y el sistema queda detenido (cierra por defecto).

## Entrega por fases

| Fase | Cambio | Efecto |
| --- | --- | --- |
| A | Solo herramienta de publicación: reemitir el permiso tras `provision` desde una plantilla guardada | Las publicaciones ya no dejan el permiso obsoleto. Sin código nuevo en producción |
| B | Mandato, derivación en el ejecutor y contador por ejercicio y semana | Sin decisiones por ciclo. Requiere PR con pruebas, imagen nueva y una autorización para escribir el mandato |
| C | Atletas del Coach (autorizado el 2026-12-30) | `{"kind":"MANDATE_ROSTER"}` emite para todos; `{"kind":"MANDATE_ROSTER_RESTAMP"}` es el último paso de cada publicación |

## Cambio de una garantía actual

Hoy emitir permisos no es alcanzable desde el ejecutor. En la fase B el ejecutor crearía permisos derivados. Lo acota: no puede escribir ni ampliar el mandato, cada permiso derivado es igual o más estrecho que él, y aplica `verifyPermit` completo.

## Pruebas mínimas de la fase B

Sin mandato no se deriva; revocado, época o runtime distintos deniegan; nunca supera 10 % ni 4 kg; no apunta a la semana 6; dos sesiones simultáneas producen una sola subida; otra cuenta no recibe nada; un cambio de `policyVersion` invalida.

## T1468: todo el equipo y progresión por reps, series y descanso (en rama, sin publicar)

El mandato pasa a `vdsen-standing-mandate-v2`: cubre todos los ejercicios del plan salvo cardio y autoriza LOAD, REPS, SETS y REST. Un mandato v1 (solo mancuernas) no se amplía solo: queda inválido y hay que emitir el nuevo al publicar.

Carga: máximo +10 % por exposición en cualquier equipo, redondeando hacia lo prescrito con los incrementos configurados del equipo; si no hay, con el paso por defecto.

| Equipo | Paso por defecto (KG / LB) | Tope absoluto por salto (KG / LB) |
|---|---|---|
| Mancuerna | 2 / 5 | 4 / 10 (techo 40 kg / 88 lb por mano) |
| Barra | 2.5 / 5 | 10 / 20 |
| Máquina | 5 / 10 | 10 / 20 |
| Polea | 2.5 / 5 | 5 / 10 |
| Lastre y otros | 2.5 / 5 | 5 / 10 |
| Asistida | la carga no se sube | |

Cuando ninguna carga alcanzable cabe en el tope: +1 repetición dentro del rango; en el techo del rango, +1 serie (sin pasar el máximo de series por fatiga ni el volumen semanal del músculo); si tampoco cabe, no se cambia nada. Sigue siendo un cambio por ejercicio y semana, la semana 6 (deload) nunca es objetivo y las reglas de dolor, técnica y fatiga no cambian.

El tipo de equipo sale de la identidad configurada y, si falta, del nombre; solo decide el paso y el tope.

## T1489: todo el padrón del Coach

Mismos topes y misma metodología para cada atleta. La emisión salta a quien tenga el mandato apagado, a los suspendidos y a los marcados «Inactivo confirmado». La publicación solo vuelve a sellar mandatos existentes: un atleta dado de alta después no entra hasta que se vuelva a ejecutar la emisión con autorización. Se apaga atleta por atleta desde el panel del Coach.

