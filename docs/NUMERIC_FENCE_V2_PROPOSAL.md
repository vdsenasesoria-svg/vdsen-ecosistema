# Proposed numeric authorization binding (not operational)

The existing `vdsen-numeric-cohort-v1` authorizes a PID set and plan ID, but
does not bind the complete prescription or a Firestore plan version. Its
`pidsHash` hashes sorted PIDs; the existing `planHash` in runtime-prep hashes
the plan ID. Neither is a content hash.

The minimum proposed successor must bind, for every cohort member, coach ID,
client ID, plan ID, server document `updateTime`, a versioned canonical plan
content digest, PID count and digest, operation ID and fence generation. The
root and mesocycle log evidence must be checked against the active plan under
an explicitly reviewed initialization contract. Unknown or unsupported values
block authorization; they do not cause writes to plans or logs.

At rearm, a Firestore read-write transaction must read the operation, lock,
STOP control, cohort fences, coach, every affected client and active plan, and
the necessary log evidence. It must validate the binding and write the fence
documents in the same transaction. Transactions must fail closed on contention
or unavailable evidence. A digest or read made before that transaction alone
does not authorize the commit. No client, plan or log document is written by
the release operation.

Vercel promotion is outside Firestore: the candidate remains unusable while
fences are closed. Every numeric consumer must re-read client, plan, fence,
release control, ledger, coach and log authority inside the transaction that
applies an adjustment, compare the same generation and full binding, and fail
closed if any field is missing or differs. A concurrent plan change must cause
the write transaction to retry and revalidate. A rollback after an invalid
write is not equivalent to preventing it.

`computePlanContentHash` is a proposed JSON-only primitive, not an operational
contract. It hashes all supplied plan fields, including metadata, and rejects
unsupported values. The canonical field set, serialization version and
handling of existing Firestore types require independent contract review before
any producer or consumer relies on it. The primitive does not provide Firestore
versioning, prove log readiness or enforce a fence on its own.

`computeTrainingPrescriptionHash` is an additional unwired proposal based on
the existing plan normalizer. Its versioned projection contains normalized
training days, weeks, days-per-week and the existing training metadata fields
`rirByWeek`, `carb_cycling_y3t` and `distribucion_zonas_carga`. It excludes
root administrative fields and all log documents. The completeness of this
field set and normalization of legacy values require independent review.
The current V2 prototype still uses `computePlanContentHash` and Firestore
`updateTime`; consequently even an administrative document update can block
the binding. It must not be connected as the final prescription contract until
the digest and version semantics are reconciled.

`validateFencedBindingV2` is a prototype. It requires a
full matching PID digest, a version encoded as Firestore seconds and nanoseconds,
plan content digest, matching log maps, operation identity and one generation
across the window, fence, release and ledger. Its inputs are ordinary objects;
only a real caller that reads them inside a Firestore write transaction could
provide the required concurrency guarantee. The proposed conservative mirror
equality and exact digest field set need compatibility review. The prototype is
used by the numeric materialization and application transactions only for
explicit `bindingVersion: 2` windows. The producer does not yet emit those
windows, legacy windows do not obtain these guarantees, and this check cannot
establish cohort exhaustiveness.

`rearmV2Transaction` is a separate, unwired Firestore transaction prototype.
A synthetic transaction double and a localhost Firestore emulator test cover
selected plan-change interleavings; they do not establish production IAM,
deployment provenance, lifecycle reconciliation or protected workflow integration.
The prototype leaves the operation in `REARMING`, while the consumer requires
`RESERVED`; it does not create a usable authorization without a reviewed
lifecycle transition and independent runtime binding.
The legacy renewal path rejects explicitly versioned operations until a reviewed
V2 producer, runtime attestation and ledger-finalization path are connected.
The prototype cannot authorize a production recovery.

Legacy windows do not contain these fields. A reviewed rollout must define
fail-closed handling, initial binding, compatibility and rollback before any
production data migration or activation. No migration, permission change,
switch activation or numeric application is authorized by this proposal.
