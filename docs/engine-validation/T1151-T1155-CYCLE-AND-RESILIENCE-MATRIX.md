# T1151–T1155 — full cycle and resilience (public-safe, traceability matrix)

All evidence is **Firestore emulator or unit level with synthetic identities**. Nothing here ran in hosted staging or production. Re-run in this change: t817 (1), t532 (18), t864 (1), t699 races (1), t1078 (12), t1102 rehearsal (multi-process), t1156 (6), t1115 (15): all pass.

## T1151/T1152 — the 18 steps
| # | Step | Evidence | State |
|---|---|---|---|
| 1 | Owner prescribes / activates the plan | t817 step 1; t1102 §1 | PROBADO (emulator) |
| 2 | Coach records an activation intent | t1115; t1102 §4 | PROBADO; route only behind the staging gate |
| 3 | Authority opens (window released) | t1102 §5, t894 | PROBADO |
| 4 | Intent becomes the same activation as the manual path, no second Coach click | t1102 §5 (`consumeActivationIntent`, same operation id, single consumption) | PROBADO (emulator) |
| 5 | Athlete trains | t1102 §8, t817 step 2 | PROBADO |
| 6 | Post-session questionnaire stored | t817, fixtures | PROBADO |
| 7 | Browser closes before persisting a recommendation | `inspectSessionEvidence` → `CLOSED_WITHOUT_RECOMMENDATION` | PROBADO (unit); the recommendation is a browser product, never synthesized |
| 8 | Server recovers persisted evidence without the browser | t1102 §6 (3 concurrent processes, exactly once) | PROBADO (emulator, multi-process) |
| 9 | Engine evaluates | t817 step 3, t1102 §6 | PROBADO |
| 10 | Decision materialized, causally traced | t1102 §6/§8 (`causeRef`) | PROBADO |
| 11 | Magnitude (or the reason there is none) | t1146 `magnitudeOutcome` | PROBADO (unit) |
| 12 | Synthetic numeric apply | t864 (REAL `NUMERIC_APPLY` against the emulator) | PROBADO — separate test, not chained to the intent flow |
| 13 | Next exposure shows the adjustment | t817 step 5 (overlay / carried overlay) | PROBADO |
| 14 | Consumed once | t817 step 4/7 | PROBADO |
| 15 | History preserved | t1102 §8 (earlier decisions byte-identical) | PROBADO |
| 16 | Coach reverts before the target starts | t532 `revertOverlayTransaction` (`TARGET_ALREADY_STARTED` after) | PROBADO |
| 17 | Audit | t1102 §12 + ledger tests | PROBADO |
| 18 | Revoke | t1115 (`revoke`, owner only) + STOP t1102 §10 | PROBADO |
**Declared gap:** no single test chains steps 2→18. Steps 2–11 are chained in t1102; 12–16 in t817/t864/t532 with their own fixtures. Numeric apply is NOT connected to the intent/sweep flow and is globally off in production; chaining them would be a Phase C decision.
"Client never reopens the app": steps 7–8 prove the server recovers *persisted* evidence. If the browser never saved a recommendation, there is nothing to evaluate and the case is reported, not invented.

## T1153–T1155 resilience matrix
| Scenario | Evidence | Result |
|---|---|---|
| Browser closed / session closed without recommendation | t1115/t1119 catch-up, `inspectSessionEvidence` | classified, no synthesis |
| Connection lost / lost response / duplicate retry | t1102 §7; t1156 idempotent run | document identical |
| Two browsers/devices, concurrent processes | t1102 §6 (3 writers), t891 device isolation, t764 | exactly once |
| Process interrupted / restart | t1156 detached survival; t1078 | recovers |
| Out-of-order evidence, equal timestamps | t676 functional progression, t1016 golden matrix | deterministic |
| Exercise / plan / mesocycle change | t1115 (new revision supersedes), t894 carry-over | old intent never reused |
| Authorized / unauthorized substitution | t1146 `substitutionPermissions`, t1016 | evidence kept apart, no history transfer |
| KG/LB, invalid RIR, fatigue, incomplete session, insufficient history | t1000 boundaries, t1016, t480 | held / unresolved with reason |
| STOP before / during | t699 races, t1102 §4/§10 | nothing written |
| Expiry, revocation | t1102 §9, t1115 | inert |
| Generation / runtime / deployment change | t1115 `COHORT_GENERATION_REGRESSED`, t1078 | rejected |
| No integration at the 15-minute deadline | t1156 | closes once, later window untouched |
| Closing failure and later recovery | t1156 contention retry (found and fixed: 409 lock timeout), t1102 §11 | recovered |
**Not covered:** hosted Firestore latency, multi-region behaviour, a real browser session through the new routes (staging not deployed), true parallel load beyond 3 writers.
