#!/usr/bin/env node
'use strict';
// T1249â€“T1252: ONE chained synthetic cycle on the HOSTED staging environment (real Firebase staging project: Auth, Firestore + rules; real hosted Vercel
// functions with federated Admin identity). Nothing is mocked: the client/Coach actions run under the real Firestore rules with real Auth tokens;
// the server steps are real HTTP calls to the deployed function; the only direct writes are the synthetic AUTHORITY documents that the protected
// channel produces in production (authority-seed.cjs, owner's short-lived staging identity), and they are reported as such.
// Usage: node scripts/staging/hosted-cycle.cjs --base https://<staging alias> --out <dir> [--branch main|rollback]
// Env:   VDSEN_STAGING_CRON_SECRET (sweep), VDSEN_STAGING_SHARE (Vercel share token for the protected deployment), VDSEN_STAGING_RUNTIME_SHA, VDSEN_STAGING_DEPLOYMENT_ID
// Refuses anything that is not the staging project. Result labels never exceed what ran: see `levels` in the evidence file.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { getFirestore, doc, getDoc, serverTimestamp, runTransaction } = fsdk;
// A refused write names the document path and the rule outcome instead of an opaque gRPC error.
const setDoc = (ref, data, opts) => fsdk.setDoc(ref, data, opts).catch((e) => { throw new Error('WRITE_DENIED ' + ref.path + ': ' + String(e && e.code || e && e.message || e).slice(0, 80)); });
const C = require('../../api/_numericPilotContract.js');
const effective = require('../../assets/progression-effective-prescription.js');
const consumer = require('../../assets/progression-application-consumer.js');
const { preflight } = require('./preflight.cjs');
const { createAdmin } = require('./admin-rest.cjs');
const seed = require('./authority-seed.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, BRANCH = args.branch || 'main';
const COHORT = BRANCH === 'rollback' ? 'cohort-02' : BRANCH === 'w3-operator-gone' ? 'cohort-03' : BRANCH === 'w3-no-integration' ? 'cohort-04' : BRANCH === 'recovery-b' ? 'cohort-05' : BRANCH === 'recovery-c' ? 'cohort-06' : BRANCH === 'recovery-d' ? 'cohort-07' : 'cohort-01';
const SECRET = process.env.VDSEN_STAGING_CRON_SECRET, SHARE = process.env.VDSEN_STAGING_SHARE;
const RUNTIME = { sha: process.env.VDSEN_STAGING_RUNTIME_SHA, deploymentId: process.env.VDSEN_STAGING_DEPLOYMENT_ID };
const FIREBASE = catalog.staging.firebase;
const tag = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
const pw = () => crypto.randomBytes(12).toString('base64url') + 'aA1!';
const results = [], evidence = { branch: BRANCH, tag, runtime: RUNTIME, startedAt: new Date().toISOString() }, levels = new Set();
let cookie = '';

function step(n, name, pass, note) { results.push({ n, name, pass: !!pass, note: note || '' }); console.log((pass ? 'PASS ' : 'FAIL ') + n + ' ' + name + (note ? ' â€” ' + note : '')); if (!pass) throw new Error('STEP_FAILED ' + n + ' ' + name + ' ' + (note || '')); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// canonical JSON (sorted keys): Firestore maps carry no order, so equality must not depend on it
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x));

async function http(method, route, { token, body, secret } = {}) {
  const url = BASE + route + (cookie ? '' : (route.includes('?') ? '&' : '?') + '_vercel_share=' + SHARE);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token; else if (secret) headers.authorization = 'Bearer ' + secret;
  if (cookie) headers.cookie = cookie;
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : []; const jwt = set.map((c) => c.split(';')[0]).filter((c) => c.startsWith('_vercel_jwt='));
  if (jwt.length) cookie = jwt[0];
  if (r.status === 307 || r.status === 302) { if (cookie) return http(method, route, { token, body, secret }); }
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* keep null */ }
  return { status: r.status, body: json };
}
const sweep = () => http('GET', '/api/autonomous-progression-trigger', { secret: SECRET });

