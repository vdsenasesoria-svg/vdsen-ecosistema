# ANTIGRAVITY VISUAL REGRESSION & LAYOUT CHECK (`T982`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (Playwright Chromium determinista sobre datos 100% sintéticos)
- **Corredor automatizado:** [audit-runner.mjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/antigravity-ux/audit-runner.mjs) + [browser-helper.mjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/antigravity-ux/browser-helper.mjs)
- **Almacenamiento de capturas:** Las **35** capturas `before/` y **37** capturas `after/` permanecen fuera del repositorio Git en el directorio externo de artefactos para no inflar el historial del repositorio.

---

## 1. Cobertura de regresión automatizada (`T982`)

Cada corrida `--phase before|after` valida automáticamente:
- **Desbordamiento horizontal (`docOverflowPx === 0`)**, **controles recortados (`right > vw + 2`)**, **objetivos táctiles `<44px`** y **`<div onclick>` no accesibles** en **12 viewports** × **5 superficies** (`60` mediciones por fase).
- **Auditoría `axe-core` WCAG 2.0/2.1/2.2 AA** en `8` superficies clave (incluyendo tema oscuro y claro del Sistema de Diseño T984).
- **Pruebas funcionales visuales de ergonomía y temporizador (`ergonomicsAndTimer`)**: estado con teclado virtual (`420px`), entrada con coma decimal, avance por `Enter`, estado de pausa/cancelación/persistencia tras recarga y transición `<details>` de nutrición.
- **Comparación humana visual obligatoria** de pares clave `before/` vs `after/`.

---

## 2. Resumen comparativo verificado (`before -> after`)

| Verificación | `BEFORE` | `AFTER` | Veredicto visual |
|---|---|---|---|
| Cliente Home `390x844` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/cliente-home-390x844.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/cliente-home-390x844.png)) | `8` `<summary>` `<44px`; sin pill de sync ni resumen operativo de 7 preguntas | `0` `<44px`; pill `GUARDADO CONFIRMADO` + tarjeta `RESUMEN OPERATIVO` con aviso honesto `NUMERIC_APPLY` OFF | Mejorado sin solapes ni cortes |
| Cliente Entreno `360x800` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/cliente-entreno-360x800.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/cliente-entreno-360x800.png)) | Alta pila vertical; `saveTop=598px` en `vh=420px`; `EDITAR` `<44px` | `saveTop=452px`; `EDITAR=44px`; nota con divulgación progresiva `.ux-disclosure` | Mejorado; mantiene estética VDSEN |
| Temporizador descanso `360x800` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/cliente-rest-timer-360x800.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/cliente-rest-timer-360x800.png)) | Sin `PAUSAR` ni `CANCELAR` explícitos | `PAUSAR` y `CANCELAR` visibles encima de `CONTINUAR ▶`, cero solape con `.rt-ring` | Sin regresiones visuales |
| Nutrición `360x800` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/cliente-nutricion-360x800.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/cliente-nutricion-360x800.png)) | Listas largas abiertas con `<div onclick>` | `7` acordeones colapsados `VER 2 SUSTITUTOS EQUIVALENTES` con botones `44px` | Limpio y escaneable |
| Coach Expediente `390x844` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/coach-detail-390x844.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/coach-detail-390x844.png)) | Pestañas recortadas (`clipped=3`), `1` violación contraste | `clipped=0`, contraste AA `0` violaciones; detalle pendiente en espaciado estrecho de píldoras rápidas y `clipped=1` en `320x568` | Corregido el fallo principal móvil; P3 documentado |
| Renovación `390x844` ([before](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/before/renovacion-390x844.png) · [after](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/renovacion-390x844.png)) | Sin guía inicial de fotos ni progreso | Guía obligatoria de 3 ángulos + barra `0 / 14 respondidas (0%)` en vivo | Claro y sin regresiones |
| Sistema de Diseño Local (`dark`/`light`) | N/A | [Dark](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/design-system-demo-dark.png) · [Light](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/design-system-demo-light.png) (`8` bloques, `0` violaciones `axe`) | Coherente en ambos temas |
