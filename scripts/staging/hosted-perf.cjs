#!/usr/bin/env node
'use strict';
// T1264: real performance of the HOSTED staging app, measured in Chromium against the deployed pages with real Firebase staging data.
// Per run (fresh context = COLD, second visit in the same context = WARM): FCP, LCP, CLS, long tasks (count/total ms), transfer bytes, JS heap,
// time to interactive content (login -> training form visible), expediente open, series-save latency (tap -> next set form), Firestore round trips.
// Reports median / p90 over --runs runs. Synthetic data only; removed at the end. This is a lab measurement from one machine and one network, not field data.
// Usage: node scripts/staging/hosted-perf.cjs --base <staging alias> --out <dir> [--runs 5]
const fs = require('node:fs'), path = require('node:path');
const { initializeApp } = require('firebase/app');
const { getAuth, createUserWithEmailAndPassword, deleteUser } = require('firebase/auth');
const fsdk = require('firebase/firestore');
const { chromium } = require('playwright-core');
const { preflight } = require('./preflight.cjs');
const { createAdmin } = require('./admin-rest.cjs');
const FX = require('../../tests/fixtures/t583-real-client-capture.json');
const catalog = require('../../config/environments.json');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? a.concat([[v.slice(2), all[i + 1]]]) : a), []));
const BASE = (args.base || '').replace(/\/$/, ''), OUT = args.out, RUNS = Number(args.runs || 5);
const SHARE = process.env.VDSEN_STAGING_SHARE || '', q = SHARE ? '?_vercel_share=' + SHARE : '';
const CHROME = process.env.PLAYWRIGHT_CHROME || (process.env.LOCALAPPDATA + '\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe');
if (!BASE || !OUT || !/vdsen-ecosistema-staging/.test(BASE)) { console.error('usage: --base <staging url> --out <dir>'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const tag = Date.now().toString(36);
const pct = (a, p) => { const s = [...a].filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); if (!s.length) return null; return +s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))].toFixed(1); };
const stat = (a) => ({ n: a.filter((x) => x != null && isFinite(x)).length, median: pct(a, 0.5), p90: pct(a, 0.9), min: pct(a, 0), max: pct(a, 1) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OBS = () => { // injected before any page script
  window.__perf = { lcp: 0, cls: 0, longTasks: [], fcp: null };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.lcp = e.renderTime || e.loadTime || e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) { /* ignore */ }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__perf.cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) { /* ignore */ }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch (e) { /* ignore */ }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') window.__perf.fcp = e.startTime; }).observe({ type: 'paint', buffered: true }); } catch (e) { /* ignore */ }
};
const collect = (page) => page.evaluate(() => { const nav = performance.getEntriesByType('navigation')[0] || {}; const res = performance.getEntriesByType('resource'); const p = window.__perf || {};
  return { fcp: p.fcp, lcp: p.lcp || null, cls: +(p.cls || 0).toFixed(4), longTaskCount: (p.longTasks || []).length, longTaskMs: +(p.longTasks || []).reduce((a, b) => a + b, 0).toFixed(0), dcl: nav.domContentLoadedEventEnd || null, load: nav.loadEventEnd || null,
    transferKB: Math.round((nav.transferSize || 0) / 1024 + res.reduce((a, r) => a + (r.transferSize || 0), 0) / 1024), requests: res.length + 1, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null }; });

