# ANTIGRAVITY TRAINING UX (`T971–T976` & `T978`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (pruebas unitarias + emuladores Firebase Auth/Firestore + métricas `after-audit.json`)
- **Módulos implementados:** [vdsen-training-ergonomics.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-training-ergonomics.js) · [vdsen-rest-timer.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-rest-timer.js) · [vdsen-components.css](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-components.css) · [vdsen-renewal-ux.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-renewal-ux.js) · [vdsen-coach-ux.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-coach-ux.js)

---

## 1. T971 — Ergonomía de entrada de series en gimnasio

| Métrica medida (`audit-runner.mjs`) | `BEFORE` | `AFTER` |
|---|---|---|
| Tipo de campo `carga_*` / acepta coma `,` directamente | `type="number"` / `acceptedCommaDirectly=false` (`""`) | `type="text"` (`inputmode="decimal"`) / `acceptedCommaDirectly=true` (`"82,5"` -> `"82.5"`) |
| `enterkeyhint` (`carga_*` / `reps_*`) | `null` / `null` | `"next"` / `"done"` |
| `Enter` en carga mueve foco automático a `reps_*` | `false` | `true` (`E2E C04`) |
| Altura estimada `saveBtn` en viewport teclado (`420px`) | `saveTop = 598px` (`178px` bajo fold) | `saveTop = 452px` (`32px` bajo fold) |
| Validación serie incompleta | Solo toast genérico sin enfocar campo | Enfoque + clase `.ux-field-err` + mensaje inline accesible (`E2E C05`) |
| Protección anti-doble-tap al guardar | Sin bloqueo explícito en wrapper | Bloqueo por botón (`500ms`) preservando firma de `completeSet` |
| Altura mínima botón `EDITAR` en serie completada | `<44px` (`padding:6px 12px` / `28px`) | `44px` medidos (`.ux-edit-44`, `E2E C06`) |
| **Interacciones para completar 1 serie** | **7** (tap carga, limpiar/teclear, tap reps, teclear, tap RIR, scroll, tap Guardar) | **6** (tap carga, teclear + `Enter` pasa directo a `REPS`, teclear reps, tap RIR, scroll mínimo en 420px, tap Guardar; **5** si se omite scroll en viewport alto) |

---

## 2. T972 — Temporizador de descanso sin pérdida de contexto

Implementado en [vdsen-rest-timer.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-rest-timer.js) sin modificar las duraciones científicas ni solapar `.rt-ring`:
- **Controles explícitos añadidas al DOM del modal:** `PAUSAR` / `REANUDAR` y `CANCELAR` (junto a ajustes rápidos).
- **Aritmética sin deriva por reloj:** `pauseState`, `resumeState`, `adjustState` y `computeRemainingSeconds` anclados a `Date.now()`, con pruebas unitarias en [t969-t985-ux-modules.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t969-t985-ux-modules.test.js#L21-L40).
- **Persistencia ante recarga / cambio de app:** llave `vdsen_rest_ctx_v1` guarda ejercicio actual, texto de última serie, tiempo restante e indicador de pausa; verificada recuperación de ejercicio y pausa tras `page.reload()` y ocultación completa tras `CANCELAR` (`E2E C07`).

---

## 3. T973–T976 — Ejercicios, Inicio, Historial y Nutrición

- **T973 Divulgación progresiva y badges (`#exPanel`):** Notas técnicas de más de `110` caracteres en `.ex-note, .xh-note, .xh-subnote` colapsan en `<details class="ux-disclosure">` y muestran únicamente badges verídicos derivados de `PLAN.sesiones` y `getExUnit` (`Biserie`, `Dropset`, `Unilateral`, `Con lastre`, `Máquina`, `KG`/`LB`) — verificado en `E2E C08`.
- **T974 Inicio en 5 segundos + estado vacío honesto:** `#uxHomeOperationalStrip` en `#tabResumen` responde qué toca hoy, progreso semanal, último entreno, estado del motor científico con banner verídico de `NUMERIC_APPLY_ENABLED=false` y estado vacío real cuando no hay plan (`E2E C02`, `C03`).
- **T975 Historial aislado por ejercicio y unidad:** `#uxHistoryUnitScope` (`[data-ux-history-scope]`) etiqueta explícitamente dentro de `#exHistModal` que las cargas pertenecen únicamente a ese ejercicio y unidad; verificado atleta sintético `LB` en `E2E C09`.
- **T976 Sustituciones nutricionales accesibles:** Migradas las `14` tarjetas de sustitución de `<div onclick>` (`0` botones, `0` colapsables) a **`7` `<details class="nu-sust">` + `14` `<button class="nu-sust-opt">`** con altura `44px` medida (`E2E C10`).

---

## 4. T978 — Renovación clínica y flujo fotográfico

- **`renovacion.html` + `vdsen-renewal-ux.js`:** Muestra guía obligatoria de 3 ángulos (frente, perfil lateral, espalda) antes del formulario (`#uxRenewalPhotosGuide`), progreso en vivo `X / 14 respondidas (%)` soportando inputs sin `name` y `.chip[data-key]` (`#uxRenewalProgress`), guardia `beforeunload` hasta el envío real vía `#send` (`E2E R01..R07`).
- **`assets/coach-renewals.js` + `vdsen-coach-ux.js`:** Agrega vista previa con metadatos (`tamaño · W×H px`), barra de estado previa a la compresión en App Coach y visor modal ampliable (`Zoom 1x / 2x / + / - / Cerrar / Esc`, `E2E CO6`). La carga anónima desde `renovacion.html` queda documentada como `NOT_SUPPORTED_BY_SECURITY_CONTRACT`.