const apps = [];
async function actor(label, create) {
  const app = initializeApp({ ...FIREBASE }, label + '-' + tag); apps.push(app);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1249.invalid', password = pw();
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return { label, uid: cred.user.uid, email, password, user: cred.user, auth, db: getFirestore(app), token: () => cred.user.getIdToken(true) };
}

const watchdog = setInterval(() => {}, 1000); // keeps the loop alive while a Firestore stream is retrying
setTimeout(() => { console.error('WATCHDOG_TIMEOUT'); process.exit(3); }, 8 * 60 * 1000);
(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  if (FIREBASE.projectId !== 'vdsen-ecosistema-staging') throw new Error('NOT_STAGING_CATALOG');
  step(0, 'preflight (staging only, no production reference)', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  if (!SECRET || !SHARE || !RUNTIME.sha || !RUNTIME.deploymentId || !OUT) throw new Error('MISSING_INPUTS');
  fs.mkdirSync(OUT, { recursive: true });
  const admin = createAdmin();
  const sc = FX.scenarios.A;
  let coach, athlete, planId, pids, touched = [];
  try {
    // 1-2. synthetic Coach and Client under the real staging Auth
    coach = await actor('coach'); athlete = await actor('athlete');
    evidence.coachUid = coach.uid; evidence.clientUid = athlete.uid;
    // T896: a Coach document is provisioned by the administrator (rules deny client-side creation), as in production.
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: 'Coach T1249', email: coach.email, createdAt: new Date().toISOString() });
    planId = 'syn-plan-' + tag;
    const plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: athlete.uid, coachId: coach.uid, status: 'active', schema: 'vdsen-plan-v2', generatedBy: 't1249-hosted-cycle' });
    pids = [...new Set(plan.days.flatMap((d) => d.exercises).filter((e) => e.exerciseType !== 'cardio').map((e) => e.prescriptionExerciseId))];
    await setDoc(doc(coach.db, 'clients', athlete.uid), { coachId: coach.uid, displayName: 'Atleta T1249', nombre: 'Atleta T1249', email: athlete.email, role: 'client', status: 'active', activePlanId: planId, createdAt: new Date().toISOString() });
    await setDoc(doc(coach.db, 'plans', planId), plan);
    step(1, 'synthetic Coach and Client exist; plan imported by the Coach under real rules', true, 'coach/client/plan created');
    // 3. identity and revision preserved
    const live = await admin.get('plans/' + planId);
    const rev = C.snapshotVersion({ exists: true, updateTime: require('./admin-rest.cjs').timestampOf(live.updateTime) });
    const hash = C.computeTrainingPrescriptionHash(live.data);
    evidence.planId = planId; evidence.planRevision = rev; evidence.planContentHash = hash; evidence.pids = pids;
    step(2, 'identity and revision captured from the stored plan', !!rev && !!hash, 'revision ' + rev);

    // The athlete's logbook is initialised at plan assignment (week 1, empty), in root and meso, as the real flow leaves it before an activation.
    const blank = { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
    await setDoc(doc(athlete.db, 'logs', athlete.uid), blank);
    await setDoc(doc(athlete.db, 'logs', athlete.uid, 'mesos', planId), blank);
    // 4. synthetic authority (STOP engaged) and the activation intent registered through the HOSTED route under the Coach session
    const s = await seed.seedClosedCohort({ admin, coachId: coach.uid, clientId: athlete.uid, planId, cohortId: COHORT, runtime: RUNTIME, pids, tag, windowMinutes: BRANCH === 'w3-no-integration' || BRANCH === 'w3-operator-gone' ? 4 : 100 });
    touched = s.touched; evidence.window = s.win; evidence.windowOperationId = s.windowOperationId;
    levels.add('SYNTHETIC_AUTHORITY_SEEDED_BY_OWNER_STAGING_IDENTITY');

    if (BRANCH.startsWith('recovery-')) {
      // T1253: browserless recovery. The integration is active and authority is open; only the SERVER acts, with exactly the evidence each case leaves on it.
      //   A = series + closure + post-session + progrec (the hosted cycle, branch main)   B = series + closure, no progrec   C = series without closure   D = series only on the device
      const rdb2 = null; void rdb2;
      const act = { clientId: athlete.uid, planId, planRevision: rev, planContentHash: hash, pidsHash: C.computePidsHash(pids) };
      const rec4 = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: act } });
      await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
      const a4 = await sweep();
      step(3, 'intent activated by the server once authority is open', rec4.status === 200 && a4.body.intents && a4.body.intents.activated === 1, JSON.stringify(a4.body));
      const e = JSON.parse(JSON.stringify(sc.entriesThroughW2));
      const drop = (re) => Object.keys(e).forEach((k) => { if (re.test(k)) delete e[k]; });
      const variant = BRANCH.slice(-1);
      if (variant === 'b') drop(/^progrec_/);
      if (variant === 'c') { drop(/^progrec_/); drop(/^done_/); drop(/^postsession_/); }
      const keep = variant === 'd' ? {} : e;
      if (variant !== 'd') {
        await setDoc(doc(athlete.db, 'logs', athlete.uid), { planId, currentWeek: 2, entries: keep, exerciseHistory: {}, exerciseUnits: {} });
        await setDoc(doc(athlete.db, 'logs', athlete.uid, 'mesos', planId), { planId, currentWeek: 2, entries: keep, exerciseHistory: {}, exerciseUnits: {} });
        for (const w of [1, 2]) await setDoc(doc(athlete.db, 'logs', athlete.uid, 'starts', planId + '_' + w + '_0_0'), { planId, week: w, dayIndex: 0, exerciseIndex: 0, setKey: 'log_' + w + '_0_0_s0', at: serverTimestamp() });
      }
      const kinds = (o) => ({ log: Object.keys(o).filter((k) => /^log_/.test(k)).length, done: Object.keys(o).filter((k) => /^done_/.test(k)).length, post: Object.keys(o).filter((k) => /^postsession_/.test(k)).length, progrec: Object.keys(o).filter((k) => /^progrec_/.test(k)).length });
      evidence.evidenceOnServer = kinds(keep);
      const ms = async () => (await admin.get('logs/' + athlete.uid + '/mesos/' + planId)).data;
      let m4 = await ms(), n4 = 0;
      for (let i = 0; i < 4; i++) { await sweep(); await sleep(1500); m4 = await ms(); n4 = Object.keys(m4.progressionApplications || {}).length; if (n4) break; }
      const states = Object.values(m4.progressionApplications || {}).map((r) => r.state);
      evidence.recovery = { variant, decisions: n4, states, evidenceOnServer: evidence.evidenceOnServer };
      if (variant === 'd') step(4, 'D: nothing reached the server -> no decision is invented', n4 === 0, JSON.stringify(evidence.recovery));
      else step(4, variant.toUpperCase() + ': server outcome recorded (decisions=' + n4 + ', states=' + states.join(',') + ')', true, JSON.stringify(evidence.recovery));
      levels.add('RECOVERY CASE ' + variant.toUpperCase() + ' (hosted staging): decisions=' + n4);
      return;
    }
    if (BRANCH.startsWith('w3-')) {
      // T1254: the failed W3 window of 19 December, reproduced on the HOSTED staging with the REAL lifecycle scripts (activation-deadline-stop / close-window-stop)
      // reading and writing the real staging Firestore through the REST adapter. No production window, no production identity.
      const rdb = require('../lib/firestore-rest-db.cjs'); const docOf = (pth) => { const parts = pth.split('/'); let r = rdb.restDb.collection(parts[0]); for (let i = 1; i < parts.length; i++) r = i % 2 ? r.doc(parts[i]) : r.collection(parts[i]); return r; };
      const db = { doc: docOf, collection: (n) => rdb.restDb.collection(n), runTransaction: (fn) => rdb.restDb.runTransaction(fn) };
      const meso = async () => (await admin.get('logs/' + athlete.uid + '/mesos/' + planId)).data;
      const train = async (w, weeks) => { const e = JSON.parse(JSON.stringify(w)); await setDoc(doc(athlete.db, 'logs', athlete.uid), { planId, currentWeek: weeks, entries: e }, { merge: true }); await setDoc(doc(athlete.db, 'logs', athlete.uid, 'mesos', planId), { planId, currentWeek: weeks, entries: e }, { merge: true }); };
      const decisions = async () => Object.keys(((await meso()) || {}).progressionApplications || {}).length;
      await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
      if (BRANCH === 'w3-no-integration') {
        // TEST 1: STOP released, integration absent (no intent, no activation), the activation deadline passes, the window is closed by itself, nothing decides afterwards
        const dl = new Date(Math.ceil((Date.now() + 25000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
        await train(sc.entriesThroughW2, 2);
        const r0 = await sweep();
        step(3, 'STOP released but integration absent: the hosted sweep activates and decides nothing', r0.status === 200 && r0.body.processed === 0 && (await decisions()) === 0, JSON.stringify(r0.body));
        const { activationDeadlineStop } = require('../pilot/activation-deadline-stop.cjs');
        const out = await activationDeadlineStop({ db, deadlineIso: dl, expect: { windowOperationId: s.windowOperationId, cohortId: COHORT }, sleep: (ms) => sleep(Math.min(ms, 2000)) });
        evidence.deadlineOutcome = out;
        step(4, 'the activation deadline is exhausted and the window is closed automatically', out.outcome === 'CLOSED_NO_ACTIVATION_VERIFIED', JSON.stringify(out));
        const ctl = (await admin.get('releaseControl/autoCohortRenewalControl')).data;
        step(5, 'STOP is persisted', ctl.stopped === true && ctl.enabled === false && ctl.stopReason === 'ACTIVATION_DEADLINE_MISSED', ctl.stopReason + ' epoch=' + ctl.stopEpoch);
        await train(sc.entriesThroughW3, 3); await setDoc(doc(athlete.db, 'logs', athlete.uid, 'starts', planId + '_3_0_0'), { planId, week: 3, dayIndex: 0, exerciseIndex: 0, setKey: 'log_3_0_0_s0', at: serverTimestamp() });
        const r1 = await sweep(); await sleep(1500);
        step(6, 'later sessions produce no decision', r1.body.processed === 0 && (await decisions()) === 0, JSON.stringify(r1.body));
        levels.add('PASS W3 TEST 1 (hosted staging + real activation-deadline-stop)');
      } else {
        // TEST 3: the operator disappears. The integration is active, the athlete trains, the browser is closed, no further request arrives; the window expires by time alone
        // and the independent closer persists STOP.
        const act = { clientId: athlete.uid, planId, planRevision: rev, planContentHash: hash, pidsHash: C.computePidsHash(pids) };
        const rec3 = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: act } });
        const a3 = await sweep();
        const c3 = (await admin.get('releaseControl/numericPilot_cohort_' + COHORT)).data;
        step(3, 'pre-registered intent: the server activates by itself once authority is open', rec3.status === 200 && a3.body.intents && a3.body.intents.activated === 1 && c3.enabled === true, JSON.stringify(a3.body));
        await train(sc.entriesThroughW2, 2); await setDoc(doc(athlete.db, 'logs', athlete.uid, 'starts', planId + '_2_0_0'), { planId, week: 2, dayIndex: 0, exerciseIndex: 0, setKey: 'log_2_0_0_s0', at: serverTimestamp() });
        for (let i = 0; i < 3 && (await decisions()) === 0; i++) { await sweep(); await sleep(1500); }
        step(4, 'inside the window the server evaluates from persisted evidence with no client request', (await decisions()) > 0, 'decisions=' + (await decisions()));
        const before = await decisions();
        // the operator is gone and the browser is closed: only time passes
        const end = Date.parse(s.win.expiresAt); while (Date.now() < end + 2000) await sleep(2000);
        await train(sc.entriesThroughW3, 3);
        const r2 = await sweep(); await sleep(1500);
        step(5, 'after expiry the server decides nothing even though the STOP document still says released', r2.body.processed === 0 && (await decisions()) === before && (await admin.get('releaseControl/autoCohortRenewalControl')).data.stopped === false, JSON.stringify(r2.body));
        const { closeWindowStop } = require('../pilot/close-window-stop.cjs');
        const out = await closeWindowStop({ db, sleep: (ms) => sleep(Math.min(ms, 1000)), expect: { windowOperationId: s.windowOperationId, cohortId: COHORT } });
        evidence.closeOutcome = out;
        step(6, 'the independent closer persists STOP without the operator', out.outcome === 'CLOSED_VERIFIED', JSON.stringify(out));
        levels.add('PASS W3 TEST 3 (hosted staging + real close-window-stop)');
      }
      return;
    }
    const activation = { clientId: athlete.uid, planId, planRevision: rev, planContentHash: hash, pidsHash: C.computePidsHash(pids) };
    const rec = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation } });
    evidence.intent = rec.body; step(3, 'activation intent recorded through the hosted route (STOP engaged)', rec.status === 200 && rec.body.status === 'RECORDED', rec.status + ' ' + JSON.stringify(rec.body));
    // a client account cannot record an intent
    const forged = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await athlete.token(), body: { op: 'record', cohortId: COHORT, activation } });
    step(4, 'a client session cannot register an intent', forged.status === 409 || forged.status === 401 || forged.status === 403, String(forged.status));

    // 5. STOP prevents a premature start
    const early = await sweep();
    evidence.prematureSweep = early.body;
    const intentDoc = await admin.get('releaseControl/numericPilot/activationIntents/' + rec.body.intentId);
    step(5, 'with STOP engaged the sweep activates nothing and the intent stays pending', early.status < 500 && (!early.body.intents || early.body.intents.activated === 0) && intentDoc.exists && intentDoc.data.status === 'PENDING',
      early.status + ' ' + JSON.stringify(early.body) + ' intent=' + (intentDoc.data && intentDoc.data.status));
    const cohortBefore = await admin.get('releaseControl/numericPilot_cohort_' + COHORT);
    step(6, 'cohort remains closed while STOP is engaged', cohortBefore.data.enabled === false);

    // 7-8. synthetic authority opens (release bound to the window); the server activates WITHOUT a second manual click
    await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
    const act = await sweep(); evidence.activationSweep = act.body;
    const cohortAfter = await admin.get('releaseControl/numericPilot_cohort_' + COHORT);
    const consumedIntent = await admin.get('releaseControl/numericPilot/activationIntents/' + rec.body.intentId);
    step(7, 'authority opens and the server activates the intent without a second click', act.status === 200 && consumedIntent.data.status === 'CONSUMED' && cohortAfter.data.enabled === true,
      act.status + ' ' + JSON.stringify(act.body) + ' intent=' + (consumedIntent.data && consumedIntent.data.status) + ' cohortEnabled=' + (cohortAfter.data && cohortAfter.data.enabled) + ' lastError=' + (consumedIntent.data && consumedIntent.data.lastError));
    evidence.activation = { operationId: consumedIntent.data.operationId, status: consumedIntent.data.activationStatus };

    // 9-12. the athlete trains (real rules): weeks 1-2 with closure and post-session data, each exposure stamped by a server-time start marker.
    // (Compressed timeline: the evidence of two weeks is written in one run; the markers carry the real server time of this run.)
    const asDb = athlete.db;
    const w2 = JSON.parse(JSON.stringify(sc.entriesThroughW2));
    const lastWeek = (e) => e;
    await setDoc(doc(asDb, 'logs', athlete.uid), { planId, currentWeek: 2, entries: lastWeek(w2), exerciseHistory: {}, exerciseUnits: {} });
    await setDoc(doc(asDb, 'logs', athlete.uid, 'mesos', planId), { planId, currentWeek: 2, entries: w2, exerciseHistory: {}, exerciseUnits: {} });
    // the rules require the set to be persisted as done BEFORE its server-time start marker is accepted
    for (const w of [1, 2]) await setDoc(doc(asDb, 'logs', athlete.uid, 'starts', planId + '_' + w + '_0_0'), { planId, week: w, dayIndex: 0, exerciseIndex: 0, setKey: 'log_' + w + '_0_0_s0', at: serverTimestamp() });
    const persisted = (await getDoc(doc(asDb, 'logs', athlete.uid, 'mesos', planId))).data();
    step(8, 'series, closure and start markers persisted in root and meso under real rules', Object.keys(persisted.entries).some((k) => /^log_2_0_0_s\d$/.test(k)) && Object.keys(persisted.entries).some((k) => /^done_2_0$/.test(k)), Object.keys(persisted.entries).length + ' entries');

    // 13-16. the browser is gone: only the server acts. Evaluate, materialize, apply
    const meso = async () => (await admin.get('logs/' + athlete.uid + '/mesos/' + planId)).data;
    let m = await meso(), passes = [];
    for (let i = 0; i < 4 && !(Object.values(m.progressionApplications || {}).some((r) => r.state === 'APPLIED')); i++) { const r = await sweep(); passes.push({ status: r.status, body: r.body }); await sleep(1500); m = await meso(); }
    evidence.passes = passes;
    const recs = Object.entries(m.progressionApplications || {});
    step(9, 'with no client request the server materialized a decision from persisted evidence', recs.length >= 1, 'records=' + recs.length + ' passes=' + JSON.stringify(passes.map((p) => p.body && p.body.status)));
    const [recordKey, record] = recs.find(([, r]) => r.state === 'APPLIED') || recs[0];
    evidence.recordKey = recordKey; evidence.causeRef = record.causeRef || null; evidence.state = record.state; evidence.pid = record.prescriptionExerciseId;
    step(10, 'the decision carries the PID of the executed exercise', record.prescriptionExerciseId && pids.includes(record.prescriptionExerciseId), record.prescriptionExerciseId);
    step(11, 'the decision is applied only inside the staging authority', record.state === 'APPLIED', record.state);
    const overlay = (m.nextExposureOverlays || {})[record.lifecycle && record.lifecycle.overlayKey] || null; // the overlay bound to THIS decision by identity
    evidence.overlay = overlay ? { dimension: overlay.dimension, previousValue: overlay.previousValue, appliedValue: overlay.appliedValue, key: overlay.key } : null;
    step(12, 'a concrete synthetic overlay exists and its magnitude is bounded', overlay && Number.isFinite(Number(overlay.appliedValue)) && (overlay.dimension !== 'LOAD' || !(Number(overlay.previousValue) > 0) || (Number(overlay.appliedValue) / Number(overlay.previousValue) <= 1.2 && Number(overlay.appliedValue) / Number(overlay.previousValue) >= 0.8)), JSON.stringify(evidence.overlay));
    levels.add('PASS HOSTED STAGING (server phases)');

    // 17-18. the client reopens (reads under rules) and the next exposure resolves to the adjusted target
    const reread = (await getDoc(doc(asDb, 'logs', athlete.uid, 'mesos', planId))).data();
    const ne = record.nextExposure || {}, nextDay = plan.days.find((d) => d.dayIndex === ne.dayIndex) || plan.days[0];
    const nextEx = nextDay.exercises.find((e) => e.prescriptionExerciseId === record.prescriptionExerciseId) || nextDay.exercises[0];
    evidence.nextExposure = { week: ne.week, dayIndex: ne.dayIndex };
    const resolved = effective.resolveEffective({ clientId: athlete.uid, planId, activePlanId: planId, pid: record.prescriptionExerciseId, executionExerciseId: record.executionExerciseId || record.prescriptionExerciseId, week: ne.week, dayIndex: ne.dayIndex,
      records: reread.progressionApplications, overlays: reread.nextExposureOverlays, interventions: [], plan, entries: reread.entries, baseSets: nextEx.sets, unit: 'kg', canonicalOverlayRead: true });
    evidence.resolvedProvenance = resolved.provenance;
    step(13, 'the reopened client resolves the adjusted next exposure', ['CANONICAL_OVERLAY', 'CARRIED_OVERLAY'].includes(resolved.provenance), resolved.provenance);
    const stored = (await getDoc(doc(coach.db, 'plans', planId))).data();
    step(14, 'the Coach prescription is untouched (content hash identical to the one captured at import)', C.computeTrainingPrescriptionHash(stored) === hash, 'hash ' + hash.slice(0, 12));

    if (BRANCH === 'main') {
      // 19-21. the athlete executes the NEXT exposure (week 3), the app acknowledges what it showed (append-only receipt through the REAL consumer library
      // under the athlete's own rules), and the server consumes the decision exactly once.
      const target = overlay.target || ne;
      const w3 = JSON.parse(JSON.stringify(sc.entriesThroughW3));
      await setDoc(doc(asDb, 'logs', athlete.uid, 'mesos', planId), { planId, currentWeek: target.week, entries: w3 }, { merge: true });
      await setDoc(doc(asDb, 'logs', athlete.uid), { planId, currentWeek: target.week, entries: w3 }, { merge: true });
      await setDoc(doc(asDb, 'logs', athlete.uid, 'starts', planId + '_' + target.week + '_' + target.dayIndex + '_0'), { planId, week: target.week, dayIndex: target.dayIndex, exerciseIndex: 0, setKey: 'log_' + target.week + '_' + target.dayIndex + '_0_s0', at: serverTimestamp() });
      const arefs = { meso: doc(asDb, 'logs', athlete.uid, 'mesos', planId), root: doc(asDb, 'logs', athlete.uid), plan: doc(asDb, 'plans', planId), client: doc(asDb, 'clients', athlete.uid) };
      const ack = await runTransaction(asDb, (tx) => consumer.recordConsumptionReceiptTransaction(tx, arefs, { clientId: athlete.uid, recordKey, now: new Date().toISOString(),
        shown: { provenance: 'CANONICAL_OVERLAY', overlayKey: overlay.key, appliedValue: overlay.appliedValue, dimension: overlay.dimension } }, { canonicalOverlayRead: true }));
      evidence.receipt = { written: ack.written === true, reason: ack.reason || null };
      step(14.5, 'the athlete app appends its acknowledgement receipt under the athlete rules', ack.written === true || ack.idempotent === true, JSON.stringify(ack).slice(0, 160));
      for (let i = 0; i < 3; i++) { await sweep(); await sleep(1200); }
      const consumed = await meso(); const crec = consumed.progressionApplications[recordKey];
      step(15, 'the SAME decision identity reaches CONSUMED', crec && crec.state === 'CONSUMED', crec && crec.state);
      // the lifecycle settles (a consumed exposure may legitimately yield ONE successor decision); only then are replays compared
      let settled = canon((await meso()).progressionApplications);
      for (let i = 0; i < 6; i++) { await sweep(); await sleep(1500); const now = canon((await meso()).progressionApplications); if (now === settled) break; settled = now; }
      await Promise.all([sweep(), sweep(), sweep()]); await sleep(2000); await sweep(); await sleep(1500);
      const afterReplay = canon((await meso()).progressionApplications);
      const changed = settled === afterReplay ? [] : Object.keys(JSON.parse(afterReplay)).filter((k) => canon(JSON.parse(afterReplay)[k]) !== canon(JSON.parse(settled)[k]));
      const paths = (a, b, pre = '') => (a && b && typeof a === 'object' && typeof b === 'object') ? [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => paths(a[k], b[k], pre + '.' + k)) : (JSON.stringify(a) === JSON.stringify(b) ? [] : [pre.slice(0, 70)]);
      const diffPaths = settled === afterReplay ? [] : paths(JSON.parse(settled), JSON.parse(afterReplay)).slice(0, 8).map((x) => x.replace(/v1_[0-9a-f]{8}[0-9a-f]*/g, (m) => m.slice(0, 10)));
      evidence.replayDiff = diffPaths;
      step(16, 'concurrent replays change nothing (idempotency)', settled === afterReplay, 'changed=' + changed.map((k) => k.slice(0, 10)).join(',') + ' paths=' + diffPaths.join(' | '));
      evidence.decisionCountAfterConsume = Object.keys(JSON.parse(afterReplay)).length;
      levels.add('PASS IDEMPOTENCY');
      // 22-23. revoke the authority: a later session produces no further adjustment
      const countBefore = Object.keys((await meso()).progressionApplications).length;
      await seed.engageStop(admin, { stopEpoch: s.stopEpoch });
      await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { ...(await admin.get('releaseControl/numericPilot_cohort_' + COHORT)).data, enabled: false });
      await setDoc(doc(asDb, 'logs', athlete.uid, 'mesos', planId), { entries: JSON.parse(JSON.stringify(sc.entriesThroughW3)), currentWeek: 4 }, { merge: true });
      await sweep(); await sleep(1500);
      step(17, 'after revocation a later session produces no further adjustment', Object.keys((await meso()).progressionApplications).length === countBefore);
      levels.add('PASS REVOCATION');
    } else {
      // rollback branch: the decision is still reversible; the Coach reverts it, idempotently
      const refs = { meso: doc(coach.db, 'logs', athlete.uid, 'mesos', planId), root: doc(coach.db, 'logs', athlete.uid), plan: doc(coach.db, 'plans', planId), client: doc(coach.db, 'clients', athlete.uid), coach: doc(coach.db, 'coaches', coach.uid) };
      const revert = () => runTransaction(coach.db, (tx) => consumer.revertOverlayTransaction(tx, refs, { recordKey, expectedRevision: record.revision, now: new Date().toISOString(), actorId: coach.uid }, {}));
      const r1 = await revert();
      step(15, 'the Coach reverts the applied decision once', r1.written === true, JSON.stringify(r1).slice(0, 120));
      const r2 = await revert().catch((e) => ({ error: String(e && e.message || e) }));
      step(16, 'a second revert is a no-op or refused', r2.idempotent === true || r2.written === false || !!r2.error);
      const after = (await meso()).progressionApplications[recordKey];
      step(17, 'the reverted decision is no longer applied and a later sweep does not re-apply it', after.state !== 'APPLIED' && ((await sweep()), (await sleep(1500)), (await meso()).progressionApplications[recordKey].state !== 'APPLIED'));
      levels.add('PASS ROLLBACK');
    }
    levels.add('PASS END TO END (server side, headless client)');
    step(18, 'final STOP engaged', (await seed.engageStop(admin, { stopEpoch: s.stopEpoch + 1 }), true));
  } finally {
    // audit + clean-up of everything this run created
    const removed = [];
    try { await seed.engageStop(admin, { stopEpoch: ((await admin.get('releaseControl/autoCohortRenewalControl')).data || {}).stopEpoch || 2 }); await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { enabled: false }); await admin.set('releaseControl/autonomousProgression_cohort_' + COHORT, { enabled: false }); } catch (e) { console.error('FINAL_STOP_ERROR', String(e.message).slice(0, 100)); }
    try {
      if (athlete && planId) {
        for (const st of await admin.list('logs/' + athlete.uid + '/starts')) if (await admin.delete(st.name)) removed.push(st.name);
        for (const p of ['logs/' + athlete.uid + '/mesos/' + planId, 'logs/' + athlete.uid, 'clients/' + athlete.uid, 'plans/' + planId]) if (await admin.delete(p)) removed.push(p);
        const intents = await admin.list('releaseControl/numericPilot/activationIntents'); for (const i of intents) if (i.data.clientId === athlete.uid) { await admin.delete(i.name); removed.push(i.name); }
      }
      if (coach) { await admin.delete('coaches/' + coach.uid); removed.push('coaches/' + coach.uid); await admin.delete('releaseControl/numericPilot/operationalPolicies/' + coach.uid); }
      await admin.delete('releaseControl/numericPilot/cohortWindows/' + COHORT);
      for (const p of touched.filter((x) => /operations|windowEnvelopes/.test(x))) await admin.delete(p);
      for (const a of [athlete, coach]) if (a) await deleteUser(a.user).catch(() => null);
    } catch (e) { console.error('CLEANUP_ERROR', String(e.message).slice(0, 120)); }
    evidence.cleanup = { removed: removed.length }; evidence.levels = [...levels]; evidence.finishedAt = new Date().toISOString(); evidence.results = results;
    fs.writeFileSync(path.join(OUT, 'hosted-cycle-' + BRANCH + '-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    apps.forEach((a) => deleteApp(a).catch(() => null)); // never awaited: a stream that is retrying a refused write would block the shutdown
  }
})().then(() => { console.log('DONE', JSON.stringify([...levels])); clearInterval(watchdog); process.exit(0); }, (e) => { console.error('FAILED', String(e && e.message || e).slice(0, 400)); process.exit(1); });
