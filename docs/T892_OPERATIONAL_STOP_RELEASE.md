# T892 (B1) — Governed release of the logical STOP

## Problem
The engine's authority chain (`api/_numericPilotContract.js`, `STOP_OR_CONTROL_MISSING`) requires
`releaseControl/autoCohortRenewalControl` to be explicitly `{enabled:true, stopped:false}`.
Before T892 the only production writer (`provision-operational-controls`) always wrote `{enabled:false, stopped:true}`,
so no protected action could ever reopen STOP and the engine could not produce a decision.

## Change
- New protected action `release-operational-stop` (workflow `vdsen-numeric-pilot.yml`, `pilot_uid=FLEET:CONTROL-PLANE`):
  - governed by `VDSEN_OPERATIONAL_MIGRATION_APPROVAL` (v2 token, scope `FLEET:CONTROL-PLANE`, generation 0,
    digest of the exact payload `{"releaseReason":"<A-Z0-9_ 8..80>"}`, owner actor, deployment-bound, TTL-limited, single use);
  - one Firestore transaction that writes exactly one document (the STOP control) and only when:
    STOP is currently `{enabled:false, stopped:true}`; `autonomousProgression.enabled === false` (Numeric Apply global OFF);
    the global lock is IDLE with no active operation, lease or queue; `numericOperationalRuntime` is enabled and bound to the
    verified live SHA and deployment; every cohort numeric/release fence and every coach canary scope is closed.
- `stop` with `pilot_uid=FLEET:ALL` now also re-engages the STOP control (`engageOperationalStop`): fail-closed, idempotent,
  no approval, keeps a trace of the release it ends.

## What it does not do
It does not arm cohorts, does not enable Numeric Apply, does not resume the Scheduler, does not enable the renewal workflow
(`VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED` stays `false`) and does not touch plans, windows or logbooks.
With STOP released and every fence closed, the engine still returns no decision; arming a cohort remains a separate A4.

## Tests
- `tests/t892-operational-stop-release-emulator.cjs` (emulator suite "T892 operational STOP release"): 13 fail-closed
  preconditions, single-document write, second release refused, engage/idempotency, missing control.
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
