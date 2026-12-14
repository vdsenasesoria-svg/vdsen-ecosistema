'use strict';

/**
 * POST /api/phone-login  { phone: "<digits with country code>", password }
 *
 * T896: an account that signs in with its phone number but kept a real e-mail needs that e-mail before Firebase Auth can
 * check the password. The index that holds it must not be readable without a session, so the server does the lookup and
 * answers with the e-mail ONLY after the password has been proven. A wrong password and an unknown number get the same
 * answer. Nothing from the request or the index is ever logged.
 */

var PHONE_DOMAIN = '@phone.vdsen.app';
// Public Web API keys (the same value every visitor downloads with the app), never a secret.
var WEB_API_KEYS = { 'vdsen-ecosistema': 'AIzaSyBlOmyQEDjjpCxkm7UBqnMJDyqV3NLnCNI' };
var WRONG_CREDENTIAL = ['INVALID_LOGIN_CREDENTIALS', 'INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'USER_DISABLED', 'INVALID_EMAIL'];

var PER_PHONE = 10, PER_ADDRESS = 30;

function reply(res, status, body) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}

// deps.allow(kind, value, limit) -> Promise<boolean>. Attempt limiter, see _loginThrottle.js.
function createHandler(deps) {
  return async function handler(req, res) {
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return reply(res, 405, { error: 'METHOD_NOT_ALLOWED' }); }
    var body = req.body && typeof req.body === 'object' ? req.body : {};
    var phone = typeof body.phone === 'string' ? body.phone : '';
    var password = typeof body.password === 'string' ? body.password : '';
    if (!/^\d{11,15}$/.test(phone) || password.length < 6 || password.length > 128) return reply(res, 400, { error: 'INVALID_REQUEST' });
    var address = String((req.headers && (req.headers['x-real-ip'] || req.headers['x-forwarded-for'])) || '').split(',')[0].trim() || 'unknown';
    try {
      // Address first: a blocked address cannot spend the attempts of a phone number.
      if (!(await deps.allow('address', address, PER_ADDRESS)) || !(await deps.allow('phone', phone, PER_PHONE))) return reply(res, 429, { error: 'TOO_MANY_REQUESTS' });
      var synthetic = phone + PHONE_DOMAIN;
      var indexed = String((await deps.lookupEmail(phone)) || '').trim().toLowerCase();
      // Always two candidates, so the number of checks does not tell whether the phone is in the index. They are always two
      // different addresses: checking one account twice per request halves the attempts Firebase allows it. Without a
      // real e-mail the first one is an address no account has.
      var candidates = [indexed && indexed !== synthetic ? indexed : 'none.' + synthetic, synthetic];
      for (var i = 0; i < candidates.length; i++) {
        var result = await deps.checkPassword(candidates[i], password);
        if (result.ok) return reply(res, 200, { email: candidates[i] });
        var code = String(result.code || '').split(' ')[0];
        if (code === 'TOO_MANY_ATTEMPTS_TRY_LATER') return reply(res, 429, { error: 'TOO_MANY_REQUESTS' });
        if (WRONG_CREDENTIAL.indexOf(code) < 0) return reply(res, 503, { error: 'UNAVAILABLE' });
      }
      return reply(res, 401, { error: 'INVALID_CREDENTIALS' });
    } catch (error) {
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

// Per instance always; shared across instances when the server identity may write the counters. Any other failure of
// the counters fails closed (the app then signs in directly with Firebase Auth).
async function sharedAllow(kind, value, limit) {
  var db = adminDb();
  var secret = process.env.FIREBASE_PRIVATE_KEY;
  if (!secret) throw new Error('PHONE_LOGIN_NOT_CONFIGURED');
  return require('./_loginThrottle').createThrottle({ db: db, secret: secret })(kind, value, limit);
}

var sharedDeniedLogged = false;
var allow = require('./_loginThrottle').createLayeredThrottle({
  local: require('./_loginThrottle').createMemoryThrottle(),
  shared: sharedAllow,
  onDenied: function() { if (!sharedDeniedLogged) { sharedDeniedLogged = true; console.warn('PHONE_LOGIN_SHARED_COUNTER_DENIED'); } }
});

async function lookupEmail(phone) {
  var snap = await adminDb().collection('phone_index').doc(phone).get();
  return snap.exists && snap.data() ? snap.data().email : null;
}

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

module.exports = createHandler({ allow: allow, lookupEmail: lookupEmail, checkPassword: checkPassword });
module.exports.createHandler = createHandler;
