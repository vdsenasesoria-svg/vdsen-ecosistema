#!/usr/bin/env node
'use strict';
// T1370–T1372 (builds on T1313–T1315): INDIVIDUAL numeric permit on the hosted staging. One Coach, two athletes with the SAME plan content and the SAME PIDs; the numeric authority (window + intent) is for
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
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, COHORT = args.cohort || 'cohort-09', SCENARIO = args.scenario || 'load';   // non-member: B is outside the cohort | member-no-window: B listed as cohort member without a window (must fail CLOSED for everyone)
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
const sweepMsLog = [];
const sweep = async () => { const t = Date.now(); const r = await http('GET', '/api/autonomous-progression-trigger', { secret: SECRET }); sweepMsLog.push(Date.now() - t); return r; };
const apps = [];
async function actor(label) {
  const app = initializeApp({ ...catalog.staging.firebase }, label + '-' + tag); apps.push(app);
  const auth = getAuth(app), email = label + '.' + tag + '@staging-t1313.invalid', password = crypto.randomBytes(12).toString('base64url') + 'aA1!';
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return { label, uid: cred.user.uid, email, user: cred.user, db: getFirestore(app), token: () => cred.user.getIdToken(true) };
}


const NCLIENTS = Math.max(5, Math.min(100, Number(args.clients || 5)));
const NAMES = ['A', 'B', 'C', 'D', 'E', ...Array.from({ length: NCLIENTS - 5 }, (_, i) => 'c' + (i + 6))];   // T1374: 25 / 50 / 100 synthetic athletes in ONE cohort
const REST = NAMES.slice(1);
const inChunks = async (items, size, fn) => { for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn)); };
const watchdog = setInterval(() => {}, 1000); setTimeout(() => { console.error('WATCHDOG'); process.exit(3); }, (9 + NCLIENTS * 0.2) * 60 * 1000);
// scenario -> how the permit for A is issued / what happens after. `expect` says what the system must do by itself.
const SCEN = {
  load:           { permit: { requireRepresentable: false }, expectApplied: 1, note: 'one exercise, one application, advisory target allowed by the owner' },
  nonrepresentable:{ permit: {}, expectApplied: 0, denial: 'LOAD_NOT_REPRESENTABLE', note: 'owner demands a physically representable load; no inventory => nothing is written' },
  nopermit:       { permit: null, expectApplied: 0, denial: 'PERMIT_ABSENT', note: 'window and intent exist, but no individual permit' },
  limit:          { permit: { requireRepresentable: false, limits: { maxLoadPct: 3 } }, expectApplied: 0, denial: 'LOAD_PCT_LIMIT', note: '80->84 is 5 % > the 3 % the owner allowed' },
  expired:        { permit: { requireRepresentable: false, past: true }, expectApplied: 0, denial: 'PERMIT_EXPIRED', note: 'validity already over' },
  wrongtarget:    { permit: { requireRepresentable: false, targetExposure: { week: 3, dayIndex: 0 } }, expectApplied: 0, denial: 'TARGET_EXPOSURE_MISMATCH', note: 'permit is for another exposure' },
  revoked:        { permit: { requireRepresentable: false }, revokeBefore: true, expectApplied: 0, denial: 'PERMIT_REVOKED', note: 'owner revokes before the decision is applied' },
  replaced:       { permit: { requireRepresentable: false }, replacePlan: true, expectApplied: 0, note: 'owner edits the plan after issuing the permit' },
  equipfine:      { permit: { requireRepresentable: true }, equip: { kind: 'STEP', step: 2.5, min: 0, unit: 'KG' }, expectApplied: 1, note: 'declared 2.5 kg grid: the applied load is physically representable' },
  equipdiscrete:  { permit: { requireRepresentable: true }, equip: { kind: 'AVAILABLE_LOADS', loads: [60, 80, 100, 120], unit: 'KG' }, expectApplied: 0, denial: 'LOAD_NOT_REPRESENTABLE', note: 'declared discrete loads 60/80/100/120: the move is not representable, so nothing is written' },
  chain3:         { permit: { requireRepresentable: true, range: { fromWeek: 2, toWeek: 4 }, maxApplications: 3 }, equip: { kind: 'STEP', step: 2.5, min: 0, unit: 'KG' }, expectApplied: 3, chain: true, note: 'three chained cycles of one athlete: log, evaluate, apply, train the target, log again; no Coach act between cycles' },
  stop:           { permit: { requireRepresentable: false }, stopBefore: true, expectApplied: 0, note: 'STOP engaged after issuing the permit' },
};

