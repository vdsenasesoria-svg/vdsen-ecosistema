# T1223–T1230 · Experimentos (solo simulador; la metodología productiva no cambia)

Todo lo de este documento sale de scripts en `scripts/dev/` y de pruebas en `tests/t1223-experimental-labs.test.js`.
Ninguno importa código productivo, escribe datos ni usa la red. **Ninguna hipótesis aquí es una regla.**

## T1223–T1225 · RIR 0 y regla A (política vigente: revisión del Coach, sin cambios)

`scripts/dev/rir0-policy-lab.cjs`. Qué registra la app (observable): carga, repeticiones por serie, RIR declarado
(poco informativo en 0), ICS 1–10 (autoevaluación), pump, post-sesión. Qué NO sabe: calidad técnica real, cercanía real al
fallo, fatiga acumulada, recuperación. El simulador sortea esas variables como ocultas y **ninguna política las lee**
(lo comprueba una prueba). Modelo: Epley invertido, caída por serie, fatiga oculta que degrada técnica; supuestos propios
y declarados en la cabecera del script (heurística propia, no evidencia).

Una consecuencia estructural que el modelo hizo evidente: en un ejercicio llevado al fallo, **exigir el tope del rango en
todas las series es inalcanzable** (las series siguientes caen por fatiga). Cualquier criterio debe referirse a la primera
serie y acotar la caída entre series.

| Política candidata | Ruido bajo: progresa / falso progreso / listos no detectados | Autoevaluación ruidosa | Fatiga oculta |
|---|---|---|---|
| P0 vigente (revisión del Coach) | 0 % progresa, 100 % a revisión | igual | igual |
| P1 primera serie en el tope + ICS ≥ 7 | 39.8 % / 0.7 % / 0 % | 37.6 % / **10.6 %** / 6.2 % | 18.6 % / **43.2 %** / 4.5 % |
| P2 P1 + caída ≤ 30 % + ICS ≥ 7.5 | 39.6 % / 0.3 % / 0 % | 32.2 % / 0.4 % / 10.4 % | 13.9 % / **29.0 %** / 10.9 % |
| P3 dos exposiciones consecutivas | 25.0 % / 0.2 % / 36.6 % | 16.1 % / 0.3 % / 55.1 % | 5.8 % / **17.1 %** / 56.4 % |
| P4 P3 + historial ≥ 3 + tendencia ICS | 23.2 % / 0.2 % / 37.9 % | 12.9 % / 0.3 % / 60.7 % | 3.9 % / **16.1 %** / 67.3 % |

Lectura (inferencia sobre un modelo, no sobre personas):
- **Mantener** corresponde cuando la primera serie no llega al tope o la caída entre series supera el límite.
- **Existe evidencia para progresar** solo si el rendimiento se repite en dos exposiciones comparables con ICS estable (P3/P4): baja el falso progreso en ruido, pero pierde 37–67 % de los casos realmente listos.
- **Falta información** con menos de 2–3 exposiciones comparables (16.7 % / 33.3 % de las decisiones del horizonte simulado).
- **Corresponde revisión del Coach** siempre que haya señal de fatiga (post-sesión) o ICS en descenso: con fatiga oculta **ninguna** política basada solo en lo que la app registra baja el falso progreso por debajo de ~16 %. Esto respalda mantener la política vigente (revisión) como valor por defecto y usar P2–P4 solo para **sugerir** al Coach, nunca para aplicar.

Qué falta antes de cualquier regla: datos reales de exposiciones al fallo con resultado conocido, fuente verificable para el
criterio de caída (30 % es un parámetro del modelo) y decisión del propietario. Fuentes verificables: no se afirma ninguna;
la relación carga–repeticiones usada (Epley) es una aproximación conocida y su validez fuera de 3–15 repeticiones es limitada.

## T1226 · Sustituciones y variantes

