# T1145 — the requests answered without authority (W3, 19 Dec 2026)

Public-safe: counts only. Source: Cloud Run executor logs (`vdsen-operational-executor`), read-only; anonymous per-client references.

## Findings
* In the W3 window (13:30–16:10 UTC) the executor answered **73** `materialize-progression` requests, every one `NO_AUTHORITY` (created 0, applied 0, consumed 0). Over the whole day: **174**. The figure **97** quoted earlier could not be reproduced with the current logs (it came from an earlier count whose filter I cannot recover); the 73 / 174 above are what the logs show now.
* They came from **6 distinct clients in the window** (12 over the day, including clients outside the cohort). One client alone sent 29.
* Retry or new event? Of the 73, only 3 pairs were ≤ 5 s apart and the rest were spaced by minutes: they are **one new request per saved set / save event**, not tight retries. The Client sends a trigger after every save; each answer was terminal for that request, so the next save asked again.
* Why 3 reasons: `STOP_OR_CONTROL_MISSING` (32), `FENCE_CLOSED_OR_REVOKED` (29), `DYNAMIC_SOURCE_ABSENT` (12): the controls that closed the gate at different moments (STOP active; cohort closed/revoked; dynamic source absent when the cohort changed).
* What the Client received: HTTP 200 with a status in {DISARMED, OUT_OF_ALLOWLIST, OUT_OF_CANARY, OUT_OF_NUMERIC_PILOT}; the app lists those as processed outcomes (`ENGINE_BLOCKED`), clears its pending intent and waits for the next save. **Nothing was lost in storage**: sets, post-session and progrec are persisted before the request (`waitForPendingWrites`).
* What was lost: the **opportunity to evaluate**. After a terminal answer nothing re-asked, the sweep was paused, and the cohort was never activated, so no pass ever looked at the saved evidence.
* Why "terminal": the response is an authority denial, not an error; treating it as final for the request was reasonable for a single request but not for the evidence.

## Corrected behavior (implemented; reaches production only through the normal client release)
* `api/_triggerOutcome.js` — one safe classification: SUCCESS, NO_CHANGE, DUPLICATE, DEFERRED, WAITING_FOR_AUTHORITY, BLOCKED_BY_STOP, STALE, REJECTED, RECOVERABLE_ERROR, PERMANENT_ERROR, each with a bounded `retryAfterSeconds`, `evidenceDiscarded:false` always, and "unknown answer" = recoverable (never success, never permanent).
* Client (`vdsen-cliente.html`): an authority-denied answer starts a **5-minute wait** per account/plan; saves inside it send nothing (the intent is kept), **except the save that closes a session (`done_`/`postsession_` in that save's own delta), which always asks once**: the browser gate (expired-window scenario) showed that skipping it could delay the one decision that matters, because authority may open between the denial and the end of the session. The measured reduction below replays timestamps without that exception; it adds at most one request per closed session, so the real reduction is slightly smaller. No loop (no timer), bounded, other statuses unchanged.
* Recovery of the opportunity does not depend on the Client: the server evidence sweep (`evidence-catchup`) evaluates evidence already persisted once authority opens, limited to that authority's scope.

## Measured effect (replaying the real timestamps with the 5-minute wait)
| | Requests | With 5-min wait | With 15-min wait |
|---|---|---|---|
| W3 window | 73 | 30 (−59 %) | 17 (−77 %) |
| Whole day | 174 | 72 (−59 %) | 40 (−77 %) |
Cost: each request is one Cloud Run invocation of a tiny handler; at these volumes the absolute cost is negligible and was not measured; the gain is fewer needless invocations and less log noise, and, above all, no repeated denial that looked like a failure. A longer wait delays a legitimate first request when authority opens mid-window by up to the wait; the sweep covers that case.
