# T994/T995/T997/T998 · Fatiga, precedencia y volumen

| Señal canónica | Umbral | Alcance |
|---|---|---|
| WHO-5 | Mayor a 0 y menor a 52 | Check-in. Umbral interno aplicado por la regla estructural. |
| RPE sesión | >9 | Post-sesión real frente a escala validada por captura. |
| Sueño | >0 y <6 horas | Post-sesión real. |
| HRV | <0,85 de una previa positiva | Señal de cambio contextual. |
| Energía | >0 y ≤3 | Escala de check-in. |
| Descarga reactiva | Dos señales | Propone aproximadamente mitad de series con piso de una y carga ×0,9. RIR futuro sólo si el plan lo declara. |
| Técnica ICS | <6 o <7 | Carga ×0,85 o ×0,90 si hay carga válida. |
| EIMD | 3 | Una serie menos si hay más de una. |
| Esfuerzo | Banda ±1, RIR 0 o diferencia promedio <−1 | Congelación y en dos exposiciones comparables puede proponer carga ×0,95. |
| Propuesta de volumen | ICS ≥8 y rendimiento sostenido | Sujeta a límites de fatiga y techo muscular. |

Las fuentes del código son reglas v3.1 y refinamientos del motor VDSEN. El orden estructural es descarga, técnica, EIMD, esfuerzo, añadir serie y regla de magnitud. Dolor, revocación y cambio de revisión vetan el efecto por sus propios contratos. Dos señales correlacionadas pueden representar el mismo estado. El modelo carece de una clasificación validada de fatiga local frente a sistémica, enfermedad o adherencia. Una exposición incompleta no acredita estancamiento. El árbitro experimental etiqueta el motivo que prevalece.

El comparador A3 separa físico, fraccional y frecuencia por exposición. Un par unilateral comparte una clave física explícita, una biserie mantiene cada movimiento, y un segmento drop/rest-pause etiquetado se contabiliza aparte. El techo canónico por prioridad muscular sigue intacto. El modelo no asigna equivalencias fisiológicas a segmentos.

La última exposición sin destino expira lógicamente. Cambio de plan bloquea efecto posterior y conserva bitácora. Deload programado y reactivo requieren etiquetado distinguible en la prescripción. El caso de regreso tras ausencia conserva la falta de evidencia para revisión.

[Política](../../assets/progression-structural-policy.js) · [Experimentos](../../scripts/engine-continuity/science-experiments.cjs) · [Auditoría previa](../engine-validation/SCIENTIFIC-AUDIT.md)
