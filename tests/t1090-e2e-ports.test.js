'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
process.env.VDSEN_E2E_LOCK_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-lock-test-'));
const ports = require('../scripts/dev/e2e-ports.cjs');
test.after(() => fs.rmSync(process.env.VDSEN_E2E_LOCK_DIR, { recursive: true, force: true }));

const listen = () => new Promise(res => { const s = net.createServer().listen(0, '127.0.0.1', () => res(s)); });
test('T1090-1 probe tells a listening port from a free one without touching either', async () => {
  const s = await listen(); const port = s.address().port;
  assert.equal(await ports.probe(port), true); s.close(); await new Promise(r => setTimeout(r, 50));
  assert.equal(await ports.probe(port), false);
});
test('T1090-2 classifyHolder never recommends stopping anything and only claims ownership with evidence', () => {
  const wt = path.resolve('/work/tree');
  assert.deepEqual(ports.classifyHolder(null), { relation: 'UNKNOWN', stop: false });
  assert.equal(ports.classifyHolder({ pid: 50, parentPid: 40, commandLine: 'java -jar x' }, { selfPid: 10, parentOf: p => ({ 40: 30, 30: 10 }[p] || null), worktree: wt }).relation, 'CHILD_OF_THIS_PROCESS');
  assert.equal(ports.classifyHolder({ pid: 50, parentPid: 40, commandLine: 'node ' + wt + '/serve.cjs' }, { selfPid: 10, parentOf: () => null, worktree: wt }).relation, 'SAME_WORKTREE_COMMAND_LINE');
  const foreign = ports.classifyHolder({ pid: 50, parentPid: 40, commandLine: 'java -jar someone-elses.jar' }, { selfPid: 10, parentOf: () => null, worktree: wt });
  assert.equal(foreign.relation, 'FOREIGN'); assert.equal(foreign.stop, false);
});
test('T1090-3 the lock: free -> acquired; second acquire by a live owner is refused; release frees it; a dead owner leaves a stale lock that is reclaimed', async () => {
  const profile = 'emulator-gate';
  fs.rmSync(ports.lockFile(profile), { force: true });
  const first = await ports.acquire(profile, 'a'); if (!first.ok) { assert.equal(first.reason, 'PORTS_IN_USE'); return; }   // a machine that really holds those ports is a valid, reported outcome
  const again = await ports.acquire(profile, 'b'); assert.equal(again.ok, false); assert.equal(again.reason, 'LOCK_HELD'); assert.equal(again.owner.pid, process.pid);
  assert.deepEqual(ports.release(profile, process.pid), { ok: true });
  assert.equal(ports.readLock(profile), null);
  fs.mkdirSync(path.dirname(ports.lockFile(profile)), { recursive: true });
  fs.writeFileSync(ports.lockFile(profile), JSON.stringify({ pid: 2 ** 22 + 12345, label: 'dead', cwd: '/x', startedAt: 'z' }));
  const reclaimed = await ports.acquire(profile, 'c'); assert.equal(reclaimed.ok, true); assert.equal(reclaimed.lock.label, 'c');
  ports.release(profile);
});
test('T1090-4 only the owner releases a live lock', async () => {
  const profile = 'client-chain'; fs.mkdirSync(path.dirname(ports.lockFile(profile)), { recursive: true });
  fs.writeFileSync(ports.lockFile(profile), JSON.stringify({ pid: process.ppid || 1, label: 'other', cwd: '/x', startedAt: 'z' }));
  if (ports.alive(process.ppid || 1)) { const r = ports.release(profile); assert.equal(r.ok, false); assert.equal(r.reason, 'NOT_OWNER'); }
  fs.rmSync(ports.lockFile(profile), { force: true });
});
test('T1090-5 profiles list the real fixed ports of the e2e families', () => {
  for (const p of [8085, 9099, 5199, 9334, 9336]) assert.ok(ports.PROFILES['client-chain'].includes(p), String(p));
  assert.ok(Object.isFrozen(ports.PROFILES));
});
