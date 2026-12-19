# T1158 client UX · T1163 staging publication · T1164 transition plan (public-safe)

## T1158 client UX (verified by reading the shipped client and its existing tests; no new visual run)
The client already tells the five states in plain Spanish: «GUARDADO» / «GUARDADO LOCAL — pendiente de sincronizar», partial sessions saved locally, «SESIÓN GUARDADA LOCALMENTE ✓ (pendiente de sincronizar)», the check-in «sincronización con coach pendiente», and, for the next exposure, either the authorized change («valor → valor · vigente por aplicación anterior · congelación autorizada») or «Aún sin ajuste autorizado. La referencia histórica no es una progresión.». A numeric change is rendered only from a record that is APPLIED/CONSUMED with an overlay (`nextExposureOverlays`), never from PENDING. `tests/client-ux-session-truthful.test.js` (6) and t601/t691 pass. **Not done:** no new mobile/desktop screenshots in this pass (NO ACREDITADO visually). The T1145 change only adds a 5-minute client wait after an authority denial; it shows nothing new to the athlete.

## T1163 publication
Everything is merged only into the review branch flow (PR #433) and is **IMPLEMENTADO + PROBADO**. Deployment to hosted staging was **not performed** (NO ACREDITADO): the staging project is only reachable through the protected staging pipeline and no staging release was part of this change. The new authority routes are inert everywhere by construction: they exist only when `VDSEN_STAGING_AUTHORITY_ROUTES=true` AND the Admin app is bound to the staging Firebase project; otherwise the endpoint answers 404 and the sweep hook is never passed. A static test (t1115) proves only `api/_stagingAuthorityRoutes.js` requires the new modules and that the trigger keeps the `stagingGate.enabled && operationalAuthority` condition, so an ordinary production publication cannot activate them. No alias, traffic, runtime, rules, Scheduler or production authorization was touched.

## T1164 transition plan — none of this is authorized
| | Phase A — deferred materialization of real evidence | Phase B — autonomous materialization without an extra Coach click | Phase C — individual reversible numeric pilot (owner's own account) |
|---|---|---|---|
| Goal | Evidence the athlete already persisted becomes PENDING decisions later, without the browser | The same, in the open window, driven by an intent recorded earlier | One decision applied to the next exposure, reversible |
| Needs | Evidence-catch-up deployed in the protected lane; cohort authority for the window | Intent route + sweep hook deployed to production; Scheduler enabled only while a window is open | Numeric Apply for one identity; rule-A decision (below); equipment resolver complete |
| Evidence required first | Hosted-staging run with synthetic identities; owner review of the per-decision matrix | Phase A closed with zero duplicates; staging proof of intent→activation; Scheduler dry run | Phase B clean; a revert drill; the owner's own training data |
| Scope | One cohort, ≤10 clients, one window ≤120 min | Same | One client, one exercise family, one session |
| Code changes | Wire `evidence-catchup` into the lane (small) | Remove the staging gate for the two routes behind a production flag; add monitoring | Connect apply to the sweep for that identity only; owner-approved rule-A option |
| Risks | Decisions created for sessions the owner did not intend | Authority granted earlier than the owner expects | A wrong load reaches a real athlete |
| Stop | STOP epoch (existing), cohort close | STOP, `activation-deadline-stop`, revoke intent | STOP, Coach revert before the target starts, Numeric Apply global OFF |
| Success | 0 duplicates, 0 writes outside window, decisions traceable | 0 extra Coach clicks, deadline closes when no activation | Applied once, consumed once, reverted cleanly in the drill |
| Failure | Any write outside scope or duplicate | Any activation without a valid intent | Any application not reproducible from the audit |
| Rollback | Close cohort + STOP; decisions stay PENDING (no effect) | Revoke intents + STOP | Revert overlay, Numeric Apply OFF |
**Exact authorization texts to give when ready (examples, not given):**
- A: «Autorizo la Fase A: conectar evidence-catchup al carril protegido y ejecutarlo en una ventana de cohorte ya autorizada, sin aplicación numérica.»
- B: «Autorizo la Fase B: habilitar en producción la ruta de intención de activación y el gancho del barrido, solo mientras exista una ventana autorizada, sin aplicación numérica.»
- C: «Autorizo la Fase C: Numeric Apply para mi propia cuenta, un ejercicio, una exposición, con reversión disponible.»
Owner decisions still reserved: rule A when the prescribed RIR is 0 (13 of 47 exercises in the real plan; options in T1146), deload rounding, and any production wiring.
