# VDSEN · Validación nocturna del motor

Paquete T1000–T1020 apilado sobre el PR #396. La base sincronizada es `c3a60219c1dc1d90fd97ed86b94d072c2f6f8077`. La canónica de referencia es `53505c0e9ff60c71d32d1b6d2a236fe126f57dc3`.

## Defectos reproducidos y correcciones

| Evidencia sintética | Corrección |
| --- | --- |
| RIR 500 producía una propuesta de +1,247.5% y 12.3 repeticiones se tomaban como una serie válida. Una carga finita extrema podía calcular un infinito marcado como elegible. | Valida el rango RIR 0–5, repeticiones enteras y valores de carga calculados. Descarta los descansos negativos y los rangos incompatibles. |
| Un historial desordenado podía elegir una sesión anterior. Un duplicado del mismo slot podía convertirse en evidencia de persistencia. Una lista de series corrupta lanzaba una excepción. | Ordena por semana/día, invalida duplicados en el mismo slot, conserva el bloqueo de unidades y evita recuperar un resultado antiguo ante evidencia actual incompatible. |
| El resolver aceptaba un mínimo negativo, un máximo inválido como ilimitado y una fuente heredada. `FLOOR` podía devolver 12.5 con objetivo 12.499999. | Valida metadatos propios, unidades y precisión, y calcula los vecinos sin redondear el cociente hacia arriba. |
| RPE 999 y HRV negativa fabricaban dos disparadores de descarga. Una carga ausente podía contarse como cero medido. | Descarta indicadores fuera de dominio, conserva cargas ausentes como desconocidas y calcula medias finitas. |
| Valores como `true` y `[42]` pasaban la validación de una recomendación. Un calendario corrupto podía lanzar o recorrer semanas sin salida. Claves heredadas entraban al ciclo de vida. | Valida primitivas, resuelve el slot siguiente con recorrido único y comprueba las propiedades propias del mapa de estados. |
| Un identificador explícito de ejecución podía ocultar un PID divergente. El parser aceptaba sufijos de variantes concatenados. | Exige compatibilidad con el PID declarado y rechaza sufijos ambiguos. La búsqueda por nombre queda disponible para registros históricos sin identidad explícita. |
| Una descarga de 6 a 5 lb era una reducción del 16.67% por el grano, pese al factor configurado de 0.90. | Redondea hacia la carga de partida. Si el grano impide una reducción válida, conserva únicamente la propuesta de series. Las reglas y los umbrales de fatiga conservan sus valores. |

La selección representativa conserva su función canónica y ordena una copia filtrada sin arreglos intermedios. Los tres SHA-256 de las salidas del benchmark fueron idénticos antes y después de la optimización. La regla de última serie, la política de una exposición y los parámetros científicos quedan sujetos a evidencia y revisión del Coach.

La primera suite completa detectó dos regresiones de la iteración. T523 exigía que cada consumidor llamara a la selección canónica. T849B demostró que los planes con rangos escritos como etiquetas deben seguir evaluando los objetivos numéricos por serie. Se conservaron ambas garantías y se reprodujo el caso histórico en la matriz dorada. T480 detectó una coincidencia léxica en el comentario de esa corrección y se aclaró la redacción.

## Evidencia reproducible

| Comprobación | Muestra |
| --- | --- |
| Fronteras defensivas T1000 | 74 casos |
| Fuzz T1005 | 6,144 escenarios, semilla 1566445573, seis perfiles, tres niveles, cuatro tipos de carga, entradas congeladas y salidas reproducibles |
| Horizonte T1010 | 120 atletas, 24 semanas, tres mesociclos, 14,400 sesiones programadas, 13,497 ejecutadas, 903 ausencias y 240 transiciones |
| Matriz T1016 | 35 casos dorados, paridad de los 35 casos en VM sin dependencias de aplicación, una prueba de aplicación OFF y una prueba de identidad de variante |

### Simulación de diseño con semilla 386670630

| Métrica | Política del motor | Pausa experimental de aumentos tras reducción |
| --- | ---: | ---: |
| Atletas con algún aumento | 120/120 | 120/120 |
| Mesetas sintéticas resueltas en cuatro semanas | 60/60 | 57/60 |
| Descargas con fatiga sintética | 587/587 | 587/587 |
| Descargas sin etiqueta de fatiga | 125/12,910 (0.9682%) | 125/12,910 (0.9682%) |
| Saltos inválidos después de la corrección | 0 | 0 |
| Aumentos / reducciones | 6,712 / 1,039 | 5,885 / 989 |
| Tripletas semanales de signo alternante | 271 | 22 |
| Aumentos aplazados | 0 | 1,849 |
| Saltos absolutos p50/p95/p99/máximo | 2.1505% / 9.5890% / 10% / 10% | 2.1277% / 9.5745% / 10% / 10% |

