# T1015 — Compilación estática de Tailwind CSS para App Coach (`vdsen-coach.html`)

- **Rama experimental**: `antigravity/t1015-coach-static-tailwind` (derivada de `antigravity/t1006-t1025-product-refinement`)
- **Estado**: `EXPERIMENTAL` / `PREPARADO PARA INTEGRACIÓN` (sin modificaciones a `package.json` ni `package-lock.json` raíz)

---

## 1. Pipeline reproducible (`scripts/build/build-coach-tailwind.cjs`)

Se reemplazó el compilador JIT en tiempo de ejecución (`<script src="https://cdn.tailwindcss.com"></script>` en `vdsen-coach.html:12`) por una hoja CSS estática minificada y versionada en `assets/ux/vdsen-coach-tailwind.css` (`13,157` bytes en disco).

- **Resolución portable del CLI**:
  - Lee `VDSEN_TAILWIND_CLI` si está definido, o resuelve `tailwindcss/lib/cli.js` mediante `require.resolve` usando `repoRoot` y `NODE_PATH` (sin rutas absolutas personales).
- **Fuentes escaneadas** (`--content` en `build-coach-tailwind.cjs`):
  - `vdsen-coach.html`
  - `assets/coach-*.js`, `assets/coach-image-upload/*.js`, `assets/client-export/*.js`, `assets/exercise-visual-*.js`
  - `assets/engine-diagnostics.js`, `assets/renewals.js`, `assets/sra-context.js`, `assets/progression-*.js`, `assets/equipment-*.js`
  - `assets/ux/vdsen-coach-ux.js`, `assets/ux/vdsen-photo-comparator.js`
- **Verificación de deriva (`--check`)**: recompila a un directorio temporal en `os.tmpdir()` y exige igualdad byte a byte contra `assets/ux/vdsen-coach-tailwind.css`.
- **Compatibilidad E2E y superficie de release**:
  - Registrado `'assets/ux/vdsen-coach-tailwind.css'` en `scripts/release/deployed-product.cjs` (`SERVED` y `CANDIDATE_ONLY`), `tests/release-infrastructure.test.js` y `tests/t672-app-release-candidate.test.js`.
  - Actualizados los 6 scripts E2E de Coach (`client-export-browser-e2e.cjs`, `coach-client-list-e2e.cjs`, `coach-next-integration-e2e.cjs`, `coach-recovery-two-browsers-e2e.cjs`, `coach-runtime-e2e.cjs`, `vdsen-functional-contract-e2e.cjs` + MIME `text/css` en línea 244) para aceptar tanto el enlace estático como la etiqueta CDN heredada.

---

## 2. Benchmarks reales comparativos JIT CDN vs CSS Estático (`vdsen-coach.html`)

Mediciones de mediana sobre `5` corridas por escenario en navegador Chromium (`bench-t1015.mjs`, `mode: harness`, bloqueando únicamente fuentes externas para aislar `cdn.tailwindcss.com` frente a `assets/ux/vdsen-coach-tailwind.css`):

| Escenario (mediana 5 corridas) | Tailwind JIT (`07053a0`) | Tailwind Estático (`UX-D`) | Diferencia |
|---|---:|---:|---:|
| Transferencia CDN Tailwind (`twCdnBytes`) | 407,279 B | 0 B | -407,279 B (-100%) |
| `extBytes` totales | 422,580 B | 15,301 B | -407,279 B (-96.4%) |
| `cssOwnBytes` propios | 28,145 B | 41,302 B | +13,157 B |
| `ownBytes` propios totales | 2,477,095 B | 2,490,266 B | +13,171 B (+0.53%) |
| Peticiones totales | 45 | 44 | -1 |
| **Cold Fast — FCP** | 952 ms | 256 ms | -696 ms (-73.1%) |
| **Cold Fast — DCL** | 1,195 ms | 445 ms | -750 ms (-62.8%) |
| **Cold Fast — Load** | 1,213 ms | 462 ms | -751 ms (-61.9%) |
| **Cold Fast — Interactivo** | 1,263 ms | 507 ms | -756 ms (-59.9%) |
| **Warm Fast — FCP** | 612 ms | 192 ms | -420 ms (-68.6%) |
| **Warm Fast — DCL** | 757 ms | 350 ms | -407 ms (-53.8%) |
| **Warm Fast — Interactivo** | 806 ms | 399 ms | -407 ms (-50.5%) |
| **Cold 4G + 4x CPU — FCP** | 5,308 ms | 1,008 ms | -4,300 ms (-81.0%) |
| **Cold 4G + 4x CPU — DCL** | 14,241 ms | 13,409 ms | -832 ms (-5.8%) |
| **Cold 4G + 4x CPU — Interactivo** | 14,585 ms | 13,701 ms | -884 ms (-6.1%) |

---

## 3. Verificación visual y rollback

- Capturas estáticas verificadas (`1366x768`: `scrollWidth=1366`, `bodyBg=rgb(10, 10, 10)`; `390x844`: `scrollWidth=390`, `hasNavBar=true`) en:
  - `t1006-t1025-artifacts/t1015-static-coach-1366x768.png`
  - `t1006-t1025-artifacts/t1015-static-coach-390x844.png`
- Reporte JSON completo: `t1006-t1025-artifacts/reports/t1015-coach-tailwind-benchmark.json`.
- **Reversibilidad inmediata**: basta descartar esta rama o restaurar `<script src="https://cdn.tailwindcss.com"></script>` en `vdsen-coach.html:12` sin afectar datos ni `package.json`.
