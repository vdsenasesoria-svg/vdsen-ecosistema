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


## Fase B — ejecución y cierre seguro, 29/11/2026

Dictamen: PARCIAL; publicación de Coach 3.0 BLOQUEADA. Autenticación y despacho por CLI resueltos sin modificar main. El propietario mantiene la autorización productiva específica registrada arriba.

| Operación oficial | Run | Resultado |
| --- | --- | --- |
| Diagnóstico APP-ONLY de solo lectura | [46318263151](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318263151) | Endpoints Vercel HTTP 200; preflight bloqueado por piloto activo frente al ancla OFF esperada. No PASS del preflight. |
| Auditoría de apertura | [46318310511](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318310511) | 25 clientes, 841 PID; discrepancia de cohorte 03. |
| Renovación restringida cohorte 03 | [46318621702](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318621702) | RENEWED_VERIFIED; plan vigente de Ayrton preservado. |
| STOP flota | [46318829744](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318829744) | STOPPED_VERIFIED. |
| RESTORE OFF | [46318903320](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46318903320) | OFF_BASELINE_RESTORED_VERIFIED, completeRecovery=true. |
| Firestore rules_only | [46319062240](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46319062240) | FAIL antes de mutación: prepare devolvió API GET failed: HTTP 404. Unitarias 2433 PASS y emulador 267 PASS; ambas compuertas PASS, cero regresiones. No ruleset nuevo; rollback NOT_NEEDED. |
| Primera preparación de recuperación | [46320131566](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320131566) | Workflow SUCCESS, pero inicio de ventana vacío detectado antes de ARM. No se armó esa configuración. |
| Restauración de esa preparación | [46320354218](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320354218) | SUCCESS; OFF restaurado. |
| Preparación de recuperación corregida | [46320457387](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320457387) | FLEET_RUNTIME_READY_FENCES_CLOSED, 46 superficies verificadas. |
| ARM cohorte 01 | [46320667065](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320667065) | COHORT_ARMED_VERIFIED. |
| ARM cohorte 02 | [46320750956](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320750956) | COHORT_ARMED_VERIFIED. |
| ARM cohorte 03 | [46320851279](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320851279) | COHORT_ARMED_VERIFIED. |
| Auditoría final | [46320949251](https://github.com/vdsenasesoria-svg/vdsen-ecosistema/actions/runs/46320949251) | FLEET_AUDIT_SUCCESS; allCohortsArmed=true; exactCoverageVerified=true; sin discrepancias ni cohortes obsoletas abiertas. |

PR #261 integrado como `3f8ba6ae45a74ea446dfaf3451df2120e92e4758` desde `9406ef20f10e269065e8af7bbff9b9172d83fd25`. PR #262 continúa en borrador, HEAD `ba751d1c55cd983a8a94ec1f0750418b38e59959`; APP-ONLY no ejecutado.

Producción final recuperada: deployment `dpl_F7h7kCsgQD7xYMBMGYuWHA9Csqb9`, runtime `220b63f0fd04e492a0fee6e672816fc8108ba488`. Las tres cohortes tienen autorización exacta hasta `2026-12-24T05:15:00Z`: cohorte 01 10 clientes/321 PID; cohorte 02 10/348; cohorte 03 5/172. Total 25/841. Auditoría final a `2026-11-29T23:01:30.451Z`. Planes y bitácoras sin modificación por esta ejecución; no se cambió el plan de Ayrton para ajustar autorizaciones. Numeric Apply global OFF; switches temporales PRODUCTION_RELEASE_ENABLED, CLIENT_APP_RELEASE_ENABLED y VDSEN_NUMERIC_PILOT_RELEASE_ENABLED confirmados false al cierre. main permanece `9e2e6a5ce7fbd9ec8d0c211eed495aff6b36b356`.

Firestore vigente verificado por lectura del editor de reglas publicado en Firebase Console tras el fallo: SHA-256 `486606574a2f10d65212cedb26fe7f73686e5d6610995e9c4bfe4a424972c460`, 21707 bytes, versión activa del 14/11/2026. El target `72bc064271b6e6b609621213b027591a60da69f064f5978a987860c9d9687b6c` NO se publicó. Storage conserva la evidencia acreditada del run 46256524932: SHA-256 `783c85fa6b821a176b51910884ae94d0e00df7d9fde81259b99da37b171960eb`, RULES_DIFF=IDENTICAL; no se republicó ni se repitió sin cambio de SHA.

Bloqueo concreto: la sesión CLI vigente tiene repo/read:org/gist y carece de workflow. AGENTS.md exige verificar permiso workflow-write antes de push. La ampliación oficial iniciada con gh auth refresh --scopes workflow caducó sin completarse; no se eludió la restricción. Preparación local de diagnóstico `f4a79f593b6c429f389e925311c194ad10863e24`, rama `codex/coach3-firestore-preflight-diagnostics`: etiqueta las lecturas fallidas sin URLs, credenciales o cuerpos de respuesta y añade la consulta de solo lectura del deployment de rollback revisado. 41 pruebas dirigidas PASS. Commit NO publicado y sin CI oficial nuevo; no se presenta como corrección productiva ni diagnóstico concluyente del recurso 404. El conector Vercel devolvió 404 incluso para el control conocido vivo, por lo que no permite concluir que el rollback haya sido eliminado.

Pendientes: completar alcance workflow; publicar y revisar el diagnóstico; identificar y resolver la lectura 404 sin sustituir procedencia ni omitir gates; nueva ventana controlada para Firestore y Coach 3.0. Aceptación funcional productiva de imágenes/cámara/galería/persistencia/catálogo/aislamiento: GAP, no ejecutada en la versión nueva porque no se publicó. T805 expirada no reutilizada.
