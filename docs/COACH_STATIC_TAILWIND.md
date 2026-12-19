# T1087 · Tailwind compilado estático para el Coach

Reemplaza `<script src="https://cdn.tailwindcss.com">` (compilador JIT en el navegador, ~407 KB, bloquea el primer render) por `assets/ux/vdsen-coach-tailwind.css` (13 KB, minificado, Tailwind 3.4.17 fijado, generado por `scripts/build/build-coach-tailwind.cjs`).

## Qué se integró y qué no
Solo el commit de Tailwind de #406 (build, CSS, enlace, registro en el producto servido, anclas de los e2e). El resto de #406 (UX de #405) no se integra aquí.

## Defecto encontrado y corregido respecto a #406
El enlace estaba al INICIO de `<head>`. El CDN inyecta su `<style>` AL FINAL, así que sus utilidades ganan a las reglas de componente de igual especificidad. Con el enlace al inicio, `.btn-secondary` (estilo en línea) vencía a `.text-sm`: **10 botones** (`btn-secondary text-sm`) cambiaban de tamaño de letra. Ahora el enlace va **último** en `<head>` y `tests/t1087-coach-static-tailwind.test.js` lo fija.

## Equivalencia visual medida (`scripts/coach-static-tailwind-equivalence.cjs`, Chrome real, CDN real como línea base)
| Comparación | Resultado |
|---|---|
| 511 elementos ya presentes (incluye secciones ocultas y modales), estilo computado completo | 0 diferencias |
| 32 575 fichas de clase de las fuentes del Coach (una sonda por ficha: cubre el DOM que construye JavaScript) | 0 diferencias |
| Antes de mover el enlace | 10 elementos distintos (font-size) |

Artefactos de medición verificados y excluidos de la sonda: `h-2.5` y `w-2` solo existen como aritmética JS (`y+h-2.5`), nunca como clase; `spinner` y `ux-skeleton-line` están animadas; `absolute` y `vdsen-nav-count-dot` dependen de la altura del contenedor de sondas. Las propiedades personalizadas `--tw-*` se comparan por valor (`rgb(59 130 246 / 0.5)` = `rgba(59,130,246,.5)`).

## Compuertas
- Deriva byte a byte: el e2e de la lista del Coach instala el mismo Tailwind y ejecuta `build-coach-tailwind.cjs --check` (`tailwind-estatico:sin-deriva`). Si cambia una clase en las fuentes y no se regenera, falla.
- Ese e2e sirve ahora el CSS **versionado** (antes lo sustituía por uno generado al vuelo), de modo que prueba el archivo real.
- `tests/t1087-coach-static-tailwind.test.js`: sin CDN, enlace único y último, preflight presente, sin clases compuestas dinámicamente, archivo en la lista de producto.

## Rendimiento (medición de #406, no repetida aquí)
Carga fría: FCP 952 → 256 ms, 407 KB menos transferidos. En 4G con CPU ×4 la mejora de interactividad es solo ~6 %.

## Reversión
Restaurar el `<script>` del CDN en `vdsen-coach.html`; no toca datos ni package.json.

## Para regenerar
`VDSEN_TAILWIND_CLI=<ruta>/tailwindcss/lib/cli.js node scripts/build/build-coach-tailwind.cjs` (y `--check` para verificar).
