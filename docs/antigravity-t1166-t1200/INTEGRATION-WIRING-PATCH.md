# T1197 — Parche de Cableado e Integración Final (Para Integrador Claude Code)

Para preservar intactos `scripts/release/deployed-product.cjs` y `sw.js` sin colisiones durante el trabajo paralelo `T1136–T1165`, los nuevos módulos `T1166–T1200` se entregan encapsulados y probados en `assets/ux/*` con las siguientes inserciones exactas listas para el commit de integración final:

## 1. `vdsen-cliente.html`
- En `<head>` (después de `vdsen-components.css`):
  `<link rel="stylesheet" href="assets/ux/vdsen-product-ux.css">`
- En scripts (después de `vdsen-training-ergonomics.js`):
  `<script src="assets/ux/vdsen-workout-flow.js"></script>`
  `<script src="assets/ux/vdsen-nutrition-checkin.js"></script>`

## 2. `vdsen-coach.html`
- En `<head>` (después de `vdsen-components.css` y **antes** de `vdsen-coach-tailwind.css`):
  `<link rel="stylesheet" href="assets/ux/vdsen-product-ux.css">`
- En scripts (después de `vdsen-coach-ux.js` y **antes** de `coach-client-list.js`):
  `<script src="assets/ux/vdsen-coach-priorities.js"></script>`
  `<script src="assets/ux/vdsen-photo-comparator.js"></script>`
  `<script src="assets/ux/vdsen-coach-expediente-ux.js"></script>`

## 3. `renovacion.html`
- En `<head>` (después de `vdsen-components.css`):
  `<link rel="stylesheet" href="assets/ux/vdsen-product-ux.css">`

## 4. `sw.js` (`PRECACHE`) y `scripts/release/deployed-product.cjs`
- Registrar en `PRECACHE` de `sw.js` (para `vdsen-cliente.html`):
  `'/assets/ux/vdsen-product-ux.css'`, `'/assets/ux/vdsen-workout-flow.js'`, `'/assets/ux/vdsen-nutrition-checkin.js'`
- Registrar en `scripts/release/deployed-product.cjs` los 6 archivos nuevos:
  `assets/ux/vdsen-product-ux.css`, `assets/ux/vdsen-workout-flow.js`, `assets/ux/vdsen-nutrition-checkin.js`, `assets/ux/vdsen-coach-priorities.js`, `assets/ux/vdsen-photo-comparator.js`, `assets/ux/vdsen-coach-expediente-ux.js`.
