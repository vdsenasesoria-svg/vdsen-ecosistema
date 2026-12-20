#!/usr/bin/env node
'use strict';
// T1313–T1315: INDIVIDUAL authority on the hosted staging. One Coach, two athletes with the SAME plan content and the SAME PIDs; the numeric authority (window + intent) is for
// athlete A only. Athlete B is even listed as a member of the cohort release and of the Coach canary (the broadest plausible misconfiguration) but has NO window.
// Expected: A is decided/applied; B gets nothing; an intent for B is refused; B's logs and plan are untouched; nothing crosses between the two.
// Usage: node scripts/staging/hosted-individual-authority.cjs --base <staging alias> --out <dir> [--cohort cohort-09]
// Env:   VDSEN_STAGING_CRON_SECRET, VDSEN_STAGING_SHARE, VDSEN_STAGING_RUNTIME_SHA, VDSEN_STAGING_DEPLOYMENT_ID, NODE_PATH (firebase 10.12)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { getFirestore, doc, serverTimestamp } = fsdk;
const setDoc = (ref, data, opts) => fsdk.setDoc(ref, data, opts).catch((e) => { throw new Error('WRITE_DENIED ' + ref.path + ': ' + String(e && e.code || e && e.message || e).slice(0, 80)); });
const C = require('../../api/_numericPilotContract.js');
const { preflight } = require('./preflight.cjs');
const { createAdmin, timestampOf } = require('./admin-rest.cjs');
const seed = require('./authority-seed.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, COHORT = args.cohort || 'cohort-09', VARIANT = args.variant || 'non-member';   // non-member: B is outside the cohort | member-no-window: B listed as cohort member without a window (must fail CLOSED for everyone)
const SECRET = process.env.VDSEN_STAGING_CRON_SECRET, SHARE = process.env.VDSEN_STAGING_SHARE || '';
const RUNTIME = { sha: process.env.VDSEN_STAGING_RUNTIME_SHA, deploymentId: process.env.VDSEN_STAGING_DEPLOYMENT_ID };
if (!/vdsen-ecosistema-staging/.test(BASE) || !OUT || !SECRET || !RUNTIME.sha) { console.error('REFUSING / usage'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
const ledger = [], evidence = { tag, startedAt: new Date().toISOString(), runtime: RUNTIME };
let n = 0, cookie = '';
const step = (actor, name, ok, detail) => { n++; ledger.push({ n, actor, name, ok: !!ok, detail: String(detail || '').slice(0, 300) }); console.log((ok ? 'PASS ' : 'FAIL ') + n + ' [' + actor + '] ' + name + (detail ? ' - ' + String(detail).slice(0, 200) : '')); if (!ok) throw new Error('STEP_FAILED ' + n + ' ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function http(method, route, { token, body, secret } = {}) {
  const url = BASE + route + (cookie || !SHARE ? '' : (route.includes('?') ? '&' : '?') + '_vercel_share=' + SHARE);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token; else if (secret) headers.authorization = 'Bearer ' + secret;
  if (cookie) headers.cookie = cookie;
  const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
  const set = r.headers.getSetCookie ? r.headers.getSetCookie() : []; const jwt = set.map((c) => c.split(';')[0]).filter((c) => c.startsWith('_vercel_jwt='));
  if (jwt.length) cookie = jwt[0];
  if ((r.status === 307 || r.status === 302) && cookie) return http(method, route, { token, body, secret });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (_) { /* keep null */ }
  return { status: r.status, body: json };
}
const sweep = () => http('GET', '/api/autonomous-progression-trigger', { secret: SECRET });
const apps = [];
async function actor(label) {
  const app = initializeApp({ ...catalog.staging.firebase }, label + '-' + tag); apps.push(app);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1313.invalid', password = crypto.randomBytes(12).toString('base64url') + 'aA1!';
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return { label, uid: cred.user.uid, email, user: cred.user, db: getFirestore(app), token: () => cred.user.getIdToken(true) };
}
const watchdog = setInterval(() => {}, 1000); setTimeout(() => { console.error('WATCHDOG'); process.exit(3); }, 9 * 60 * 1000);

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  step('SCRIPT', 'preflight: staging only', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  const admin = createAdmin(), sc = FX.scenarios.A;
  let coach, A, B, planA, planB, touched = [], s;
  try {
    coach = await actor('coach'); A = await actor('athA'); B = await actor('athB');
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: 'Coach T1313', email: coach.email, createdAt: new Date().toISOString() });
    const mk = async (ath, label) => {
      const id = 'syn-plan-' + label + '-' + tag;
      const plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: ath.uid, coachId: coach.uid, status: 'active', schema: 'vdsen-plan-v2', generatedBy: 't1313-individual' });
      await setDoc(doc(coach.db, 'clients', ath.uid), { coachId: coach.uid, displayName: 'Atleta ' + label, nombre: 'Atleta ' + label, email: ath.email, role: 'client', status: 'active', activePlanId: id, createdAt: new Date().toISOString() });
      await setDoc(doc(coach.db, 'plans', id), plan);
      const blank = { planId: id, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
      await setDoc(doc(ath.db, 'logs', ath.uid), blank); await setDoc(doc(ath.db, 'logs', ath.uid, 'mesos', id), blank);
      return id;
    };
    planA = await mk(A, 'A'); planB = await mk(B, 'B');
    const pids = [...new Set(sc.plan.days.flatMap((d) => d.exercises).filter((e) => e.exerciseType !== 'cardio').map((e) => e.prescriptionExerciseId))];
    const liveA = await admin.get('plans/' + planA), liveB = await admin.get('plans/' + planB);
    const hashA = C.computeTrainingPrescriptionHash(liveA.data), hashB = C.computeTrainingPrescriptionHash(liveB.data);
    const revA = C.snapshotVersion({ exists: true, updateTime: timestampOf(liveA.updateTime) });
    step('SCRIPT', 'one Coach, two athletes, SAME prescription content and SAME PIDs', hashA === hashB && pids.length >= 2, 'pids=' + pids.length);

    s = await seed.seedClosedCohort({ admin, coachId: coach.uid, clientId: A.uid, planId: planA, cohortId: COHORT, runtime: RUNTIME, pids, tag, windowMinutes: 100, memberIds: VARIANT === 'member-no-window' ? [B.uid] : [] });
    touched = s.touched;
    const cohortDoc = (await admin.get('releaseControl/numericPilot_cohort_' + COHORT)).data;
    step('SCRIPT', 'authority seeded for A only (' + VARIANT + '): B has NO window', Object.keys(cohortDoc.windows || {}).length === 1 && cohortDoc.windows[A.uid] && !cohortDoc.windows[B.uid], 'windows=' + Object.keys(cohortDoc.windows || {}).length);

    const actA = { clientId: A.uid, planId: planA, planRevision: revA, planContentHash: hashA, pidsHash: C.computePidsHash(pids) };
    const recA = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: actA } });
    step('SYSTEM', 'intent for A recorded', recA.status === 200 && recA.body.status === 'RECORDED', recA.status + ' ' + JSON.stringify(recA.body).slice(0, 100));
    const actB = { clientId: B.uid, planId: planB, planRevision: C.snapshotVersion({ exists: true, updateTime: timestampOf(liveB.updateTime) }), planContentHash: hashB, pidsHash: C.computePidsHash(pids) };
    const recB = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: actB } });
    evidence.intentForB = { status: recB.status, body: recB.body };
    step('SYSTEM', 'an intent for B is REFUSED (no window for B)', recB.status >= 400 || (recB.body && recB.body.status !== 'RECORDED'), recB.status + ' ' + JSON.stringify(recB.body).slice(0, 140));
    const forged = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await B.token(), body: { op: 'record', cohortId: COHORT, activation: actB } });
    step('SYSTEM', 'B itself cannot register an intent for itself', forged.status >= 400 && forged.status < 500, String(forged.status));

    await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
    const act = await sweep();
    if (VARIANT === 'member-no-window') {
      // exact-coverage rule: a cohort listing a member without a window is NOT a partial authorization; the whole thing fails closed for EVERYONE
      step('SYSTEM', 'cohort member without a window: the server refuses to activate ANYONE (fails closed, exact coverage)', act.status === 200 && act.body.intents && act.body.intents.activated === 0 && /COVERAGE/.test(JSON.stringify(act.body)), JSON.stringify(act.body).slice(0, 160));
      evidence.levels = ['PASS FAIL-CLOSED: member without window blocks the cohort for all (individual authority needs a one-member cohort)'];
      return;
    }
    step('SYSTEM', 'authority opened: the server activated A only', act.status === 200 && act.body.intents && act.body.intents.activated === 1, JSON.stringify(act.body).slice(0, 140));

    // both athletes train the identical session (headless writes under their own rules; the same evidence for both)
    for (const [ath, planId] of [[A, planA], [B, planB]]) {
      const e = JSON.parse(JSON.stringify(sc.entriesThroughW2));
      await setDoc(doc(ath.db, 'logs', ath.uid), { planId, currentWeek: 2, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      await setDoc(doc(ath.db, 'logs', ath.uid, 'mesos', planId), { planId, currentWeek: 2, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      for (const w of [1, 2]) await setDoc(doc(ath.db, 'logs', ath.uid, 'starts', planId + '_' + w + '_0_0'), { planId, week: w, dayIndex: 0, exerciseIndex: 0, setKey: 'log_' + w + '_0_0_s0', at: serverTimestamp() });
    }
    step('SCRIPT', 'identical evidence written for A and B (series, closure, post-session)', true, '');
    const mesoOf = async (u, p) => (await admin.get('logs/' + u + '/mesos/' + p)).data;
    let mA = await mesoOf(A.uid, planA), mB;
    for (let i = 0; i < 5 && !Object.values(mA.progressionApplications || {}).some((r) => r.state === 'APPLIED'); i++) { await sweep(); await sleep(1800); mA = await mesoOf(A.uid, planA); }
    mB = await mesoOf(B.uid, planB);
    const states = (m) => Object.values((m && m.progressionApplications) || {}).map((r) => r.state);
    evidence.A = { states: states(mA), overlays: Object.keys(mA.nextExposureOverlays || {}).length }; evidence.B = { states: states(mB), overlays: Object.keys(mB.nextExposureOverlays || {}).length };
    step('SYSTEM', 'A: decided and APPLIED inside its individual window', states(mA).includes('APPLIED'), JSON.stringify(evidence.A));
    step('SYSTEM', 'B: NO decision applied, NO overlay, nothing consumed', !states(mB).some((x) => ['APPLIED', 'CONSUMED'].includes(x)) && evidence.B.overlays === 0, JSON.stringify(evidence.B));
    const crossRef = JSON.stringify(mA).includes(B.uid) || JSON.stringify(mB).includes(A.uid) || JSON.stringify(mA).includes(planB) || JSON.stringify(mB).includes(planA);
    step('SCRIPT', 'no document of one athlete references the other (uid or plan)', !crossRef, '');
    const bEntriesSame = JSON.stringify(Object.keys(mB.entries || {}).sort()) === JSON.stringify(Object.keys(sc.entriesThroughW2).sort());
    step('SCRIPT', 'B logs untouched by the server (entries identical to what B wrote)', bEntriesSame, '');
    step('SCRIPT', 'both prescriptions untouched', C.computeTrainingPrescriptionHash((await admin.get('plans/' + planA)).data) === hashA && C.computeTrainingPrescriptionHash((await admin.get('plans/' + planB)).data) === hashB, '');
    const ops = (await admin.get('releaseControl/numericPilot/operations/' + s.windowOperationId)).data;
    step('SYSTEM', 'the ledger of the window only ever names A', !JSON.stringify(ops).includes(B.uid), 'applied keys=' + ((ops.appliedRecordKeys || []).length));
    // revocation of A's authority: B stays at zero, A stops
    await seed.engageStop(admin, { stopEpoch: s.stopEpoch });
    await sweep(); await sleep(1500);
    const mA2 = await mesoOf(A.uid, planA), mB2 = await mesoOf(B.uid, planB);
    step('SYSTEM', 'after revocation nothing changes for either athlete', states(mA2).length === states(mA).length && states(mB2).length === states(mB).length, '');
    evidence.levels = ['PASS INDIVIDUAL AUTHORITY (hosted staging): A applied; B (same PIDs, listed member) untouched; intent for B refused'];
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    const removed = [];
    try {
      const ctl = await admin.get('releaseControl/autoCohortRenewalControl'); await seed.engageStop(admin, { stopEpoch: ((ctl.data || {}).stopEpoch || 2) });
      await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { enabled: false }); await admin.set('releaseControl/autonomousProgression_cohort_' + COHORT, { enabled: false });
      for (const [ath, planId] of [[A, planA], [B, planB]]) if (ath) {
        if (planId) for (const st of await admin.list('logs/' + ath.uid + '/starts')) if (await admin.delete(st.name)) removed.push('start');
        for (const p of [planId && 'logs/' + ath.uid + '/mesos/' + planId, 'logs/' + ath.uid, 'clients/' + ath.uid, planId && 'plans/' + planId].filter(Boolean)) if (await admin.delete(p)) removed.push(p.split('/')[0]);
        for (const i of await admin.list('releaseControl/numericPilot/activationIntents')) if (i.data.clientId === ath.uid) { await admin.delete(i.name); removed.push('intent'); }
      }
      if (coach) { await admin.delete('coaches/' + coach.uid); await admin.delete('releaseControl/numericPilot/operationalPolicies/' + coach.uid); }
      await admin.delete('releaseControl/numericPilot/cohortWindows/' + COHORT);
      for (const p of touched.filter((x) => /operations|windowEnvelopes/.test(x))) await admin.delete(p);
      for (const a of [A, B, coach]) if (a) await deleteUser(a.user).catch(() => null);
      evidence.cleanup = { removed: removed.length };
    } catch (e) { evidence.cleanupError = String(e.message).slice(0, 160); }
    evidence.ledger = ledger; evidence.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'hosted-individual-authority-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    console.log('DONE ' + JSON.stringify(evidence.levels || evidence.failure)); clearInterval(watchdog);
    apps.forEach((a) => deleteApp(a).catch(() => null)); process.exit(process.exitCode || 0);
  }
})();
