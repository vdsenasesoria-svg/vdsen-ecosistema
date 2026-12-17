# ANTIGRAVITY MOBILE REPORT (`T970`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (Playwright Chromium en 12 configuraciones de viewport/orientación/zoom)
- **Advertencia honesta de entorno:** La fila `galaxy-android-emu` corresponde a **emulación Chromium Android (UA/viewport móvil + táctil en Playwright)**, **NO a un dispositivo Samsung Galaxy físico** con WebView/teclado Gboard real. Toda validación física en hardware Android/iOS queda marcada explícitamente como `NO ACREDITADO`.

---

## 1. Matriz de 12 viewports (`BEFORE -> AFTER`)

Leyenda: `ov` = overflow horizontal en `documentElement` (`px`), `small` = controles visibles `<44px`, `clip` = botones recortados fuera del ancho visible (`right > vw + 2`), `divClk` = `<div onclick>` no accesibles.

| Viewport / Perfil | Cliente Home (`ov / small / clip`) | Cliente Entreno (`ov / small / clip`) | Coach Inicio (`ov / small / clip`) | Coach Expediente (`ov / small / clip`) | Renovación (`ov / small / clip`) |
|---|---|---|---|---|---|
| `320x568` Mobile XS | `0/5/0 -> 0/0/0` | `0/0/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/39/5 -> 0/5/1` | `0/0/0 -> 0/0/0` |
| `360x800` Android Base | `0/8/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/4 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `375x812` Mobile S | `0/8/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/3 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `390x844` Mobile M | `0/8/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/3 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `412x915` Android L | `0/8/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/3 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `430x932` Mobile XL | `0/10/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/2 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `768x1024` Tablet Portrait | `0/10/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/0 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `1366x768` Laptop Desktop | `0/10/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/8/0 -> 0/2/0` | `0/51/0 -> 0/11/0` | `0/0/0 -> 0/0/0` |
| `1920x1080` Desktop Full | `0/10/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/8/0 -> 0/2/0` | `0/51/0 -> 0/11/0` | `0/0/0 -> 0/0/0` |
| `800x360` Landscape | `0/6/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/8/0 -> 0/2/0` | `0/51/0 -> 0/11/0` | `0/0/0 -> 0/0/0` |
| `galaxy-android-emu` (Chromium emulado) | `0/8/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/4 -> 0/7/0` | `0/0/0 -> 0/0/0` |
| `683x384` Zoom 200% Reflow | `0/6/0 -> 0/0/0` | `0/1/0 -> 0/0/0` | `0/5/0 -> 0/0/0` | `0/43/0 -> 0/7/0` | `0/0/0 -> 0/0/0` |

En los 12 viewports, `divOnclickCount` fue `0` tras reemplazar las sustituciones `<div onclick>` por `<details class="nu-sust">` + `<button class="nu-sust-opt">`.

---

## 2. Desglose exacto de pendientes residuales en móvil

1. **App Cliente y Renovación (`AFTER`):** `0` overflow horizontal, `0` botones recortados y `0` objetivos `<44px` en los **12** perfiles medidos. En viewport compacto de teclado (`vh=420px`), la posición superior del botón Guardar bajó de `saveTop=598px` a `saveTop=452px` (aún requiere un desplazamiento mínimo en pantallas de altura útil <= 420px al mostrar RIR + ICS simultáneamente).
2. **App Coach `#clientModal` (`AFTER`):**
   - Pasó de `clipped=3..5` en móviles `360..430px` a **`clipped=0` en 11/12 viewports** (`ENTRENAMIENTOS` pasó a segunda fila limpia en `390x844`).
   - En ancho extremo **`320x568`** persiste **1 botón recortado** (`Libras`, `left=303`, `right=347`) y una separación estrecha en píldoras rápidas dentro del encabezado `#clientModal` (ver [after/coach-detail-390x844.png](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/coach-detail-390x844.png)).
   - Quedan **`7`** controles `<44px` dentro del expediente Coach en móviles `360..430px` (`Expediente` `30px`, `Importar JSON` `30px`, `<summary>` `32–36px`, `<select>` clasificación `41px` y `<select>` generación `31px`) y **`2`** controles `<44px` en Coach Inicio desktop (`>=800px` donde no aplica la media query móvil `@media (max-width: 768px)`).
3. **Buscador en Coach Inicio (`#inicio`):** En `390x844` ([after/coach-inicio-390x844.png](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/after/coach-inicio-390x844.png)), la última letra del placeholder `"Acceso rápido a cliente por nombre o contacto"` se recorta visualmente; no se alteró por pertenecer al árbol del buscador/listado de Claude (`T948–T955`).
