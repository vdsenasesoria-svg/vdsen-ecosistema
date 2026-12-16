'use strict';

/**
 * POST /api/phone-login  { phone: "<digits with country code>", password }
 * POST /api/phone-login  { phone, recover: true }  sends a password reset link to the real e-mail on file, if there is one.
 *
 * T896: an account that signs in with its phone number but kept a real e-mail needs that e-mail before Firebase Auth can
 * check the password. The index that holds it must not be readable without a session, so the server does the lookup and
 * answers with the e-mail ONLY after the password has been proven. A wrong password and an unknown number get the same
 * answer. Nothing from the request or the index is ever logged.
 */

// Phone accounts use an address without a mailbox. The domain is reserved (.invalid, RFC 2606): it can never receive mail.
var PHONE_DOMAIN = '@phone.vdsen.invalid';
// Accounts created before T898 keep this one until they are moved.
var OLD_PHONE_DOMAIN = '@phone.vdsen.app';
var NO_MAILBOX = 'none@example.invalid';
// Public Web API keys (the same value every visitor downloads with the app), never a secret.
var WEB_API_KEYS = { 'vdsen-ecosistema': 'AIzaSyBlOmyQEDjjpCxkm7UBqnMJDyqV3NLnCNI' };
var WRONG_CREDENTIAL = ['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'USER_DISABLED', 'INVALID_EMAIL'];

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}

// deps.allow({ address, phone, requestToken }) -> Promise<boolean>. Attempt limiter, see _loginThrottle.js.
function createHandler(deps) {
  var allowRecovery = deps.allowRecovery || require('./_loginThrottle').createRecoveryLimit();
  return async function handler(req, res) {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return reply(res, 405, { error: 'METHOD_NOT_ALLOWED' }); }
    var body = req.body && typeof req.body === 'object' ? req.body : {};
    var phone = typeof body.phone === 'string' ? body.phone : '';
    var password = typeof body.password === 'string' ? body.password : '';
    var recover = body.recover === true;
    if (!/^\d{11,15}$/.test(phone) || (!recover && (password.length < 6 || password.length > 128))) return reply(res, 400, { error: 'INVALID_REQUEST' });
    var address = String((req.headers && (req.headers['x-real-ip'] || req.headers['x-forwarded-for'])) || '').split(',')[0].trim() || 'unknown';
    try {
      var attempt = { address: address, phone: phone, requestToken: req.headers && req.headers['x-vercel-oidc-token'] };
      if (!(await deps.allow(attempt))) return reply(res, 429, { error: 'TOO_MANY_REQUESTS' });
      if (recover && !allowRecovery(phone)) return reply(res, 429, { error: 'TOO_MANY_REQUESTS' });
      var synthetic = phone + PHONE_DOMAIN, older = phone + OLD_PHONE_DOMAIN;
      var indexed = String((await deps.lookupEmail(phone)) || '').trim().toLowerCase();
      if (recover) {
        // Same answer and same number of provider calls whether or not there is a mailbox for this phone.
        await deps.sendReset(indexed && !indexed.endsWith(PHONE_DOMAIN) && !indexed.endsWith(OLD_PHONE_DOMAIN) ? indexed : NO_MAILBOX);
        return reply(res, 200, { sent: true });
      }
      // Always the same number of candidates, so it does not tell whether the phone is in the index. They are always
      // different addresses: checking one account twice per request halves the attempts Firebase allows it. Without a
      // real e-mail the first one is an address no account has.
      var candidates = [indexed && indexed !== synthetic && indexed !== older ? indexed : 'none.' + synthetic, synthetic, older];
      for (var i = 0; i < candidates.length; i++) {
        var result = await deps.checkPassword(candidates[i], password);
        if (result.ok) return reply(res, 200, { email: candidates[i] });
        var code = String(result.code || '').split(' ')[0];
        if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER') return reply(res, 429, { error: 'TOO_MANY_REQUESTS' });
        if (WRONG_CREDENTIAL.indexOf(code) < 0) return reply(res, 503, { error: 'UNAVAILABLE' });
      }
      return reply(res, 401, { error: 'INVALID_CREDENTIALS' });
    } catch (error) {
      if (error && error.code === 'COUNTER_UNAVAILABLE') {
        res.setHeader('Retry-After', '10');
        return reply(res, 503, { error: 'UNAVAILABLE' });
      }
      // Only a numeric provider status is logged, never a message.
      console.error('PHONE_LOGIN_UNAVAILABLE', error && typeof error.code === 'number' ? error.code : '');
      return reply(res, 503, { error: 'UNAVAILABLE' });
    }
  };
}

