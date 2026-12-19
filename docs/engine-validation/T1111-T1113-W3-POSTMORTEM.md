# T1111–T1113 — W3 postmortem, window lifecycle and independent close for absent activation

Date: 2026-12-19. Scope: tests, docs and a close-only protected action. No production window was opened to build or test any of it.

## T1111 — what the evidence proves and what it does not

| Claim | Evidence | Verdict |
|---|---|---|
| The temporary window was shortened and released under the protected lane | shorten run, release run (second attempt; the first failed on a reason-format check before any effect) | proven |
| The independent close job ran and waited until the window end | close run: waited, "Persist STOP" step started at the window end | proven |
| The independent close job **wrote STOP by itself while the window was still released** | its own outcome line is `ALREADY_STOPPED`: STOP had been persisted earlier by the manual stop | **NOT demonstrated** |
| Automatic STOP persistence on a lapsed release | T916 unit + emulator tests, T1102 rehearsal step 10 | proven in emulator only |
| The engine observed a real session | 0 engine records in every capture | **not demonstrated (INDETERMINATE)** |
| Executor behaviour during the window | 97 execute events: all `NO_AUTHORITY` (`STOP_OR_CONTROL_MISSING`, `FENCE_CLOSED_OR_REVOKED`, `DYNAMIC_SOURCE_ABSENT`); 0 created, 0 applied | proven: the client trigger reached the executor and was refused because the cohort was never activated |
| Restoration | cohort back to its original validity, closed; lock idle; Numeric Apply off; scheduler paused | proven |

A successful workflow run is a demonstration that the job ran, not that it closed a released window. The one automatic-close claim the evidence supports is "the job observed an already stopped control and exited safely".

Vercel runtime logs for the window were not recoverable (plan retention is shorter than the age of the window); the executor logs were.

## T1112 — root cause of the 08:15 breach

1. There was no state model. "STOP released" and "close armed" were treated as "window open and verified". Activation of the cohort integration (an owner action in the Coach) was a separate manual step with no deadline attached to it.
2. The 08:15 rule existed only as prose in the authorization and runbook, enforced by the operator. Nothing in the protected lane or in the executor knew about it.
3. Therefore a window could sit in "released, integration not active" for the whole authorization without any component reporting a violation, and the operator chose to keep it open for a possible late activation instead of cancelling at the limit.

## Window lifecycle (`scripts/pilot/window-lifecycle.cjs`)

`PREPARED → WINDOW_SHORTENED → STOP_RELEASED → INTEGRATION_PENDING → INTEGRATION_ACTIVE → OBSERVATION_READY → OBSERVING → CLOSING → CLOSED → RESTORED`, with `ABORTED` for a close ordered by an abort condition.

* `STOP_RELEASED`, `INTEGRATION_PENDING` and `INTEGRATION_ACTIVE` are never observable. Only `OBSERVATION_READY`/`OBSERVING` are, and they require an effective activation (cohort enabled, autonomous control enabled, every member window enabled, governed by an activation operation), an armed close and a verified trigger path.
* `decide()` can only answer `NONE` or `CLOSE_SAFE`; it never opens. Reasons: `ACTIVATION_NOT_ACCREDITED`, `OBSERVATION_NOT_READY`, `CLOSE_START_REACHED`, `WINDOW_EXPIRED`.
* `integrationActive()` was checked against the real shape produced by the activation path in the emulator (T1102 rehearsal): false after release, true after activation.

## T1113 — independent close for absent activation

New protected action `activation-deadline-stop` (close-only, same safety class as `stop` and `close-window-stop`, own concurrency group, no release switch, no approval variable):

* waits for the deadline (credential-free, token requested afterwards), then checks the window it was scheduled for (cohort and window operation are mandatory);
* if the release is still that window and the integration is not effectively active, it writes STOP (`ACTIVATION_DEADLINE_MISSED`, epoch + 1) inside a transaction that re-checks both conditions, so an activation that lands at the last moment wins;
* a closed, replaced, other-cohort, lapsed or not-released control is never rewritten; the outcome is reported only after reading the stopped document back.

Tested with a controlled clock (unit) and on the Firestore emulator through the REST adapter the lane uses (08:00 released / 08:15 not accredited → closed; activation present → kept; different window → untouched).

## Not done here

* No production window, release, activation or STOP was performed to test any of this.
* The new action has not been dispatched in production. Using it in a future window is a separate, explicit authorization and requires scheduling it together with `close-window-stop`.
* The owner-facing dependency (manually recovering the integration in the Coach) is not removed by this change.
