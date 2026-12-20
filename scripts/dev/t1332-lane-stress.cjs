'use strict';
// T1332: stress harness for the activation-deadline lane (real OS processes, local Firestore emulator only).
// usage: node scripts/dev/t1332-lane-stress.cjs <rounds> <processes> [stagger-ms] [cpu-hogs]
const { spawn } = require('node:child_process');
const path = require('node:path'), os = require('node:os'), net = require('node:net'), http = require('node:http');
const repo = path.resolve(__dirname, '..', '..');
const [rounds = 10, procs = 2, stagger = 0, hogs = 0] = process.argv.slice(2).map(Number);
const jar = path.join(os.homedir(), '.cache', 'firebase', 'emulators', 'cloud-firestore-emulator-v1.19.8.jar');
const PROJECT = 'demo-vdsen-shadow';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const up = (p) => new Promise((r) => http.get({ host: '127.0.0.1', port: p, path: '/', timeout: 800 }, (res) => { res.resume(); r(true); }).on('error', () => r(false)));
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '.000Z');
(async () => {
  const port = await freePort();
  const emu = spawn('java', ['-Duser.language=en', '-Duser.country=US', '-jar', jar, '--host', '127.0.0.1', '--port', String(port), '--project_id', PROJECT, '--rules', path.join(repo, 'firestore.t689.rules'), '--single_project_mode'], { stdio: 'ignore', windowsHide: true });
  for (let i = 0; i < 150 && !(await up(port)); i++) await new Promise((r) => setTimeout(r, 200));
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:' + port; process.env.GCLOUD_PROJECT = PROJECT; process.env.METADATA_SERVER_DETECTION = 'none';
  const admin = require('firebase-admin'); const app = admin.initializeApp({ projectId: PROJECT }, 'stress'); const fs = admin.firestore(app);
  const D = (p) => fs.doc('releaseControl/' + p), ctl = D('autoCohortRenewalControl'), n3 = D('numericPilot_cohort_cohort-03'), a3 = D('autonomousProgression_cohort_cohort-03');
  const hogsP = []; for (let i = 0; i < hogs; i++) hogsP.push(spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
  const lane = (op, deadlineMs) => new Promise((resolve) => {
    const env = { ...process.env, GCP_PROJECT_ID: PROJECT, GOOGLE_ACCESS_TOKEN: 'emulator-token', INPUT_UID: 'COHORT:cohort-03', INPUT_MIGRATION_ID: op, INPUT_EXPIRES: iso(deadlineMs), GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'vdsenasesoria-svg/vdsen-ecosistema', GITHUB_REF: 'refs/heads/codex/client-app-next', GITHUB_RUN_ATTEMPT: '1' };
    const t0 = Date.now(), p = spawn(process.execPath, [path.join(repo, 'scripts', 'pilot', 'numeric-cohort-ops.cjs'), 'activation-deadline-stop'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => { const m = /\{"event":"activation-deadline-stop".*\}/.exec(out); resolve({ code, ms: Date.now() - t0, report: m ? JSON.parse(m[0]) : null, tail: out.slice(-600) }); });
  });
  const res = { rounds, procs, stagger, hogs, ok: 0, bad: [] , outcomes: {}, maxMs: 0 };
  for (let r = 0; r < rounds; r++) {
    const OP = 'w-stress-' + r;
    await Promise.all([ctl.delete(), n3.delete(), a3.delete()]);
    await ctl.set({ enabled: true, stopped: false, stopEpoch: 30, releasedAt: iso(Date.now()), releasedBy: 'synthetic', releaseReason: 'W3_COHORT_03_WINDOW', releaseScope: { cohortId: 'cohort-03', windowOperationId: OP, startsAt: iso(Date.now() - 60000), expiresAt: iso(Date.now() + 3600000) } });
    await n3.set({ enabled: false, operationId: OP, windows: { m1: { enabled: false } } });
    const deadline = Date.now() + 1500;
    const runs = []; for (let i = 0; i < procs; i++) { runs.push(lane(OP, deadline)); if (stagger) await new Promise((x) => setTimeout(x, stagger)); }
    const out = await Promise.all(runs);
    const epoch = (await ctl.get()).data().stopEpoch;
    const names = out.map((o) => o.report ? o.report.outcome : 'NO_REPORT:' + o.code);
    names.forEach((n) => { res.outcomes[n] = (res.outcomes[n] || 0) + 1; }); res.maxMs = Math.max(res.maxMs, ...out.map((o) => o.ms));
    const closed = names.filter((n) => n === 'CLOSED_NO_ACTIVATION_VERIFIED').length;
    const good = out.every((o) => o.code === 0) && epoch === 31 && closed === 1 && names.every((n) => ['CLOSED_NO_ACTIVATION_VERIFIED', 'ALREADY_STOPPED'].includes(n));
    if (good) res.ok++; else res.bad.push({ round: r, epoch, names, codes: out.map((o) => o.code), tail: out.filter((o) => o.code !== 0 || !o.report).map((o) => o.tail).join(' ||| ').slice(0, 900) });
  }
  hogsP.forEach((h) => h.kill()); await app.delete(); emu.kill();
  console.log(JSON.stringify(res, null, 1)); process.exit(res.bad.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
