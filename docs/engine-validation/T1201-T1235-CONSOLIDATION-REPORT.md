# T1201–T1235 — Consolidation, hosted staging, chained cycle and transition matrix

Scope of this document: what was verified, by which evidence class, and what is NOT proven. Nothing here is deployed to production.
Evidence classes: IMPLEMENTADO · PROBADO LOCALMENTE · PROBADO EN EMULADOR · INTEGRADO · DESPLEGADO/ACREDITADO EN STAGING HOSPEDADO · DESPLEGADO/ACREDITADO EN PRODUCCIÓN · NO ACREDITADO · BLOQUEADO.

## 1. T875 regression (T1202–T1204)
* Cause: `tests/t875-fleet-cohort-activation.test.js` used the absolute expiry `2026-12-20T00:00:00Z` while `_verifyCohortAuthorizationExact` reads the real clock. From that instant the recovery authorization is legitimately `WINDOW_EXPIRED`. A/B on the pre-#433 base fails identically, so #433 did not cause it. The failure is a test time bomb, not a product defect.
* Fix: the clock is controlled (`node:test` mock timers) and a new test keeps the REAL boundary (valid at `expiry-1 ms`, rejected at and after the expiry). No assertion was removed or weakened and no policy changed.
* Sweep for more of the same: the unit suite was run with the wall clock shifted +14 d and +60 d. Findings: t876, t878, t882 (+14 d) and t890-protected (+60 d). All were fixed with controlled clocks. `tests/t1202-clock-bomb-guard.test.js` now fails any test file that carries a future absolute date without a controlled clock or an explicit "verified under shifted clock" entry.
* Status: PROBADO LOCALMENTE (real and shifted clock) · CI of the definitive commit: see PR (pipeline result is recorded in the continuity file, not assumed here).

