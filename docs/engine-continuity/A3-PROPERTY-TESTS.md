# T1000 · Propiedades y verificación

`node --test tests/t986-engine-recovery.test.js tests/t990-engine-experiments.test.js` cubre paridad, invariantes sin DOM, conservación de original vacío, falta de cierre, revisión, ausencia de RIR, causalidad, mezcla de unidades, regla de último set, volumen, precedencia y caducidad. La matriz de 128 entradas reproducibles altera más tarde series y check-in y comprueba que su introducción no cambie la decisión anterior. El runner unitario oficial descubre estos dos archivos.

`node --test tests/t986-t1005/observation-emulator.cjs` requiere un emulador local propio, el SDK del repositorio, `GCLOUD_PROJECT=demo-...` y `FIRESTORE_EMULATOR_HOST=127.0.0.1:<puerto propio>`. Confirma reintentos concurrentes, ausencia de permisos para otro miembro, protección ante STOP, revocación, reemplazo, expiración y generación. Los datos son sintéticos y usan colecciones nuevas en cada caso.

T817 prueba el ciclo canónico y la falta de duplicados. T926 prueba recibo tardío y caída con acuse perdido. La reversión queda bajo la ruta canónica. Las propiedades de números, reglas y temporización aparecen en sus respectivos casos, con semilla para capturar un episodio fallido. El emulador se puede iniciar con Firebase CLI mediante una configuración propia de puertos y proyecto demo. [Emulador Firestore](https://firebase.google.com/docs/emulator-suite/connect_firestore)

`node scripts/engine-continuity/acceptance.cjs --emulator` agrupa la evidencia en JSON cuando ya existe un emulador aislado. Sin esa evidencia el avance operativo y la aceptación local integral quedan pendientes con estados distintos.
