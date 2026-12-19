# T1114–T1116 — Why "Recuperar integración" was needed, and how to remove the dependency without removing a control

Status vocabulary: IMPLEMENTADO / PROBADO / INTEGRADO / DESPLEGADO / ACREDITADO EN PRODUCCIÓN / NO ACREDITADO / BLOQUEADO.

## T1114 — what the button does (read from code at the canonical tip)

| Question | Answer |
|---|---|
| Operation | Coach UI `_recoverActivePlanIntegration` → log-initialisation check → `GET plan-activation-status` → `POST plan-activation-sync` with the Coach's Firebase ID token → server → executor verb `activate-plan` → `createOperationalActivationCoordinator` (request → grant → coverage proof → commit). |
| Reads | client, active plan (revision, prescription hash, PIDs), standing operational policy of the owner, approved runtime identity, STOP control, global lock, cohort/release/coach-scope documents, ledger. |
| Writes | lock reservation, ledger operation (`v2-activation-…`), a **single-use grant** created from the owner's standing policy, then the commit that enables the cohort fence, the release document and the coach scope, with a receipt. |
| Authorization consumed | the owner's standing policy (APPROVED, unrevoked, unexpired, client inside the cohort scope, window inside the policy validity) → one single-use grant per operation. |
| Preconditions | **STOP open for that cohort** (rehearsed: `activate` is refused with STOP active), cohort closed with an exact, certified window inventory, lock idle, runtime approved, client/plan active and unchanged, window valid. |
| Depends on the Coach session | exactly one thing: the verified Coach identity (`uid == coachId`) and `expectedPlanRevision`. Everything else is server-side state. |
| Specific to W3 | the need to run it *after* STOP release, inside the window, because STOP was active the rest of the time. |
| Needed in permanent operation | the activation itself, yes; the button, no: with STOP open the same call already runs automatically when the Coach activates or edits a plan (`_syncPlanEngineAfterActivation`). |
| Artificial need created by shorten/restore | **yes**. Shortening closes the cohort under a new operation/generation; a closed cohort has no valid activation, so each temporary window starts "integration pending" and needs a fresh activation. |
| Was the plan integrated before W3 was prepared? | NO ACREDITADO. The window documents carried the plan hash and PIDs (the audit found the cohort eligible), but the cohort was closed and no activation record existed for the athlete at B-PRE. |
| Why the owner's activation did not happen on the day | NO ACREDITADO. The code shows the button is visible only when the status endpoint says the integration needs a retryable intervention; what the status returned during W3 was not captured. |

Consequence for the design space: activation **before** the window (alternative B) is impossible without weakening STOP, because activation requires an open STOP.

## T1115 — alternatives

| | Removes manual step | Keeps Coach identity | Keeps STOP semantics | New production authority | Verdict |
|---|---|---|---|---|---|
| A. Protected lane activates as part of arming | yes | **no** (the lane is the owner's CI identity, not the Coach's) | yes | yes (executor must accept a lane attestation instead of a Coach token) | rejected: substitutes the Coach identity |
| B. Coach activates before the window | n/a | yes | **no** (needs STOP open) | no | impossible without weakening STOP |
| C. Reuse the earlier accredited integration | partly | yes | yes | no | not enough alone: integration is bound to operation/generation, shorten/restore retire it |
| D. Protected "prepare" operation | partly | yes | yes | small | covers the request step only; grant and commit still need open STOP and the Coach identity |
| **E. Coach-recorded, bound, expiring, single-use activation intent, consumed by a server process when authority opens (C + D)** | **yes** | **yes** (recorded under the live verified Coach session) | **yes** (consumption refused unless STOP is open for that cohort/window/runtime) | **yes — but only the consumption route** | **chosen** |

## T1116 — what was implemented (PROTOTYPE, inert)

`scripts/pilot/activation-intent.cjs`:

* `recordActivationIntent`: under a live Coach token, persists one intent per (coach, client, plan, **plan revision**) bound to prescription hash, PID hash, cohort, runtime and deployment; needs no open STOP, writes no fence, grants nothing; expires at the earliest of 24 h (max 7 d) and the owner's policy expiry.
* `consumeActivationIntent`: only when STOP is open for the intent's cohort and runtime; re-validates policy, runtime, client/plan state and plan revision; claims the intent, runs the **same** coordinator (grant, coverage, lock, ledger, receipt), marks it consumed; bounded attempts; returns "not now" without counting an attempt.
* `revokeActivationIntent`: Coach-verified.
* Nothing mints a Firebase token or impersonates a Coach session: the coordinator receives a one-call opaque nonce that this module validates only for the intent being consumed.

Evidence: unit tests (`tests/t1115-activation-intent.test.js`) and the W3 rehearsal on the Firestore emulator, where the athlete's cohort is activated from the intent with no Coach token and produces the same operation as the manual path (a following manual activation returns the same operation id). A static test asserts that no route, workflow, executor verb or scheduler references the module.

Separation preserved: evaluation versus numeric application is untouched (`numericApplyAuthorized` stays false in the intent; Numeric Apply stays globally off).

## Not done (needs independent authorization)

* No wiring in production: no executor verb, no protected-lane action, no Coach UI call. DESPLEGADO: no. ACREDITADO EN PRODUCCIÓN: no.
* Proposed wiring, for review: (1) the Coach's existing automatic call after plan activation/edit also records the intent; (2) a protected, cohort-scoped, close-safe lane action `consume-activation-intents` runs right after STOP release so that `INTEGRATION_ACTIVE` is reached before the activation deadline enforced by `activation-deadline-stop`; (3) both are covered by the same STOP, window, expiry and revocation controls.
* Staging aislado: the isolated emulator was used; a hosted staging run was not performed in this session.
