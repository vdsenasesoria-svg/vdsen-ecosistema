# Estados independientes de un cliente

Cada estado tiene su propio registro y su propia autoridad. Ninguno se deduce de otro.

| Estado | Dónde vive | Quién lo cambia | Qué no hace |
|---|---|---|---|
| Clasificación comercial (activo / inactivo / pendiente) | `advisory/{cliente}.status` | El coach dueño, en App Coach | No activa planes, no cambia membresía ni motor |
| Vigencia de la asesoría | `advisory/{cliente}.validUntil` | El coach dueño | No bloquea el acceso ni el plan |
| Plan asignado | `clients/{cliente}.activePlanId` y `plans/{plan}` | Activación de plan | No inscribe por sí solo en el motor |
| Integración operativa (cohorte) | Ventanas y cierres protegidos del servidor | Herramientas protegidas de operación | No concede aplicación numérica |
| Aplicación numérica | Interruptores del entorno y ventana autorizada | Solo con autorización operativa específica | — |
| STOP | Control de publicación | Solo el propietario | — |

Reglas:

- Sin declaración del coach, la clasificación es **pendiente**. Tener plan no vuelve activo a un cliente.
- Importar o generar un plan no amplía la membresía.
- Ampliar la membresía productiva requiere autorización específica.
