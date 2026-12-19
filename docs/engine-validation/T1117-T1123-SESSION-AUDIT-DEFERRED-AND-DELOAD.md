# T1117–T1123 — real-session audit, deferred materialization protocol, methodology audit, deload rounding

Per-exercise detail of the real session is private (owner's folder). This page keeps only counts, rules and reproducible numbers.

## T1117 — audit of the real Saturday session (read-only)

| Item | Result | Class |
|---|---|---|
| Session day record, post-session questionnaire, recommendations record | present for that day; 24 effective sets, 7 exercises, duration recorded | PROBADO (read) |
| Plan identity | same plan as the cohort window; plan not modified; window plan hash unchanged | PROBADO (read) |
| Recommendations that exist (persisted by the client) | 7 for that day; 31 more for the six earlier days | existing records |
| Decisions the materializer would create today (in-memory simulation with the released runtime, nothing persisted) | 38 = 31 historical + 7 from the session; of the 7: 6 `PENDING` (reason `MAGNITUDE_POLICY_MISSING`) and 1 `REJECTED` (`UNAUTHORIZED_ALTERNATIVE`) | simulated |
| Materialized records actually persisted | 0 | verified |
| Why the 1 rejection | the recommendation belongs to an exercise executed as a variant that is not an authorized alternative of the prescribed one; the engine refuses to derive a progression from an unauthorized substitution (`assets/progression-variant-identity.js`, `progression-magnitude-policy.js`) | verified in code and in the record flags |
| Why the 6 are `PENDING`, not numeric | no magnitude policy is configured: they are evaluation records, not adjustments; Numeric Apply is off | verified in code |
| Expiry | decision records carry no calendar expiry; authority (STOP release, window) is what expires | verified in code |
| Evidence limits | for 6 of the 7 exercises the only per-exercise history is the same session (first exposure of the plan); only legacy name-keyed history exists from an earlier plan | observed |

Can a future authorized window materialize today's recommendations without fabricating activity? **Yes in principle**: the materializer processes persisted recommendations of the active plan when authority is open, and the emulator rehearsal already shows historical materialization (records for sessions before the window, each with its own cause). Nothing was run, no date or state was changed.

## T1118 — W3-deferred protocol (proposal, not authorized)

Definitions (report separately):

| Label | Meaning | Evidence |
|---|---|---|
| PASS MOTOR EN TIEMPO REAL | a session saved **inside** the window yields records whose cause is that session's own request | `causeRef` of the request equal to the record's; request logged; session timestamp ≥ window start |
| PASS MATERIALIZACIÓN HISTÓRICA | records for sessions older than the window | records exist; session timestamps < window start; unchanged plan |
| PASS MATERIALIZACIÓN DIFERIDA | records for a **real session saved shortly before** the window (hours), processed without repeating training | as historical, plus: session saved by the client app with server confirmation, intact progrec/post-session, plan revision/hash equal to the session's, window opened afterwards, each record's cause is the materialization request |
| PASS AUTONOMÍA CONTINUADA | several sessions over days, each processed with no operator action | needs permanent integration (see T1114–T1116) and a multi-day window; not attainable by one window |

Capability: **exists** (same code path as historical materialization; tested in the isolated emulator). Missing: the evidence classifier (session time vs window start) in the private capture tool, and the authorization text. Minimum duration: 30–45 min once the integration is active; no training required. Controls: STOP release bound to the window, activation deadline closer (`activation-deadline-stop`), independent close, plan/hash equality, no Numeric Apply, no consume/apply, APPLIED 0, overlays 0. Synthetic rehearsal: T1102 step 6. Production: not run.

## T1122 — methodological audit (what to review, no threshold changed)

* Original VDSEN rules (ICS < 7 lowers load, pump, EIMD, joint pain, sleep, RPE, week-6 deload) are separate from implementation heuristics (rep ceiling → +load, max-sets freeze, "regularize effort" wording).
* Findings to review with the Coach: (1) recommendations are evaluated against a weekly RIR target of 2 while the plan prescribes RIR 0–1 for several isolation exercises, so "effort above target" and "RIR at target" can both fire against the prescription; (2) a recommendation can carry a reason that says "hold the load and regularize effort" together with the action "add a set"; (3) decisions after a single first exposure have low confidence and are not flagged as such; (4) unit/load artefacts (a bodyweight-type exercise logged with a load) should be marked insufficient evidence instead of progressing; (5) the first set of an exercise performed at a very different load/reps than the rest should be treated as a warm-up/outlier.
* None of these changes the scientific thresholds; they are inputs for a Coach review.

## T1123 — deload rounding (analysis only; the production policy is unchanged)

Policy today: target = load × 0.90, rounded **toward the current load** (never deeper than the target). Exhaustive computation up to 300 kg (`scripts/dev/deload-rounding-audit.cjs`, tested):

| Increment g | No representable load step (loads ≤) | "Nearest": deeper than 10 % up to | "Toward current": short of 10 % up to | "Lower": deeper than 10 % up to |
|---|---|---|---|---|
| 0.5 | 4.5 | +6.7 pp | 4.7 pp | +40 pp (and 1 load rounds to zero) |
| 1 | 9 | +6.7 pp | 4.7 pp | +40 pp (1 zero) |
| 2 | 18 | +6.7 pp | 4.7 pp | +40 pp (1 zero) |
| 2.5 | 22.5 | +6.7 pp | 4.7 pp | +40 pp (1 zero) |
| 5 | 45 | +6.7 pp | 4.7 pp | +40 pp (1 zero) |

Representative cases (drop in %): 20 kg on a 2.5 step → target 18; nearest 17.5 (12.5), toward current 20 (**no deload**), lower 17.5 (12.5). 60 kg on 2.5 → nearest 55 (8.3), toward 55 (8.3), lower 52.5 (12.5). 140 kg on 5 → nearest 125 (10.7), toward 130 (7.1), lower 125 (10.7). 23.8 kg on 0.1 → nearest 21.4 (10.1), toward 21.5 (9.7).

Separate proposal for Coach review (not applied): keep "toward current" (it never exceeds the limit), but when no step exists show the deload as "volume only" explicitly, and consider "nearest" only if the Coach accepts exceeding 10 % by up to one increment.
