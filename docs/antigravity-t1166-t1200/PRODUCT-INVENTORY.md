# VDSEN — T1166 Inventario Completo de Producto (Base `codex/client-app-next` @ `725a323`)

Fecha: 19 de diciembre de 2026  
Alcance: Auditoría de superficies existentes en `vdsen-cliente.html`, `vdsen-coach.html`, `renovacion.html` y `assets/ux/*` sobre la rama canónica vigente (`725a323`).

---

## 1. Inventario por Superficie

| Superficie | Archivo / Módulos | Estado | Hallazgos Clave (Visual / Funcional / Backend) |
|---|---|---|---|
| **App Cliente — Inicio (`#tabResumen`)** | `vdsen-cliente.html` (`renderResumen`), `vdsen-training-ergonomics.js` | Completa (mejorable) | Ya muestra strip contextual de 7 preguntas, sesión de hoy y estado de observación (`NUMERIC_APPLY OFF`). Falta priorización aún más directa de sesión en curso vs pendiente vs descanso secuencial del microciclo y estado de check-in pendiente. |
| **App Cliente — Entrenamiento (`#tabEntr`)** | `vdsen-cliente.html` (`completeSet`), `vdsen-training-ergonomics.js`, `vdsen-rest-timer.js` | Completa (alta prioridad de mejora) | Soporta coma decimal (`82,5->82.5`), `RIR 0`, aislamiento `KG`/`LB`, mini-bar de descanso con aislamiento `T1057` y chip-bar sticky. Oportunidad T1170–T1178: captura rápida con una mano (reutilizar serie previa como **borrador**, nunca como confirmada), distinción visual más nítida entre prescrito vs ejecutado, comparativa de última exposición sin mezclar variantes/unidades, y resumen limpio de cierre de sesión. |
| **App Cliente — Sustituciones** | `vdsen-cliente.html` (modal alternativas), `vdsen-training-ergonomics.js` | Completa con brecha de claridad | Permite elegir alternativa por patrón, pero el cliente no distingue de un vistazo entre ejercicio prescrito, alternativa seleccionada y ejecución real, ni por qué una alternativa registra sin progresión automática. |
| **App Cliente — Nutrición (`#tabNutr`)** | `vdsen-cliente.html` (`renderNutricion`, `parsearYRenderComidas`), `vdsen-training-ergonomics.js` | Completa con ruido heredado | **Hallazgo T1167/T1179:** línea `14098` expone texto técnico interno `REVERSE DIET ACTIVO — GAP 3` al cliente. Además, las comidas y sus alternativas `[SUST: ...]` pueden presentarse con mayor claridad (alimento original + cantidad vs alternativas prescritas + cantidad específica) sin recalcular macros. |
| **App Cliente — Check-in (`#tabCheckin`)** | `vdsen-cliente.html` (`renderCheckin`) | Completa (mejorable) | Campos de peso, sueño, recuperación, energía, sensaciones, rendimiento, adherencia, molestias y observaciones existen; falta distinguir visualmente último registro previo vs captura nueva y facilitar revisión antes de enviar. |
| **App Cliente — Perfil, Acceso, Recuperación, PDF** | `vdsen-cliente.html` (`#tabPerfil`, `_ensureClientJsPDF`) | Completa | `_ensureClientJsPDF` carga `cdnjs` bajo demanda con timeout de 12s y captura limpia offline (`W2_C17`). **T1189:** requiere guía clara si no hay caché previa de jsPDF y parche separado de SW si se desea soporte offline post-primera descarga. |
| **App Coach — Inicio, Clientes, Pendientes, Más** | `vdsen-coach.html`, `assets/coach-client-list.js`, `assets/ux/vdsen-coach-ux.js`, `assets/ux/vdsen-coach-tailwind.css` | Completa (con controles `<44px`) | Tailwind estático (`T1087`) y listado de clientes (`T942–T955`) intactos. **Hallazgo T1193:** 7+ botones en cabecera de expediente (`#clientModal`) y lista (`Ver`, `navClient(-1/1)`, `modalExpedienteTxtBtn`, `modalExportClientBtn`, `modalMoreMenuBtn`, `closeClientModal`, `clientListClear`, `_diagnoseClientList`) miden `< 44px` (`29px–34px` de alto). |
| **App Coach — Expedientes (`#clientModal`)** | `vdsen-coach.html`, `assets/client-export/expediente-txt.js`, `assets/engine-diagnostics.js` | Completa | Navegación entre clientes, diagnóstico, exportación TXT/ZIP. Faltan badges más claros para estado de bitácora parcial/sin plan/archivado y ranura desacoplada de prioridades/comparador visual. |
| **App Coach — Importación y Configuración** | `vdsen-coach.html` (`#crearPlan`, `#evaluacion`, `#config`) | Completa | Importación JSON/PDF/texto/IA y configuración técnica operativas; botón `← Más` (`34px`) por debajo de `44px`. |
| **App Coach — Renovaciones y Comparador** | `assets/coach-renewals.js`, `vdsen-coach.html` | Completa (dependiente de backend para carga directa) | `assets/coach-renewals.js` conserva consentimiento y `R_PHOTO_POLICY = NOT_SUPPORTED_BY_SECURITY_CONTRACT` en `renovacion.html`. Falta **comparador visual lado a lado** (`T1188`) y refuerzo explícito de solicitud de fotos por WhatsApp (`T1187`). |
| **Renovaciones (`renovacion.html`)** | `renovacion.html`, `assets/ux/vdsen-renewal-ux.js` | Completa | Progreso en vivo, 3 pasos, protección `beforeunload`, `readiness` jump-to-first-pending, manejo seguro de tokens usados/vencidos/revocados. |

---

## 2. Clasificación de Hallazgos

- **Visual / Ergonomía (Frontend permitido en `assets/ux/*`):**
  1. Controles `<44px` en App Coach (`#clientModal`, lista de clientes y botones secundarios).
  2. Etiqueta interna `GAP 3` visible en banner de Reverse Diet en App Cliente.
  3. Falta de barra rápida / flujo de captura de series con una mano y reutilización segura como borrador (`T1170–T1174`).
  4. Falta de vista desacoplada de Prioridades del Coach (`T1186`) y Comparador Visual de Fotos (`T1188`).
  5. Claridad de historial comparable (`KG`/`LB`, unilateral/bilateral), sustituciones autorizadas y cierre de entrenamiento (`T1176–T1178`).
  6. Claridad visual de comidas/alternativas nutricionales y comparación previo/nuevo en Check-in (`T1179–T1182`).
- **Dependientes de Backend / Fuera de alcance UX (NO modificar sin coordinación):**
  1. Carga directa de fotografías desde `renovacion.html` sin Auth (`storage.rules` / `R_PHOTO_POLICY`).
  2. Autoridad autónoma, `engineStage`, barrido del motor y magnitudes de progresión (en curso por Claude Code `T1136–T1165` / PR `#433`).
  3. Precarga offline de `jsPDF` en `sw.js` compartido (se entregará parche documentado separado en `T1189`).
