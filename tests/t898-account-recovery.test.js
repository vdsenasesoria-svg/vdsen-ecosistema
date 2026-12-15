'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const phoneLogin = require('../api/phone-login.js');

const PHONE = '529990000000';
const INTERNAL = PHONE + '@phone.vdsen.invalid';
const db = (docs, reads) => ({ collection: (c) => ({ doc: (id) => ({ get: async () => {
  reads.push(c);
  const data = docs[c + '/' + id];
  return { exists: !!data, data: () => data };
} }) }) });
const lookup = async (docs) => { const reads = []; return { email: await phoneLogin.createLookup(() => db(docs, reads))(PHONE), reads }; };

test('phone sign-in follows the verified recovery address only when the index holds an internal one', async () => {
  const index = (email, uid) => ({ ['phone_index/' + PHONE]: { email, uid } });
  assert.deepEqual(await lookup({}), { email: null, reads: ['phone_index'] });
  assert.equal((await lookup({ ...index(INTERNAL, 'u1'), 'clients/u1': { email: 'Own@Example.com' } })).email, 'own@example.com');
  assert.equal((await lookup({ ...index(INTERNAL, 'u1'), 'clients/u1': { email: INTERNAL } })).email, INTERNAL);
  assert.equal((await lookup({ ...index(PHONE + '@phone.vdsen.app', 'u1') })).email, PHONE + '@phone.vdsen.app');
  const real = await lookup({ ...index('index@example.com', 'u1'), 'clients/u1': { email: 'edited-by-coach@example.com' } });
  assert.deepEqual(real, { email: 'index@example.com', reads: ['phone_index'] }, 'an existing real address is not replaced');
});

const html = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
const source = html.slice(html.indexOf('function _isPhoneOnlyEmail'), html.indexOf('async function _loadCoachContact'));

function app(user, fail) {
  const calls = [], el = (value) => ({ value, style: {}, textContent: '', disabled: false });
  const nodes = { recMailMsg: el(''), recMailBtn: el(''), recMailInput: el('new@example.com'), recMailPass: el('current-password') };
  const ctx = {
    USER: user, window: {}, String,
    document: { getElementById: (id) => nodes[id] },
    FB: {
      auth: { currentUser: user }, db: {},
      EmailAuthProvider: { credential: (email, password) => ({ email, password }) },
      reauthenticateWithCredential: async () => { calls.push('reauth'); if (fail) throw Object.assign(new Error('x'), { code: fail }); },
      verifyBeforeUpdateEmail: async (_, mail) => calls.push('verify:' + mail),
      doc: (_, ...parts) => parts.join('/'), updateDoc: async (ref, data) => calls.push('update:' + ref + ':' + data.email),
    },
  };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  return { ctx, calls, nodes };
}

test('the athlete must prove the current password before a recovery address is requested', async () => {
  const ok = app({ email: INTERNAL });
  assert.match(ok.ctx._recoveryMailCardHtml(), /recMailInput/);
  await ok.ctx.requestRecoveryMail();
  assert.deepEqual(ok.calls, ['reauth', 'verify:new@example.com']);
  assert.equal(ok.nodes.recMailPass.value, '');
  const wrong = app({ email: INTERNAL }, 'auth/wrong-password');
  await wrong.ctx.requestRecoveryMail();
  assert.deepEqual(wrong.calls, ['reauth']);
  assert.match(wrong.nodes.recMailMsg.textContent, /no es correcta/);
  assert.equal(app({ email: 'own@example.com' }).ctx._recoveryMailCardHtml(), '', 'only accounts without a mailbox are offered it');
});

test('only a verified real address is copied onto the record', async () => {
  for (const [user, record, expected] of [
    [{ uid: 'u1', email: 'own@example.com', emailVerified: true }, { email: INTERNAL }, ['update:clients/u1:own@example.com']],
    [{ uid: 'u1', email: 'own@example.com', emailVerified: false }, { email: INTERNAL }, []],
    [{ uid: 'u1', email: INTERNAL, emailVerified: true }, { email: 'contact@example.com' }, []],
    [{ uid: 'u1', email: 'own@example.com', emailVerified: true }, { email: 'Own@example.com' }, []],
  ]) {
    const run = app(user);
    await run.ctx._syncConfirmedEmail(user, record);
    assert.deepEqual(run.calls, expected);
  }
});

test('the client never names the phone index', () => {
  assert.doesNotMatch(html, /['"]phone_index['"]/);
});
