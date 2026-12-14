'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHandler } = require('../api/phone-login.js');
const { createRecoveryLimit } = require('../api/_loginThrottle.js');

const PHONE = '520000000001';
function call(handler, body) {
  return new Promise(resolve => {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(value) { resolve({ code: this.code, body: value }); } };
    handler({ method: 'POST', headers: {}, body }, res);
  });
}
function build(index, extra) {
  const sent = [], checked = [];
  const handler = createHandler(Object.assign({
    allow: async () => true, lookupEmail: async phone => index[phone] || null,
    checkPassword: async email => { checked.push(email); return { ok: false, code: 'INVALID_PASSWORD' }; },
    sendReset: async email => { sent.push(email); },
  }, extra));
  return { handler, sent, checked };
}

test('a reset link goes only to the real mailbox already on the account, and every answer is identical', async () => {
  const known = build({ [PHONE]: 'atleta@example.invalid' });
  const phoneOnly = build({ [PHONE]: PHONE + '@phone.vdsen.app' });
  const unknown = build({});
  const reserved = build({ [PHONE]: PHONE + '@phone.vdsen.invalid' });
  const answers = [];
  for (const b of [known, phoneOnly, unknown, reserved]) answers.push(await call(b.handler, { phone: PHONE, recover: true }));
  assert.deepEqual(reserved.sent, ['none@example.invalid']);
  for (const answer of answers) assert.deepEqual(answer, { code: 200, body: { sent: true } });
  assert.deepEqual(known.sent, ['atleta@example.invalid']);
  // Without a mailbox the provider is still called once, with an address that belongs to no one.
  assert.deepEqual(phoneOnly.sent, ['none@example.invalid']);
  assert.deepEqual(unknown.sent, ['none@example.invalid']);
  assert.equal(known.checked.length + phoneOnly.checked.length + unknown.checked.length, 0);
});

test('recovery is limited per phone, obeys the sign-in limiter and never signs anyone in', async () => {
  let clock = 0;
  const limit = createRecoveryLimit(() => clock);
  const b = build({ [PHONE]: 'atleta@example.invalid' }, { allowRecovery: limit });
  for (let i = 0; i < 3; i++) assert.equal((await call(b.handler, { phone: PHONE, recover: true })).code, 200);
  assert.equal((await call(b.handler, { phone: PHONE, recover: true })).code, 429);
  assert.equal(b.sent.length, 3);
  clock += 15 * 60 * 1000;
  assert.equal((await call(b.handler, { phone: PHONE, recover: true })).code, 200);
  const blocked = build({ [PHONE]: 'atleta@example.invalid' }, { allow: async () => false });
  assert.equal((await call(blocked.handler, { phone: PHONE, recover: true })).code, 429);
  assert.equal(blocked.sent.length, 0);
  assert.equal((await call(b.handler, { phone: '123', recover: true })).code, 400);
});

test('signing in is unchanged: a password is still required unless recovery is asked for', async () => {
  const b = build({});
  assert.equal((await call(b.handler, { phone: PHONE })).code, 400);
  assert.equal((await call(b.handler, { phone: PHONE, recover: 'true' })).code, 400);
  assert.equal((await call(b.handler, { phone: PHONE, password: 'secreta1' })).code, 401);
  assert.equal(b.sent.length, 0);
});

test('neither app asks for a reset link for an account without a mailbox', () => {
  const client = fs.readFileSync('vdsen-cliente.html', 'utf8'), coach = fs.readFileSync('vdsen-coach.html', 'utf8');
  assert.match(client, /recover: true/);
  assert.ok(client.includes('if (/@phone\\.vdsen\\.(app|invalid)$/.test(email)) {'));
  assert.ok(coach.includes('if (_isPhoneAddress(targetEmail)) {'));
  // New phone accounts are created on the reserved domain, which can never receive mail.
  assert.ok(coach.includes('email = phoneNormalized.replace(/^\\+/, "") + "@phone.vdsen.invalid";'));
  assert.ok(client.includes("email: digits + '@phone.vdsen.invalid'"));
});
