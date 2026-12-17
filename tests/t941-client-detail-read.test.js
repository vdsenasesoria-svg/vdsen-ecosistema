// T941: the coach app listed a client and then said "not found" when opening them. A missing answer is only believed
// from the server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
const start = html.indexOf('      clientSnap = await getDoc(doc(db, "clients", clientId));');
const source = html.slice(start, html.indexOf('\n    }\n', start));
const snap = (found) => ({ exists: () => found });

function read(cached, server) {
  const calls = [];
  const context = vm.createContext({ db: {}, clientId: 'client-synthetic-1', doc: () => ({}),
    getDoc: async () => { calls.push('cache-aware'); return snap(cached); },
    getDocFromServer: async () => { calls.push('server'); if (server instanceof Error) throw server; return snap(server); },
  });
  return { calls, run: () => vm.runInContext('(async () => { let clientSnap;\n' + source + '\n return clientSnap; })()', context) };
}

test('a record that is there is read once', async () => {
  const r = read(true, false);
  assert.equal((await r.run()).exists(), true);
  assert.deepEqual(r.calls, ['cache-aware']);
});

test('a "missing" answer is checked against the server, which decides', async () => {
  const stale = read(false, true);
  assert.equal((await stale.run()).exists(), true);
  assert.deepEqual(stale.calls, ['cache-aware', 'server']);
  assert.equal((await read(false, false).run()).exists(), false);
});

test('without a server answer it is a failure to open, not a missing client', async () => {
  await assert.rejects(read(false, new Error('unavailable')).run(), /unavailable/);
});

test('the failure screens offer a retry of the same client', () => {
  assert.match(html, /window\._vdsenRetryClientId = \(\) => _detailClientId;/);
  assert.equal(html.split('onclick="showClientDetail(_vdsenRetryClientId())"').length - 1, 1);
});
