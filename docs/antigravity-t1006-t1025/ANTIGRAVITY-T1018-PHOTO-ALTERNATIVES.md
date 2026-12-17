# T1018 — Evaluación de Alternativas Técnicas para Recepción de Fotografías en Renovación

> **Documento exclusivamente técnico y de arquitectura (alcance A2).**
> No modifica `firestore.rules`, `storage.rules`, IAM, Cloud Functions ni activa subida pública anónima en producción.

---

## Contexto y Restricción de Seguridad Vigente

Actualmente `renovacion.html` opera mediante enlace individual anónimo con token en fragmento URL (`https://<host>/renovacion#<64-hex>`), `<meta name="referrer" content="no-referrer">`, caché exclusivamente en memoria y **cero** `firebase-auth`, `localStorage`, acceso directo a `clients/` o subida anónima a Storage (`tests/t897-renewals.test.js`).

Además, `storage.rules` y `firestore.rules` bloquean cualquier escritura no autenticada sobre `exercise-media/{coachId}/clients/{clientId}/...`.

Para facilitar la experiencia del atleta sin abrir vectores de riesgo, se implementaron mejoras productivas dentro del alcance A2 sobre la vía segura actual y **dos prototipos aislados** para decisión posterior del propietario / revisión A2–A4.

---

## Optimización de Rendimiento en `/renovacion` (`UX-E`)

- **Antes (`db0f841`)**: `renovacion.html` cargaba `assets/ux/vdsen-components.css` (`26,068` bytes), que incluía todo el CSS del entrenamiento en vivo, temporizador, dock móvil y modal de Coach.
- **Después (`2c7fe1e`)**: se extrajo `assets/ux/vdsen-renewal.css` (`1,519` bytes, reducción de `24,549` bytes / `94.2%` en CSS de componente), manteniendo intacto `assets/ux/vdsen-tokens.css` y las pruebas de seguridad `tests/t897-renewals.test.js`.

---

## Comparativa de las 3 Alternativas de Entrega Fotográfica

| Criterio | Alternativa A — Canal Privado Actual Optimizado (**Activa / Recomendada hoy**) | Alternativa B — Subida Autenticada desde App Cliente (**Prototipo aislado**) | Alternativa C — Upload con Grant Temporal Acotado (**Prototipo aislado + Validador**) |
|---|---|---|---|
| Estado actual | **IMPLEMENTADO** en `renovacion.html` + `assets/ux/vdsen-renewal-ux.js` | **EXPERIMENTAL** (`docs/antigravity-t1006-t1025/prototypes/photo-auth-client-prototype.html`) | **EXPERIMENTAL** (`photo-scoped-grant-prototype.html` + `photo-grant-validator.cjs`) |
| Autenticación requerida | Coach autenticado en `vdsen-coach.html`; cliente envía por chat privado | Cliente autenticado con Firebase Auth (`auth.uid === clientId`) | Token/Grant de vida corta + verificación de identidad/scope del cliente |
| Superficie anónima `/renovacion` | Cero superficie binaria; solo respuestas textuales | Cero cambios a `/renovacion` (se realiza dentro de `vdsen-cliente.html`) | Requiere endpoint/función emisora y validadora aislada |
| Riesgo de abuso o archivos maliciosos | Nulo en navegador; Storage privado exige índice del Coach | Bajo si se recodifica en canvas (`<=500 KB`) y valida `uid === clientId` | Mitigado solo con inspección de magic bytes, anti-replay y límite por grant |
| Cambios requeridos en Rules / Backend | Ninguno | Ninguno en `renovacion.html`; revisión menor si cliente escribe índice propio | Nuevo contrato backend / Cloud Function / Rules y cuota |
| Recomendación | Mantener como flujo operativo inmediato sin fricción | Primera opción si el propietario desea automatizar la carga por el propio atleta | Solo si se exige entrada directa sin entrar a `vdsen-cliente.html` |

---

## Detalle de Implementación del Validador Prototipo (Alternativa C)

El módulo puro [`docs/antigravity-t1006-t1025/prototypes/photo-grant-validator.cjs`](file:///C:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/docs/antigravity-t1006-t1025/prototypes/photo-grant-validator.cjs) aplica defensa en profundidad sin red ni dependencias externas (`node:crypto`):

1. **Inspección binaria real (`inspectImageMagicBytes`)**:
   - Acepta únicamente cabeceras reales JPEG (`FF D8 FF`), PNG (`89 50 4E 47 0D 0A 1A 0A`) o WebP (`RIFF....WEBP`).
   - Rechaza explícitamente HTML/SVG/XML, ejecutables PE (`MZ`) y ELF (`\x7FELF`), PDF (`%PDF`), ZIP (`PK\x03\x04`) y archivos políglotas con `<script` o `javascript:` embebidos.
2. **Validación estricta de Grant (`validateGrantAccess`)**:
   - Requiere `scope === 'renewal_photos_upload'`, `revoked !== true`, `nowMs <= expiresAt`, `actorUid === grant.clientId` (aislamiento entre clientes) y ausencia previa en `usedGrantIds` (un solo uso / anti-replay).
3. **Higiene y límites (`validatePhotoSubmission`)**:
   - Máximo `3` archivos por envío (`<= 500 * 1024` bytes cada uno), deduplicación por `SHA-256` (`computeSha256Hex`) y bandera obligatoria de recodificación para eliminar metadatos EXIF/GPS (`canvas_reencode_strip_all_app_segments`).
4. **Cobertura de pruebas unitarias**:
   - Verificado en `tests/t1006-t1025-refinement.test.js` (`T1018` security matrix: JPEG/PNG/WebP PASS; HTML/EXE/ELF/PDF/SVG/polyglot/>500KB/>3 files/duplicate/expired/revoked/wrong-scope/replay/cross-tenant REJECT).

---

## Separación respecto al Comparador Experimental del Coach (`T1019`)

- El comparador [`assets/ux/vdsen-photo-comparator.js`](file:///C:/Users/bonaf/Documents/Antigravity/vdsen-t1006-t1025-refinement/assets/ux/vdsen-photo-comparator.js) opera exclusivamente en `vdsen-coach.html` con blobs en memoria (`URL.createObjectURL`) y libera cada referencia (`URL.revokeObjectURL`) al cerrar el visor.
- Nunca llama a `toDataURL`, `getDownloadURL`, `localStorage` ni altera proporciones corporales, iluminación o diagnóstico médico.
