# ANTIGRAVITY UX & VISUAL AUDIT (`T969`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (Playwright Chromium + `axe-core` + emuladores Firebase Auth/Firestore/Storage)
- **Rama aislada:** `antigravity/t969-t985-ux-performance` (worktree `<isolated-worktree>`)
- **Artefactos base:** [before-audit.json](<local-artifacts-dir>/reports/before-audit.json) · [after-audit.json](<local-artifacts-dir>/reports/after-audit.json)

---

## 1. Resumen ejecutivo

La auditoría inicial (`BEFORE`) sobre App Cliente (`vdsen-cliente.html`), App Coach (`vdsen-coach.html`) y Ficha de Renovación (`renovacion.html`) identificó **0 defectos P0 no aislables**, **7 defectos P1 de alta fricción operativa** y **5 oportunidades P2/P3** en ergonomía de gimnasio, contraste WCAG AA, objetivos táctiles `<44px`, recorte de pestañas en Coach móvil y transparencia del motor científico (`NUMERIC_APPLY_ENABLED=false`). Todos los defectos P1 dentro del alcance `T969–T985` quedaron corregidos mediante módulos desacoplados en `assets/ux/`.

---

## 2. Catálogo priorizado de hallazgos (P0–P3)

| ID | Severidad | App / Archivo | Defecto detectado (`BEFORE`) | Corrección (`AFTER`) & Estado |
|---|---|---|---|---|
| `UX-01` | **P1** | App Cliente (`carga_*`, `reps_*`, [vdsen-cliente.html](vdsen-cliente.html)) | `type="number"` rechazaba coma decimal (`82,5` -> `""`), sin `enterkeyhint`, sin avance por `Enter` a `REPS`, teclado virtual tapaba botón Guardar (`saveTop=598 > vh=420`) y validación fallida mostraba solo toast sin enfocar campo | **CORREGIDO** en [vdsen-training-ergonomics.js](assets/ux/vdsen-training-ergonomics.js): `type="text"` + `normalizeDecimalInput` (`82,5` -> `82.5`), `Enter` salta a `reps_`, scroll en foco (`saveTop` baja a `452px`), foco + error inline, anti-doble-tap `500ms`. |
| `UX-02` | **P1** | App Cliente (Temporizador `.rt`, [vdsen-cliente.html](vdsen-cliente.html)) | Sin botón de pausa ni cancelación explícita (`hasPauseBtn=false`, `hasCancelBtn=false`) y pérdida de contexto de ejercicio tras recargar la PWA (`ctxLs=false`) | **CORREGIDO** en [vdsen-rest-timer.js](assets/ux/vdsen-rest-timer.js): `PAUSAR`/`REANUDAR` por timestamp, `CANCELAR`, recuperación tras recarga/visibility (`vdsen_rest_ctx_v1`) sin reescribir tiempos científicos. |
| `UX-03` | **P1** | App Cliente (Sustituciones en Nutrición) | `14` controles `<div onclick>` sin semántica de teclado (`0` `<button>` accesibles, listas expandidas ocupando toda la pantalla) | **CORREGIDO** en [vdsen-cliente.html](vdsen-cliente.html) + [vdsen-components.css](assets/ux/vdsen-components.css): `7` acordeones `<details class="nu-sust">` con `14` `<button class="nu-sust-opt">` `>=44px`. |
| `UX-04` | **P1** | App Coach (`#clientModal` móvil `390x844`) | `1` violación `axe-core` `color-contrast` (`serious`, ratio `3.02` y `2.53` en texto `#666666`/`#555555`), `3–5` botones/pestañas recortados en bordes (`clipped=3`), `43` elementos `<44px` | **CORREGIDO** en [vdsen-components.css](assets/ux/vdsen-components.css) + [vdsen-coach-ux.js](assets/ux/vdsen-coach-ux.js): `0` violaciones `axe`, `clipped=0` en `390x844` (queda `1` recorte en `320x568` sobre píldora `Libras` documentado), `<44px` bajó `43 -> 7`. |
| `UX-05` | **P1** | App Cliente (`EDITAR` serie & `<summary>` Home) | Botón `EDITAR` `<44px`, `8` `<summary>` de Decision Trace de `24px` en Home y falta de estado explícito de sincronización/offline | **CORREGIDO**: `.ux-edit-44` (`44px`), `#tabResumen summary` `>=44px` (`small=0` en los 12 viewports Cliente) e indicador de 7 estados `#uxHeaderSyncPill`. |
| `UX-06` | **P1** | Renovación (`renovacion.html` + `assets/coach-renewals.js`) | Guía de fotos solo en nota secundaria al pie de `renovacion.html`, sin progreso visible ni bloqueo `beforeunload`; en Coach faltaba previsualización previa y zoom clínico | **CORREGIDO** en [vdsen-renewal-ux.js](assets/ux/vdsen-renewal-ux.js) + [vdsen-coach-ux.js](assets/ux/vdsen-coach-ux.js). Subida anónima en `renovacion.html` sigue `NOT_SUPPORTED_BY_SECURITY_CONTRACT`. |
| `UX-07` | **P1** | App Cliente (`<head>` jsPDF) | Carga síncrona de `jspdf.umd.min.js` en `<head>` bloqueando arranque | **CORREGIDO** en [vdsen-cliente.html](vdsen-cliente.html): `_ensureClientJsPDF()` diferido solo al exportar (`scriptBytes`: `319,621 -> 261,068 B`). |
| `UX-08` | **P2** | App Cliente (Veracidad motor & unidad `LB`) | Banner de observación del motor poco destacado al abrir Home y falta de contexto explícito de unidad activa en historial | **CORREGIDO** (`T974`, `T975`): tira de 7 preguntas + banner `NUMERIC_APPLY` OFF y badge `[data-ux-history-scope]`. |
| `UX-09` | **P2** | App Coach (`<head>` Tailwind JIT CDN) | `<script src="https://cdn.tailwindcss.com"></script>` síncrono en [vdsen-coach.html](vdsen-coach.html#L12) (~`933 KB` JS) | **DOCUMENTADO (no reempaquetado)** para evitar build-step no autorizado (`package.json` congelado). |
| `UX-10` | **P2** | App Coach (`320x568` + selects secundarios `#clientModal`) | En `320x568` queda `1` botón recortado (`Libras`) y `5–7` `<select>`/`<summary>` secundarios en `30–41px`; placeholder largo del buscador `#inicio` recorta última letra a `390px` (área protegida de Claude) | **PARCIAL / DOCUMENTADO**: se preservó frontera estricta con Claude (`T948–T955`); recomendado en próxima ventana. |
| `UX-11` | **P3** | App Cliente (`toggleLightMode`) | `toggleLightMode()` en [vdsen-cliente.html](vdsen-cliente.html#L14034) fuerza dark mode | **PRESERVADO** por contrato; tokens claros validados aparte en [vdsen-tokens.css](assets/ux/vdsen-tokens.css) y [design-system-demo.html](docs/antigravity-t969-t985/design-system-demo.html). |

---

## 3. Evidencia visual de contraste principal

- **Home Cliente (`390x844`):** [Before](<local-artifacts-dir>/before/cliente-home-390x844.png) vs [After](<local-artifacts-dir>/after/cliente-home-390x844.png)
- **Entreno Cliente (`360x800`):** [Before](<local-artifacts-dir>/before/cliente-entreno-360x800.png) vs [After](<local-artifacts-dir>/after/cliente-entreno-360x800.png)
- **Rest Timer (`360x800`):** [Before](<local-artifacts-dir>/before/cliente-rest-timer-360x800.png) vs [After](<local-artifacts-dir>/after/cliente-rest-timer-360x800.png)
- **Expediente Coach (`390x844`):** [Before](<local-artifacts-dir>/before/coach-detail-390x844.png) vs [After](<local-artifacts-dir>/after/coach-detail-390x844.png)