Una tripleta exige tres semanas calendario consecutivas con movimientos netos de carga alternantes. Una descarga se cuenta como falso positivo únicamente si se dispara fuera de la etiqueta exógena de fatiga de esta simulación. Las dos políticas recibieron los mismos estímulos sintéticos. Semillas reservadas de 120 atletas `413868070` y `430645286` dieron 257→19 y 259→23 tripletas y una resolución de mesetas del 96.67% y 100% bajo la variante. El costo de aplazar aumentos permanece abierto a revisión científica. El simulador aplica resultados solamente a variables sintéticas locales.

Al reproducir el grano anterior sobre los mismos 13,497 estímulos, aparecieron 14 saltos fuera de la cota con un máximo de 16.6667%. La corrección dejó cero saltos fuera de cota y un máximo del 10%.

La exploración adicional de 48 semillas y 649,461 sesiones pasó todas las comprobaciones de integridad. En una de las 48 trayectorias, la semilla `426000497`, el motor llegó a 302 tripletas frente al umbral de 300 de esa muestra. Con el mismo flujo aleatorio, quitar únicamente señales de recuperación espurias dejó 240 tripletas, quitar únicamente señales de técnica ruidosa dejó 81 y quitar ambas dejó cero. Las 579 descargas etiquetadas como fatiga se conservaron en las cuatro ejecuciones. La detección conserva el umbral y la variante experimental permanece separada para evaluar su costo antes de cambiar criterios del motor.

### Muestra de rendimiento de Node

Doce rondas por tamaño después del calentamiento. El tiempo mide la decisión individual sin serialización. El heap es el uso del proceso al cierre de cada ronda y varía con el GC. En la cohorte de carga de 500 se reutiliza el vocabulario de 120 identidades sintéticas en entradas independientes en memoria.

| Cohorte | Decisiones | Latencia p50/p95/p99 (ms) | Heap p50/p95/p99 (MiB) |
| ---: | ---: | --- | --- |
| 24 | 288 | 0.093200 / 0.194200 / 0.637700 | 6.607712 / 7.576874 / 7.576874 |
| 100 | 1,200 | 0.060300 / 0.108600 / 0.328500 | 7.872597 / 8.074326 / 8.074326 |
| 500 | 6,000 | 0.041100 / 0.075000 / 0.113700 | 9.932915 / 11.838058 / 11.838058 |

## Repetición local en PowerShell

```powershell
node --test "tests/t951-coach-server-verification.test.js" "tests/t955-history-mirror.test.js" "tests/coach-runtime-hardening.test.js" "tests/t890-*.test.js"
node --test "tests/t956-t968/*.test.js" "tests/t1000-*.test.js" "tests/t1005-*.test.js" "tests/t1010-*.test.js" "tests/t1016-*.test.js"
node scripts/engine-validation/overnight-long-horizon-sim.mjs
node scripts/engine-validation/engine-perf-benchmark.mjs
node --test "tests/*.test.js" "api/*.test.js"
# El validador exige la rama canónica si no recibe contexto de un PR.
$env:GITHUB_EVENT_NAME = "pull_request"
$env:GITHUB_REF = "refs/heads/codex/t1000-engine-overnight-hardening"
node scripts/release/check.cjs
git diff --check
```

La base #396 pasó 3,127 pruebas con cero fallos y un SKIP de Windows. El grupo crítico junto con T956–T968 pasó 316 pruebas. El primer intento previo a instalar dependencias registró errores por ausencia de `firebase-admin/firestore`. El resultado de la base se obtuvo después con el lockfile y el commit exacto en un worktree aislado.

## Prevuelo pendiente para PASS MOTOR y W3

1. Revisión independiente del diff de #396 y del PR apilado, seguida de comprobaciones oficiales sobre sus SHA exactos y el árbol compuesto.
2. Verificar el deployment servido y su procedencia mediante el control protegido. El registro histórico protegido identifica `09bc416` y el estado de referencia del repositorio conserva `numeric_apply_enabled=false`.
3. Obtener evidencia actual de STOP, Scheduler PAUSED, W3 cerrada y Numeric Apply GLOBAL OFF antes de cualquier autorización operativa.
4. Bajo autorización independiente, verificar identidad, revisión, PID, plan activo, ventanas, generación, revocación, bitácoras y confirmación con reloj de servidor. Exigir traza persistida de extremo a extremo y reversión acreditada en el entorno que autorice el propietario.
5. Mantener una decisión humana sobre los criterios científicos. Las simulaciones y la VM demuestran comportamiento del código con datos sintéticos. La eficacia fisiológica y el funcionamiento operativo real quedan pendientes.

Las validaciones locales usan Node sintético. La integración, la publicación, el estado vivo de Firestore, la ejecución física en un navegador, IndexedDB y los efectos sobre entrenamientos reales quedan fuera de la evidencia del paquete. Los archivos de UX, piloto, reglas y workflows quedan fuera del diff apilado.
