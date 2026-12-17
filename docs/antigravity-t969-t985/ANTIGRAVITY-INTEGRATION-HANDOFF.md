# ANTIGRAVITY INTEGRATION HANDOFF (`T969–T985`)

- **Rama independiente:** `antigravity/t969-t985-ux-performance` (worktree `C:\Users\bonaf\Documents\Antigravity\vdsen-t969-t985-ux`)
- **Commit base en `codex/client-app-next`:** `da6971d90d5e4ce8ca01ef8b6da3fb9622d07f72`
- **Commits de trabajo en esta rama:**
  1. `4bd3c4c13fa2ed576d7601e1a397edbe4236a0e5` — módulos UX/A11y/Perf/E2E/Diseño, hooks mínimos, registros y 9 reportes
  2. `567b59fbb9efada91d65b04df2204239f3ed6a06` — inclusión de los 4 activos cliente (`assets/ux/*`) en `PRECACHE` de `sw.js` (`T537.7`)
- **Estado general:** `PREPARADO PARA INTEGRACIÓN` (no fusionado en `codex/client-app-next`, no desplegado)

---

## 1. Mapa de archivos modificados y agregados

### Archivos existentes con parche mínimo y delimitado
| Archivo | Cambio exacto | Riesgo de conflicto con Claude / Codex |
|---|---|---|
| [vdsen-cliente.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-cliente.html) | Eliminación de `<script src="...jspdf...">` síncrono + `_ensureClientJsPDF()` bajo demanda, `window._uxClientCtx`, acotamiento de `MutationObserver` de `_SET_DRAFTS` a `#tabEntr`/`#exPanel`, `<details class="nu-sust">` + `<button class="nu-sust-opt">`, botón `EDITAR` `44px`, enlaces `<link>`/`<script>` a `assets/ux/*` (sin tocar `progression-*`) | **Bajo**: sin cambios en `assets/progression-*.js`; revisar únicamente si Codex/Claude tocan `<head>` o `renderNutritionTab` |
| [vdsen-coach.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-coach.html) | Inclusión mínima de `vdsen-tokens.css`, `vdsen-components.css` y `vdsen-coach-ux.js` en cabecera/cierre (**sin tocar listado de clientes ni diagnósticos de Claude**) | **Muy bajo**: verificado contra PR `#397` (`3b14597`) — auto-merge limpio con **0 conflictos** en `f50e4b7` |
| [sw.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/sw.js) | `PRECACHE` añade `/assets/ux/{vdsen-tokens.css,vdsen-components.css,vdsen-rest-timer.js,vdsen-training-ergonomics.js}`; `BUILD`, `install`, `activate` y `fetch` intactos | **Bajo**: necesario por regla crítica `T537.7`; revisar manualmente si otro agente edita `PRECACHE` |
| [renovacion.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/renovacion.html) | Enlaces de lectura/UX (`vdsen-tokens.css`, `vdsen-components.css`, `vdsen-renewal-ux.js`) sin tocar reglas, `localStorage` ni Firebase Auth/Storage (`T897` PASS) | **Nulo** |
| [assets/coach-renewals.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/coach-renewals.js) | Invocación opcional `window.VDSEN_COACH_PHOTO_UX.renderPreUploadPreview(...)` manteniendo Storage rules (`T898`) y permisos intactos | **Muy bajo** |
| [manifest.json](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/manifest.json) | `theme_color` alineado a `#C6FF00` preservando `start_url`, `scope` y tamaño de icono `192x192 512x512` (`T155-H` / `T156-H` PASS) | **Muy bajo** |
| [deployed-product.cjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/scripts/release/deployed-product.cjs), [release-infrastructure.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/release-infrastructure.test.js), [t672-app-release-candidate.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t672-app-release-candidate.test.js) | Registro obligatorio de las `6` rutas `assets/ux/*` en `SERVED_PATHS` / `CANDIDATE_ONLY_SERVED_PATHS` / `ADDED_LATER` | **Bajo**: solo lista de rutas nuevas en `CANDIDATE_ONLY` |

### Archivos nuevos independientes (0 conflictos esperados)
- Módulos UX desacoplados: `assets/ux/{vdsen-tokens.css,vdsen-components.css,vdsen-rest-timer.js,vdsen-training-ergonomics.js,vdsen-coach-ux.js,vdsen-renewal-ux.js}`
- Suite UX + arnés aislado sintético: `tests/t969-t985-ux-modules.test.js`, `tests/antigravity-ux/*`
- Documentación y demo local excluidos de prod: `docs/antigravity-t969-t985/*`, [ANTIGRAVITY-T969-T985-CHECKPOINT.md](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/ANTIGRAVITY-T969-T985-CHECKPOINT.md)

---

## 2. Verificación de convivencia con Claude Code, Codex y PR #290