## 2. T599 DELOAD failure (T1205–T1207)
* Observed once (CI on #434 head, 2026-12-20T00:10Z): "DELOAD real UI exposure confirmed in Firestore", 14 browser rejections `FIRESTORE (10.12.0) INTERNAL ASSERTION FAILED: Unexpected state`. The other five scenarios passed. #434 does not touch `vdsen-cliente.html`, so client code equals #433.
* Not reproducible: DELOAD alone ×1, with `TZ=UTC`, 5-iteration soak (5/5), full six-scenario run 70/70 (also after the 00:00Z boundary and under CPU load). Of 12 historical failing T599 runs this SDK assertion appears in only this one.
* Distinguished and discarded: expiry/clock cliff (the harness has no expiring fixtures and passes after the boundary), UI/sync logic (assertion is raised inside the Firebase SDK, not in app code), stale ref, 5-minute wait, exposure selection (the same run confirmed the other exposures), repeated trigger counter (`triggerCalls` is a cumulative per-server counter by design).
* Conclusion (honest): a transient Firestore Web SDK internal assertion in the CI browser. ROOT CAUSE NOT PROVEN. A green retry is not treated as a solution. The synthetic deload reaching the right exposure and being consumed once is proven separately in the emulator (section 6) and by the 70/70 local runs.

## 3. Antigravity integration (T1208–T1212)
* Integration branch `claude/t1208-antigravity-integration` = canonical (#433) + a no-ff merge of the PR E branch (which contains A→D). It merged without conflicts. The original branches and PRs #434–#438 were not touched.
* What the stack really is: six standalone modules under `assets/ux/` (workout flow, nutrition check-in, Coach priorities, photo comparator, Coach expediente UX, product CSS) that are pure view-model libraries exporting one global each. **Nothing in the apps called them before this integration and nothing calls them after it**: they are loaded (script/link tags, one init each) but no screen consumes them yet. Loaded ≠ used; the UI benefit claimed by the stack is NOT delivered by this integration.
* Wiring (T1212): load order, single global per module, local assets exist and are SERVED, `PRECACHE` entries exist/unique, Client shell assets precached, new assets are CANDIDATE_ONLY (not DEPLOYED), modules have no storage/network (contract test `t1212-asset-reference-contract`). `.release/deployed-product.json` is unchanged.
* Service worker (T1212/T1231): the generic fetch branch used to store EVERY ok response (including `/api/` GETs, credentialed requests and cross-origin Storage photo URLs with tokens). The cache survives logout. Now only same-origin non-API, non-credentialed requests are stored; the CDN branch is unchanged. Test `t1231-sw-private-data-not-cached` runs the real `sw.js`.
* Old-PWA upgrade: the worker URL carries `?build=`; a new build gets a distinct cache and `activate` deletes older caches (existing behaviour, covered by t321/t324/t156h).

## 4. Performance (T1213)
Local totals (HTML + referenced local JS/CSS), raw/gzip bytes. Client: prod 1,595,818/434,872 · canonical 1,597,298/435,352 · integrated 1,617,085/441,701 (+1.3 % / +1.6 % vs prod). Coach: 2,497,487/677,837 · 2,508,244/681,258 · 2,530,685/689,053 (+1.3 % / +1.65 %).
Antigravity harness (Firebase stubs, unthrottled Chromium, 2 passes × 3 trees): Client load 888–936 ms, FCP 291–342 ms; Coach load 1153–1212 ms, FCP 270–331 ms; CLS ≈ 0; heap 3.65–3.67 MB / 4.28–4.32 MB. Differences between prod, canonical and integrated are inside the noise. The 4.8 s Coach / 4.1 s Client figures were NOT reproduced (≈1 s here). Not measured: cold/warm cache split, LCP, long tasks, interaction latency, real-device throttling → NO ACREDITADO. The dominant cost is the 1.3 MB Client / 1.9 MB Coach inline HTML, not the new modules.

## 4b. Real-browser acceptance (T1214) — PARTIAL
The Antigravity visual gallery (`t1196-visual-gallery.mjs`, "20 real browser screens") was run on the integrated tree in Chromium: it finished PASS with 20 files, BUT the screenshots are byte-identical in groups: screens 01–04 and 06–12 (Client, 11 files) are the same image and screens 13–17 (Coach, 5 files) are the same image — all of them the LOGIN screen. Only 05 (keyboard), 18, 19 and 20 differ. So the gallery proves that the login screens render (mobile 390 px and desktop 1366 px, integrated CSS, no overlap), and does NOT show training, nutrition, check-in, Coach list, expediente or comparator screens. Logged-in acceptance of the integrated product in a real browser is NO ACREDITADO; the Antigravity claim of 20 distinct screens is not supported by its own artifacts. Next step: seed the auth stub so the gallery signs in, or run the T599 emulator harness with screenshots.

## 5. Hosted staging (T1215) — BLOQUEADO (documented, nothing changed)
Identified: Vercel staging project (Git-linked; every PR gets a Preview deployment, SSO protected), Firebase/GCP staging project with Firestore + Identity Toolkit enabled.
Blockers (none worked around; no IAM, billing, service or credential change was made):
1. `vdsen-cliente.html` hard-codes the PRODUCTION Firebase `projectId`. A hosted-staging browser run with synthetic accounts would WRITE TO PRODUCTION; it was therefore not run. A staging Firebase config switch (build-time) is needed first.
2. The staging Vercel project has no Firebase Admin credentials and no `VDSEN_STAGING_AUTHORITY_ROUTES` flag; the authority routes answer 404 (inert by design: they need the flag AND an Admin bound to the staging project).
3. Cloud Run API is not enabled in the staging GCP project (no executor service). Enabling it creates a new service → needs an explicit decision.
4. Preview deployments exist per PR, so static smoke checks (asset 200s, `sw.js`, routes inert) are possible, but they do not prove the engine.
Result: DESPLEGADO EN STAGING HOSPEDADO = parcial (Preview estático por PR); ACREDITADO EN STAGING HOSPEDADO = NO. Pipeline fail-safe on project mismatch: the gate in `api/_stagingAuthorityRoutes.js` (flag + bound project + `FIREBASE_PROJECT_ID`) already refuses any non-staging project (tested in t1115).

## 6. Chained cycle (T1216–T1219) — `tests/t1216-chained-cycle-emulator.cjs`
One test, one identity (uid, plan, PID, record key) from prescription to history, Firestore emulator with the repository's real rules, registered in `scripts/test-auto-apply-emulator.cjs`:
1–3 synthetic coach/client/plan/PID and bounded numeric authority (window + ledger) · 6–10 the client executes under the real rules and the persisted sets are read back · 11–13 "browser closed": no client request; a server sweep evaluates from persisted evidence only · 14–17 decision materialized, then applied (overlay with a concrete target; magnitude within ±20 %) · 18–19 the client re-reads under the rules and the NEXT exposure resolves to the adjusted target; the Coach prescription is byte-identical · 20–22 exposure started and acknowledged → the SAME decision identity reaches CONSUMED once; sequential and concurrent replays leave the record unchanged; history keeps the PID · 23 authority revoked → a later session produces no further adjustment · independent rollback branch: an APPLIED (not consumed) decision is reverted once, a second revert is a no-op/refused, the adjusted target stops being effective and a later sweep does not re-apply it · 25 audit and clean-up (all synthetic docs are prefixed and removed).
Result: PASS EMULATOR · PASS END TO END (server side) · PASS IDEMPOTENCY · PASS REVOCATION · PASS ROLLBACK (3/3 tests).
NOT covered by this test: PASS REAL BROWSER (the T599 harness covers browser exposure in a separate run: 70/70 locally), PASS HOSTED STAGING (blocked, §5), the activation-intent step (covered by t1115/t1102 with intents and `consumePendingIntents`; it is not chained into this identity). These are listed so nobody reads PASS EMULATOR as PASS END TO END in staging.

## 7. Browser-close / activation matrix (T1220–T1222) — coverage, by existing evidence
| Scenario | Evidence | Class |
|---|---|---|
| A. Closed before the post-session save completes | t321 (reload/offline/interruption resilience) covers the client side; no dedicated test proves the sweep over a half-saved session | PARCIAL; NO ACREDITADO as a scenario |
| B. Closed after save, before evaluation | T1216 steps 11–13 (sweep with no browser) | emulator |
| C. Closed after applying, before the client reads it | T1216 steps 17–19 (client reads later under rules) | emulator |
| Activation without 2nd click: valid / replaced / modified plan / expired / revoked intent / runtime change / archived / no plan / concurrent / reuse / STOP | t1115 (intent contract), t1102 (rehearsal, multi-process), t1112 (window lifecycle) | emulator, not hosted |
| activation-deadline-stop: 15 min limit, exact limit, late, lost response, double dispatch, later epoch, other cohorts unaffected | t1113 (activation deadline emulator), t1156 (deadline lane emulator) | local/emulator, not hosted |
Hosted-staging reproduction of these: NO ACREDITADO (§5).

## 8. Security and privacy audit (T1231)
* Authority routes: need `VDSEN_STAGING_AUTHORITY_ROUTES==='true'` AND an Admin app bound to the staging project; otherwise 404 as if absent. An ordinary production publication cannot enable them (no flag, project mismatch). Rules/permissions were not widened.
* Service worker: finding fixed (§3). Remaining: the CDN branch caches third-party static assets only (gstatic, cdnjs, fonts), no user data.
* New modules: no storage, no network (contract-tested). `photo-comparator` assigns `photo.src` from caller data: only blob/https/data image URLs should be accepted — recommended hardening, not done (module is not consumed yet).
* Fixtures: all identities are synthetic; no real client data in tests; nothing private in the PR.
* Not audited here: Firebase Storage rules for photos, CI log retention of artifacts, temporary URL lifetimes (NO ACREDITADO).

## 9. Baseline 30 (T1232)
No new baseline entry. Nothing was deployed to production; the integrated code is candidate-only (`CANDIDATE_ONLY` + `ADDED_LATER` pins) and `.release/deployed-product.json` is byte-identical to the canonical branch. Registering a baseline for staging/integrated code would misrepresent runtime provenance. The runtime that is deployed remains the one recorded by its own baseline; the W3 vigency restore does not change that.

## 10. Experiments (T1223–T1230)
See `T1223-T1230-EXPERIMENTS.md` (RIR 0 policy lab, deload rounding by equipment, substitutions proposal, scale model). Decision kept: Coach review at RIR 0 stays the production policy; the lab only informs.

## 11. Transition matrix A–E (T1233) — nothing authorized
| Phase | Implemented | Tested | Missing | Scope | GO/NO-GO | Rollback | Authorization needed from the owner |
|---|---|---|---|---|---|---|---|
| A. Deferred materialization of the real Saturday evidence | sweep, ledger, apply, consume | emulator, W3 rehearsal (t1102) | a NEW authorized window (W3 contracts are not reusable); production runtime that contains the intent/evidence-recovery code | the owner's account only, one PID | NO-GO until authorized | revert transaction (t532), STOP | a new written authorization naming account, PID, window, runtime and expiry |
| B. Real-time observation, valid intent, no second click | intent record/consume (staging-gated) | emulator | the routes are inert in production; staging Admin + executor | a bounded cohort | NO-GO | revoke intent, STOP | decision to expose the intent route in production + exact scope |
| C. Individual numeric pilot on the owner's account, reversible | numeric apply, magnitude policy, revert | emulator + hosted history | production runtime + window; client UX to show the adjusted target | one account | NO-GO | revert + revoke | written authorization for one account/PID/period |
| D. Continued autonomy under revocable individual authorization | per-client authority model (proposal) | scale model only | per-client authorization record, expiry/renewal rules, audit | each authorized client | NO-GO | per-client revoke | policy decision + first-client authorization |
| E. Gradual expansion | event-driven + recovery sweep (model) | analytic only | measured Firestore load in staging, membership >10 model | stepwise | NO-GO | pause scheduler/STOP | explicit per-step authorization |
Prerequisites common to all: staging Firebase config switch in the app build, staging Admin credentials/executor (§5), real-browser acceptance on the integrated product, resolution of the T599 transient (§2).
