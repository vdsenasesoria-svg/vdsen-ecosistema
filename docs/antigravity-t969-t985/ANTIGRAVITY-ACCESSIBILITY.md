# ANTIGRAVITY ACCESSIBILITY REPORT (`T980`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (`axe-core` automático WCAG 2.0/2.1/2.2 AA en 8 superficies + pruebas de teclado y `prefers-reduced-motion`)
- **Limitación obligatoria explícita:** Las auditorías automáticas (`axe-core`) detectan contraste, estructura semántica, roles y nombres accesibles, **pero NO sustituyen pruebas manuales con lector de pantalla real** (NVDA / VoiceOver / TalkBack) ni validación por humanos con discapacidad motriz o visual; esa verificación manual con tecnología asistiva permanece `NO ACREDITADA`.

---

## 1. Resultados `axe-core` (`BEFORE -> AFTER`)

| Superficie auditada | `BEFORE` violaciones (`axe`) | `AFTER` violaciones (`axe`) | Notas / Detalle |
|---|---|---|---|
| `cliente-home-light-390x844` | `0` (`incomplete: 3`) | `0` (`incomplete: 3`) | Cumple AA sobre `#tabResumen` con tira operativa `T974` |
| `cliente-home-dark-390x844` | `0` (`incomplete: 3`) | `0` (`incomplete: 3`) | Cumple AA en tema oscuro nativo |
| `cliente-entreno-390x844` | `0` (`incomplete: 1`) | `0` (`incomplete: 1`) | Botón `EDITAR >=44px`, inputs text+enterkeyhint y `.ux-disclosure` |
| `cliente-nutricion-390x844` | `0` (`incomplete: 1`) | `0` (`incomplete: 1`) | `14` `<div onclick>` convertidos a `<details class="nu-sust">` + `<button class="nu-sust-opt">` `44px` |
| `coach-detail-390x844` | **`1` (`serious`, `color-contrast`, `2` nodos)** | **`0`** (`incomplete: 1`) | Corregidos colores `#666666`/`#555555` (ratios `3.02` y `2.53`) mediante tokens de contraste AA `#B0B0A8`/`#C8C8C0` |
| `renovacion-valid-390x844` | `0` (`incomplete: 0`) | `0` (`incomplete: 0`) | Chips `>=44px`, labels en inputs, `role="status"` y `aria-live="polite"` |
| `design-system-demo-dark` | N/A | **`0`** (`incomplete: 0`) | Todos los 13 grupos de componentes T984 con `0` violaciones |
| `design-system-demo-light` | N/A | **`0`** (`incomplete: 0`) | Mantiene `--ux-accent: #245500` y `--ux-accent-fill: #C6FF00` con texto `#0A0A0A` |

---

## 2. Mejoras ergonómicas y de teclado implementadas

1. **Sustitución de controles interactivos no nativos (`T976`):** En App Cliente Nutrición, los `14` sustituyentes pasaron de `<div onclick>` sin foco ni activación por teclado (`0` botones accesibles) a `<details class="nu-sust"><summary>` + `14` `<button type="button" class="nu-sust-opt">` navegables con `Tab` / `Enter` / `Espacio`.
2. **Atajos y roles de teclado en App Coach (`T977`):** [vdsen-coach-ux.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-coach-ux.js#L188-L199) añade navegación `Alt+1` (`ficha`), `Alt+2` (`plan`), `Alt+3` (`seguimiento`), `Alt+4` (`monitor`) dentro de `#clientModal` (`E2E CO3`), además de cierre con `Escape` en `#uxPhotoLightbox`.
3. **Visibilidad de foco y movimiento reducido:** [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L46-L58) aplica `:focus-visible` de `2px` de alto contraste y regla `@media (prefers-reduced-motion: reduce)`.
4. **Superficies táctiles mínimas `44px`:** En App Cliente (`#tabResumen`, `#tabEntr`, `#tabNutr`) y `renovacion.html` se alcanzó **`0` objetivos `<44px`** en los **12** perfiles de viewport. En App Coach `#clientModal` persisten `7` controles secundarios (`<select>` de generación/clasificación y `<summary>` de `31–41px`) que requieren ajuste futuro dentro de las plantillas internas del modal.
