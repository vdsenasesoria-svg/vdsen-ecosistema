# ANTIGRAVITY PERFORMANCE REPORT (`T979`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (medianas de laboratorio sobre **5 corridas** por app antes y después en Playwright Chromium)
- **Artefactos medidos:** [before-audit.json](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/reports/before-audit.json) (`2026-12-17T11:39:54.702Z`) · [after-audit.json](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/reports/after-audit.json) (`2026-12-17T12:31:34.730Z`)
- **Nota metodológica honesta:** Las páginas consultan Google Fonts externas (`fonts.googleapis.com` / `fonts.gstatic.com`) desde la red del entorno de prueba; en la corrida 3 de Cliente `after` hubo un pico externo (`loadEventMs=7431`, `lcpMs=7472`, frente a `794–898ms` en las otras 4 corridas), por lo que las **medianas** representan fielmente la ganancia determinista y se reportan por separado los bytes locales invariables.

---

## 1. Medianas de 5 corridas (`BEFORE -> AFTER`)

### App Cliente (`vdsen-cliente.html`)

| Métrica | `BEFORE` (mediana 5x) | `AFTER` (mediana 5x) | Cambio |
|---|---|---|---|
| `domContentLoadedMs` | `789 ms` | `739 ms` | `-50 ms` (`-6.3%`) |
| `loadEventMs` | `924 ms` | `867 ms` | `-57 ms` (`-6.2%`) |
| `ttiProxyMs` | `998 ms` | `958 ms` | `-40 ms` (`-4.0%`) |
| `fcpMs` | `388 ms` | `328 ms` | `-60 ms` (`-15.5%`) |
| `lcpMs` | `928 ms` | `896 ms` | `-32 ms` (`-3.4%`) |
| `longTaskCount` / `longTaskTotalMs` | `3` / `566 ms` | `2` / `508 ms` | `-1` tarea / `-58 ms` |
| `jsHeapMB` | `6.92 MB` | `6.66 MB` | `-0.26 MB` |
| `tabSwitchMedianMs` | `78 ms` | `78 ms` | `0 ms` (mantiene fluidez) |
| `cls` | `0` | `0.0003` | Estable (`<< 0.1`) |
| `scriptBytes` (carga inicial) | `319,621 B` | `261,068 B` | **`-58,553 B` (`-18.3%`)** |
| `totalBytes` | `1,804,996 B` | `1,761,577 B` | **`-43,419 B`** |

### App Coach (`vdsen-coach.html`)

| Métrica | `BEFORE` (mediana 5x) | `AFTER` (mediana 5x) | Cambio |
|---|---|---|---|
| `domContentLoadedMs` | `1157 ms` | `1101 ms` | `-56 ms` |
| `loadEventMs` | `1183 ms` | `1127 ms` | `-56 ms` |
| `ttiProxyMs` | `1233 ms` | `1173 ms` | `-60 ms` |
| `fcpMs` | `832 ms` | `804 ms` | `-28 ms` |
| `lcpMs` | `1212 ms` | `1144 ms` | `-68 ms` |
| `longTaskCount` / `longTaskTotalMs` | `4` / `464 ms` | `4` / `437 ms` | `-27 ms` |
| `totalBytes` | `2,838,831 B` | `2,863,935 B` | `+25,104 B` (`+0.9%`, CSS/JS módulo Coach UX) |

### Ficha de Renovación (`renovacion.html`)

| Métrica | `BEFORE` (mediana 5x) | `AFTER` (mediana 5x) | Cambio |
|---|---|---|---|
| `domContentLoadedMs` | `245 ms` | `231 ms` | `-14 ms` |
| `loadEventMs` | `382 ms` | `405 ms` | `+23 ms` |
| `ttiProxyMs` | `440 ms` | `468 ms` | `+28 ms` |
| `fcpMs` | `240 ms` | `228 ms` | `-12 ms` |
| `lcpMs` | `324 ms` | `304 ms` | `-20 ms` |
| `longTaskTotalMs` | `57 ms` | `50 ms` | `-7 ms` |
| `totalBytes` | `122,444 B` | `144,127 B` | `+21,683 B` (módulo `vdsen-renewal-ux.js` + CSS) |

---

## 2. Cambios implementados y cuello de botella pendiente

1. **Eliminación de `jsPDF` síncrono en `<head>` de App Cliente:** Se retiró el `<script src="...jspdf...">` bloqueante de cabecera y se introdujo `_ensureClientJsPDF()` en [vdsen-cliente.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-cliente.html), reduciendo en `58,553 B` los scripts iniciales y bajando las tareas largas de arranque de `3` a `2`. Probado también en unitaria ([t969-t985-ux-modules.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t969-t985-ux-modules.test.js#L90-L95)) y E2E (`C12`).
2. **Acotamiento de `MutationObserver`:** En [vdsen-cliente.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-cliente.html#L13231), el observador de `_SET_DRAFTS` pasó a observar `#tabEntr` o `#exPanel` en lugar de `document.body`, y el observador de [vdsen-training-ergonomics.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-training-ergonomics.js#L482-L494) se limita a `#exPanel` con coalesce por `setTimeout(..., 0)`.
3. **Cuello de botella estructural pendiente (documentado, fuera de cambio sin build-step):**
   - [vdsen-coach.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-coach.html#L12) sigue cargando síncronamente `<script src="https://cdn.tailwindcss.com"></script>` JIT (~`1.92 MB` doc + `933 KB` script total en Coach). Precompilar Tailwind CSS estático eliminaría un coste significativo de CPU/red al arranque, sujeto a aprobación del propietario en `package.json`/build.
