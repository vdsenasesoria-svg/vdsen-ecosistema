# Límite de intentos de acceso por celular (T908)

| Situación | Producción | Sin ejecutor (local, previews) |
|---|---|---|
| Contador compartido responde | Decide él: 10 por celular y 30 por dirección cada 5 min, además del suelo por instancia | igual |
| Contador no verificable (timeout, error, identidad) | 503 sin buscar el índice ni comprobar credenciales; `Retry-After: 10` | 5 por celular y 15 por dirección por instancia |
| 3 fallos seguidos | Se deja de consultar 10 s; después una sola petición de sondeo | — |

- Mientras la ruta no responde, la app intenta entrar directamente con Firebase Auth (dirección interna). Ese camino lo limita
  solo Firebase; existe también para cualquiera fuera de la app. Este limitador protege **nuestra ruta** (la traducción
  celular → correo y el envío de recuperación), no a Firebase Auth.
- Efecto en disponibilidad: quien entra por celular y tiene un correo propio en la cuenta debe usar el correo mientras dure la falla.
- Un intento que expira en la web puede haber sido contado por el ejecutor (cuenta de más, nunca de menos). No hay reintentos.
- Volver al comportamiento anterior sin código: `VDSEN_LOGIN_COUNTER_POLICY=degrade`.
- Sin costo nuevo: no se cambia `minScale`.
