# Consolidado Ejecutivo T1006–T1025 — VDSEN Frontend UX y Optimización

- **Rama principal de trabajo**: `antigravity/t1006-t1025-product-refinement`
- **Base de partida**: PR #400 (`antigravity/t969-t985-ux-performance` @ `db0f841ccae860780c39e97ff5275548135c0c04`)
- **Rama destino para revisión**: `codex/client-app-next` (solo Draft PR; sin fusión ni despliegue productivo)
- **Alcance respetado**: Cero modificaciones a `main`, `codex/client-app-next`, PR #290, PR #400, `.github/workflows/*`, `firestore.rules`, `storage.rules`, fórmulas de progresión, lógica de listado `#clientes` de Claude, `package.json` ni `package-lock.json`.

---

## 1. Paquetes implementados en `antigravity/t1006-t1025-product-refinement`

| Paquete | Tareas cubiertas | Cambios principales | Estado |
|---|---|---|---|
| `UX-A` (`ff9f9ea`) | `T1023`, `T1011`, `T1017`, `T1022` | Diagnóstico unitario `T1023`, copy humano en Inicio (`vdsen-training-ergonomics.js`), `#clientNavBar` 320px y objetivos `>=44px` (`vdsen-components.css`), guardas `Alt+1..4` en inputs y focus-trap en lightbox (`vdsen-coach-ux.js`). | IMPLEMENTADO + PROBADO (`29/29 PASS` en commit) |
| `UX-B` (`da8a4be`) | `T1006`, `T1007`, `T1008`, `T1009`, `T1010` | Flujo continuo de series, auto-avance, foco de siguiente ejercicio, card cardio acoplada, banners de sustitución y contexto scoped en `vdsen-workout-flow.js` + hook `_uxClientCtx()` en `vdsen-cliente.html` + `sw.js` + registro de release. | IMPLEMENTADO + PROBADO (`37/37` + `26/26` en commit) |
| `UX-C` (`1480a05`) | `T1012`, `T1013`, `T1014`, `T1009` | Timer de descanso v2 (`vdsen_rest_ctx_v2`) con monotonic clock-skew clamp (`performance.now()`), `#uxRestMiniBar` flotante multi-pestaña, tono WebAudio opcional, limpieza en logout/cancel y continuidad scoped. | IMPLEMENTADO + PROBADO (`17/17 PASS` en commit) |
| `UX-E` (`2c7fe1e`) | `T1016`, `T1018`, `T1019` | Extracción de `vdsen-renewal.css` (`1,519` B vs `26,068` B), refinamiento guía Alt-A en `vdsen-renewal-ux.js`, prototipos aislados de autorización/grants de fotos (`docs/antigravity-t1006-t1025/prototypes/`), comparador experimental `vdsen-photo-comparator.js`. | IMPLEMENTADO + PROBADO (`30/30` + `32/32` en commit) |
| `UX-F` | Correcciones E2E / accesibilidad | Ajustes reales de runtime tras pruebas con emuladores: parsing `log_W_D_E_sS`, banner objeto/numérico, scroll en `#tabEntr`, gating tras `renderAll` + interacción, limpieza `vdsen_last_tab` en logout, mini-bar título limpio `.rt-cur-t`, padding teclado `65vh`, `body.ux-rest-mini-open` `96px`, contraste oscuro `--ux-danger: #EA7A6E` y `.sp-target`, suite `tests/t1006-t1025-refinement.test.js` y `tests/antigravity-ux/t1006-verify-and-gallery.mjs`. | IMPLEMENTADO + PROBADO (`10/10` unit + `10/10` E2E emulador) |
| `UX-G` | Documentación | `ANTIGRAVITY-T1016-PERFORMANCE-BENCHMARKS.md`, `ANTIGRAVITY-T1018-PHOTO-ALTERNATIVES.md`, `ANTIGRAVITY-T1006-T1025-SUMMARY.md` (y matriz `ANTIGRAVITY-T1024-INTEGRATION-MATRIX.md` + checkpoint en cierre). | PREPARADO PARA INTEGRACIÓN |

---

## 2. Hallazgo honesto en el host fuera del alcance modular (`vdsen-cliente.html`)

Durante la inspección visual de `06-cliente-nutricion-sustitucion-360x800.png` se detectó un comportamiento preexistente en el código host de `vdsen-cliente.html` (`aplicarSustInlineIdx` / renderizado de fila `.fr.sub`): al aplicar una sustitución con prefijo numérico (`[SUST: 160 g ...]`), el host conserva dos marcas `✓ ✓` contiguas en la fila (`✓ ✓ (160g)`).
- En `vdsen-workout-flow.js` (`UX-F`) se protegió el banner de sustitución contra objetos o cadenas vacías para evitar deformar la interfaz superior.
- No se modificó el renderizador host inline de nutrición para evitar invadir cambios paralelos en `vdsen-cliente.html`; queda documentado como observación menor independiente para sprint de limpieza del monolito.

---

## 3. Evidencia visual y reportes locales

- Capturas antes/después (`17` vistas `before/` vs `db0f841`, `17` vistas `after/`):  
  `t1006-t1025-artifacts/gallery/index.html` y PDF consolidado `t1006-t1025-artifacts/gallery/VDSEN-T1006-T1025-Visual-Review.pdf` (`3,605,255` bytes, uso privado local).
- Reporte JSON completo E2E + Axe + Benchmarks:  
  `t1006-t1025-artifacts/reports/t1006-e2e-and-benchmarks.json` (`PASS: 10, FAIL: 0`; Axe `0` violaciones en `client-after`, `coach-after`, `renewal-after`).
- Experimento Tailwind estático para Coach (`T1015`): gestionado en rama derivada separada `antigravity/t1015-coach-static-tailwind` sin modificar `package.json`/`package-lock.json` ni acoplar riesgos al candidato principal.
