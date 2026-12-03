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
Unknown root fields fail closed rather than being omitted. The V2 prototype
binds this digest as its prescription version and retains Firestore updateTime
only as evidence of a document read inside the committing transaction. Thus a
prior administrative edit can preserve the digest, while an edit concurrent
with the transaction must still cause Firestore to retry or abort.

`validateFencedBindingV2` is a prototype. It requires a
full matching PID digest, a versioned prescription digest, evidence of a
Firestore document version, matching log maps, operation identity and one generation
across the window, fence, release and ledger. Its inputs are ordinary objects;
only a real caller that reads them inside a Firestore write transaction could
provide the required concurrency guarantee. The proposed conservative mirror
equality and exact digest field set need compatibility review. The prototype is
used by the numeric materialization and application transactions only for
explicit `bindingVersion: 2` windows. The producer does not yet emit those
windows, legacy windows do not obtain these guarantees, and this check cannot
establish cohort exhaustiveness.

`buildV2Window` is an unwired producer prototype: it derives the digest and
version from a plan snapshot, binds a verified PID set and identity, and
returns a window without enabling any fence. It does not attest the bytes
actually deployed to Vercel or persist an authorization.

`rearmV2Transaction` is a separate, unwired Firestore transaction prototype.
A nonempty existing numeric window map blocks the prototype until a reviewed
transition can preserve the prior authorizations; matching member IDs alone
are not evidence that overwriting their history is safe. The prototype reads
a fresh clock on each transaction attempt and before staging writes. Neither
check proves that a lease remains valid at the instant of commit: consumer
validation and a reviewed lease/commit protocol remain necessary.
A synthetic transaction double and a localhost Firestore emulator test cover
selected plan-change interleavings; they do not establish production IAM,
deployment provenance, lifecycle reconciliation or protected workflow integration.
The prototype writes the application ledger as `RESERVED` in the same
transaction as the fences, with `renewalStatus: REARMED_UNVERIFIED`. V2
consumers reject that state until a separately reviewed finalization binds a
`RENEWED_VERIFIED` status to independent runtime/deployment evidence. The
prototype does not itself create a usable authorization.
The legacy renewal path rejects explicitly versioned operations until a reviewed
V2 producer, runtime attestation and ledger-finalization path are connected.
The prototype cannot authorize a production recovery.

For cross-device discovery, a V2 operation must already contain
`bindingVersion: 2` and `scope.clientIds` at request creation, before it can
enter `REARMING`. The transaction requires that this bounded list and the
operation windows have identical member IDs. `resolveScopedV2Discovery` is an
unwired selector for candidates whose query has already been restricted by
authenticated `coachUid` and `scope.clientIds array-contains uid`. It requires
an active owned client and plan, matching per-client window and current digest;
ambiguous, invalid, expired or truncated results fail closed. The selector
returns `DISCOVERED_UNVERIFIED`, never authority to use the numeric window.

Only the selected client's window should be projected from each candidate.
The availability of the required compound query, indexes and existing IAM has
not been established. No index, permission, production document or query is
created by this proposal. The current request producer and Coach endpoint do
not implement this V2 contract; in particular, a pre-rearm operation without
the scope field cannot be discovered by it.

`createV2Request` is an unwired REQUESTED producer prototype. Under an existing
lock owned by that operation, it reads owned clients, active plans and both log
mirrors in a transaction, derives V2 windows and creates only the operation
document with scope and `coverageStatus: PARTIAL`. A collision or changed read
aborts; the helper does not dispatch or write clients, plans, logs or fences.
It takes an existing operation ID and does not define how it is generated or
recovered. It deliberately rejects an operation that does not own the lock;
the generation and lease semantics of QUEUED requests remain undesigned. A
PARTIAL request is not evidence for rearm or authorization.

Legacy windows do not contain these fields. A reviewed rollout must define
fail-closed handling, initial binding, compatibility and rollback before any
production data migration or activation. No migration, permission change,
switch activation or numeric application is authorized by this proposal.

V2 windows use `vdsen-numeric-cohort-v2`, not a V1 schema with optional fields.
The pinned legacy contract fixture rejects this schema and rejects a V1/V2
window comparison. This is an anti-downgrade check, not proof that every
historical deployed runtime or indirect consumer has been enumerated.

## Capacidad Contractual Explícita y Límite de Cohortes

- El modelo operativo `SINGLE_COACH_MULTI_CLIENT` soporta dinámicamente hasta
  `10` cohortes aisladas (`cohort-01`..`cohort-10`) de máximo `10` clientes
  activos por cohorte (**capacidad máxima contractual: 100 clientes**).
- Cada cohorte ocupa hasta `2` shards de entorno (`VDSEN_NUMERIC_COHORT_1..20`,
  `5` clientes/shard, `< 3900` bytes/shard).
- Al alcanzar las 100 posiciones ocupadas, la incorporación dinámica falla
  cerrada con `COHORT_CAPACITY_EXHAUSTED` (`numericApplyAuthorized: false`,
  `capacityLimit: 100`) sin mutar cohortes existentes ni ampliar infraestructura
  automáticamente.
- Si un cliente aparece en más de una cohorte viva, la resolución falla cerrada
  con HTTP `409` (`DUPLICATE_COHORT_MEMBERSHIP`).

## Separación de Estados: Integración vs Autoprogresión Numérica Efectiva

| Estado | Significado | `numericApplyAuthorized` |
| :--- | :--- | :--- |
| **Plan activo** | `clients/{uid}.activePlanId` apunta al plan vigente y bitácora Semana 1 lista. | `false` |
| **Integración pendiente** | Operación V2 en `REQUESTED`/`QUEUED` o cobertura `PARTIAL` sin promoción verificada. | `false` |
| **Motor integrado** | Operación verificada y vigente para la prescripción exacta del plan activo. | Depende de compuertas |
| **Evaluación disponible** | `calculateProgression` / `processProgression` evaluaron la ejecución (`progrec_*` / `PENDING`). | `false` si `NUMERIC_APPLY_ENABLED=false` |
| **Recomendación generada** | Registro `PENDING` en `logs/{uid}/mesos/{planId}.progressionApplications`. | `false` |
| **Autorización efectiva** | `RENEWED_VERIFIED` + atestación de runtime servido + `NUMERIC_APPLY_ENABLED=true` + fences abiertos. | `true` |
| **Ajuste aplicado** | Overlay `APPLIED` / `CONSUMED` sobre la siguiente exposición del ejercicio. | `true` |
| **Historial** | `plans_backup`, `logs/{uid}/mesos/{oldPlanId}` y `exerciseHistory` intactos y consultables sin mutar la sesión vigente. | N/A |
