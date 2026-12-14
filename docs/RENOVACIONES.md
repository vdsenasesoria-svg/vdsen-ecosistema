# Renovaciones de asesoría: datos y conservación

## Qué se guarda y dónde
| Dato | Lugar | Quién lo lee |
|---|---|---|
| Vigencia comercial | `advisory/{clientId}` | Coach dueño |
| Proceso e historial | `renewals/{id}` | Coach dueño |
| Enlace individual | `renewal_links/{token}` | Quien tenga el enlace mientras esté vigente; no se puede listar |
| Respuestas de la ficha | `renewal_responses/{token}` | Coach dueño |
| Índice de una fotografía | `clients/{clientId}/exercise_photos/{id}` con `kind: "renewal"` | Coach dueño y ese cliente |
| Archivo de la fotografía | Storage, `exercise-media/{coachId}/clients/{clientId}/{id}/image-*` | Coach dueño y ese cliente |

El archivo nunca se guarda en Firestore ni se comparte mediante enlace de descarga: la app lo lee como bytes con la sesión del Coach.

## Fotografías
- Voluntarias, con ropa deportiva habitual. No se piden imágenes íntimas ni se puntúa la apariencia.
- El Coach confirma el consentimiento antes de guardarlas (`consentAt`).
- Se reducen en el navegador a JPEG de 500 KiB como máximo.
- Se conservan hasta que el Coach las quita o elimina al cliente. El cliente puede pedir que se borren.
- El bucket conserva los objetos borrados 7 días (borrado reversible de Google) antes de eliminarlos.

## Al eliminar un cliente
Se borran sus fotografías y su vigencia, y se revocan los enlaces abiertos. El historial de renovaciones y las respuestas quedan visibles solo para el Coach.

## Requisito de configuración
Ver una fotografía en el navegador requiere que el bucket permita `GET` desde el origen de la app (CORS). Sin esa configuración, las fotografías se guardan y el visor avisa que no pudo descargarlas.

## Límites
Completar una renovación no activa ni modifica planes, no cambia la pertenencia del cliente y no concede autoridad al motor.