(async () => {
  const pf = preflight({ env: process.env, baseUrl: BASE, gcloudProject: 'vdsen-ecosistema-staging' });
  if (!pf.ok) { console.error('PREFLIGHT BLOCKED'); process.exit(2); }
  const admin = createAdmin(), sc = FX.scenarios.A;
  const mk = async (l) => { const app = initializeApp(catalog.staging.firebase, l + tag); const email = l + '.' + tag + '@staging-t1264.invalid', pw = 'Zz9!' + tag + 'abcDEF'; const c = await createUserWithEmailAndPassword(getAuth(app), email, pw); return { user: c.user, uid: c.user.uid, email, pw, db: fsdk.getFirestore(app) }; };
  let coach, ath, planId = 'syn-perf-' + tag, browser;
  const out = { tag, base: BASE, runs: RUNS, startedAt: new Date().toISOString(), note: 'lab measurement: one machine, one network, headless Chromium; staging data only', cold: {}, warm: {}, interactions: {} };
  try {
    coach = await mk('coach'); ath = await mk('ath');
    await admin.set('coaches/' + coach.uid, { role: 'coach', displayName: 'Coach Perf', email: coach.email, createdAt: new Date().toISOString() });
    const plan = Object.assign(JSON.parse(JSON.stringify(sc.plan)), { clientId: ath.uid, coachId: coach.uid, status: 'active', schema: 'vdsen-plan-v2', generatedBy: 't1264-perf' });
    await fsdk.setDoc(fsdk.doc(coach.db, 'clients', ath.uid), { coachId: coach.uid, displayName: 'Atleta Perf', nombre: 'Atleta Perf', email: ath.email, role: 'client', status: 'active', activePlanId: planId, createdAt: new Date().toISOString() });
    await fsdk.setDoc(fsdk.doc(coach.db, 'plans', planId), plan);
    await admin.set('clients/' + ath.uid, { ...(await admin.get('clients/' + ath.uid)).data, phone: '+525500000000', phoneConfirmedAt: Date.now() });
    const blank = { planId, currentWeek: 1, entries: {}, exerciseHistory: {}, exerciseUnits: {} };
    await fsdk.setDoc(fsdk.doc(ath.db, 'logs', ath.uid), blank); await fsdk.setDoc(fsdk.doc(ath.db, 'logs', ath.uid, 'mesos', planId), blank);
    browser = await chromium.launch({ executablePath: CHROME });
    const series = { client: { cold: [], warm: [] }, coach: { cold: [], warm: [] } }, inter = { loginToForm: [], seriesSave: [], expedienteOpen: [], coachLoginToHome: [] };
    for (let i = 0; i < RUNS; i++) {
      // ---- CLIENT mobile
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); await ctx.addInitScript(OBS); await ctx.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });
      const p = await ctx.newPage(); const fsReq = { n: 0 }; p.on('request', (r) => { if (/firestore\.googleapis\.com/.test(r.url())) fsReq.n++; });
      await p.goto(BASE + '/vdsen-cliente.html' + q, { waitUntil: 'load' }); await p.waitForSelector('#liEmail'); await p.waitForTimeout(1500);
      series.client.cold.push(await collect(p));
      const t0 = Date.now(); await p.fill('#liEmail', ath.email); await p.fill('#liPass', ath.pw); await p.click('.login-btn'); await p.waitForSelector('input[id^="carga_"]', { state: 'visible', timeout: 40000 });
      inter.loginToForm.push(Date.now() - t0);
      if (await p.$('#wnModal')) { await p.click('#wnModal button'); await p.waitForTimeout(400); }
      const t1 = Date.now(); await p.fill('input[id^="carga_"] >> nth=0', '80'); await p.fill('input[id^="reps_"] >> nth=0', '10'); await p.click('button[id^="rir_btn_"][id$="_2"] >> nth=0'); await p.locator('input[id^="ics_"] >> nth=0').first().evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, '9');
      const t2 = Date.now(); await p.click('.set-save-primary >> nth=0'); await p.waitForSelector('input[id$="_s1"]', { state: 'attached', timeout: 20000 }); inter.seriesSave.push(Date.now() - t2); void t1;
      await p.reload({ waitUntil: 'load' }); await p.waitForSelector('input[id^="carga_"], #nb0', { timeout: 40000 }); await p.waitForTimeout(1500);
      series.client.warm.push(await collect(p)); out.interactions.firestoreRequestsClientSession = (out.interactions.firestoreRequestsClientSession || []).concat([fsReq.n]);
      await ctx.close();
      // ---- COACH desktop
      const cx = await browser.newContext({ viewport: { width: 1366, height: 860 } }); await cx.addInitScript(OBS); await cx.addInitScript(() => { try { localStorage.setItem('vdsen_welcome_seen', '1'); } catch (e) { /* ignore */ } });
      const c = await cx.newPage();
      await c.goto(BASE + '/vdsen-coach.html' + q, { waitUntil: 'load' }); await c.waitForSelector('#loginEmail'); await c.waitForTimeout(1500); series.coach.cold.push(await collect(c));
      const t3 = Date.now(); await c.fill('#loginEmail', coach.email); await c.fill('#loginPass', coach.pw); await c.click('#loginBtn'); await c.waitForSelector('text=COACH 3.0'); await c.waitForSelector('#dashSummary .vdsen-kpi-grid', { timeout: 40000 }); inter.coachLoginToHome.push(Date.now() - t3);
      const t4 = Date.now(); await c.evaluate((id) => window.showClientDetail(id, { tab: 'ficha' }), ath.uid); await c.waitForSelector('#clientExpedienteBadges', { timeout: 40000 }); inter.expedienteOpen.push(Date.now() - t4);
      await c.reload({ waitUntil: 'load' }); await c.waitForSelector('text=COACH 3.0', { timeout: 40000 }); await c.waitForTimeout(1500); series.coach.warm.push(await collect(c));
      await cx.close();
      console.log('run ' + (i + 1) + '/' + RUNS + ' done');
    }
    for (const app of ['client', 'coach']) for (const mode of ['cold', 'warm']) { const arr = series[app][mode]; out[mode][app] = Object.fromEntries(['fcp', 'lcp', 'cls', 'longTaskCount', 'longTaskMs', 'dcl', 'load', 'transferKB', 'requests', 'heapMB'].map((k) => [k, stat(arr.map((x) => x[k]))])); }
    for (const k of Object.keys(inter)) out.interactions[k] = stat(inter[k]);
    out.interactions.firestoreRequestsClientSession = stat(out.interactions.firestoreRequestsClientSession || []);
    out.raw = { series, inter };
  } catch (e) { out.failure = String(e && e.message || e).slice(0, 1500); console.log('FAILED ' + out.failure); process.exitCode = 1; }
  finally {
    try { if (browser) await browser.close(); } catch (e) { /* ignore */ }
    try { if (ath) { for (const pth of ['logs/' + ath.uid + '/mesos/' + planId, 'logs/' + ath.uid, 'clients/' + ath.uid, 'plans/' + planId]) await admin.delete(pth); for (const st of await admin.list('logs/' + ath.uid + '/starts')) await admin.delete(st.name); } if (coach) await admin.delete('coaches/' + coach.uid); for (const u of [ath, coach]) if (u) await deleteUser(u.user).catch(() => null); } catch (e) { out.cleanupError = String(e.message).slice(0, 100); }
    out.finishedAt = new Date().toISOString(); fs.writeFileSync(path.join(OUT, 'hosted-perf-' + tag + '.json'), JSON.stringify(out, null, 2));
    if (!out.failure) console.log(JSON.stringify({ cold: out.cold, warm: out.warm, interactions: out.interactions }, null, 0).slice(0, 3500));
    process.exit(process.exitCode || 0);
  }
})();