Reproducido con datos sintéticos en `tests/t1146-magnitude-outcome.test.js` (rueda abdominal prescrita, «crunch en máquina»
ejecutado sin estar en `alternatives`): `substitutionPermissions` devuelve ejecutar = sí, registrar = sí, evaluar = no,
progresar = no, modificar prescripción = no, transferir historial = no, historial propio separado.
Cinco permisos distintos: autorización de ejecución, permiso de registro, evaluación del historial propio, progresión de la
variante, transferencia al original. **Propuesta (sin implementar):** cuando el Coach liste la variante en `alternatives`
(con `executionId` propio), la variante tiene historial y progresión independientes; la transferencia de carga entre variantes
solo con un factor de equivalencia declarado por el Coach para ese par concreto; nunca automática.

## T1227 · Redondeo del deload (política vigente intacta)

`scripts/dev/deload-equipment-lab.cjs`, incrementos de catálogo típicos (supuesto explícito). Resultado:
- Dirección vigente (hacia la carga actual): **0 casos** exceden el 10 % pedido en todo el catálogo; se queda corta hasta 3.75–4.7 puntos.
- «Más cercano»: excede hasta 6.7 puntos en mancuernas/máquinas de incremento grande.
- «Hacia abajo»: excede hasta 40 puntos (inaceptable con incremento grande).
- Sin ajuste representable (vigente): mancuernas 2.5 kg 6 de 8 cargas; máquina de 5 kg 3 de 7; polea 2.5 kg 3 de 6; barra 1 de 7.
- Estrategia explícita propuesta: resultado `NO_REPRESENTABLE_ADJUSTMENT` → la descarga solo reduce volumen y lo declara; peso corporal sin lastre → `NO_LOAD_COMPONENT`.

## T1228 · Reducción automática de repeticiones

No se implementa. Comparación cualitativa para un ejercicio con carga fija e incremento grande cuando una serie cae bajo el
mínimo del rango: mantener carga (no informa), reducir carga (puede quedar fuera de la rejilla), reducir repeticiones dentro
del rango (conserva estímulo, pero la prescripción es del Coach), modificar descanso (solo si el Coach lo permite), solicitar
revisión, congelar progresión (seguro, no corrige). El modelo actual no necesita reducir repeticiones: el rango ya las acota;
falta evidencia de que su ausencia cause un fallo concreto.

## T1229 · Escalabilidad

`scripts/dev/scale-architecture-model.cjs` es un **modelo analítico** (supuestos en el script), no una medición de Firestore.
Para 500 clientes (120 pasadas/día): cohortes fijas de 10 → 50 cohortes, ~258 k lecturas/día, 6 000 invocaciones, ~US$0.16/día
(tarifa de lista sin verificar hoy); grupos dinámicos de 100 → ~242 k lecturas, 600 invocaciones; partición por cliente →
300 k lecturas, 1 200 invocaciones, sin lock compartido; individual autorizado → 420 k lecturas y 60 000 invocaciones (peor);
lotes → ~240 k lecturas; basado en eventos → ~1.8 k lecturas pero **no recuperable por sí solo** (un evento perdido no se
reevalúa: necesita barrido de recuperación de baja frecuencia). Recomendación para decidir: eventos + barrido de recuperación
por lotes, con autorización por cliente (partición por cliente), porque elimina el límite de 10 por cohorte sin lock
compartido. Requiere decisión del propietario sobre el modelo de membresía y mediciones reales en staging antes de cualquier uso.
Medido antes (cómputo en memoria, T1160): 500 clientes en 197 ms; esa cifra no incluye la latencia de Firestore.

## T1230 · Eficiencia de solicitudes

No se logró reproducir los «97». Observado en los registros del ejecutor durante la ventana W3: 73 solicitudes (6 clientes),
174 en el día (12 clientes), todas `NO_AUTHORITY`; no hay forma de separar sesiones/eventos únicos desde ese registro (no
lleva identificador de sesión). La espera de cinco minutos tras denegación tiene excepción para el guardado que cierra sesión
(prueba `t1145-authority-wait`). No se presentan estimaciones retrospectivas como medidas observadas.
