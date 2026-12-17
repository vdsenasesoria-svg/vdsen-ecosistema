# ANTIGRAVITY T969–T985 CHECKPOINT

- **Agente:** Antigravity (`T969–T985`)
- **Rama independiente:** `antigravity/t969-t985-ux-performance`
- **Worktree aislado:** `C:\Users\bonaf\Documents\Antigravity\vdsen-t969-t985-ux`
- **SHA base en `codex/client-app-next`:** `da6971d90d5e4ce8ca01ef8b6da3fb9622d07f72` (verificado posteriormente sin conflictos contra `origin/codex/client-app-next` @ `f50e4b7`, que incluye PRs `#397`, `#398`, `#399` de Claude)
- **Commits de desarrollo en la rama:**
  - Commit 1: `4bd3c4c13fa2ed576d7601e1a397edbe4236a0e5` (`feat(ux): implement VDSEN T969-T985 UX, accessibility, performance, design system and E2E suite`)
  - Commit 2: `567b59fbb9efada91d65b04df2204239f3ed6a06` (`fix(pwa): precache client assets/ux modules in sw.js for T537.7 offline contract`)
- **Puertos reservados (aislados de Claude/Codex):**
  - Servidor local E2E/QA: `127.0.0.1:4179`
  - Emulador Auth aislado: `127.0.0.1:9179`
  - Emulador Firestore aislado: `127.0.0.1:8979`
  - Emulador Storage aislado: `127.0.0.1:9279`
  - Hub de emuladores aislado: `127.0.0.1:4479`
  - Proyecto emulador: `demo-vdsen-ux-t969`
- **Directorio externo de herramientas y capturas (fuera del repo):** `C:\Users\bonaf\.gemini\antigravity\brain\d23017ec-9eb1-408b-959d-90281a788250\t969-t985-artifacts\`
- **Fronteras estrictas respetadas:**
  - Sin ediciones a `assets/coach-client-list.js`, lógica de listado/identidad/diagnóstico de Claude (`T948–T955`), ni lógica científica/autoridad de Codex (`assets/progression-*.js`, `T956–T968`), `api/*`, `firestore.rules`, `storage.rules`, `package.json`, `.release/*`, `.github/workflows/*`, `main` o `PR #290`.
  - Nota explícita sobre `sw.js`: `baseline.cjs unit` detectó la regla crítica `T537.7` que exige precachear en `sw.js` cada `<script src="assets/*.js">` cargado por `vdsen-cliente.html`; se añadió únicamente el bloque de 4 rutas `/assets/ux/*` al arreglo `PRECACHE` manteniendo intactos `BUILD`, `install`, `activate` y `fetch` (Commit 2 `567b59f`).

## Estado actual de fases
- [x] **Fase 1:** Aislamiento de worktree/rama/puertos, verificación de Playwright + Chromium 1243 + `axe-core`, y captura de línea base unitaria intacta en `da6971d9` (`3034 PASS, 20 FAIL, 1 SKIP` archivados externamente en `untouched-unit-baseline.json`).
- [x] **Fase 2:** Auditoría visual, móvil (12 viewports/orientaciones/zoom), `axe-core` WCAG 2.0/2.1/2.2 AA, ergonomía de gimnasio y benchmarks de 5 corridas `BEFORE` (`before-audit.json`, `35` capturas).
- [x] **Fase 3:** Sistema de diseño minimalista (`assets/ux/vdsen-tokens.css`, `vdsen-components.css` + demo local de 8 secciones/13 bloques excluida de prod) y módulos UX desacoplados (`vdsen-rest-timer.js`, `vdsen-training-ergonomics.js`, `vdsen-coach-ux.js`, `vdsen-renewal-ux.js`), hooks mínimos, registro en `deployed-product.cjs` y precache `T537.7` en `sw.js`.
- [x] **Fase 4:** Matriz E2E real en emuladores Firebase (`e2e-matrix.mjs`: **`26 PASS, 0 FAIL, 0 PARTIAL`**, `1 NOT_SUPPORTED_BY_SECURITY_CONTRACT`), auditoría `AFTER` post-cambios (`after-audit.json`, `37` capturas, **`0` violaciones `axe-core`** en las `8` superficies) e inspección visual de pares clave antes/después.
- [x] **Fase 5:** `107/107` PASS en `17` suites dirigidas, `3041 PASS / 20 FAIL / 1 SKIP` en `baseline.cjs unit` (**`0` regresiones nuevas** frente a `da6971d9`), `scripts/release/check.cjs` PASS, `git diff --check` PASS, ensayo limpio de fusión contra `origin/codex/client-app-next` (`f50e4b7`, **0 conflictos**) y los 10 documentos finales bajo `docs/antigravity-t969-t985/`.

## Resumen de mediciones finales verificadas (`BEFORE -> AFTER`)
- **App Cliente (mediana 5 corridas):** `DCL 789 -> 739 ms`, `load 924 -> 867 ms`, `ttiProxy 998 -> 958 ms`, `FCP 388 -> 328 ms`, `LCP 928 -> 896 ms`, `longTasks 3 (566ms) -> 2 (508ms)`, `jsHeap 6.92 -> 6.66 MB`, `scriptBytes 319,621 -> 261,068 B` (`-18.3%`), `totalBytes 1,804,996 -> 1,761,577 B`. (Corrida 3 aislada tuvo latencia externa en Google Fonts de `7431ms` incluida en el registro.)
- **App Coach (mediana 5 corridas):** `DCL 1157 -> 1101 ms`, `load 1183 -> 1127 ms`, `FCP 832 -> 804 ms`, `LCP 1212 -> 1144 ms`, `longTasks 4 (464ms) -> 4 (437ms)`, `totalBytes 2,838,831 -> 2,863,935 B`.
- **Renovación (mediana 5 corridas):** `DCL 245 -> 231 ms`, `load 382 -> 405 ms`, `FCP 240 -> 228 ms`, `LCP 324 -> 304 ms`, `longTasks 57 -> 50 ms`, `totalBytes 122,444 -> 144,127 B`.
- **Ergonomía & Accesibilidad:** Coma decimal aceptada (`82,5 -> 82.5`), `Enter` salta a `REPS`, `saveTop` en teclado `420px` baja de `598 -> 452 px`, pasos por serie `7 -> 6`, `PAUSAR`/`CANCELAR` + recuperación tras recarga en temporizador, `14/14` botones accesibles `<details class="nu-sust">` en Nutrición (`>=44px`), contraste Coach `3.02/2.53` corregido (`0` violaciones `axe` en las `8` superficies), `0` overflow/clip/small en App Cliente y Renovación en los `12` viewports.
- **Pendientes residuales documentados honestamente:** Píldora `Libras` (`clip=1` en ancho extremo `320x568`) y `7` controles secundarios `<44px` dentro de `#clientModal` Coach en móvil, validación en teléfonos físicos Android/iOS (`NO ACREDITADO`), pruebas manuales con lector de pantalla (`NO ACREDITADO`) y subida anónima de fotos en `renovacion.html` (`NOT_SUPPORTED_BY_SECURITY_CONTRACT`).