function adminDb() {
  var app = require('./_firebaseAdmin').getAdminApp();
  return require('firebase-admin').firestore(app);
}

// Per instance always; shared across instances through the executor, which is allowed to write the counters.
var throttle = require('./_loginThrottle');
var unavailableLogged = {};
var allow = throttle.createLayeredThrottle({
  // T908: in production a sign-in is only verified under the shared count. VDSEN_LOGIN_COUNTER_POLICY=degrade reverts.
  whenUnavailable: process.env.VERCEL_ENV === 'production' && process.env.VDSEN_LOGIN_COUNTER_POLICY !== 'degrade' ? 'refuse' : 'degrade',
  local: throttle.createMemoryThrottle(),
  shared: throttle.createRemoteCounter({
    secret: function() { return process.env.FIREBASE_PRIVATE_KEY; },
    getToken: function(audience, requestToken) { return require('./_firebaseAdmin').getExecutorServiceOidcToken(audience, requestToken); }
  }),
  onUnavailable: function(reason) { if (!unavailableLogged[reason]) { unavailableLogged[reason] = true; console.warn('PHONE_LOGIN_SHARED_COUNTER_UNAVAILABLE', reason); } }
});

// The address to try for a phone number. An entry that only holds an internal address yields to the recovery address the
// athlete verified (copied onto its record, see firestore.rules). The password is still checked by Firebase Auth.
function createLookup(getDb) {
  return async function lookupEmail(phone) {
    var db = getDb();
    var snap = await db.collection('phone_index').doc(phone).get();
    var entry = snap.exists ? snap.data() : null;
    if (!entry) return null;
    var indexed = String(entry.email || '').trim().toLowerCase();
    if (!isInternal(indexed) || !entry.uid) return indexed || null;
    var record = await db.collection('clients').doc(String(entry.uid)).get();
    var confirmed = String((record.exists && record.data() && record.data().email) || '').trim().toLowerCase();
    return confirmed && !isInternal(confirmed) ? confirmed : indexed;
  };
}
function isInternal(email) { return email.endsWith(PHONE_DOMAIN) || email.endsWith(OLD_PHONE_DOMAIN); }
var lookupEmail = createLookup(adminDb);

async function checkPassword(email, password) {
  var key = WEB_API_KEYS[process.env.FIREBASE_PROJECT_ID] || process.env.FIREBASE_WEB_API_KEY;
  if (!key) throw new Error('PHONE_LOGIN_NOT_CONFIGURED');
  var response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + encodeURIComponent(key), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ email: email, password: password, returnSecureToken: false })
  });
  if (response.ok) return { ok: true };
  var data = await response.json().catch(function() { return {}; });
  return { ok: false, code: (data.error && data.error.message) || 'HTTP_' + response.status };
}

async function sendReset(email) {
  var key = WEB_API_KEYS[process.env.FIREBASE_PROJECT_ID] || process.env.FIREBASE_WEB_API_KEY;
  if (!key) throw new Error('PHONE_LOGIN_NOT_CONFIGURED');
  var response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=' + encodeURIComponent(key), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Firebase-Locale': 'es' }, redirect: 'error', signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: email })
  });
  // A refusal is not told to the caller: it would reveal which phones have an account. Only the status is logged.
  if (!response.ok && email !== NO_MAILBOX) console.warn('PHONE_RECOVERY_NOT_SENT', response.status);
}

module.exports = createHandler({ allow: allow, lookupEmail: lookupEmail, checkPassword: checkPassword, sendReset: sendReset });
module.exports.createHandler = createHandler;
module.exports.createLookup = createLookup;
