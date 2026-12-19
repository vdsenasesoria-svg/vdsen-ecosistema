# T1119–T1135 — engine continuity, autonomy matrix, next-pilot procedures

Vocabulary: IMPLEMENTADO / PROBADO / INTEGRADO / DESPLEGADO / ACREDITADO EN PRODUCCIÓN / NO ACREDITADO / BLOQUEADO. Nothing below is deployed or authorized.

## T1119–T1121 — continuity (why a confirmed session can lose its evaluation)

Finding (code + W3 logs): the client sends **one** trigger per saved session. Statuses such as `OUT_OF_NUMERIC_PILOT`, `DISARMED` or `OUT_OF_ALLOWLIST` are treated as terminal and the app clears its pending intent ("a closed server gate is terminal"). In W3 every one of the 97 executor requests was answered with no authority (the cohort was never activated), so the sessions were consumed by terminal answers; closing the browser, or activating later, could never recover them. The paused Scheduler sweep is the only other path.

Implemented (PROTOTYPE, inert): `scripts/pilot/evidence-catchup.cjs`. Once the cohort is effectively active and authority is open, the **same** materializer evaluates, server-side and per member, the evidence that is already persisted. It writes no logs, invents no RIR/load/reps/closure/questionnaire, creates no numeric application, and every decision still passes the materializer's own gates; missing evidence stays an explicit non-materialized outcome. Each run carries its own `causeRef`.

| Scenario | State |
|---|---|
| Session saved before authority opened; browser closed; no reopen | PROBADO in the emulator (T1102 step 6 now runs without any client request) |
| Cohort not active / closed / STOP | PROBADO: `NOT_ACTIVE`, no writes (emulator) |
| Members with no evidence | PROBADO: nothing materialized |
| Duplicate execution, lost response | PROBADO (T1102 steps 7 and the idempotent materializer) |
| Two devices, root/meso atomic save | PROBADO (T1077) |
| Client reopening recovers its own pending intent | IMPLEMENTADO in the app; no direct unit test exists: NO ACREDITADO |
| Close before/after progrec, with/without post-session, substitutions, expired, contradictory evidence | covered by the materializer's rules and its tests; not re-run as a new matrix here: NO ACREDITADO as a combined acceptance |
| Process restart | executor is stateless over Firestore; not re-run with real separate processes: NO ACREDITADO |
| Production | INTEGRADO: no · DESPLEGADO: no |

To wire it (needs independent authorization): a protected, cohort-scoped, close-safe lane action run right after activation, and/or the Scheduler sweep enabled only inside an authorized window.

## T1127 — autonomy matrix

| Phase | Automatic | Browser | Coach | Workflow | Scheduler | If it fails / recovery | Production evidence |
|---|---|---|---|---|---|---|---|
| Import | no | Coach | yes | no | no | Coach retries | yes |
| Activation (plan → engine) | with STOP open: automatic after plan activation/edit | Coach session | yes (identity) | window case only | no | "Recuperar integración"; T1115 intent removes the manual step | yes (earlier windows); intent: tests only |
| Logbook initialization | on activation | Coach | recovery button | no | no | Coach recovery | yes |
| Training / save | yes | client | no | no | no | local-first, resync on reconnect | yes |
| Post-session | yes | client | no | no | no | stored with the session | yes |
| Recommendation (progrec) | at session completion | client | no | no | no | regenerated on reopen | yes (W3) |
| Evaluation / materialization | on client request while authority open | client (trigger) | no | no | paused sweep | terminal answers lose the trigger; catch-up prototype | W3 INDETERMINATE; emulator only |
| Numeric application / consumption / reversal | disabled | – | – | – | – | Numeric Apply GLOBAL OFF | synthetic/staging only |
| Renewal | workflow-driven | – | – | `renew-cohort` | no | operator | yes (earlier) |
| Mesocycle change | client/Coach | yes | partly | no | no | Coach | tests |

Remaining manual dependencies: Coach identity at activation (until the intent route is authorized), operator for window open/close, owner decision for any numeric authority.
Route to permanent autonomy (no authority widened in this session): (1) authorize the activation-intent route; (2) authorize the post-activation catch-up and the independent close/deadline closers as permanent controls; (3) enable the sweep only inside authorized windows; (4) accredit PASS MOTOR in real time and deferred; (5) separately, individual numeric pilot.

## T1134 — next-pilot procedures (NOT authorized)

### Procedure A — deferred materialization of existing real evidence
* Eligibility: one cohort, one real session already saved with server confirmation, plan revision/hash equal to the session's, closed cohort, STOP active, Numeric Apply off, Scheduler paused.
* Duration: 45 min window max. No training by the client. Coach: none until the owner approves the activation intent; client: none.
* Automation: STOP release bound to the window; independent `close-window-stop` and `activation-deadline-stop` armed and verified **before** release; activation from the recorded intent; catch-up; evidence capture.
* Cancel: activation not accredited at +15 min → close and restore (automatic).
* Acceptance: `PASS MATERIALIZACIÓN DIFERIDA` only if records exist whose cause is the catch-up request, all PENDING/REJECTED, plan unchanged, APPLIED 0, overlays 0, other members unchanged, close and restoration verified.
* Evidence: B-PRE, B0, B1, FINAL, run logs, executor logs.
* Residual risks: intent route is new authority; catch-up produces records the owner has not seen before (PENDING, no numeric effect).
* Authorization text (draft): "Autorizo una ventana de observación de materialización diferida para cohort-03, máximo 45 minutos entre las [hora] y [hora] [zona], con cierre independiente y cancelación a los 15 minutos si no hay activación acreditada. Sin Numeric Apply, sin consumir ni aplicar, sin cambios de plan ni membresía."

### Procedure B — new real-time observation
* Same preconditions plus: the client trains inside the window, the Coach has confirmed the integration state (stage `OBSERVATION_AVAILABLE`/`WAITING_TRAINING`), activation verified by 15 min or automatic close.
* Duration: up to 120 min. Client: trains normally; Coach: none if the intent route is authorized, otherwise the activation step.
* Acceptance: `PASS MOTOR EN TIEMPO REAL` with `causeRef` of the session's own request; separate PASS categories as in T1106.
* Authorization text (draft): "Autorizo una ventana de observación en tiempo real para cohort-03 de [hora] a [hora] (máximo 120 minutos), con las mismas salvaguardas, cancelación automática a los 15 minutos sin activación acreditada y cierre independiente."

## What changed in this session's code

New, not wired to production: `window-lifecycle`, `activation-deadline-stop` (protected-lane action, close-only, merged earlier), `activation-intent`, `evidence-catchup`, `window-contract-lint`, `engineStage` (Coach view-model, not yet rendered in the UI), deload rounding audit. The only change reachable by dispatch is the close-only `activation-deadline-stop` action; it has not been dispatched.
