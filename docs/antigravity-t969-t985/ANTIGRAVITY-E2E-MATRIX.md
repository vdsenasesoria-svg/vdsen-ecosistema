# ANTIGRAVITY E2E MATRIX & OFFLINE SYNC (`T981`, `T983`)

- **Estado:** `IMPLEMENTADO` · `PROBADO` (Emuladores reales Firebase Auth `9179`, Firestore `8979` con `firestore.rules` y Storage `9279` + Playwright Chromium)
- **Alcance de esta corrida:** `26 PASS`, `0 FAIL`, `0 PARTIAL`, `1 NOT_SUPPORTED_BY_SECURITY_CONTRACT` ([e2e-matrix.json](file:///C:/Users/bonaf/.gemini/antigravity/brain/d23017ec-9eb1-408b-959d-90281a788250/t969-t985-artifacts/reports/e2e-matrix.json)).
- **Limitación explícita:** Corre contra emuladores aislados locales (`demo-vdsen-ux-t969`) con 7 atletas sintéticos + 1 coach sintético; no toca datos reales ni despliega Cloud Run/Vercel. La subida anónima de fotografías desde `renovacion.html` no está permitida por el contrato de seguridad vigente (`storage.rules` + [t897-renewals.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t897-renewals.test.js)).

---

## 1. T981 — Indicador explícito de sincronización (7 estados)

Implementado en [vdsen-training-ergonomics.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/ux/vdsen-training-ergonomics.js) (`classifySyncState`, `#uxHeaderSyncPill`, `wrapSyncHooks`, botón `Reintentar` visible en estados recuperables):

| Código (`data-sync-state`) | Etiqueta visible | Cuándo se activa |
|---|---|---|
| `confirmed` | `Guardado confirmado` | Online, sin escrituras en vuelo ni pendientes ni borradores locales |
| `pending` | `Guardado pendiente` | Online con escrituras pendientes (`hasPendingWrites`) |
| `local` | `Datos locales` | Borradores en memoria/local (`_SET_DRAFTS`) sin confirmar aún |
| `offline` | `Sin conexión` | `navigator.onLine === false` o evento `offline` |
| `syncing` | `Sincronizando` | Escritura en curso (`inFlight > 0` sobre `saveLOGS` / `setDoc` / `updateDoc`) |
| `retryable` | `Error recuperable` | Último guardado falló de forma transitoria (permite reintento) |
| `intervention` | `Requiere intervención` | Regla/autenticación o error no auto-recuperable (`_lastRequiresIntervention`) |

Verificado automáticamente en pruebas unitarias ([t969-t985-ux-modules.test.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/tests/t969-t985-ux-modules.test.js#L56-L64)) y en navegación real offline -> online contra Firestore Emulator (`C11`).

---

## 2. T983 — Matriz E2E Completa (`tests/antigravity-ux/e2e-matrix.mjs`)

### App Cliente (12/12 `PASS`)

| ID | Caso | Estado | Evidencia observada |
|---|---|---|---|
| `C01` | Login real en Auth Emulator y arranque sin errores | `PASS` | Sesión iniciada por `#liEmail` / `#liPass` / `.login-btn` sin `pageerror` |
| `C02` | Home 7 preguntas + aviso verídico `NUMERIC_APPLY` OFF | `PASS` | `hasStrip=true, hasToday=true, hasObsTruth=true` (`NUMERIC_APPLY_ENABLED=false`) |
| `C03` | Estado vacío sin plan no falsifica completitud | `PASS` | Atleta `ux-client-empty` muestra guía honesta sin métricas fabricadas |
| `C04` | Registro serie con coma decimal (`82,5->82.5`), `Enter` y Firestore real | `PASS` | `focusReps=true`, lectura posterior en Firestore confirma `carga: 82.5` |
| `C05` | Validación serie incompleta enfoca y resalta campo + anti-doble-tap | `PASS` | `focusedCarga=true`, `hasInlineErr=true` |
| `C06` | Botón `EDITAR` en serie completada cumple `>=44px` | `PASS` | `exists=true`, altura medida `44px` |
| `C07` | Temporizador pausa, recupera tras recarga y cancela explícitamente | `PASS` | `lsCtx=true`, `pausedAfterReload=true`, `hiddenAfterCancel=true` |
| `C08` | Divulgación progresiva de notas largas y badges de técnica/equipo | `PASS` | `exDisc0: { disclosures: 1, badges0: 1 }`, `exDisc2: { badges2: ["Biserie", "KG"] }` |
| `C09` | Aislamiento de historial y unidad `LB` sin mezclar `KG` | `PASS` | `[data-ux-history-scope]` presente y atleta `ux-client-lb` muestra `LB` |
| `C10` | Sustituciones nutricionales accesibles con `<details>` y botón `>=44px` | `PASS` | `hasDet=true`, `optH=44`, `hasReset=true` |
| `C11` | Indicador de sincronización y sin conexión (`offline -> online`) | `PASS` | Transición verificada `offline -> confirmed` en `#uxHeaderSyncPill` |
| `C12` | `jsPDF` diferido bajo demanda (ausente en arranque) | `PASS` | Sin `<script src*="jspdf">` en `<head>` al arrancar |

### App Coach (7/7 `PASS`)

| ID | Caso | Estado | Evidencia observada |
|---|---|---|---|
| `CO1` | Login real Coach y vista Inicio sin datos reales | `PASS` | Carga panel `#inicio` con 7 clientes sintéticos únicamente (`errs=0`) |
| `CO2` | Expediente Coach móvil: cero contraste insuficiente y cero botones recortados | `PASS` | `contrastViol=0`, `clipped=0` en `390x844` |
| `CO3` | Navegación por teclado (`Alt+1..4`) en expediente Coach | `PASS` | `Alt+2` activa `#ctab_plan` (`aria-selected="true"`) |
| `CO4` | Inspección de entrenamientos del atleta desde Coach | `PASS` | `Alt+4` muestra sesiones de `Empuje Integral` |
| `CO5` | Bloque de renovación clínica integrado en expediente | `PASS` | `Alt+2` renderiza `#advisoryRenewalBlock` |
| `CO6` | Visor clínico zoom lightbox y helper de vista previa de fotos | `PASS` | `#uxPhotoLightbox` abre y cierra por botón `[data-ux-lb-close]` |
| `CO7` | Cambio rápido entre expedientes sintéticos | `PASS` | Cambio desde `ux-client-active` a `ux-client-renewal` (`Renovacion Pend`) |

### Renovación y Contrato Fotográfico (7/7 `PASS` + `1 NOT_SUPPORTED_BY_SECURITY_CONTRACT`)

| ID | Caso | Estado | Evidencia observada |
|---|---|---|---|
| `R01` | Enlace válido muestra guía de fotos al inicio y barra de progreso | `PASS` | `hasGuide=true`, `hasProgress=true` |
| `R02` | Progreso en tiempo real y protección `beforeunload` al responder | `PASS` | `2 / 14 respondidas (14%)`, `beforeUnloadBlocked=true` |
| `R03` | Envío real valida `firestore.rules` y guarda `renewal_responses` + `submittedAt` | `PASS` | Escritura confirmada en documento `renewal_responses/<valid_token>` |
| `R04` | Reapertura de enlace ya enviado muestra cierre seguro | `PASS` | `#done` visible: `FICHA RECIBIDA` |
| `R05` | Enlace expirado bloqueado con mensaje claro | `PASS` | `#closed` visible: `ENLACE NO DISPONIBLE` |
| `R06` | Enlace revocado bloqueado con mensaje claro | `PASS` | `#closed` visible: `ENLACE NO DISPONIBLE` |
| `R07` | Token inválido/incompleto bloqueado sin error JS | `PASS` | `#closed` visible: `ENLACE NO VÁLIDO` (`pageerror=0`) |
| `R_PHOTO_POLICY` | Subida directa de fotos desde `renovacion.html` (anónimo sin Auth) | `NOT_SUPPORTED_BY_SECURITY_CONTRACT` | Prohibido por `storage.rules` (`isCoachOwner`) y `tests/t897-renewals.test.js`; la carga real permanece en App Coach ([coach-renewals.js](file:///c:/Users/bonaf/Documents/Antigravity/vdsen-t969-t985-ux/assets/coach-renewals.js)) |

---

## 3. Comando reproducible

```powershell
# Desde C:\Users\bonaf\.gemini\antigravity\brain\d23017ec-9eb1-408b-959d-90281a788250\t969-t985-tools
node $fb emulators:exec --only auth,firestore,storage --config firebase-ux.json --project demo-vdsen-ux-t969 "node C:\Users\bonaf\Documents\Antigravity\vdsen-t969-t985-ux\tests\antigravity-ux\e2e-matrix.mjs"
```
