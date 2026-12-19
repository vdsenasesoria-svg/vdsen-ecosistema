# T990 · Conciliación de los 480 eventos

El contador A2 registraba eventos, no necesariamente escenarios únicos. Con las 20 semillas 956–975, los 10 perfiles y los 5 horizontes de A2, se reprodujo exactamente el total.

| Causa primaria | Casos | Interpretación |
|---|---:|---|
| NO_NEXT_SLOT | 479 | La simulación generó una propuesta en el último slot del horizonte. Es caducidad del objetivo, no pérdida de evidencia. |
| DIRECTION_NOT_REALIZABLE | 1 | El resolutor respetó el inventario. El generador no ofrecía un incremento realizable. |
| Total | 480 | Conciliado a nivel de evento. |

Causas secundarias por regla. S-ADD 203, S-DELOAD 113, A 67, S-EIMD3 41, S-ICS-LT7 32, DP 24. La lista reproducible identifica perfil, semanas, semilla y slot. Los 1.894 slots sin exposición del grupo A2 se cuentan aparte. No corresponden a los 480 eventos.

`node scripts/engine-continuity/longitudinal.cjs events`
