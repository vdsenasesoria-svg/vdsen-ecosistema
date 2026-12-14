'use strict';
// T896: the Coach panel opens only after the access check answered; an unanswered check fails safely.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.resolve(__dirname, '../vdsen-coach.html'), 'utf8').replace(/\r\n/g, '\n');
const slice = (from, to) => { const a = HTML.indexOf(from), b = HTML.indexOf(to, a); assert.ok(a > -1 && b > a, from); return HTML.slice(a, b); };

function reader(answers) {
  let calls = 0;
  const context = vm.createContext({ db: {}, doc: () => ({}), setTimeout,
    getDoc: async () => { const next = answers[calls++]; if (next instanceof Error) throw next; return next; } });
  vm.runInContext(slice('async function _readCoachDoc', 'function _showCoachVerifyError') + '\nthis.read = _readCoachDoc;', context);
  return { read: () => context.read('coach-synthetic', 3, async () => {}), calls: () => calls };
}
const failure = code => Object.assign(new Error(code), { code });

test('a transient failure is retried and then answers', async () => {
  const r = reader([failure('unavailable'), failure('unavailable'), { ok: 1 }]);
  assert.deepEqual(await r.read(), { ok: 1 });
  assert.equal(r.calls(), 3);
});

test('retries are bounded and other errors are not retried', async () => {
  const down = reader([failure('unavailable'), failure('unavailable'), failure('unavailable'), { ok: 1 }]);
  await assert.rejects(down.read(), /unavailable/);
  assert.equal(down.calls(), 3);
  const denied = reader([failure('permission-denied'), { ok: 1 }]);
  await assert.rejects(denied.read(), /permission-denied/);
  assert.equal(denied.calls(), 1);
});

test('an unanswered check never opens the panel and offers a retry', () => {
  const listener = slice('onAuthStateChanged(auth, async (user) => {', 'Sin auto-login');
  const failed = listener.slice(listener.indexOf('catch (_coachAuthErr)'), listener.indexOf('await enter();'));
  assert.ok(!failed.includes('initCoachUI()'));
  assert.ok(failed.includes('currentCoach = null') && failed.includes('_showCoachVerifyError(enter)'));
  assert.ok(listener.includes('auth.currentUser.uid !== user.uid'), 'an answer for a previous account is discarded');
});