1. **Claude Code (`T948–T955`, ya integrado en `origin/codex/client-app-next` @ `f50e4b7` vía PRs `#397`, `#398`, `#399`):**
   - El ensayo aislado de fusión en worktree temporal (`git worktree add --detach ... f50e4b7` + `git merge --no-commit --no-ff antigravity/t969-t985-ux-performance`) terminó con salida **`0`** (`Automatic merge went well`, **0 conflictos** incluso sobre [vdsen-coach.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-coach.html) modificada por PR `#397`).
   - Se respetó intacto `assets/coach-client-list.js`, la lógica de identidad y diagnóstico `#clientes` de Claude.
2. **Codex (`T956–T968`, PR Draft `#396` `codex/t956-t968-engine-validation` @ `08f33ef`):**
   - **0 archivos en común** (PR `#396` opera exclusivamente sobre `assets/progression-*.js`, `scripts/engine-validation/*`, `docs/engine-validation/*`, `tests/t956-t968/*` y `CODEX-T956-T968-CHECKPOINT.md`).
3. **PR #290 (`codex/a2-atomic-v2-plan-activation`):**
   - **0 archivos en común** (`api/_planActivationSync.js`, `scripts/pilot/*`, `.github/workflows/vdsen-numeric-pilot.yml`, etc. totalmente intactos).

---

## 3. Verificaciones oficiales acreditadas sobre Commit 2 (`567b59fb`)

- **17 suites dirigidas (incluye `T537.7`, `T321`, `T555`, `T700`, `T593F`, `T592`, `T897`, `T894`, `T155-H`, `T156-H`, `release-infrastructure`, `T672`, `T969–T985`):** **`107 PASS, 0 FAIL, 0 SKIP, 0 CANCELLED`**.
- **Release Check (`scripts/release/check.cjs` con contexto PR):** **`PASS`** (salida `0`).
- **Higiene Git (`git diff --check`) y escaneo PII/secretos:** **`0` errores de formato**, **`0` secretos/PII/teléfonos reales**.
- **Suite unitaria completa (`node scripts/release/baseline.cjs unit`):**
  - Resultado crudo en Commit 2 (`567b59f`): **`3041 PASS, 20 FAIL, 0 CANCELLED, 1 SKIP`** (`gate: FAIL` por los 21 ítems preexistentes en entorno Windows que no figuran como Fixed en `.release/known-baseline-failures.json`).
  - Comparación contra línea base intacta `da6971d9` (`3034 PASS, 20 FAIL, 0 CANCELLED, 1 SKIP`): **`+7 PASS` reales**, **`0` regresiones nuevas (`ADDED_REGRESSIONS: 0`)**, **`0` fallos críticos nuevos (`ADDED_CRITICAL: []`)**.
- **Matriz E2E en Emuladores Firebase aislados (`e2e-matrix.mjs`):** **`26 PASS, 0 FAIL, 0 PARTIAL`**, más `1 NOT_SUPPORTED_BY_SECURITY_CONTRACT` (`R_PHOTO_POLICY`).
- **Auditoría visual / `axe-core` (`after-audit.json`):** **`0` violaciones `axe-core`** en las `8` superficies; `0` overflow/clip/small en App Cliente y Renovación a lo largo de los `12` viewports.

---

## 4. Orden recomendado de integración y decisiones del propietario

### Orden de integración sugerido sobre `codex/client-app-next`
1. Integrar primero cambios pendientes de motor/identidad si corresponde (**Codex PR `#396`**, pues tiene `0` traslape de archivos con UX y sus validaciones de progresión ya operan aparte).
2. Rebase / merge de **`antigravity/t969-t985-ux-performance`** sobre el tip actualizado de `codex/client-app-next`, verificando en CI de Ubuntu (`release-check` + `baseline.cjs unit` + `emulator` + `t897-renewals` + `t537-write-boundary`).
3. Ejecutar flujo estándar **A3/A4 controlado** cuando el propietario decida promover a `staging` / `Production` y actualizar `.release/deployed-product.json` en la etapa de liberación aprobada.

### Decisiones reservadas exclusivamente al propietario
1. Aprobar la fusión hacia `codex/client-app-next` y programar ventana A4 para publicar cambios en App Cliente / App Coach / `renovacion.html` / `sw.js`.
2. Decidir si en una iteración futura se autoriza:
   - Precompilación estática de Tailwind en App Coach (`package.json` / build-step) para eliminar los `~933 KB` JIT de `cdn.tailwindcss.com`.
   - Subida privada autenticada de fotografías desde App Cliente o comparador clínico lado-a-lado (manteniendo bloqueado `renovacion.html` anónimo).
   - Validación manual con dispositivos Android/iOS físicos y lectores de pantalla reales (VoiceOver / TalkBack / NVDA).
   - Activación de cualquiera de las propuestas del roadmap [ANTIGRAVITY-PRODUCT-ROADMAP.md](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/ANTIGRAVITY-PRODUCT-ROADMAP.md).
