# Coach 3.0 — Fase B2: evidencia vigente

La autorización específica de Fase B2 permite la ventana controlada y sus correcciones compatibles. No activa T805 ni la propuesta separada de aceptación sintética productiva. Numeric Apply global permanece OFF. No se modificó main, IAM ni planes.

| Operación oficial | Resultado |
|---|---|
| PR #263, merge 5f45ce3485711690ddeee57551000ff26feeb6cd | Diagnóstico estático y protección de errores |
| PR #264, merge 15fdb59058bef9d006960a7d87368b6406ef4e95 | Recuperación SAFE_OFF revisada y permisos antes de STOP |
| CI 46327504293 | 2450 unitarias / 267 emulador PASS, baseline YES, cero regresiones, ambos gates PASS |
| Coach 46327504324 | PASS |
| Auditoría 46327607556 | 25 clientes / 841 PID, tres cohortes armadas, cobertura exacta antes de STOP |
| Rules inspect_only 46328569332 | Cuatro permisos efectivos, índice READY, fuente antigua compatible: PASS |
| Diagnóstico 46328567248 | Recuperación independiente PASS; preflight APP bloqueado por baseline mientras servía flota; workflow global FAIL |
| STOP 46328809933 | STOPPED_VERIFIED, tres cohortes, sin pendientes |
| RESTORE 46328909742 | OFF_BASELINE_RESTORED_VERIFIED, completeRecovery=true, 46 superficies verificadas |
| Candidato de imágenes 46329113856 | Preflight APP de solo lectura PASS; candidato dpl_GDJkWU6QNmrxy4zRdvKe1TJVMkbz / ba751d1c55cd983a8a94ec1f0750418b38e59959 |
| Firestore 46329039938 | Workflow SUCCESS; publicación y readback exactos; estado contractual PARTIAL por aceptación autenticada pendiente |

Firestore activo: `projects/vdsen-ecosistema/rulesets/e3ffa6c5-52b9-4109-ac88-da7e84458cdf`.
SHA-256 `72bc064271b6e6b609621213b027591a60da69f064f5978a987860c9d9687b6c` verificado por el workflow y por lectura completa independiente del editor activo de Firebase Console: 22146 bytes, 306 líneas. Captura antigua compatible y sus gates guardados en los artefactos del release. Rollback NOT_NEEDED; main_unchanged=true.

Storage no se republicó: readback acreditado 46256524932, IDENTICAL, SHA-256 `783c85fa6b821a176b51910884ae94d0e00df7d9fde81259b99da37b171960eb`.

El runtime aún servido en este paquete es 220b63f0fd04e492a0fee6e672816fc8108ba488, OFF dpl_6MGQMrVHCm9WtQ5AbZ9pEM6zm8Z3. Su manifiesto congelado permanece intacto. published_rules distingue las reglas realmente publicadas de las incluidas en ese runtime antiguo. La publicación APP y el posterior rearmado siguen pendientes; no se anticipan sus resultados ni se declara aceptación productiva de imágenes.

La evidencia original de imágenes 46270325539 fue 6/6 PASS en emulador, no en producción. La aceptación productiva de carga/persistencia/aislamiento sigue GAP y requiere una propuesta revisada y autorización específica en el contexto publicado exacto; no se utilizan clientes reales ni excepciones expiradas.
