# T1096–T1110 · Preparación de W3 (documento operativo, sin datos personales)

Estado: **solo documentación y pruebas sintéticas**. No cambia comportamiento publicado. W3 sigue sin autorizar; STOP, Numeric Apply y Scheduler permanecen cerrados.

## T1099 · Continuidad del motor (qué depende de la App Cliente)
- Disparo normal: tras cada guardado con series (después de `waitForPendingWrites`) el cliente llama a `/api/autonomous-progression-trigger` con su token; timeout 20 s.
- Reintentos: estados 401/403/408/429/≥500, espera min(30 s, 1.5 s·2^(n-1)), hasta 6 intentos, con una intención por usuario:plan en `localStorage` (`vdsen_progression_pending_v1:<uid>:<plan>`).
- Recuperación: eventos `online`, `pageshow`, `visibilitychange` y, en cada arranque, si existe una intención pendiente o cualquier `progrec_*` / registro PENDING/APPLIED en el mesociclo (dispara a los 1.5 s).
- Dependencia de W3: la App Cliente debe estar abierta unos segundos tras guardar el post-sesión; si se cierra o se pierde la red, reabrirla DENTRO de la ventana recupera. Sin ninguna petición y fuera de ventana el motor no actúa (ensayo T1102: la evidencia queda persistida, sin procesar).
- Prototipo PR #404 (recuperación sin cliente) NO está conectado a producción. Falta: autoridad por servidor para disparar sin token del cliente, programación acotada por ventana, idempotencia entre cliente y servidor, y pruebas con STOP/expiración. No se conecta antes de W3.
- Brecha de cobertura declarada: `_recoverTrustedProgression` y el almacenamiento de intención no tienen prueba unitaria directa (se cubren por T1078 y por el ensayo de emulador).

## T1101 · Cadena causal
serie persistida (`log_*`, `ts`) → `progrec_{W}_{D}` (cliente) → petición autenticada (`x-vdsen-progression-request-id`) → ejecutor (`causeRef` = UUID de la petición) → registro PENDING con `causeRef`, `source` (semana/día), `prescriptionExerciseId`, `planId`, `revision`, clave de idempotencia (`key`) → persistencia verificada → sin aplicación numérica (APPLIED 0, overlays 0).
La asociación se hace por `causeRef` y `source`, no por cercanía temporal. Probado en `tests/t899-causal-trace.test.js` y `tests/t1102-w3-rehearsal-emulator.cjs` (históricos y sesión de la ventana llevan `causeRef` distintos).

## T1103 · Cierre independiente
Mecanismos: (1) `close-window-stop` (GitHub Actions) espera `expires_at` y escribe STOP verificando la lectura; (2) el ejecutor escribe STOP en la primera petición autenticada posterior al vencimiento; (3) la vigencia efectiva es por tiempo en servidor (una ventana vencida no autoriza escrituras); (4) cierre manual `stop` sin aprobación.
Pruebas: `tests/t916-close-window-stop.test.js` (7) y `tests/t916-close-window-emulator.cjs` (STOP persistido por un proceso que solo tiene la base) más el ensayo T1102.
Dependencias compartidas (no se afirma independencia absoluta): GitHub Actions, identidad federada (WIF) y Firestore; (3) depende solo del servidor. Limitación: la restauración de vigencia requiere una aprobación nueva y no es automática.

## T1104 · Barreras de Numeric Apply (lectura)
Constante `NUMERIC_APPLY_ENABLED=false` en `assets/progression-effective-prescription.js` y variable del ejecutor Cloud Run en `false`; GLOBAL OFF en Firestore; Scheduler del barrido PAUSED; interruptores del flujo protegido (RELEASE/RENEWAL/…) en `false`; la activación y los contratos W3 solo liberan STOP y materialización, no aplicación. Durante W3 solo se observa materialización PENDING; cualquier APPLIED/overlay es FAIL.

## T1105 · Capturas de integridad
| Captura | Momento | Diferencias permitidas respecto a la anterior |
|---|---|---|
| B-PRE | antes de cualquier cambio temporal | — |
| B0 | tras acortar la ventana, antes de liberar STOP | solo ventana de la cohorte (inicio/fin), ledger de la operación, recibos de aprobación |
| B1 | tras activar y verificar | STOP liberado (época), operación de activación y su recibo, lock vuelve a IDLE; entrenamiento legítimo (series, done, postsession, progrec) |
| FINAL | tras cerrar y restaurar | STOP activo (época nueva), vigencia restaurada, registros PENDING materializados; planes, revisiones, hashes y otros clientes idénticos a B-PRE; APPLIED 0; overlays 0 |
Se distinguen escrituras legítimas de entrenamiento (solo agregan) de cambios del motor (`progressionApplications`).

## T1106 · Criterios de aceptación (informar por separado)
PASS GUARDADO · PASS RECOMENDACIÓN (progrec con recomendaciones del día entrenado) · PASS MATERIALIZACIÓN HISTÓRICA (registros de sesiones previas) · PASS MOTOR (registros nuevos con `source` de la sesión y `causeRef` propio) · PASS CLIENTE (la app guarda y recupera) · PASS AISLAMIENTO (otros miembros sin cambios) · PASS CIERRE (STOP + vigencia restaurada) · NO_CHANGE (el motor decide no cambiar) · INDETERMINATE · FAIL. Guardar una serie no es PASS MOTOR; una recomendación antigua no es una decisión nueva; una simulación no es evidencia productiva.

## T1107 · Redondeo de la descarga por incremento de equipo (ampliación de T1083)
Con incremento g y regla vigente (redondeo hacia la carga actual, objetivo ×0.90), cálculo exhaustivo hasta 300 kg:
| g (kg) | cargas sin descarga de carga (≤) | "más cercano" baja más del 10 % hasta | "hacia la actual" se queda corto hasta |
|---|---|---|---|
| 0.5 | 4.5 | +6.7 pp | 4.7 pp |
| 1 | 9 | +6.7 pp | 4.7 pp |
| 2 | 18 | +6.7 pp | 4.7 pp |
| 2.5 | 22.5 | +6.7 pp | 4.7 pp |
| 5 | 45 | +6.7 pp | 4.7 pp |
Regla: las cargas ≤ 9·g no admiten un escalón por debajo de la actual con ≥10 % de baja (la descarga de carga desaparece; se conservan las series). Con "más cercano" la bajada real puede exceder el 10 % hasta 6.7 pp; con "hacia la actual" nunca lo excede y puede quedarse corta hasta 4.7 pp. La metodología NO se cambia sin revisión del Coach; el componente de carga de la descarga es informativo y no se aplica numéricamente.

## T1108 · Puertos y procesos de emulador
Las familias e2e `client-chain` usan puertos fijos (Auth 9099, Firestore 8085, hub 9150, app 5199, Chrome 9334/9336). Salvaguarda vigente (T1090): `scripts/dev/e2e-ports.cjs status|acquire|release|run` toma un candado cooperativo por perfil, informa quién ocupa cada puerto y NUNCA detiene un proceso ajeno. Pruebas aisladas de Firestore usan un `firebase.json` con puerto propio y `emulators:exec` (se cierra solo, comprobado sin huérfanos). Pendiente (no crítico para W3): parametrizar los puertos de `e2e-client-chain` por ejecución.
