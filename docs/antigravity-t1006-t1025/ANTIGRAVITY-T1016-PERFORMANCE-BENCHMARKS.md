# T1016 — Benchmarks comparativos de rendimiento frontend (VDSEN)

Rama evaluada: `antigravity/t1006-t1025-product-refinement` vs baseline PR #400 (`db0f841ccae860780c39e97ff5275548135c0c04`).  
Fuente de mediciones: `t1006-e2e-and-benchmarks.json` ejecutado contra Firebase Emulators locales (`demo-vdsen-ux-t1006`) y servidor HTTP local de artefactos sin alteración de caché externa.  
Estado del módulo Tailwind estático para Coach (`T1015`): preparado en rama separada experimental (`antigravity/t1015-coach-static-tailwind`), pendiente de comparativa dedicada JIT vs Static en su propia rama.

---

## 1. Metodología y condiciones medidas

- **Cold fast**: contexto nuevo sin caché de navegador ni Service Worker precargado, red local rápida sin throttling.
- **Warm fast**: segunda navegación reutilizando recursos en caché del navegador y Service Worker local.
- **Cold 4G + CPU 4x**: contexto frío bajo emulación de enlace 4G y desaceleración de CPU (`4x`).
- Métricas capturadas por navegador real (Chromium via `playwright-core`, mediana de corridas por escenario):
  - `fcpMs`: First Contentful Paint (ms).
  - `dclMs`: `DOMContentLoaded` (ms).
  - `loadMs`: `load` event (ms).
  - `interactiveMs`: momento operativo interactivo en la pantalla objetivo (ms).
  - `ownBytes`: bytes transferidos propios de origen VDSEN.
  - `extBytes`: bytes de terceros (CDNs externos medidos en la carga inicial).
  - `cssOwnBytes`: bytes de hojas CSS propias de origen VDSEN.
  - `reqs`: número total de peticiones HTTP propias/externas observadas.

---

## 2. Resultados comparativos (`db0f841` Before vs `T1006–T1025` After)

### 2.1 `renovacion.html` (extracción de `vdsen-renewal.css` en `UX-E`)

| Escenario | DCL (ms) | Load (ms) | FCP (ms) | Interactivo (ms) | Own Bytes | Ext Bytes | CSS Own Bytes | Reqs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Before (`db0f841`) cold fast | 100 | 138 | 92 | 181 | 38,696 | 11,484 | 14,322 | 8 |
| After (`UX-F`) cold fast | 98 | 137 | 96 | 182 | 27,890 | 11,484 | 3,078 | 8 |
| After (`UX-F`) cold 4G + CPU 4x | 653 | 864 | 600 | 1,259 | — | — | — | — |

**Hallazgo clave (`T1016` / `UX-E`)**: sustituir la carga compartida de `assets/ux/vdsen-components.css` (`26,068` B) por la hoja específica `assets/ux/vdsen-renewal.css` (`1,519` B en disco, `-94.2%` respecto al componente completo) redujo la carga CSS transferida en `renovacion.html` de `14,322` B comprimidos a `3,078` B (`-78.5%` CSS propio y `-27.9%` `ownBytes` totales en red local) manteniendo exactamente `8` peticiones.

---

### 2.2 `vdsen-cliente.html` (flujo continuo de series, mini-bar y accesibilidad)

| Escenario | DCL (ms) | Load (ms) | FCP (ms) | Interactivo (ms) | Own Bytes | Ext Bytes | CSS Own Bytes | Reqs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Before (`db0f841`) cold fast | 509 | 534 | 184 | 608 | 1,607,813 | 13,883 | 14,322 | 16 |
| After (`UX-F`) cold fast | 544 | 571 | 184 | 659 | 1,687,400 | 13,883 | 28,145 | 17 |
| After (`UX-F`) warm fast | 293 | 320 | 148 | 388 | — | — | — | — |
| After (`UX-F`) cold 4G + CPU 4x | 10,481 | 10,939 | 1,808 | 11,405 | — | — | — | — |

**Análisis de impacto**:
- FCP en frío permaneció idéntico (`184` ms).
- La adición del módulo modular `assets/ux/vdsen-workout-flow.js` y las reglas de `vdsen-components.css` sumaron `1` petición (`16` -> `17`) y `+79,587` B propios (`+4.95%` sobre un HTML monolítico de ~`1.6` MB), con `+35` ms en DCL frío y `-251` ms (`-42.6%` vs frío) al navegar en caliente (`warm fast`: `293` ms DCL, `388` ms interactivo).
- En `4G + CPU 4x` frío, el cuello de botella dominante sigue siendo el monolito HTML/JS de `vdsen-cliente.html` (`~1.6` MB propios) + SDK externo, acumulando `11,405` ms hasta interactividad; dividir el monolito HTML queda identificado como optimización futura fuera del alcance incremental sin riesgo de regresión.

---

### 2.3 `vdsen-coach.html` (baseline actual con CDN Tailwind + módulos UX + comparador)

| Escenario | DCL (ms) | Load (ms) | FCP (ms) | Interactivo (ms) | Own Bytes | Ext Bytes | CSS Own Bytes | Reqs |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Before (`db0f841`) cold fast | 397 | 416 | 220 | 461 | 2,441,355 | 15,301 | 14,322 | 43 |
| After (`UX-F`) cold fast | 418 | 444 | 248 | 487 | 2,477,095 | 15,301 | 28,145 | 44 |

**Análisis de impacto**:
- `vdsen-photo-comparator.js` (`T1019`) agrega `1` petición (`43` -> `44`) y `+35,740` B (`+1.46%` sobre `2.44` MB propios), con impacto marginal en frío (`+21` ms DCL, `+26` ms hasta interactividad).
- `vdsen-coach.html` aún incluye `<script src="https://cdn.tailwindcss.com"></script>` en la rama principal; su reemplazo por CSS compilado estático se evalúa en la rama aislada `antigravity/t1015-coach-static-tailwind` (`T1015` / `UX-D`) para comparar CDN JIT vs CSS estático sin arriesgar estabilidad de pruebas ni del contrato actual.

---

## 3. Validación funcional, móvil y accesibilidad asociada

- **Suite E2E local con emuladores (`tests/antigravity-ux/t1006-verify-and-gallery.mjs`)**: `10/10 PASS` (`E01`–`E10`, `FAIL: 0`).
- **Matriz teclado/viewport (`E04`)**: `18/18` celdas `OK` cubriendo `320x568` a `430x932` × `Carga`, `Reps`, `Cardio`.
- **Coach `320px` (`#clientNavBar`)**: `clipped: []`, `small: []`, `librasOk: true`, `docOverflow: 0`.
- **Axe WCAG 2.2 AA (`axe-core`)**: `0` violaciones críticas/serias en `client-after`, `coach-after` y `renewal-after` bajo emulación local.
