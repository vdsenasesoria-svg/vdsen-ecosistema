# ANTIGRAVITY T1006–T1025 CHECKPOINT

- **Repositorio**: `vdsenasesoria-svg/vdsen-ecosistema`
- **Rama canónica de referencia al cierre**: `origin/codex/client-app-next` @ `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3`
- **Rama principal Antigravity**: `antigravity/t1006-t1025-product-refinement` (worktree `C:\Users\bonaf\Documents\Antigravity\vdsen-t1006-t1025-refinement`, derivada de PR `#400` @ `db0f841ccae860780c39e97ff5275548135c0c04`)
- **Rama experimental Coach Tailwind**: `antigravity/t1015-coach-static-tailwind` (worktree `C:\Users\bonaf\Documents\Antigravity\vdsen-t1015-static-tailwind`, rebased sobre `antigravity/t1006-t1025-product-refinement`)
- **Invariantes preservados**: `NUMERIC_APPLY_ENABLED=false`; sin cambios en `main`, `codex/client-app-next`, PR `#290`, PR `#400`, `.github/workflows/*`, `firestore.rules`, `storage.rules`, `package.json`, `package-lock.json` ni datos reales.

---

## 1. Inventario de paquetes en `antigravity/t1006-t1025-product-refinement`

1. **`UX-A` (`ff9f9ea`)**: Diagnóstico `T1023`, copy humano en Inicio (`vdsen-training-ergonomics.js`), wrap `#clientNavBar` 320px y objetivos `>=44px` (`vdsen-components.css`), guardas `Alt+1..4` en inputs y focus trap de lightbox (`vdsen-coach-ux.js`).
2. **`UX-B` (`da8a4be`)**: Flujo continuo de series, tarjeta cardio acoplada, banners de sustitución y contexto scoped en `assets/ux/vdsen-workout-flow.js`, puente `_uxClientCtx()` en `vdsen-cliente.html`, actualización de `sw.js` y registro de superficie en `deployed-product.cjs`, `release-infrastructure.test.js`, `t672-app-release-candidate.test.js`.
3. **`UX-C` (`1480a05`)**: Timer v2 `vdsen_rest_ctx_v2` scoped (`uid/planId/planRevision`) con protección contra salto de reloj (`performance.now()`), mini-barra `#uxRestMiniBar` multi-pestaña, tono WebAudio opcional, limpieza en logout/cancel y continuidad de sesión (`vdsen-rest-timer.js`, `vdsen-workout-flow.js`, `vdsen-components.css`).
4. **`UX-E` (`2c7fe1e`)**: Extracción de `assets/ux/vdsen-renewal.css` (`1,519` B vs `26,068` B) conectada en `renovacion.html:34`, guía Alt-A en `vdsen-renewal-ux.js`, prototipos aislados en `docs/antigravity-t1006-t1025/prototypes/` (`photo-auth-client-prototype.html`, `photo-scoped-grant-prototype.html`, `photo-grant-validator.cjs`), comparador experimental `assets/ux/vdsen-photo-comparator.js` conectado en `vdsen-coach.html:2461`.
5. **`UX-F` (`0648211`)**: Correcciones detectadas en emuladores y pruebas reales (`log_W_D_E_sS`, banner objeto/numérico, dock cardio sobre `#tabEntr.scrollTop`, gating `_planLoadSettled` + `_userInteractedInApp`, limpieza `vdsen_last_tab` en logout, mini-bar título `.rt-cur-t`, padding teclado `65vh`, `body.ux-rest-mini-open` `96px`, contraste dark `--ux-danger: #EA7A6E` y `.sp-target`), `tests/t1006-t1025-refinement.test.js` (`10/10 PASS`) y suite E2E/Benchmarks/Galería `tests/antigravity-ux/t1006-verify-and-gallery.mjs` (`E01`–`E10`: `10/10 PASS` en emuladores locales `demo-vdsen-ux-t1006`).
6. **`UX-G` (`07053a0`)**: `docs/antigravity-t1006-t1025/ANTIGRAVITY-T1016-PERFORMANCE-BENCHMARKS.md`, `docs/antigravity-t1006-t1025/ANTIGRAVITY-T1018-PHOTO-ALTERNATIVES.md`, `docs/antigravity-t1006-t1025/ANTIGRAVITY-T1006-T1025-SUMMARY.md`.
7. **Cierre `T1024`**: `docs/antigravity-t1006-t1025/ANTIGRAVITY-T1024-INTEGRATION-MATRIX.md` y este checkpoint (`ANTIGRAVITY-T1006-T1025-CHECKPOINT.md`).

---

## 2. Rama experimental separada `antigravity/t1015-coach-static-tailwind` (`UX-D`)

- `scripts/build/build-coach-tailwind.cjs` (con resolución portable via `VDSEN_TAILWIND_CLI` / `NODE_PATH` y modo `--check`).
- `assets/ux/vdsen-coach-tailwind.css` (`13,157` B minificados).
- `vdsen-coach.html:12` usando `<link rel="stylesheet" href="assets/ux/vdsen-coach-tailwind.css">`.
- Compatibilidad en los 6 scripts E2E (`client-export-browser-e2e.cjs`, `coach-client-list-e2e.cjs`, `coach-next-integration-e2e.cjs`, `coach-recovery-two-browsers-e2e.cjs`, `coach-runtime-e2e.cjs`, `vdsen-functional-contract-e2e.cjs` + MIME CSS en línea 244), registro en `deployed-product.cjs`, `tests/release-infrastructure.test.js`, `tests/t672-app-release-candidate.test.js`, y `docs/antigravity-t1006-t1025/ANTIGRAVITY-T1015-STATIC-TAILWIND.md`.

---

## 3. Artefactos locales generados (fuera del repositorio Git)

- Herramientas: `C:\Users\bonaf\.gemini\antigravity\brain\d23017ec-9eb1-408b-959d-90281a788250\t1006-t1025-tools`
- Capturas y reportes: `C:\Users\bonaf\.gemini\antigravity\brain\d23017ec-9eb1-408b-959d-90281a788250\t1006-t1025-artifacts`:
  - `gallery/index.html` (`17` pares before/after)
  - `gallery/VDSEN-T1006-T1025-Visual-Review.pdf` (`3,605,255` B)
  - `reports/t1006-e2e-and-benchmarks.json` (`10/10 PASS` + Axe WCAG 2.2 AA `0` violaciones + benchmarks 5 corridas)
  - `reports/t1015-coach-tailwind-benchmark.json` (comparativa JIT vs Static `5` corridas)
  - `t1015-static-coach-1366x768.png` y `t1015-static-coach-390x844.png`

---

## 4. Brechas y advertencias honestas registradas

1. En Windows, `node scripts/release/baseline.cjs unit` registró `PASS: 3071, FAIL: 0, CANCELLED: 0, SKIP: 1` (skip de plataforma `{ skip: process.platform === 'win32' }` en `tests/t894-public-log-redaction.test.js`, lo que dispara `TEST_BASELINE_MATCH=NO` únicamente bajo Windows además de 13 entradas heredadas en `FIXED_BASELINE_FAILURES`). En CI Linux no aplica el skip de `win32`.
2. Toda la validación funcional con emuladores (`demo-vdsen-ux-t1006`) se ejecutó en entorno local aislado; ninguna función se ha fusionado ni desplegado en producción (`DESPLEGADO` = NO).
3. En la inspección visual de nutrición (`06-cliente-nutricion-sustitucion-360x800.png`) persiste una doble marca `✓ ✓` preexistente en el renderizador host inline de `vdsen-cliente.html` (fuera del alcance modular para evitar interferencias paralelas).
