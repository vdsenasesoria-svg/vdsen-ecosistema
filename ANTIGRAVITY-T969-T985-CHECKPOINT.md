# ANTIGRAVITY T969–T985 CHECKPOINT

- **Agente:** Antigravity (`T969–T985`)
- **Rama independiente:** `antigravity/t969-t985-ux-performance`
- **Worktree aislado:** `C:\Users\bonaf\Documents\Antigravity\vdsen-t969-t985-ux`
- **SHA canónico base (`origin/codex/client-app-next`):** `da6971d90d5e4ce8ca01ef8b6da3fb9622d07f72` (PR #395 mergeado `2026-12-17T04:19:21Z`)
- **Puertos reservados (aislados de Claude/Codex):**
  - Servidor local E2E/QA: `127.0.0.1:4179`
  - Emulador Auth aislado: `127.0.0.1:9179`
  - Emulador Firestore aislado: `127.0.0.1:8979`
  - Emulador Storage aislado: `127.0.0.1:9279`
  - Hub de emuladores aislado: `127.0.0.1:4479`
  - Proyecto emulador: `demo-vdsen-ux-t969`
- **Directorio externo de herramientas y capturas (fuera del repo):** `C:\Users\bonaf\.gemini\antigravity\brain\d23017ec-9eb1-408b-959d-90281a788250\t969-t985-artifacts\`
- **Fronteras estrictas respetadas:**
  - Sin ediciones a `assets/coach-client-list.js`, panel/lógica de listado e identidad de Claude (`T948–T955`), ni `sw.js`.
  - Sin ediciones a `assets/progression-*.js`, lógica científica/prescripción/idempotencia/autoridad de Codex (`T956–T968`), `api/*`, `firestore.rules`, `storage.rules`, `package.json`, `.release/*`, `.github/workflows/*`, `main` o `PR #290`.

## Estado actual de fases
- [x] **Fase 1:** Inspección inicial de repo, worktrees, PRs abiertos (#290, #196, #135, #54, #46, #43), ramas de Claude/Codex y contratos de registro de assets (`scripts/release/deployed-product.cjs`). Creación de worktree/rama aislados, Playwright + Chromium 1243 + axe-core + línea base unitaria sin modificaciones (`3034 PASS / 20 FAIL / 1 SKIP` — fallos preexistentes archivados externamente en `untouched-unit-baseline.json`).
- [x] **Fase 2:** Auditoría visual, móvil (12 configuraciones de viewport/emulación/zoom), accesibilidad (`axe-core` WCAG 2.0/2.1/2.2 AA), conteo de interacciones de series y mediana de rendimiento de laboratorio de 5 corridas ANTES de cambios + capturas `before/` (`before-audit.json`).
  - Cliente lab 5-run median BEFORE: `DCL 789ms`, `load 924ms`, `ttiProxy 998ms`, `FCP 388ms`, `LCP 928ms`, `CLS 0`, `longTasks 3 (566ms)`, `heap 6.92MB`, `tabSwitch 78ms`, `requests 19`, `totalBytes 1,804,996`.
  - Coach lab 5-run median BEFORE: `DCL 1157ms`, `load 1183ms`, `ttiProxy 1233ms`, `FCP 832ms`, `LCP 1212ms`, `CLS 0`, `longTasks 4 (464ms)`, `heap 13.2MB`, `requests 41`, `totalBytes 2,838,831`.
  - Renovación lab 5-run median BEFORE: `DCL 245ms`, `load 382ms`, `ttiProxy 440ms`, `FCP 240ms`, `LCP 324ms`, `CLS 0`, `longTasks 1 (57ms)`, `requests 7`, `totalBytes 122,444`.
  - Ergonomía & Timer BEFORE: `kbCheck.saveInViewport=false` (`saveTop=598` en viewport teclado `420px`), `enterMovedToReps=false`, `acceptedCommaDirectly=false`, `setLoggingInteractions=7`, `hasPauseBtn=false`, `hasCancelBtn=false`, contexto de ejercicio perdido al recargar tras iniciar descanso.
  - Nutrición BEFORE: `14` controles de sustitución `<div onclick>`, `0` `<button>` accesibles, `0` `<details>` colapsables.
  - Coach BEFORE: `axe-core` `color-contrast` serio en `#clientDetailTabContent` (`3.02`, `#666666` sobre `#1d1a10`), `39–51` botones `<44px`, `2–5` controles recortados en móvil, tarjeta de renovación solapada con barra inferior en `#inicio`.
- [ ] **Fase 3:** Sistema de diseño VDSEN (`assets/ux/vdsen-tokens.css`, `vdsen-components.css` + demo local excluida de prod) y módulos UX desacoplados (`vdsen-rest-timer.js`, `vdsen-training-ergonomics.js`, `vdsen-coach-ux.js`, `vdsen-renewal-ux.js`).
- [ ] **Fase 4:** Suite automatizada de regresión visual (`T982`), matriz E2E sintética con emuladores (`T983`), inspección visual de capturas `after/`, benchmarks AFTER de 5 corridas.
- [ ] **Fase 5:** Gates del repositorio, ensayo de integración contra último `origin/codex/client-app-next`, 11 entregables Markdown e informe final consolidado de 16 puntos.

## Hallazgos preliminares detectados en inspección de código (pre-navegador)
1. **P1 Rendimiento bloqueante en `<head>`:** `vdsen-cliente.html:16` carga `jspdf.umd.min.js` de forma síncrona aunque solo se invoca bajo demanda en exportaciones PDF (`L16764`, `L16855`), a diferencia de `vdsen-coach.html` donde ya fue diferido en PR `#coach-3-polish`. `vdsen-coach.html:12` carga el compilador completo `https://cdn.tailwindcss.com` JIT de manera síncrona en `<head>`.
2. **P1 Ergonomía de entrada estándar en gimnasio (`vdsen-cliente.html` L7891-7903):** A diferencia de la tarjeta Express, los inputs estándar `.workout-set-current` (`carga_*`, `reps_*`, `ics_*`) carecen de `enterkeyhint` y avance por `Enter`, usan `type="number"` sin tolerancia a separador decimal coma `,` de teclados móviles en español, y al fallar validación (`completeSet` L10997) solo lanzan un toast genérico sin enfocar, resaltar ni desplazar el campo faltante.
3. **P1 Botones de edición y acción < 44px:** `EDITAR` en tarjetas completadas estándar (`vdsen-cliente.html:7813`, `padding:6px 12px`), `EDITAR`/`=` en ruta alterna (`L10564`, `height:28px`), botones de fotos/acciones en Coach Renovaciones (`assets/coach-renewals.js` L246 `32px`, L419 `40px`, L430 `36px`).
4. **P1 Temporizador de descanso (`vdsen-cliente.html` L10249, L11554, L3748):** Dos DOM distintos (`.rt` completo y `.rt-compact`), sin control explícito de pausa/reanudación ni cancelación explícita (depende de tocar fuera del modal), y al recargar (`L3748`) se pierden `#restCurrentEx`, `#restLastSet`, `#nextActionHint` y estado de pausa.
5. **P1 UX de Renovación y fotos (`renovacion.html` + `assets/coach-renewals.js`):** En `renovacion.html`, las instrucciones de fotografía están relegadas a texto secundario atenuado al pie del formulario sin guía clara ni aviso antes de salir; en `assets/coach-renewals.js` (donde reside la carga real por `storage.rules`), no hay vista previa antes de confirmar, barra de progreso por foto ni visor ampliado para comparación clínica del Coach.
