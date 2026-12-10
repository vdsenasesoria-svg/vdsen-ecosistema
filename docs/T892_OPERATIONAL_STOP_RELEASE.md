# T892 (B1) — Governed release of the logical STOP

## Problem
The engine's authority chain (`api/_numericPilotContract.js`, `STOP_OR_CONTROL_MISSING`) requires
`releaseControl/autoCohortRenewalControl` to be explicitly `{enabled:true, stopped:false}`.
Before T892 the only production writer (`provision-operational-controls`) always wrote `{enabled:false, stopped:true}`,
so no protected action could ever reopen STOP and the engine could not produce a decision.

## Change
- New protected action `release-operational-stop` (workflow `vdsen-numeric-pilot.yml`, `pilot_uid=FLEET:CONTROL-PLANE`):
  - governed by `VDSEN_OPERATIONAL_MIGRATION_APPROVAL` (v2 token, scope `FLEET:CONTROL-PLANE`, generation 0,
    digest of the exact payload `{"expectedStopEpoch":<n>,"releaseReason":"<A-Z0-9_ 8..80>"}`, owner actor, deployment-bound,
    TTL-limited, single use);
  - one Firestore transaction that writes exactly one document (the STOP control) and only when:
    STOP is currently `{enabled:false, stopped:true}` and its `stopEpoch` equals `expectedStopEpoch` (absent = 0);
    `autonomousProgression.enabled === false` (Numeric Apply global OFF);
    the global lock is IDLE with no active operation, lease or queue; `numericOperationalRuntime` is enabled and bound to the
    verified live SHA and deployment; every existing cohort is explicitly closed (see below).
- `stop` with `pilot_uid=FLEET:ALL` now also re-engages the STOP control (`engageOperationalStop`): fail-closed, idempotent,
  no approval, keeps a trace of the release it ends.

### A later STOP supersedes every pending release approval
Every STOP order bumps `stopEpoch` on `releaseControl/autoCohortRenewalControl`: `stop FLEET:ALL` (`engageOperationalStop`),
`stop COHORT:<id>` and the single-pilot `stop` (`supersedePendingStopRelease`, which keeps the logical state as is), and
`provision-operational-controls` (which rewrites STOP). A release approval digests `expectedStopEpoch`, and the release
transaction refuses with `STOP_RELEASE_SUPERSEDED_BY_LATER_STOP` unless the live epoch still matches. An approval issued
before any later STOP order can therefore never reopen STOP; a new approval for the current epoch is required.
`FLEET:AUDIT` reports the live epoch in `numericGuard.renewalControl.stopEpoch`.

### Existing cohorts and canaries must be explicitly closed
`cohort-01`, `cohort-02` and `cohort-03` are mandatory, and so is any other cohort with a trace in any of its controls. For each,
the numeric fence, the release fence and the coach canary scope must all exist with `enabled === false`. The coach
`autoApplyCanary` must exist with `enabled === false`, and every canary scope present must have `enabled === false`.
A missing control or a missing `enabled` field is refused with `STOP_RELEASE_COHORT_OPEN`, never read as closed.

## What it does not do
It does not arm cohorts, does not enable Numeric Apply, does not resume the Scheduler, does not enable the renewal workflow
(`VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED` stays `false`) and does not touch plans, windows or logbooks.
With STOP released and every fence closed, the engine still returns no decision; arming a cohort remains a separate A4.

## Tests
- `tests/t892-operational-stop-release-emulator.cjs` (emulator suite "T892 operational STOP release"): 25 fail-closed
  preconditions (including missing mandatory controls and a superseded epoch), single-document write, second release
  refused, engage/idempotency, missing control, fleet and scoped STOP orders superseding a pending approval.
- `tests/t892-operational-stop-release.test.js`: governance binding (payload, action, deployment, owner, OFF switches) and wiring.

## Rollback
`stop` with `pilot_uid=FLEET:ALL` (no approval) restores `{enabled:false, stopped:true}`.

## Baseline Entry 10 (incluida en este PR)

`release-operational-stop` y cualquier acción operativa protegida verifican el deployment vivo contra la cadena `PROTECTED_RECOVERY_BASELINES`. El alias de producción apunta a `dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj` (7cde0d6) desde el PROMOTE 48552304493, así que este PR registra la Entry 10 con la evidencia oficial:

- STAGE 48551834431 (`STAGED_NOT_PROMOTED`, operación `v2-closed-stage-7cde0d6-20261210-01`, sello `04d64249…f7fd`, 1182 archivos, tree `6a44e36…`).
- PROMOTE 48552304493 (`FLEET_RUNTIME_READY_FENCES_CLOSED`, 46 rutas públicas, atestación verificada).
- Deployment anterior `dpl_9VmNNP9VHV9mf4Qu9mUdKmnq4neR` (Entry 9). PIDs vigentes 810 / históricos 790.
- Artefactos fijados por id y digest (stage 16408960137, report 16408631558, claim 16407229987).

`readProtectedRecoveryBaseline()` devuelve `VERIFIED_CLOSED_V2_PROVENANCE` contra los artefactos reales de GitHub.
