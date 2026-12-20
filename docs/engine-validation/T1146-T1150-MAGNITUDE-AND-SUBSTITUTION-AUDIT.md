# T1146–T1150 — magnitude audit and substitution audit (public-safe: counts only)

Vocabulary: IMPLEMENTADA / PROBADA / CONECTADA / INERTE / NO IMPLEMENTADA / RESERVADA AL COACH. Evidence: the real owner session of W3 (day 5, week 1: 7 exercises, 24 effective sets), evaluated **read-only in memory** with the released runtime (d7d31514) against the live logs; nothing was written.

## 1. What "PENDING … MAGNITUDE_POLICY_MISSING" means (correction of an earlier statement)
It does **not** mean the magnitude is missing. `MAGNITUDE_POLICY_MISSING` is a constant lifecycle label written on **every** PENDING record (a Phase-1 name). The magnitude is computed by `progression-magnitude-policy.js` (mode SHADOW) and attached as `record.magnitude`. The earlier report "6 PENDING without magnitude" mislabelled them. What the attached result says for the 6 PENDING records of the session:

| Outcome (`magnitudeOutcome`) | Count | Meaning |
|---|---|---|
| RULE_UNRESOLVED (rule A, prescribed RIR 0, observed RIR 1–2) | 3 | `RULE_A_TARGET_RIR_UNDEFINED` → `POLICY_BRANCH_REQUIRES_RESOLUTION`. The rule "easier than prescribed → progress" is deliberately undefined when the target RIR is 0 (`_classify`: `rirTarget >= 1 ? 'A' : 'A_TARGET_RIR_UNDEFINED'`). **Methodological decision of the owner.** |
| NO_ADJUSTMENT (rule MAINTAIN) | 3 | Executed reps and RIR equal the prescription: no numeric change is due. |
| NUMERIC_CANDIDATE | 0 | none |

The REJECTED record is the substitution case (section 4). In **all 7**, `numericApplyAllowed=false` and `NUMERIC_ACTIVATION_DISABLED` is an activation blocker: nothing could be applied even with a candidate.

Across the 38-record simulation: 6 of the 31 historical records carry an eligible result (1 DP load, 1 rule-A reps, 3 rule-C rest +30 s, 1 freeze); none of the 7 from the session does. The rest are coach-review (D, D+E), maintain, or unresolved A.

**Client advisory vs server policy.** Of the 6 PENDING records, the Client's trigger advisory suggested a numeric load increase for 2 (server policy: 1 unresolved rule A, 1 MAINTAIN); the other 4 advisories were volume/freeze actions, a different dimension. The server is the single authority (T586); the advisory is only a trigger. `magnitudeOutcome(...).clientAdvisoryDisagrees` now makes that visible.

## 2. Path serie → siguiente exposición and status of each stage
| Stage | Module | State |
|---|---|---|
| Persisted set | Client logbook (`logs/{uid}/mesos/{plan}`) | IMPLEMENTADA, PROBADA, EN PRODUCCIÓN |
| Initial recommendation (progrec) | Client, VDSEN v3.1 | IMPLEMENTADA, PROBADA, EN PRODUCCIÓN (advisory only) |
| Classification A / C / D / E / D+E / A+E / DP / MAINTAIN | `progression-magnitude-policy._classify` | IMPLEMENTADA, PROBADA, CONECTADA (shadow) |
| Magnitude | `progression-magnitude-policy.evaluate` (LOAD 2.5 % × RIR points, REPS, REST +30 s) | IMPLEMENTADA, PROBADA, CONECTADA en SHADOW; aplicación INERTE |
| Structural (sets add / reduce, deload, freeze) | `progression-structural-policy` | IMPLEMENTADA, PROBADA, INERTE |
| Materialization (PENDING / REJECTED / STALE) | `progression-auto-apply-shadow` + `api/_autonomousProgression` | IMPLEMENTADA, PROBADA, CONECTADA (window-gated) |
| Application / overlay | `progression-application-consumer` | IMPLEMENTADA, PROBADA, INERTE (Numeric Apply OFF) |
| Consumption on next exposure | `progression-effective-prescription` | IMPLEMENTADA, PROBADA (synthetic), INERTE |
| Representability / rounding | `progression-equipment-resolver` | IMPLEMENTADA, PROBADA; deload rounding **policy** under owner review (PR 432) |

Decision modules: increase load → rule A (target RIR ≥ 2, or at the rep ceiling) and DP (double progression at the ceiling of a real range); increase reps → rule A below the ceiling; maintain → MAINTAIN; reduce load → S-HARD-TWICE; reduce volume → S-EIMD3; add volume → S-ADD; deload → S-DELOAD; rest → rule C (+30 s); Coach review → D, D+E, A+E, E, B (volume) → **RESERVADA AL COACH**. **NO IMPLEMENTADA**: reduce repetitions as an automatic action (no rule produces it).

No mathematical or integrity defect was found in the path. Verified: nothing is lost in serialization (the magnitude arrives attached to the record), no equipment/unit/history blocker applies to the three unresolved/maintain cases (units KG, 1 comparable exposure).

## 3. Decision reserved for the owner (alternatives, no invented thresholds)
Rule A with prescribed RIR 0. The session had 3 such exercises (observed RIR 1–2).
1. **Keep unresolved (today).** RIR-0 prescriptions never progress through rule A; they can still progress by DP (rep ceiling) or by structural rules. Safe; slow.
2. **Extend rule A's existing formula to target 0** (2.5 % × RIR points). No new constant, but a new domain: observed RIR > 0 when failure was prescribed may be sub-effort, not "easy".
3. **Coach review only** for A at target 0 (like D/E): the Coach sees the case, no automatic magnitude. Needs no new threshold.
4. **Reps first** at target 0 (rep step inside the range, no load change).
Recommendation: option 3 as the first step because it adds visibility without a new number; revisit with more history.

## 4. Abdominal wheel (T1150) — answer
The prescribed slot was *Rueda abdominal*. The client executed **"crunch en máquina"** (3 sets). The plan lists **no alternatives** for that slot, so the client's variant mechanism recorded the execution id `<pid>:unauth:crunch-en-maquina`. That is: not a Coach substitution, not a listed alternative, no registered equivalence → the server correctly produced REJECTED `UNAUTHORIZED_ALTERNATIVE`, kept the evidence under its **own separate history**, and refused to progress the prescribed exercise from it. (It also explains the 36 KG load: a machine crunch, not the wheel.)

Five permissions (`substitutionPermissions`): execute — always; record — always; evaluate — only a listed alternative; progress — only a listed alternative; modify prescription — never (Coach). History is never transferred between different exercises.

Coach action if the exercise should progress: add it to the slot's alternatives. Implemented: `substitutionPermissions` (+tests); Coach text for the rejection in `magnitudeOutcome`.
