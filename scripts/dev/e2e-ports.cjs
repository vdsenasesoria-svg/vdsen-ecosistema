#!/usr/bin/env node
'use strict';
// T1090: process and port hygiene for the e2e families that bind FIXED local ports (client chain: Auth 9099, Firestore 8085, emulator hub 9150, app 5199, Chrome 9334/9336).
//   status  [--profile <name>]            who holds each port (pid, process, command line) - read only, never stops anything
//   acquire [--profile <name>] [--label x] take the cooperative lock for the profile, refuse while ports are held or another live owner has the lock
//   release [--profile <name>]            release the lock (only its owner can)
//   run     [--profile <name>] -- <cmd..> acquire, run the command, release (also on failure)
// A process is NEVER stopped because it occupies a port: the report says who it is, whether it descends from this process, and that is where the decision stays.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), { spawnSync, spawn } = require('node:child_process');

const PROFILES = Object.freeze({
  'client-chain': Object.freeze([8085, 9099, 9150, 5199, 9334, 9336]),
  'emulator-gate': Object.freeze([8085, 9099, 9150, 4400, 4500]),
});
const lockDir = () => process.env.VDSEN_E2E_LOCK_DIR || path.join(os.tmpdir(), 'vdsen-e2e-locks');
const lockFile = profile => path.join(lockDir(), profile + '.lock.json');
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function probe(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise(res => { const s = net.connect({ port, host }); const done = v => { s.destroy(); res(v); }; s.setTimeout(timeoutMs, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });
}
// Listener details come from the operating system, read only. Returns { pid, name, commandLine, parentPid } or null when it cannot be determined.
function describePort(port) {
  try {
    if (process.platform === 'win32') {
      const ps = "$c=Get-NetTCPConnection -LocalPort " + Number(port) + " -State Listen -ErrorAction SilentlyContinue|Select-Object -First 1; if($c){$p=Get-CimInstance Win32_Process -Filter \"ProcessId=$($c.OwningProcess)\"; [pscustomobject]@{pid=$p.ProcessId;name=$p.Name;commandLine=$p.CommandLine;parentPid=$p.ParentProcessId}|ConvertTo-Json -Compress}";
      const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 15000 });
      return r.stdout.trim() ? JSON.parse(r.stdout) : null;
    }
    const r = spawnSync('ss', ['-ltnpH', 'sport = :' + Number(port)], { encoding: 'utf8', timeout: 8000 });
    const m = /pid=(\d+)/.exec(r.stdout || ''); if (!m) return null; const pid = Number(m[1]);
    const read = f => { try { return fs.readFileSync('/proc/' + pid + '/' + f, 'utf8'); } catch (e) { return ''; } };
    return { pid, name: read('comm').trim(), commandLine: read('cmdline').replace(/\0/g, ' ').trim(), parentPid: Number((/^PPid:\s*(\d+)/m.exec(read('status')) || [])[1]) || null };
  } catch (e) { return null; }
}
// Pure: how a holder relates to the caller. "ours" is only claimed with evidence (this process, an ancestor of ours, or a command line inside our worktree).
function classifyHolder(holder, { selfPid = process.pid, parentOf = () => null, worktree = process.cwd() } = {}) {
  if (!holder) return { relation: 'UNKNOWN', stop: false };
  let p = selfPid, hops = 0; const chain = new Set();
  while (p && hops++ < 32) { chain.add(p); p = parentOf(p); }
  const descendsFromUs = (() => { let q = holder.pid, n = 0; while (q && n++ < 32) { if (q === selfPid) return true; q = q === holder.pid ? holder.parentPid : parentOf(q); } return false; })();
  const inWorktree = !!holder.commandLine && holder.commandLine.toLowerCase().includes(path.resolve(worktree).toLowerCase());
  return { relation: descendsFromUs ? 'CHILD_OF_THIS_PROCESS' : inWorktree ? 'SAME_WORKTREE_COMMAND_LINE' : 'FOREIGN', stop: false };
}
async function status(profile) {
  const ports = PROFILES[profile]; if (!ports) throw new Error('UNKNOWN_PROFILE ' + profile);
  const rows = [];
  for (const port of ports) { const used = await probe(port); const holder = used ? describePort(port) : null; rows.push({ port, used, holder, ...(used ? classifyHolder(holder) : {}) }); }
  return rows;
}
function readLock(profile) { try { return JSON.parse(fs.readFileSync(lockFile(profile), 'utf8')); } catch (e) { return null; } }
async function acquire(profile, label = '') {
  const rows = await status(profile); const busy = rows.filter(r => r.used);
  if (busy.length) return { ok: false, reason: 'PORTS_IN_USE', busy: busy.map(r => ({ port: r.port, pid: r.holder && r.holder.pid, name: r.holder && r.holder.name, relation: r.relation })) };
  fs.mkdirSync(lockDir(), { recursive: true });
  const body = JSON.stringify({ pid: process.pid, label, cwd: process.cwd(), startedAt: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try { fs.writeFileSync(lockFile(profile), body, { flag: 'wx' }); return { ok: true, lock: JSON.parse(body) }; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const cur = readLock(profile);
      if (cur && alive(cur.pid)) return { ok: false, reason: 'LOCK_HELD', owner: { pid: cur.pid, label: cur.label, cwd: cur.cwd, startedAt: cur.startedAt } };
      fs.rmSync(lockFile(profile), { force: true });   // owner is gone: the lock is stale
    }
  }
  return { ok: false, reason: 'LOCK_RACE' };
}
function release(profile, pid = process.pid) {
  const cur = readLock(profile); if (!cur) return { ok: true, reason: 'NO_LOCK' };
  if (cur.pid !== pid && alive(cur.pid)) return { ok: false, reason: 'NOT_OWNER', owner: { pid: cur.pid } };
  fs.rmSync(lockFile(profile), { force: true }); return { ok: true };
}
module.exports = { PROFILES, probe, describePort, classifyHolder, status, acquire, release, readLock, lockFile, alive };

if (require.main === module) (async () => {
  const a = process.argv.slice(2), cmd = a[0], opt = n => { const i = a.indexOf('--' + n); return i > 0 ? a[i + 1] : null; };
  const profile = opt('profile') || 'client-chain', label = opt('label') || '';
  if (cmd === 'status') { const rows = await status(profile); console.log(JSON.stringify(rows, null, 1)); process.exit(rows.some(r => r.used) ? 3 : 0); }
  if (cmd === 'acquire') { const r = await acquire(profile, label); console.log(JSON.stringify(r, null, 1)); process.exit(r.ok ? 0 : 3); }
  if (cmd === 'release') { const r = release(profile); console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 3); }
  if (cmd === 'run') {
    const sep = a.indexOf('--', 1); const child = sep > 0 ? a.slice(sep + 1) : []; if (!child.length) { console.error('usage: run [--profile p] -- <command>'); process.exit(2); }
    const r = await acquire(profile, label || child.join(' ').slice(0, 60)); if (!r.ok) { console.error(JSON.stringify(r, null, 1)); process.exit(3); }
    const c = spawn(child[0], child.slice(1), { stdio: 'inherit', shell: process.platform === 'win32' });
    const end = code => { release(profile); process.exit(code); }; c.on('exit', code => end(code === null ? 1 : code)); c.on('error', () => end(1));
    ['SIGINT', 'SIGTERM'].forEach(s => process.on(s, () => { try { c.kill(); } catch (e) { /* already gone */ } }));
    return;
  }
  console.error('usage: e2e-ports.cjs status|acquire|release|run [--profile client-chain|emulator-gate] [--label text]'); process.exit(2);
})().catch(e => { console.error(e.stack || e.message); process.exit(2); });