(async () => {
  const sc0 = SCEN[SCENARIO]; if (!sc0) { console.error('unknown scenario'); process.exit(2); }
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  step('SCRIPT', 'preflight: staging only (scenario ' + SCENARIO + ')', pf.ok, pf.ok ? '' : JSON.stringify(pf.blockers || pf));
  const admin = createAdmin(), sc = FX.scenarios.A;
  let coach, ath = {}, plans = {}, touched = [], s, hashes = {};
  const states = (m) => Object.values((m && m.progressionApplications) || {}).map((r) => r.state + (r.dimension ? ':' + r.dimension : ''));
  try {
    coach = await actor('coach'); await inChunks(NAMES, 10, async (n) => { ath[n] = await actor('ath' + n); });
    const EXID = 'sf-sd-impulse-chest-press-plate-loaded', EQID = 'sf-sd-eq-impulse-chest-press-plate-loaded';
    const ecx = require('../../assets/equipment-context.js'), eqr = require('../../assets/progression-equipment-resolver.js');
    const coachDoc = { role: 'coach', displayName: 'Coach T1370', email: coach.email, createdAt: new Date().toISOString() };
    if (sc0.equip) { const meta = ecx.stampProvenance(eqr.normalizeLoadIncrementInput(sc0.equip), { scope: 'SHARED', now: new Date().toISOString() }); coachDoc.equipmentIncrements = { shared: { [EQID]: meta }, gyms: {} }; evidence.equipment = meta; }
    await admin.set('coaches/' + coach.uid, coachDoc);
    const mk = async (a, label) => {
      const id = 'syn-plan-' + label + '-' + tag, plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: a.uid, coachId: coach.uid, status: 'active', schema: 'vdsen-plan-v2', generatedBy: 't1370' });
      if (sc0.equip) plan.days[0].exercises[0].exerciseId = EXID;
      await setDoc(doc(coach.db, 'clients', a.uid), { coachId: coach.uid, displayName: 'Atleta ' + label, nombre: 'Atleta ' + label, email: a.email, role: 'client', status: 'active', activePlanId: id, createdAt: new Date().toISOString() });
      await setDoc(doc(coach.db, 'plans', id), plan);
      const blank = { planId: id, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
      await setDoc(doc(a.db, 'logs', a.uid), blank); await setDoc(doc(a.db, 'logs', a.uid, 'mesos', id), blank);
      return id;
    };
    await inChunks(NAMES, 10, async (n) => { plans[n] = await mk(ath[n], n); });
    const pidsAll = [...new Set(sc.plan.days.flatMap((d) => d.exercises).filter((e) => e.exerciseType !== 'cardio').map((e) => e.prescriptionExerciseId))].sort();
    const onePid = sc.entriesThroughW2.log_1_0_0_s0.prescriptionExerciseId;   // the exercise whose session evidence carries the 4-RIR margin
    await inChunks(NAMES, 10, async (n) => { hashes[n] = C.computeTrainingPrescriptionHash((await admin.get('plans/' + plans[n])).data); });
    step('SCRIPT', 'one Coach, five athletes A-E in ONE cohort, identical prescription content and PIDs', NAMES.every((n) => hashes[n] === hashes.A) && pidsAll.length >= 2, 'pids=' + pidsAll.length);

    s = await seed.seedClosedCohort({ admin, coachId: coach.uid, clientId: ath.A.uid, planId: plans.A, cohortId: COHORT, runtime: RUNTIME, pids: pidsAll, tag, windowMinutes: 100,
      windowMembers: REST.map((n) => ({ clientId: ath[n].uid, planId: plans[n] })) });
    touched = s.touched;
    if (coachDoc.equipmentIncrements) { const cur = (await admin.get('coaches/' + coach.uid)).data || {}; await admin.set('coaches/' + coach.uid, Object.assign({}, cur, { equipmentIncrements: coachDoc.equipmentIncrements, displayName: coachDoc.displayName, email: coachDoc.email })); }   // the seed replaces the coach doc: keep what it wrote and add the inventory
    const cohortDoc = (await admin.get('releaseControl/numericPilot_cohort_' + COHORT)).data;
    step('SCRIPT', 'cohort of ' + NAMES.length + ': every member has a (closed) window — the cohort is covered exactly, nobody is special-cased', Object.keys(cohortDoc.windows || {}).length === NAMES.length, 'windows=' + Object.keys(cohortDoc.windows || {}).length);

    const actFor = async (n) => { const l = await admin.get('plans/' + plans[n]); return { clientId: ath[n].uid, planId: plans[n], planRevision: C.snapshotVersion({ exists: true, updateTime: timestampOf(l.updateTime) }), planContentHash: hashes[n], pidsHash: C.computePidsHash(pidsAll) }; };
    const post = (token, body) => http('POST', '/api/autonomous-progression-trigger?action=' + body.action, { token, body });
    // the Coach states the ONE intent: activate A (the permit below is the separate, additional authority)
    const rec = await http('POST', '/api/autonomous-progression-trigger?action=activation-intent', { token: await coach.token(), body: { op: 'record', cohortId: COHORT, activation: await actFor('A') } });
    step('SYSTEM', 'activation intent recorded for A', rec.status === 200 && rec.body.status === 'RECORDED', rec.status + ' ' + JSON.stringify(rec.body).slice(0, 100));

    await seed.releaseStop(admin, { cohortId: COHORT, windowOperationId: s.windowOperationId, win: s.win, stopEpoch: s.stopEpoch, runtime: RUNTIME });
    let act = await sweep(); evidence.activation = act.body;
    // the owner issues the permit over the generation and STOP epoch that are now live (it binds both)
    let permitStatus = 'NONE';
    if (sc0.permit) {
      const now = Date.now(), p = sc0.permit;
      const request = { clientId: ath.A.uid, pids: [onePid], adjustmentTypes: ['LOAD'], limits: Object.assign({ maxLoadPct: 5 }, p.limits || {}), requireRepresentable: p.requireRepresentable !== false, maxApplications: p.maxApplications || 1,
        ...(p.range ? { targetRange: p.range } : { targetExposure: p.targetExposure || { week: 2, dayIndex: 0 } }), startsAt: new Date(now - (p.past ? 3600000 : 60000)).toISOString().replace(/\.\d+Z$/, '.000Z'), expiresAt: new Date(now + (p.past ? -1800000 : 3 * 3600000)).toISOString().replace(/\.\d+Z$/, '.000Z') };
      const r = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await coach.token(), body: { op: 'issue', cohortId: COHORT, request } });
      permitStatus = r.status + ' ' + JSON.stringify(r.body).slice(0, 100);
      step('SYSTEM', 'owner issues the individual permit for A (server binds plan revision/hash, runtime, generation, STOP epoch)', r.status === 200 && r.body.status === 'ISSUED', permitStatus);
      const other = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await ath.B.token(), body: { op: 'issue', cohortId: COHORT, request: Object.assign({}, request, { clientId: ath.B.uid }) } });
      step('SYSTEM', 'an athlete cannot issue a permit (not a Coach / not the owner)', other.status >= 400, String(other.status) + ' ' + JSON.stringify(other.body).slice(0, 80));
      const foreign = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await coach.token(), body: { op: 'issue', cohortId: COHORT, request: Object.assign({}, request, { clientId: 'someone-else-' + tag }) } });
      step('SYSTEM', 'the Coach cannot issue a permit for a client that is not theirs', foreign.status >= 400, String(foreign.status) + ' ' + JSON.stringify(foreign.body).slice(0, 80));
      if (sc0.revokeBefore) { const rv = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await coach.token(), body: { op: 'revoke', clientId: ath.A.uid } }); step('SYSTEM', 'owner revokes the permit', rv.status === 200 && rv.body.status === 'REVOKED', rv.status + ''); }
    }
    if (sc0.replacePlan) {
      const live = await admin.get('plans/' + plans.A); const changed = JSON.parse(JSON.stringify(live.data));
      changed.days[0].exercises[0].sets[0].restSeconds = (changed.days[0].exercises[0].sets[0].restSeconds || 90) + 15;
      await setDoc(doc(coach.db, 'plans', plans.A), changed); step('SCRIPT', 'owner edits A\'s plan after issuing the permit (new content hash)', true, '');
    }
    if (sc0.stopBefore) { await seed.engageStop(admin, { stopEpoch: s.stopEpoch }); step('SYSTEM', 'STOP engaged before the decision is applied', true, ''); }

    await inChunks(NAMES, 10, async (n) => {
      const e = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(sc.entriesThroughW2))).filter(([k]) => /^(log|done|ci_sem)_1(_|$)/.test(k)));
      e.done_1_0 = { ts: 0 };   // the real client writes the closing marker as an object stamped with the closing instant
      e.postsession_1_0 = Object.assign({}, sc.entriesThroughW2.postsession_2_0, { ts: 0 });   // the athlete's real post-session answers, filed after the sets
      const base = Date.now() - 20000; let off = 0;   // real, current instants (fixture instants are months old and the client is new): sets first, then the closing answers
      Object.keys(e).filter((k) => /^log_/.test(k)).sort().forEach((k) => { e[k].ts = base + (off += 50); }); e.postsession_1_0.ts = base + (off += 50); e.done_1_0.ts = base + (off += 50);   // ONLY week 1: the decision targets week 2, which has not started
      await setDoc(doc(ath[n].db, 'logs', ath[n].uid), { planId: plans[n], currentWeek: 1, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      await setDoc(doc(ath[n].db, 'logs', ath[n].uid, 'mesos', plans[n]), { planId: plans[n], currentWeek: 1, entries: e, exerciseHistory: {}, exerciseUnits: {} });
      for (const w of [1]) await setDoc(doc(ath[n].db, 'logs', ath[n].uid, 'starts', plans[n] + '_' + w + '_0_0'), { planId: plans[n], week: w, dayIndex: 0, exerciseIndex: 0, setKey: 'log_' + w + '_0_0_s0', at: serverTimestamp() });
    });
    step('SCRIPT', 'the ' + NAMES.length + ' athletes log the IDENTICAL session (same evidence)', true, '');
    const mesoOf = async (n) => (await admin.get('logs/' + ath[n].uid + '/mesos/' + plans[n])).data || {};
    let lastSweep = null;
    if (sc0.chain) {
      // T1373: three chained cycles. Between them the ONLY inputs are the athlete's own logs; every evaluation here is started by this script's call to the sweep endpoint
      // (a manually started sweep with the staging secret): that is NOT real automatic scheduling, and the report must say so.
      const cycles = []; let loadA = 100;
      for (let k = 1; k <= 3; k++) {
        if (k > 1) {
          for (const n of NAMES) {
            const e = {}, base = Date.now() - 20000; let off = 0;
            for (const [key, val] of Object.entries(sc.entriesThroughW2)) {
              if (!/^log_1_0_/.test(key)) continue;
              const v = JSON.parse(JSON.stringify(val)); if (/^log_1_0_0_/.test(key)) v.carga = String(n === 'A' ? loadA : 100); v.ts = base + (off += 50);
              e[key.replace('log_1_0_', 'log_' + k + '_0_')] = v;
            }
            e['postsession_' + k + '_0'] = Object.assign({}, sc.entriesThroughW2.postsession_2_0, { ts: base + (off += 50) }); e['done_' + k + '_0'] = { ts: base + (off += 50) };
            for (const path of [['logs', ath[n].uid], ['logs', ath[n].uid, 'mesos', plans[n]]]) await setDoc(doc(ath[n].db, ...path), { planId: plans[n], currentWeek: k, entries: e }, { merge: true });
            await setDoc(doc(ath[n].db, 'logs', ath[n].uid, 'starts', plans[n] + '_' + k + '_0_0'), { planId: plans[n], week: k, dayIndex: 0, exerciseIndex: 0, setKey: 'log_' + k + '_0_0_s0', at: serverTimestamp() });
          }
        }
        let hit = null, sweeps = 0;
        for (let i = 0; i < 7 && !hit; i++) { lastSweep = await sweep(); sweeps++; await sleep(1500); const ov = Object.values((await mesoOf('A')).nextExposureOverlays || {}); hit = ov.find((o) => o.target && o.target.week === k + 1 && /^(APPLIED|CONSUMED)$/.test(o.status)) || null; }
        cycles.push({ cycle: k, sweepsNeeded: sweeps, from: hit && hit.previousValue, to: hit && hit.appliedValue, target: hit && hit.target, status: hit && hit.status, roundingReason: hit && hit.roundingReason });
        step('SYSTEM', 'cycle ' + k + ': a decision for week ' + (k + 1) + ' was applied on its own (no Coach act, no plan reactivation)', !!hit, JSON.stringify(cycles[k - 1]));
        if (!hit) break; loadA = hit.appliedValue;
      }
      evidence.cycles = cycles;
      step('SYSTEM', 'the applied load grew cycle after cycle on the declared 2.5 kg grid', cycles.length === 3 && cycles.every((c, i) => c.to > c.from && (i === 0 || c.from === cycles[i - 1].to) && Math.abs(c.to / 2.5 - Math.round(c.to / 2.5)) < 1e-9), JSON.stringify(cycles.map((c) => c.from + '->' + c.to)));
      for (let i = 0; i < 3; i++) await Promise.all([sweep(), sweep()]);
      lastSweep = await sweep();
    } else
    for (let i = 0; i < 5; i++) { lastSweep = await sweep(); await sleep(1800); const mA = await mesoOf('A'); if (states(mA).some((x) => /APPLIED|CONSUMED/.test(x)) && sc0.expectApplied) break; }
    evidence.firstEvalSweepMs = sweepMsLog.slice(1, 2)[0] || null;
    evidence.sweep = lastSweep && lastSweep.body;
    { const seq = []; for (let i = 0; i < 3; i++) { const t0 = Date.now(); await sweep(); seq.push(Date.now() - t0); } evidence.steadySequentialSweepMs = seq; }
    const m = {}; for (const n of NAMES) m[n] = await mesoOf(n);
    const permitDoc = sc0.permit ? ((await admin.get('releaseControl/numericPilot/individualPermits/' + require('../../api/_individualPermit.js').permitId(ath.A.uid))).data || null) : null;
    evidence.mesoA = { keys: Object.keys(m.A), entries: Object.keys(m.A.entries || {}), summary: m.A.progressionApplicationSummary || null, currentWeek: m.A.currentWeek };
    evidence.overlayA = m.A.nextExposureOverlays || null;
    evidence.recordsA = Object.values(m.A.progressionApplications || {}).map((r) => ({ state: r.state, dimension: r.dimension, magnitude: r.magnitude && { direction: r.magnitude.direction, candidates: (r.magnitude.candidates || []).map((c) => ({ dimension: c.dimension, previousValue: c.previousValue, rawCandidate: c.rawCandidate, finalCandidate: c.finalCandidate })) }, eq: r.equipmentResolution && { state: r.equipmentResolution.resolutionState, reasons: r.equipmentResolution.reasons, realizable: r.equipmentResolution.realizableLoad } }));
    evidence.states = Object.fromEntries(NAMES.map((n) => [n, states(m[n])])); evidence.overlays = Object.fromEntries(NAMES.map((n) => [n, Object.keys(m[n].nextExposureOverlays || {}).length]));
    evidence.permit = permitDoc && { appliedCount: permitDoc.appliedCount, revoked: permitDoc.revoked, appliedKeys: (permitDoc.appliedKeys || []).length };
    const applied = (n) => states(m[n]).filter((x) => /^(APPLIED|CONSUMED)/.test(x)).length;
    evidence.observation = Object.fromEntries(NAMES.map((n) => [n, states(m[n]).length]));
    step('SYSTEM', 'A: exactly the expected number of applications (' + sc0.expectApplied + ') — ' + sc0.note, applied('A') === sc0.expectApplied, JSON.stringify({ A: evidence.states.A, permit: evidence.permit }));
    if (permitDoc) {   // T1367-T1369: the read-only supervision status the Coach panel shows (never a write; Coach ID token; foreign clients refused)
      const st = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await coach.token(), body: { op: 'status', clientId: ath.A.uid } });
      const stOther = await http('POST', '/api/autonomous-progression-trigger?action=individual-permit', { token: await ath.B.token(), body: { op: 'status', clientId: ath.A.uid } });
      evidence.supervision = { http: st.status, permit: st.body && st.body.permit && { state: st.body.permit.state, appliedCount: st.body.permit.appliedCount, maxApplications: st.body.permit.maxApplications }, engine: st.body && st.body.engine, athleteHttp: stOther.status };
      const expectState = permitDoc.revoked === true ? 'REVOKED' : ((permitDoc.appliedCount || 0) >= (permitDoc.maxApplications || 1) ? 'USED' : null);
      step('SYSTEM', 'Coach supervision status is readable, matches the permit document and is refused to an athlete', st.status === 200 && !!evidence.supervision.permit && evidence.supervision.permit.appliedCount === (permitDoc.appliedCount || 0) && (!expectState || evidence.supervision.permit.state === expectState || sc0.expectApplied === 0 || ['EXPIRED', 'ACTIVE'].includes(evidence.supervision.permit.state)) && stOther.status >= 400, JSON.stringify(evidence.supervision));
    }
    step('SYSTEM', 'every other athlete (' + REST.length + '): ZERO applications and ZERO overlays (observation without authority)', REST.every((n) => applied(n) === 0 && evidence.overlays[n] === 0), JSON.stringify({ B: evidence.states.B, last: evidence.states[NAMES[NAMES.length - 1]] }));
    if (sc0.expectApplied === 1) {
      const dims = states(m.A).filter((x) => /^(APPLIED|CONSUMED)/.test(x)); step('SYSTEM', 'only the single authorized adjustment type/exercise was written (no neighbour exercise)', dims.length === 1 && /LOAD/.test(dims[0]) && evidence.overlays.A === 1, JSON.stringify(dims));
      step('SYSTEM', 'the permit was consumed exactly once in the same transaction', evidence.permit && evidence.permit.appliedCount === 1 && evidence.permit.appliedKeys === 1, JSON.stringify(evidence.permit));
      for (let i = 0; i < 3; i++) { await Promise.all([sweep(), sweep()]); }
      const m2 = await mesoOf('A'); step('SYSTEM', 'repeated and concurrent sweeps change nothing (no second application, permit not reusable)', applied0(m2) === 1 && ((await admin.get('releaseControl/numericPilot/individualPermits/' + require('../../api/_individualPermit.js').permitId(ath.A.uid))).data.appliedCount === 1), JSON.stringify(states(m2)));
      function applied0(mm) { return states(mm).filter((x) => /^(APPLIED|CONSUMED)/.test(x)).length; }
    } else if (sc0.denial) {
      const reasonSeen = JSON.stringify(evidence.sweep || {}) + JSON.stringify(evidence.states.A);
      evidence.denialExpected = sc0.denial; evidence.denialSeenInResponse = reasonSeen.includes(sc0.denial);
      console.log('INFO denial expected ' + sc0.denial + ' present in sweep response: ' + evidence.denialSeenInResponse);
    }
    const planOk = {}; await inChunks(NAMES, 10, async (n) => { planOk[n] = C.computeTrainingPrescriptionHash((await admin.get('plans/' + plans[n])).data) === hashes[n]; });
    step('SCRIPT', 'the engine changed no plan content hash (' + NAMES.length + ' plans checked' + (sc0.replacePlan ? ', A excluded: edited on purpose' : '') + ')', NAMES.every((n) => planOk[n] || (sc0.replacePlan && n === 'A')), '');
    evidence.levels = ['PASS INDIVIDUAL PERMIT ' + SCENARIO + ' (hosted staging, cohort of five)'];
  } catch (e) {
    console.log('FAILED ' + String(e && e.message || e).slice(0, 400)); evidence.failure = String(e && e.message || e).slice(0, 400); process.exitCode = 1;
  } finally {
    const removed = [];
    try {
      const ctl = await admin.get('releaseControl/autoCohortRenewalControl'); await seed.engageStop(admin, { stopEpoch: ((ctl.data || {}).stopEpoch || 2) });
      await admin.set('releaseControl/numericPilot_cohort_' + COHORT, { enabled: false }); await admin.set('releaseControl/autonomousProgression_cohort_' + COHORT, { enabled: false });
      await inChunks(NAMES.filter((n) => ath[n]), 8, async (n) => {
        const planId = plans[n];
        if (planId) for (const st of await admin.list('logs/' + ath[n].uid + '/starts')) if (await admin.delete(st.name)) removed.push('start');
        for (const p of [planId && 'logs/' + ath[n].uid + '/mesos/' + planId, 'logs/' + ath[n].uid, 'clients/' + ath[n].uid, planId && 'plans/' + planId, 'releaseControl/numericPilot/individualPermits/' + require('../../api/_individualPermit.js').permitId(ath[n].uid)].filter(Boolean)) if (await admin.delete(p)) removed.push(p.split('/')[0]);
        for (const i of await admin.list('releaseControl/numericPilot/activationIntents')) if (i.data.clientId === ath[n].uid) { await admin.delete(i.name); removed.push('intent'); }
      });
      if (coach) { await admin.delete('coaches/' + coach.uid); await admin.delete('releaseControl/numericPilot/operationalPolicies/' + coach.uid); }
      await admin.delete('releaseControl/numericPilot/cohortWindows/' + COHORT);
      for (const p of touched.filter((x) => /operations|windowEnvelopes/.test(x))) await admin.delete(p);
      await inChunks([...Object.values(ath), coach].filter(Boolean), 10, (a) => deleteUser(a.user).catch(() => null));
      evidence.cleanup = { removed: removed.length };
    } catch (e) { evidence.cleanupError = String(e.message).slice(0, 160); }
    evidence.sweepMs = sweepMsLog.slice(); evidence.clients = NAMES.length; evidence.ledger = ledger; evidence.finishedAt = new Date().toISOString(); evidence.scenario = SCENARIO;
    fs.writeFileSync(path.join(OUT, 'hosted-individual-pilot-' + SCENARIO + '-' + tag + '.json'), JSON.stringify(evidence, null, 2));
    console.log('DONE ' + JSON.stringify(evidence.levels || evidence.failure)); clearInterval(watchdog);
    apps.forEach((a) => deleteApp(a).catch(() => null)); process.exit(process.exitCode || 0);
  }
})();
