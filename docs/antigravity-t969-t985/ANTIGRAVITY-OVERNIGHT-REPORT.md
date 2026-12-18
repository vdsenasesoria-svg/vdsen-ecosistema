# ANTIGRAVITY OVERNIGHT REPORT (OLAS 4, 5 Y 6 UX · T993–T1012)

- **Repositorio:** `vdsenasesoria-svg/vdsen-ecosistema`
- **Estado de producción:** Intacta (`09bc416` Coach `v17dic-a`, `NUMERIC_APPLY_ENABLED=false`, `STOP` activo, `W3` cerrada, `main` @ `9e2e6a5` y PR `#290` intactos).
- **Cero PII / rutas locales:** Verificado por escaneo automático sobre diffs y este documento.

---

## 1. Inventario de Draft PRs y Orden Exacto de Fusión

1. PR `#407` (`antigravity/t969-t985-pr-a-modules`) -> `codex/client-app-next`
2. PR `#408` (`antigravity/t969-t985-pr-b-wiring`) -> `codex/client-app-next`
3. PR `#409` (`antigravity/t986-ux-wave2`) -> `codex/client-app-next`
4. PR `#410` (`antigravity/t987-ux-wave3`) -> `codex/client-app-next`
5. **PR `#411`** (`antigravity/t993-ux-wave4` · Ola 4 UX · T993–T998) -> base `antigravity/t987-ux-wave3`
6. **PR `#412`** (`antigravity/t999-ux-wave5-stress` · Ola 5 UX · T999–T1005) -> base `antigravity/t993-ux-wave4`
7. **PR 3 (Ola 6)** (`antigravity/t1006-ux-wave6-resilience` · Ola 6 UX · T1006–T1012) -> base `antigravity/t999-ux-wave5-stress`

---

## 2. Optimización del Bundle `assets/ux/*` (Antes vs. Después)

| Archivo | Antes (Ola 5) | Después (Ola 6) | Cambio |
|---|---:|---:|---:|
| `assets/ux/vdsen-tokens.css` | `1,955 B` | `1,667 B` | `-288 B` |
| `assets/ux/vdsen-components.css` | `28,643 B` | `23,458 B` | `-5,185 B` |
| `assets/ux/vdsen-training-ergonomics.js` | `45,062 B` | `37,320 B` | `-7,742 B` |
| `assets/ux/vdsen-rest-timer.js` | `20,505 B` | `17,003 B` | `-3,502 B` |
| `assets/ux/vdsen-coach-ux.js` | `25,085 B` | `21,095 B` | `-3,990 B` |
| `assets/ux/vdsen-renewal-ux.js` | `18,746 B` | `16,007 B` | `-2,739 B` |
| **Total sin comprimir** | **`139,996 B` (`136.71 KB`)** | **`116,550 B` (`113.82 KB`)** | **`-23,446 B` (`-16.7%`, bajo meta `< 115 KB`)** |

---

## 3. Bugs Auto-Detectados y Auto-Corregidos Durante Olas 4–6

1. **Cliente (`vdsen-training-ergonomics.js`) — `esc is not defined`:** Al introducir `#uxSessionProgressBar`, faltaba `esc(s)` en el ámbito local; corregido con helper seguro.
2. **Cliente (`vdsen-training-ergonomics.js`) — `#uxNutrSubFeedback` tras re-render:** `goTab(2)` regenera `#tabNutr`; el listener delegado ahora recrea `#uxNutrSubFeedback` si fue reemplazado.
3. **Cliente (`vdsen-rest-timer.js`) — Restauración tras recarga (`C07`):** El timer restauraba solo en `DOMContentLoaded + 250 ms`; se añadió escucha de `fbReady` (`180 ms` y respaldo `800 ms`) para restaurar determinísticamente tras Auth + `loadPlan()`.
4. **Cliente (`vdsen-components.css`) — Solapamiento `bnav<->saveBtn` en `768x1024`:** Detectado por `visual-overlap-audit.mjs`; resuelto con `scroll-margin-top: 168px`, `scroll-margin-bottom: 112px` y `scroll-padding-bottom: 108px` + padding inferior en `#tabEntr`.
5. **Cliente (`vdsen-training-ergonomics.js`) — Trampa `Tab` y retorno de foco en `#faqModal`:** Detectado por `keyboard-nav-audit.mjs`:
   - `Tab` inicial no capturaba el foco si `document.activeElement` aún estaba fuera del modal; corregido verificando `!modal.contains(document.activeElement)` en ambas direcciones.
   - `getVisibleActiveModal()` detectaba diálogos ocultos dentro de overlays padre (`#exerciseSheetDialog`, `#exercisePhotoLightbox` con rect `0×0`), impidiendo registrar `_lastFocusedTrigger`; corregido con `isReallyVisible(el)` (`getBoundingClientRect()` > `0×0`) y tracking por `focusin`/teclado.
6. **Renovación (`vdsen-renewal-ux.js`) — `#uxRenewalReadiness` tras carga asíncrona:** Añadido `MutationObserver` sobre `#formView` para actualizar `Listos / Pendientes` cuando `render()` puebla los campos desde Firestore.

---

## 4. Auditorías Headless Implementadas y Verificadas

- `sw-precache-headless.mjs`: `SW_HEADLESS_PASS` (4 rutas `/assets/ux/*` HTTP 200 y en `CacheStorage`).
- `viewport-a11y-audit.mjs`: `12/12` (`360x800`, `390x844`, `768x1024`, `1280x800` × 3 superficies), `0` overflow, `0` violaciones WCAG AA, `12/12` `prefers-reduced-motion: reduce`.
- `perf-budget-audit.mjs`: `116,550 B < 115 KB`, `CLS = 0` (Cliente / Coach / Renovación), `initMs <= 2 ms`, `0` duplicados.
- `visual-overlap-audit.mjs`: `12/12`, `0` solapamientos, `0` recortes.
- `dom-stress-audit.mjs`: `120` filas Coach (`avgSyncMs < 16 ms`) y `12x8` ejercicios + `30` historial Cliente (`avgSyncMs < 16 ms`), `0` duplicados.
- `keyboard-nav-audit.mjs`: `Tab`, `Shift+Tab`, `Enter`, `Space`, `Escape`, `/`, `ArrowLeft`/`ArrowRight` y retorno de foco verificados.
- `flaky-network-audit.mjs`: Slow-3G CDP (`500 ms` latencia, `50 KB/s`) + `10` ciclos rápidos `offline <-> online`, `0` `unhandledrejection`.
- `e2e-matrix.mjs` (Firebase Emulators): `66 PASS, 0 FAIL, 0 PARTIAL, 1 NOT_SUPPORTED_BY_SECURITY_CONTRACT` (`R_PHOTO_POLICY`).
