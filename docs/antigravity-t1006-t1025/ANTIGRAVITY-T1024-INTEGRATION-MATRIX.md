# T1024 — Matriz de integración de 5 vías y compatibilidad entre agentes

Fecha de ejecución: `2026-12-17`  
Rama base canónica observada: `origin/codex/client-app-next` @ `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3` (incluye PR `#401` historial espejo `09bc416`, PR `#402` `551210b` y PR `#403` `53505c0`).

---

## 1. Referencias evaluadas (`git fetch origin --prune`)

| Rama / PR | SHA exacto evaluado | Estado remoto |
|---|---|---|
| `origin/codex/client-app-next` | `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3` | Canónica actual |
| PR `#396` (`origin/codex/t956-t968-engine-validation`) | `08f33ef2127886ce5ed6b853df26c9bed901c0a8` | Draft `MERGEABLE` |
| PR `#400` (`origin/antigravity/t969-t985-ux-performance`) | `db0f841ccae860780c39e97ff5275548135c0c04` | Draft `MERGEABLE` |
| PR `#404` (`origin/codex/t986-t1005-engine-continuity`) | `2103e67b197893177314c79a8a18926a9fa4c946` | Draft `MERGEABLE` |
| `origin/codex/t969-historial-espejo` | `5591c4d27f27424acadab5dca6f10b2734bf57ba` | Ya integrado en `09bc416` |
| `antigravity/t1006-t1025-product-refinement` (`T1006–T1025`) | `07053a07be22a52ff31648c4c7f2bc65385ed462` | Candidato principal |
| `antigravity/t1015-coach-static-tailwind` (`UX-D`) | `f98cd5fe15f45460c4b5cfcb64e8648b3e4929ac` | Rama experimental aislada |
| PR `#290` (`origin/codex/a2-atomic-v2-plan-activation`) | `71d4469032331fa57cdad407fa44756d3abd9cd5` | Preservado intacto |

---

## 2. Resultados en worktrees detached aislados

Todos los merges se probaron en worktrees temporales `vdsen-t1024-tmp-*` desde `origin/codex/client-app-next` (`53505c0`), ejecutando `node scripts/release/check.cjs` (variables PR `GITHUB_EVENT_NAME=pull_request`, `GITHUB_REF=refs/pull/0/merge`) y las suites dirigidas aplicables (`t537`, `t894-public-site-surface`, `t672`, `t969-t985`, `t1006-t1025`, `coach-3-polish`).

| Combo | Composición exacta | Resultado Merge | `check.cjs` | Pruebas dirigidas | Archivos en conflicto |
|---|---|---|---|---|---|
| **A** | `codex/client-app-next` (`53505c0`) | N/A (base) | `PASS` (exit 0) | `23/23 PASS` (`0` fail, `0` skip) | Ninguno |
| **B** | `53505c0` + PR `#400` (`db0f841`) | `MERGE_CLEAN` | `PASS` (exit 0) | `30/30 PASS` (`0` fail, `0` skip) | Ninguno |
| **C** | `53505c0` + PR `#396` (`08f33ef`) | `MERGE_CLEAN` | `PASS` (exit 0) | `23/23 PASS` (`0` fail, `0` skip) | Ninguno |
| **D** | `53505c0` + PR `#396` + PR `#400` | `MERGE_CLEAN` | `PASS` (exit 0) | `30/30 PASS` (`0` fail, `0` skip) | Ninguno |
| **E** | `53505c0` + PR `#396` + `antigravity/t1006-t1025-product-refinement` (`07053a0`) | `MERGE_CLEAN` | `PASS` (exit 0) | `40/40 PASS` (`0` fail, `0` skip) | Ninguno |
| **E + UX-D** | `53505c0` + PR `#396` + `antigravity/t1015-coach-static-tailwind` (`f98cd5f`) | `MERGE_CLEAN` | `PASS` (exit 0) | `40/40 PASS` (`0` fail, `0` skip) | Ninguno |
| **E + PR #404** | `53505c0` + PR `#396` + PR `#404` (`2103e67`) + `07053a0` | `MERGE_CLEAN` | `PASS` (exit 0) | `40/40 PASS` (`0` fail, `0` skip) | Ninguno |
| **E + Hist** | `53505c0` + `t969-historial-espejo` (`5591c4d`) + `07053a0` | `MERGE_CLEAN` | `PASS` (exit 0) | `40/40 PASS` (`0` fail, `0` skip) | Ninguno |

---

## 3. Análisis de zonas compartidas y secuencia recomendada para Claude / Propietario

1. **Superposición superficial mínima en HTML monolíticos**:
   - `antigravity/t1006-t1025-product-refinement` añade únicamente el adaptador `_uxClientCtx()` y el `<script src="assets/ux/vdsen-workout-flow.js"></script>` en `vdsen-cliente.html`, y `<script src="assets/ux/vdsen-photo-comparator.js"></script>` en `vdsen-coach.html`, sin tocar la lógica `#clientes` de Claude ni la matemática ni escritura del motor de Codex (`PR #396`, `PR #404`, `PR #401`).
   - En `tests/release-infrastructure.test.js` (`L528/533`), `tests/t672-app-release-candidate.test.js` (`L12`) y `scripts/release/deployed-product.cjs`, tanto `53505c0` como `PR #396`/`PR #404` respetan los arreglos `CANDIDATE_ONLY`/`SERVED` sin colisiones. Si otro PR posterior agregara nuevos assets en `CANDIDATE_ONLY`, bastará mantener orden ASCII en `tests/release-infrastructure.test.js` al integrar.
2. **Secuencia recomendada de integración sobre `codex/client-app-next`** (decisión final de Claude / Propietario):
   1. Integrar primero los cambios de motor/continuidad de Codex (`PR #396` / `PR #404`, según prioridad operativa).
   2. Integrar el paquete UX consolidado (`antigravity/t1006-t1025-product-refinement`, que ya contiene como ancestro el trabajo de PR `#400` @ `db0f841` — sustituye la necesidad de fusionar PR `#400` por separado o permite revisar la evolución completa en secuencia).
   3. Evaluar por separado el experimento de rendimiento `antigravity/t1015-coach-static-tailwind` (`UX-D`) para eliminar `cdn.tailwindcss.com` en Coach cuando el equipo apruebe el paso `node scripts/build/build-coach-tailwind.cjs --check` en CI.
   4. Tras cualquier publicación A4 de nuevos archivos públicos (`assets/ux/*`, `renovacion.html`), actualizar `.release/deployed-product.json` y mover esas rutas de `CANDIDATE_ONLY` en `scripts/release/deployed-product.cjs` según el procedimiento protegido existente.
