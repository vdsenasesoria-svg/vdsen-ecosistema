# Herramienta de aceptación · T967

Después de instalar las dependencias fijadas, ejecutar desde el worktree propio.

```text
npm ci --ignore-scripts --no-audit --no-fund
node scripts/engine-validation/acceptance.cjs --emulator
node scripts/engine-validation/simulate.cjs 20 956
```

El primer script emite JSON versionado. PASS indica corroboración dirigida. FAIL indica una prueba fallida. NO_CHANGE comprueba el valor seguro de la librería. INDETERMINATE indica resultado incompleto. NOT_TESTED identifica evidencia ausente en esa ejecución. BLOCKED indica falta de un requisito o de evidencia para el avance operativo. Sin `--emulator`, la aceptación integral de ingeniería queda INDETERMINATE. Incluso con ingeniería en PASS, el avance operativo sigue BLOCKED hasta acreditar W3.

| Control | Prueba | Alcance de CI |
|---|---|---|
| Entrada, log causal, unidad, sustitución y topología | T584/T758 y pruebas nuevas de motor | T584/T758 en baseline unitario; las nuevas se ejecutan con herramienta dedicada |
| Tiempo, revisión, revocación, autoridad | T909, casos individuales sintéticos y T965 con ledger en Firestore Emulator | T909 en baseline unitario; T965 emulador se ejecuta por separado |
| Persistencia, idempotencia, pausa y estado del ledger | T910/T915/T917, T926 y T891 | Tests unitarios de raíz; emuladores registrados según runner canónico |
| Identidad y reversibilidad | T817 y T910 | Runner canónico y baseline unitario |
| Explicación y trazabilidad causal | Contrato T966 y ejercicios T958 | Prueba dedicada, fuera de la lista automática actual |
| Continuidad longitudinal, ausencia de efectos fuera de alcance | Simulador determinista y verificación del valor numérico por defecto | Prueba dedicada; complementa el emulador |
| Integridad de W3 y recuperación del trigger sin navegador | Aceptación productiva aún pendiente | Fuera de las garantías de la CI |

`scripts/release/baseline.cjs` descubre unitarias de primer nivel; el runner del emulador registra sus suites explícitamente. Integración futura propuesta: agregar un job de aceptación independiente con npm fijado y Java requerido, ejecutar el comando dirigido, publicar únicamente su resumen sanitizado y exigir preservación de las compuertas vigentes. Las simulaciones extensas pueden ejecutarse por agenda de CI cuando tengan presupuesto y límites acordados. Los workflows compartidos quedan fuera de este paquete.

[Brechas y criterios de fase](AUTONOMY-ROADMAP.md)
