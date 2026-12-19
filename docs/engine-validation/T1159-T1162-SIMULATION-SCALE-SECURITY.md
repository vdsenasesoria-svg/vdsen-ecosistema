# T1159–T1162 — longitudinal simulation, scale, security (public-safe)

## T1159 longitudinal simulation
The engine modules (`progression-magnitude-policy`, `-structural-policy`, `-auto-apply-shadow`, `-application-consumer`, `-effective-prescription`, `-equipment-resolver`) are **byte-identical** to the canonical branch (`git diff` empty). With identical code and the same seeds the simulator is identical by construction: `node scripts/engine-validation/simulate.cjs 20 956` → 1000 scenarios, 0 duplicate records, 0 contradictory, 4024 oscillation events, 480 unresolved (479 of them "next slot beyond the horizon", T990), 1000/1000 duplicate replays idempotent. Nothing here validates physiological outcomes; it checks the decision machinery.
What this work changed is the **request side** (T1145, 73 → 30 requests in the W3 window) and visibility, not decisions. A comparison "old vs new decisions" therefore shows no difference, which is the intended result.
New measurement (real plan, counts only): **13 of 47 strength exercises end at prescribed RIR 0**. For those, rule A is deliberately undefined (T1146); they can still move by double progression at the rep ceiling or by the structural rules. The owner's choice among the alternatives in T1146 changes how many exercises can progress; it should be simulated once an option is chosen.

## T1160 efficiency and scale
`node --expose-gc scripts/dev/engine-scale-experiment.cjs` (real `materializeRecords`, synthetic clients, in memory):
| Clients | Total | Per client | Peak heap delta |
|---|---|---|---|
| 25 | 19 ms | 0.75 ms | 1.0 MB |
| 100 | 58 ms | 0.58 ms | 1.9 MB |
| 250 | 125 ms | 0.50 ms | 2.3 MB |
| 500 | 197 ms | 0.39 ms | 2.4 MB |
Compute is negligible; the cost is Firestore operations. Model (explicit assumptions): ~4 document reads per client per pass + 3 shared; writes only the first time a decision is created (a repeat pass writes 0, proven idempotent); one pass per 15 min only while a window is open (the Scheduler is paused outside windows). For 100 clients: ~403 reads per pass, ~39 k reads/day of an open window — far inside free quotas; 500 clients: ~2 k reads/pass, ~192 k reads/day of an open window. Not measured: Firestore latency, Cloud Run cold starts, billing. Nothing was changed in plans, minScale, billing or infrastructure.
**Structural limit found:** the operational sweep takes at most 10 members per cohort window (`slice(0, 10)`) across 10 cohorts, and `RELEASE_MAX_CLIENTS` caps eligible clients per pass. Serving 250–500 clients needs a different membership model, an owner decision, not a performance fix.
Optimizations that do not weaken safety: (1) skip a client whose meso `updatedAt` and latest `progrec` are unchanged since the last pass (saves reads on repeat passes); (2) the 5-minute wait already removes redundant client requests; (3) batch the 4 reads per client with `getAll`.

## T1161–T1162 security and isolation (verified by tests in this change)
| Property | Evidence |
|---|---|
| A client account cannot grant authority | t1115: athlete token → 409, nothing written, even naming the Coach in the body |
| The actor is always the verified uid | t1115: body `coachId` ignored |
| A revoked intent is never reused | t1115: revoked intents are not candidates of `consumePendingIntents` |
| An old intent never activates a replaced plan | t1115: new revision → old intent SUPERSEDED and unmatched |
| The sweep hook runs only behind the cron secret | t1115: wrong secret → 401, attempts unchanged |
| A staging function cannot point at production | `stagingAuthorityGate`: needs the Admin app bound to `vdsen-ecosistema-staging` AND the flag; production project or env mismatch → closed, routes answer 404 |
| Ledger inconsistencies | existing T699/T890 ledger emulator tests (unchanged) |
| No sensitive identifiers in logs/docs | public docs hold counts only; per-client detail is in the private folder |
| Synthetic data cleanup | emulator tests delete their documents; no hosted data was created |
Not done: no IAM, rules, firewall, alias, traffic, Scheduler or environment-variable change; the hosted staging project was not written to.
