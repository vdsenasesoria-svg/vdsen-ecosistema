# ANTIGRAVITY DESIGN SYSTEM (`T984`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (`axe-core` WCAG 2.0/2.1/2.2 AA en modo oscuro y claro + demo local)
- **Alcance:** Biblioteca visual mínima y acumulativa compatible con VDSEN (Off-Black `#0A0A0A`, Hueso `#F4F4F0`, Ácido Lima `#C6FF00`, Acero/Metadatos AA) sin reconstruir HTMLs ni introducir frameworks externos.
- **Exclusión productiva garantizada:** La página demostrativa [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html) vive bajo `docs/` y está bloqueada de la superficie pública por [t894-public-site-surface.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t894-public-site-surface.test.js); los módulos productivos viven en `assets/ux/` y quedaron registrados en [deployed-product.cjs](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/scripts/release/deployed-product.cjs).

---

## 1. Catálogo de los 13 bloques requeridos (`T984`)

| # | Categoría | Token / Componente VDSEN | Origen verificado |
|---|---|---|---|
| 1 | **Variables de color** | `--ux-bg` (`#0A0A0A` / `#F4F4F0`), `--ux-surface` (`#111111` / `#FFFFFF`), `--ux-plate`, `--ux-ink`, `--ux-muted` (`#B0B0A8` / `#4B4B46`), `--ux-accent` (`#C6FF00` / `#245500`), `--ux-accent-fill` (`#C6FF00`), `--ux-on-accent` (`#0A0A0A`), `--ux-danger` (`#D15C50` / `#9B2222`), `--ux-warn`, `--ux-ok`, `--ux-info` | [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L2-L44) |
| 2 | **Escala tipográfica** | `--ux-font-display` (`Big Shoulders Display`), `--ux-font-body` (`Inter`), `--ux-font-mono` (`IBM Plex Mono`) | [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L22-L24) |
| 3 | **Espaciado y radios** | Escala `4px / 8px / 12px / 16px`, radios `--ux-radius-1` (`2px`), `--ux-radius-2` (`4px`), altura táctil mínima `--ux-tap-min` (`44px`) | [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L19-L21) |
| 4 | **Botones principales** | `.btn-demo-accent` / `.btn-primary` / `.btn-save` (`--ux-accent-fill: #C6FF00`, texto `--ux-on-accent: #0A0A0A`, `min-height: 44px`) | [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L10-L12) · [vdsen-components.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-components.css) |
| 5 | **Botones secundarios y destructivos** | `.btn-demo`, `.ux-edit-44` (`EDITAR >= 44px`), `.ux-timer-btn-pause`, `.ux-timer-btn-cancel` (`border-color: var(--ux-danger)`) | [vdsen-components.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-components.css) · [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L58-L68) |
| 6 | **Campos** | `.demo-input` / `.workout-set-current` con `type="text"`, `inputmode="decimal"`, `enterkeyhint="next"` / `"done"`, `min-height: 44px`, `:focus-visible` (`2px solid`) | [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L118-L123) · [vdsen-training-ergonomics.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-training-ergonomics.js) |
| 7 | **Selectores** | `.demo-select`, selectores de sustitución accesible (`<details class="nu-sust">` + `<button class="nu-sust-opt">`), selector `AUTO` / clasificación en Coach | [vdsen-components.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-components.css) · [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L124-L130) |
| 8 | **Tablas** | `.demo-table` (`border-collapse`, `th` monoespaciado AA sobre `--ux-muted`, filas `44px`-legibles) y métricas comparativas de historial | [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L131-L140) |
| 9 | **Mensajes y badges** | `.ux-sync-pill` (7 estados explícitos `T981`), `.ux-badge` / `.ux-badge-tech` (técnica/equipo/unidad), `.demo-msg-ok` / `.demo-msg-warn` | [vdsen-components.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-components.css) · [vdsen-training-ergonomics.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-training-ergonomics.js#L514-L517) |
| 10 | **Confirmaciones** | Banner `role="status"` tras serie guardada, `done` tras `batch.commit()` en renovación, pill `Guardado confirmado` | [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L144-L150) |
| 11 | **Estados vacíos y veracidad** | `.ux-truth-banner` (sin plan asignado y aviso `NUMERIC_APPLY_ENABLED=false`) y `.demo-empty` (sin fotos) | [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html#L148-L149) |
| 12 | **Modales** | `.demo-modal-card`, modal `#clientModal` normalizado para envoltura móvil sin recorte en `390x844`, temporizador `#restOverlay` con `.ux-timer-controls` y visor clínico `#uxPhotoLightbox` | [vdsen-coach-ux.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-coach-ux.js#L41-L98) · [vdsen-rest-timer.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-rest-timer.js) |
| 13 | **Navegación** | `.demo-nav` (`aria-current="page"`), barra inferior móvil de App Cliente/Coach, pestañas `EXPEDIENTE / PLAN ACTIVO / SEGUIMIENTO / ENTRENAMIENTOS` con atajos `Alt+1..4` y `prefers-reduced-motion` | [vdsen-coach-ux.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-coach-ux.js#L188-L199) · [vdsen-tokens.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-tokens.css#L46-L58) |

---

## 2. Separación de tokens de acento entre fondo oscuro y claro

En la primera revisión visual del modo claro (`:root.light-mode`), fijar `--ux-accent: #245500` garantiza contraste AA >= 4.5:1 para texto/bordes verdes sobre blanco/hueso, pero **mantener** `--ux-accent-fill: #C6FF00` con `--ux-on-accent: #0A0A0A` preserva el botón primario Ácido Lima identitario de VDSEN con texto negro de alto contraste en ambos temas.

- Nota de estado en App Cliente: la implementación actual de `toggleLightMode()` en [vdsen-cliente.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/vdsen-cliente.html) (línea `14034`) fuerza modo oscuro (`classList.remove('light-mode')`); los tokens `:root.light-mode` quedan probados y listos tanto en `vdsen-tokens.css` como en la demo local [design-system-demo.html](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/docs/antigravity-t969-t985/design-system-demo.html) si el propietario decide rehabilitar el tema claro en App Cliente.

---

## 3. Cómo visualizar la demo localmente

```powershell
# Desde C:\Users\bonaf\Documents\Antigravity\vdsen-t969-t985-ux
node -e "import('./tests/antigravity-ux/server.mjs').then(async ({ startUxServer }) => { const s = await startUxServer({ port: 4179 }); console.log(s.origin + '/demo'); })"
```

Abrir en el navegador `http://127.0.0.1:4179/demo` (se sirve con datos ficticios y con enlace directo al tema oscuro y claro mediante el botón **Alternar tema oscuro / claro**).

- Capturas comparativas externas (`axe-core` = 0 violaciones): [design-system-demo-dark.png](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/design-system-demo-dark.png) · [design-system-demo-light.png](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/design-system-demo-light.png)
