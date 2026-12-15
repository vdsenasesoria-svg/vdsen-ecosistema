# Activación de un plan

Un cliente recibe un plan solo por dos rutinas del App Coach:

| Rutina | La usan |
|---|---|
| `_assignPlanTxn` | importar, crear a mano, plantilla, duplicar |
| `_vdsenActivatePlanInFirestore` | aprobar un borrador generado |

Las dos hacen, en este orden:

1. Transacción: comprueban dueño y plan anterior; repetir la misma operación no duplica nada.
2. Bitácora del mesociclo nuevo: se crea vacía solo si no existe; el historial anterior se conserva.
3. Aviso al servidor para preparar el motor. Sin confirmación del servidor no hay autoridad.

Todo plan nuevo lleva un identificador por ejercicio y la marca `updatedAt` de su revisión. Editar el plan activo vuelve a avisar al servidor.

Activar un plan no marca al cliente como activo comercialmente ni lo añade al motor (ver `estados-del-cliente.md`).

## Fichas duplicadas

Un plan pertenece a la ficha para la que se escribió y una bitácora a su cuenta: ninguno se traslada.
Fusionar solo se permite si la ficha que se elimina no tiene plan ni historial. El correo de la otra cuenta no se copia,
y «Reparar acceso celular» solo crea entradas que faltan.
