# Coach 3.0 — ventana Fase B del 29 de noviembre de 2026

El propietario autorizó expresamente la suspensión temporal y posterior reactivación de las tres cohortes, integración de los PR #261 y #262 en `codex/client-app-next`, publicación de Firestore, APP-ONLY y validación de imágenes mediante los procedimientos oficiales. La autorización permanece vigente en la reanudación ejecutiva de esta fecha. No habilita cambios en `main`, force-push, mutaciones productivas locales, omisión de compuertas ni Numeric Apply global.

## Evidencias de apertura

- CLI autenticado como `vdsenasesoria-svg`; acceso efectivo de administración al repositorio. Despacho oficial desde la rama canónica acreditado sin modificar la rama predeterminada.
- Diagnóstico de solo lectura: [46318263151](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318263151). Endpoints Vercel HTTP 200; el preflight APP-ONLY se detuvo ante la diferencia esperada entre el piloto activo y el ancla OFF. No se cuenta como PASS del preflight.
- Auditoría: [46318310511](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318310511), `FLEET_AUDIT_SUCCESS`: 25 clientes elegibles, 841 PID; 3 cohortes armadas. Cobertura exacta inicialmente falsa por el cambio de plan de Ayrton en cohorte 03.
- Renovación oficial restringida: [46318621702](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318621702), `RENEWED_VERIFIED`. Plan vigente `42hnVCTaNvo5psonFmx8`, 36 PID, hash `2ed3ed6a651481013fe9bba6801c59c2d8e3bb8816e0d3793d3bf4cfa048a241`. Ninguna modificación del plan. Deployment resultante `dpl_EitKCFdJrbCz5FckwhyrYKvzG8rb`; runtime `220b63f0fd04e492a0fee6e672816fc8108ba488`. Switch temporal de activación cerrado tras el despacho.
- STOP de flota: [46318829744](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318829744), `STOPPED_VERIFIED`, sin razones de recuperación incompleta.
- RESTORE: [46318903320](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318903320), `OFF_BASELINE_RESTORED_VERIFIED`, `completeRecovery=true`; ancla `dpl_6MGQMrVHCm9WtQ5AbZ9pEM6zm8Z3`, runtime `220b63f0fd04e492a0fee6e672816fc8108ba488`.
- PR #261 integrado por merge ordinario como `3f8ba6ae45a74ea446dfaf3451df2120e92e4758` desde el HEAD aprobado `9406ef20f10e269065e8af7bbff9b9172d83fd25`.
- Publicación Firestore despachada en [46319062240](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46319062240). Este registro de apertura no acredita su resultado; debe adjuntarse el artefacto oficial y readback antes de registrar reglas como publicadas.

## Evidencias reutilizadas

PR #262, HEAD original `ba751d1c55cd983a8a94ec1f0750418b38e59959`: imágenes [46270325539](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46270325539) 6/6 PASS; Coach [46270325558](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46270325558) PASS; release check [46270325497](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46270325497) PASS (2435 unitarias, 267 emulador). Son evidencias de ese SHA; cualquier candidato actualizado pasa las compuertas oficiales correspondientes.

Storage: readback [46256524932](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46256524932), `RULES_DIFF=IDENTICAL`, SHA-256 `783c85fa6b821a176b51910884ae94d0e00df7d9fde81259b99da37b171960eb`. Permiso entre servicios aplicado previamente con autorización del propietario; no sustituye aceptación funcional productiva.

## Invariantes de cierre

Numeric Apply global OFF; clientes, planes, bitácoras, PID y aislamiento preservados. No declarar aceptación funcional productiva, hashes vigentes, cobertura exacta ni cohortes operativas sin su evidencia final. La excepción sintética T805 expirada no se reutiliza.
