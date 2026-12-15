# Padrón comercial

El padrón (quién es miembro y en qué orden) no está en el repositorio.

| Qué | Dónde | Contiene |
|---|---|---|
| Padrón | documento privado `private_config/commercialRoster` (ninguna regla lo abre a las apps) | una entrada por miembro (resumen criptográfico) |
| Huella | `.release/commercial-roster.pin.json` | totales y un único resumen del conjunto; ninguna identidad |

El runtime web y las herramientas protegidas leen el documento privado y lo aceptan solo si coincide con la huella.
Si falta, no se puede leer o no coincide, no hay padrón: la activación y las operaciones de cohorte se detienen.
La parada de emergencia (`stop` sobre todas las cohortes) sigue funcionando sin él.

## Cambiar la membresía

Requiere autorización expresa del propietario:

1. Escribir la nueva versión del documento privado (se conserva cada versión bajo `versions/<huella>`).
2. Cambiar la huella en un PR revisado.
3. Publicar. Entre el paso 1 y el 3 el runtime vigente rechaza la copia nueva y no concede nada: hacerlo seguido.

## Recuperación

Volver a una versión anterior de la app exige que el documento privado coincida con lo que esa versión espera.
El historial de Git anterior a este cambio conserva el archivo con resúmenes; no se reescribe.
