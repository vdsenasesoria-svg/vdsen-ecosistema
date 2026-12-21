'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const {
  ALLOWED_VERBS,
  FORBIDDEN_OVERRIDE_KEYS,
  createIsolatedOperationalExecutor,
} = require('../../scripts/pilot/isolated-operational-executor.cjs');
const { runSweep } = require('../../api/_autonomousProgressionSweep.js');
const { readRuntimeConfig } = require('./config.cjs');
const loginThrottle = require('../../api/_loginThrottle.js');
const { resultClassOf, REQUEST_ID } = require('../../api/_progressionDiagnostics.js');

const SHA_RE = /^[a-f0-9]{40}$/;
const DPL_RE = /^dpl_[A-Za-z0-9]+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function jsonReply(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('REQUEST_BODY_TOO_LARGE'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    });
    req.on('error', err => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function extractBearer(authHeader) {
  if (typeof authHeader !== 'string') return '';
  const m = /^Bearer\s+(\S+)$/.exec(authHeader.trim());
  return m ? m[1] : '';
}

function mapDomainErrorStatus(err) {
  const msg = String(err && err.message || '');
  if (err && Number.isInteger(err.statusCode)) return err.statusCode;
  if (/UNAUTHENTICATED|AUTH_MISSING|AUTH_INVALID|TOKEN_EXPIRED/.test(msg)) return 401;
  if (/FORBIDDEN|MISMATCH|DENIED|NOT_FOUND|INVALID_ACTOR/.test(msg)) return 403;
  if (/DISABLED|RUNTIME_INVALID|UNAVAILABLE/.test(msg)) return 503;
  if (/STOP|REVOKED|EXPIRED|CLOSED|CONFLICT|ALREADY_CONSUMED|NONCE|DUPLICATE|NOT_READY|OUT_OF_/.test(msg)) return 409;
  return 422;
}

function normalizeOidcClaims(claims, { expectedAudience, allowedEmails, nowMs }) {
  if (!claims || typeof claims !== 'object') throw Object.assign(new Error('OIDC_INVALID'), { statusCode: 401 });
  if (claims.iss !== 'https://accounts.google.com') throw Object.assign(new Error('OIDC_ISSUER_INVALID'), { statusCode: 403 });
  if (!expectedAudience || claims.aud !== expectedAudience) throw Object.assign(new Error('OIDC_AUDIENCE_INVALID'), { statusCode: 403 });
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) throw Object.assign(new Error('OIDC_TOKEN_EXPIRED'), { statusCode: 401 });
  if (claims.email_verified !== true || typeof claims.email !== 'string' || !allowedEmails.has(claims.email)) {
    throw Object.assign(new Error('OIDC_IDENTITY_FORBIDDEN'), { statusCode: 403 });
  }
  return { email: claims.email, sub: claims.sub || claims.email };
}

function normalizeFirebaseClaims(claims, { expectedProjectId, nowMs }) {
  if (!claims || typeof claims !== 'object') throw Object.assign(new Error('FIREBASE_AUTH_INVALID'), { statusCode: 401 });
  if (claims.revoked === true) throw Object.assign(new Error('FIREBASE_TOKEN_REVOKED'), { statusCode: 401 });
  const expectedIss = 'https://securetoken.google.com/' + expectedProjectId;
  if (claims.iss && claims.iss !== expectedIss) throw Object.assign(new Error('FIREBASE_ISSUER_INVALID'), { statusCode: 403 });
  if (claims.aud && claims.aud !== expectedProjectId) throw Object.assign(new Error('FIREBASE_PROJECT_INVALID'), { statusCode: 403 });
  const nowSec = Math.floor(nowMs / 1000);
  if (typeof claims.exp === 'number' && claims.exp <= nowSec) throw Object.assign(new Error('FIREBASE_TOKEN_EXPIRED'), { statusCode: 401 });
  if (!ID_RE.test(claims.uid || '')) throw Object.assign(new Error('FIREBASE_UID_INVALID'), { statusCode: 401 });
  return { uid: claims.uid, email: claims.email || null };
}

// T911: the web line and this one share the request reference, and the outcome is a fixed word plus counts.
function executionTrace(body, result) {
  const count = (list) => (Array.isArray(list) ? list.filter((x) => x && x.written !== false).length : 0);
  const trace = { outcome: result && typeof result.status === 'string' ? result.status : Array.isArray(result) ? 'APPLIED' : '',
    created: count(result && result.created), applied: body.verb === 'apply-pending' ? count(result) : 0,
    consumed: body.verb === 'consume-pending' ? count(result) : 0 };
  return { requestId: REQUEST_ID.test(String(body.causeRef || '')) ? body.causeRef : null, ...trace, resultClass: resultClassOf(trace) };
}

// T931: why authority was found or not, and how the database dated what was written. A write dated after its authority
// is named as such, never as a successful one.
function evidenceTrace(executed) {
  const evidence = executed && executed.evidence || null;
  return { ...(evidence && evidence.late > 0 ? { resultClass: 'LATE_CONFIRMATION' } : {}),
    authority: executed && typeof executed.authority === 'string' ? executed.authority : null, confirmation: evidence };
}

// T909: a bound release past its end is refused everywhere by time alone, but it is still WRITTEN as released. The
// executor, which may write the control, engages STOP the next time an authenticated caller reaches it. It can only
// close; if it fails, nothing that was refused becomes allowed.
async function engageLapsedStop(db, now, log) {
  try {
    const closed = await require('../../scripts/pilot/close-window-stop.cjs').engageLapsedStop(db, now);
    if (closed) log({ event: 'VDSEN_CLOUD_RUN_STOP_ENGAGED', reason: 'RELEASE_WINDOW_LAPSED' });
    return closed;
  } catch (_) {
    log({ event: 'VDSEN_CLOUD_RUN_STOP_ENGAGE_FAILED' });
    return false;
  }
}

function createOperationalExecutorServer(deps = {}) {
  const cfg = { ...readRuntimeConfig(deps.env), ...(deps.config || {}) };
  const clock = typeof deps.clock === 'function' ? deps.clock : Date.now;
  const nowMs = () => {
    const v = clock();
    return typeof v === 'number' ? v : Date.parse(v);
  };
  const log = typeof deps.log === 'function'
    ? deps.log
    : entry => {
      try { console.info(JSON.stringify(entry)); } catch (_) { /* ignore log sink failure */ }
    };

  const runtimeValid = Boolean(
    SHA_RE.test(cfg.expectedRuntimeSha || '') &&
    DPL_RE.test(cfg.expectedDeploymentId || '')
  );
  const runtime = runtimeValid
    ? { sha: cfg.expectedRuntimeSha, deploymentId: cfg.expectedDeploymentId }
    : null;

  let sweepInFlight = false;
  const countLoginAttempt = deps.db ? loginThrottle.createCounter({ db: deps.db, now: nowMs }) : null;

  const verifyOidc = async (token, allowedEmails) => {
    if (!token) throw Object.assign(new Error('OIDC_TOKEN_MISSING'), { statusCode: 401 });
    if (typeof deps.verifyServiceOidcToken !== 'function') {
      throw Object.assign(new Error('OIDC_VERIFIER_UNCONFIGURED'), { statusCode: 503 });
    }
    const claims = await deps.verifyServiceOidcToken(token, {
      expectedAudience: cfg.expectedServiceAudience,
      allowedEmails,
      nowMs: nowMs(),
    });
    return normalizeOidcClaims(claims, {
      expectedAudience: cfg.expectedServiceAudience,
      allowedEmails,
      nowMs: nowMs(),
    });
  };

  const verifyFirebase = async token => {
    if (!token) throw Object.assign(new Error('FIREBASE_TOKEN_MISSING'), { statusCode: 401 });
    if (typeof deps.verifyFirebaseIdToken !== 'function') {
      throw Object.assign(new Error('FIREBASE_VERIFIER_UNCONFIGURED'), { statusCode: 503 });
    }
    const claims = await deps.verifyFirebaseIdToken(token, {
      expectedProjectId: cfg.projectId,
      checkRevoked: cfg.checkFirebaseRevoked === true,
      nowMs: nowMs(),
    });
    return normalizeFirebaseClaims(claims, {
      expectedProjectId: cfg.projectId,
      nowMs: nowMs(),
    });
  };

  const withTimeout = (promiseFactory, timeoutMs) => new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(Object.assign(new Error('EXECUTOR_TIMEOUT'), { statusCode: 504 }));
      }
    }, timeoutMs);
    Promise.resolve()
      .then(promiseFactory)
      .then(val => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(err => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      });
  });

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (urlPath === '/healthz' || urlPath === '/livez' || urlPath === '/v1/health') {
      if (req.method !== 'GET') return jsonReply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return jsonReply(res, 200, {
        ok: true,
        service: 'vdsen-operational-executor',
        enabled: cfg.enabled,
        numericApplyEnabled: cfg.numericApplyEnabled,
        emergencyKill: cfg.emergencyKill,
        runtimeSha: cfg.expectedRuntimeSha,
      });
    }

    if (urlPath === '/readyz') {
      if (req.method !== 'GET') return jsonReply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      if (!cfg.enabled || cfg.emergencyKill || !runtimeValid || !deps.db) {
        return jsonReply(res, 503, { ready: false, reason: 'EXECUTOR_NOT_READY' });
      }
      if (typeof deps.checkReadiness === 'function') {
        try {
          const ready = await deps.checkReadiness(deps.db);
          if (!ready) return jsonReply(res, 503, { ready: false, reason: 'READINESS_CHECK_FAILED' });
        } catch (_) {
          return jsonReply(res, 503, { ready: false, reason: 'READINESS_CHECK_ERROR' });
        }
      }
      return jsonReply(res, 200, {
        ready: true,
        runtimeSha: runtime.sha,
        deploymentId: runtime.deploymentId,
      });
    }

    // T896: counts one phone sign-in attempt for the web, whose identity cannot write Firestore. It takes two keyed
    // hashes and answers yes or no; it reads no account and grants nothing.
    if (urlPath === '/v1/login-attempt') {
      if (req.method !== 'POST') return jsonReply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      if (!cfg.enabled || cfg.emergencyKill || !countLoginAttempt) return jsonReply(res, 503, { error: 'EXECUTOR_DISABLED' });
      try {
        await verifyOidc(extractBearer(req.headers && req.headers.authorization), cfg.allowedCallerServiceAccounts);
        const raw = await readRawBody(req, 512);
        let body;
        try { body = JSON.parse(raw); } catch (_) { return jsonReply(res, 400, { error: 'INVALID_JSON' }); }
        const names = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).sort().join() : '';
        if (names !== 'address,phone' || ![body.address, body.phone].every(k => typeof k === 'string' && loginThrottle.KEY_RE.test(k))) {
          return jsonReply(res, 400, { error: 'REQUEST_INVALID' });
        }
        // T927: sign-ins are the most frequent authenticated traffic, so they are one more chance to persist the STOP of
        // a window that already ended. It runs beside the counter and can only close.
        const [allowed] = await Promise.all([
          withTimeout(() => loginThrottle.countAttempt(countLoginAttempt, body), cfg.requestTimeoutMs),
          // A slow closure never delays a sign-in by more than this, and never fails it.
          withTimeout(() => engageLapsedStop(deps.db, nowMs, log), 1500).catch(() => false),
        ]);
        return jsonReply(res, 200, { ok: true, allowed });
      } catch (err) {
        const statusCode = mapDomainErrorStatus(err);
        log({ event: 'VDSEN_CLOUD_RUN_LOGIN_ATTEMPT_REJECTED', statusCode });
        return jsonReply(res, statusCode, { ok: false, error: 'LOGIN_ATTEMPT_REJECTED' });
      }
    }

    if (urlPath === '/v1/execute') {
      if (req.method !== 'POST') return jsonReply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      if (!cfg.enabled || cfg.emergencyKill) {
        return jsonReply(res, 503, { error: 'EXECUTOR_DISABLED' });
      }
      if (!runtimeValid || !deps.db) {
        return jsonReply(res, 503, { error: 'EXECUTOR_RUNTIME_INVALID' });
      }
      let requestRef = null, verbRef = null;
      try {
        const oidcToken = extractBearer(req.headers && req.headers.authorization);
        const callerIdentity = await verifyOidc(oidcToken, cfg.allowedCallerServiceAccounts);
        const fbToken = String((req.headers && req.headers['x-vdsen-firebase-token']) || '').trim();
        const actorIdentity = await verifyFirebase(fbToken);
        await engageLapsedStop(deps.db, nowMs, log);

        const contentType = String((req.headers && req.headers['content-type']) || '').toLowerCase();
        if (!contentType.includes('application/json')) {
          return jsonReply(res, 415, { error: 'UNSUPPORTED_MEDIA_TYPE' });
        }
        const raw = await readRawBody(req, cfg.maxBodyBytes);
        const expectedDigest = String((req.headers && req.headers['x-vdsen-body-sha256']) || '').trim().toLowerCase();
        if (expectedDigest) {
          const actualDigest = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
          if (actualDigest !== expectedDigest) {
            return jsonReply(res, 400, { error: 'BODY_DIGEST_MISMATCH' });
          }
        }
        let body;
        try {
          body = raw ? JSON.parse(raw) : null;
        } catch (_) {
          return jsonReply(res, 400, { error: 'INVALID_JSON' });
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonReply(res, 400, { error: 'REQUEST_INVALID' });
        }
        if (!ALLOWED_VERBS.includes(body.verb)) {
          return jsonReply(res, 403, { error: 'FORBIDDEN_OPERATION' });
        }
        verbRef = body.verb;
        requestRef = REQUEST_ID.test(String(body.causeRef || '')) ? body.causeRef : null;
        for (const key of FORBIDDEN_OVERRIDE_KEYS) {
          if (Object.hasOwn(body, key)) {
            return jsonReply(res, 400, { error: 'FORBIDDEN_OVERRIDE_KEY', key });
          }
        }
        if (Object.hasOwn(body, 'actorUid') || Object.hasOwn(body, 'idToken')) {
          return jsonReply(res, 400, { error: 'FORBIDDEN_OVERRIDE_KEY' });
        }
        if (body.verb !== 'activate-plan' && Object.hasOwn(body, 'cohortId')) {
          return jsonReply(res, 400, { error: 'FORBIDDEN_OVERRIDE_KEY', key: 'cohortId' });
        }
        if ((body.verb === 'apply-pending' || body.verb === 'consume-pending') && !cfg.numericApplyEnabled) {
          // T1451: the global switch stays OFF. The ONLY exception is the athlete named by an OPEN individual lane (owner-issued permit + lane state, re-verified inside the
          // transaction); every other caller is refused exactly as before.
          let individualOpen = false;
          try { individualOpen = await require('../../api/_individualLane.js').hasLane(deps.db, String(body.clientId || ''), nowMs()); } catch (_) { individualOpen = false; }
          if (!individualOpen) return jsonReply(res, 503, { ok: false, error: 'NUMERIC_APPLY_DISABLED' });
        }

        const isolatedExecute = createIsolatedOperationalExecutor({
          db: deps.db,
          verifyIdToken: async () => actorIdentity,
          runtime,
          clock: nowMs,
          enabled: true,
          log,
        });

        const execResult = await withTimeout(
          () => isolatedExecute({ ...body, idToken: fbToken }),
          cfg.requestTimeoutMs
        );
        log({
          event: 'VDSEN_CLOUD_RUN_EXECUTE',
          verb: body.verb,
          caller: callerIdentity.email,
          runtimeSha: runtime.sha,
          status: 'OK',
          ...executionTrace(body, execResult.result),
          ...evidenceTrace(execResult),
        });
        return jsonReply(res, 200, {
          ok: true,
          verb: execResult.verb,
          runtimeSha: runtime.sha,
          deploymentId: runtime.deploymentId,
          result: execResult.result,
        });
      } catch (err) {
        let statusCode = mapDomainErrorStatus(err);
        let code = err && err.message ? String(err.message).split(/\s+/)[0] : 'EXECUTOR_ERROR';
        if (err && typeof err.code === 'string' && err.code.startsWith('auth/')) {
          if (err.code === 'auth/insufficient-permission') {
            statusCode = 503;
            code = 'FIREBASE_AUTH_UNAVAILABLE';
          } else {
            statusCode = 401;
            code = 'FIREBASE_AUTH_INVALID';
          }
        }
        log({
          event: 'VDSEN_CLOUD_RUN_EXECUTE_REJECTED',
          requestId: requestRef,
          verb: verbRef,
          statusCode,
          code,
        });
        return jsonReply(res, statusCode, { ok: false, error: code });
      }
    }

    if (urlPath === '/v1/sweep') {
      if (req.method !== 'POST') return jsonReply(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      if (!cfg.enabled || cfg.emergencyKill) {
        return jsonReply(res, 503, { error: 'EXECUTOR_DISABLED' });
      }
      if (!runtimeValid || !deps.db) {
        return jsonReply(res, 503, { error: 'EXECUTOR_RUNTIME_INVALID' });
      }
      try {
        const oidcToken = extractBearer(req.headers && req.headers.authorization);
        const schedulerIdentity = await verifyOidc(oidcToken, cfg.allowedSchedulerServiceAccounts);
        if (req.headers && req.headers['x-vdsen-firebase-token']) {
          return jsonReply(res, 400, { error: 'SCHEDULER_HUMAN_TOKEN_FORBIDDEN' });
        }
        await engageLapsedStop(deps.db, nowMs, log);
        const raw = await readRawBody(req, cfg.maxBodyBytes);
        let body = {};
        if (raw && raw.trim()) {
          try {
            body = JSON.parse(raw);
          } catch (_) {
            return jsonReply(res, 400, { error: 'INVALID_JSON' });
          }
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return jsonReply(res, 400, { error: 'REQUEST_INVALID' });
        }
        const forbiddenSweepKeys = [
          'clientIds', 'planIds', 'cohortIds', 'coachId', 'members', 'targets',
          ...FORBIDDEN_OVERRIDE_KEYS,
        ];
        for (const key of forbiddenSweepKeys) {
          if (Object.hasOwn(body, key)) {
            return jsonReply(res, 400, { error: 'SWEEP_ARBITRARY_TARGET_FORBIDDEN', key });
          }
        }
        if (sweepInFlight) {
          return jsonReply(res, 409, { error: 'SWEEP_ALREADY_RUNNING' });
        }
        sweepInFlight = true;
        try {
          const [stopSnap, runtimeSnap] = await Promise.all([
            deps.db.collection('releaseControl').doc('autoCohortRenewalControl').get(),
            deps.db.collection('releaseControl').doc('numericOperationalRuntime').get(),
          ]);
          const stopDoc = stopSnap && stopSnap.exists ? stopSnap.data() : null;
          const rtDoc = runtimeSnap && runtimeSnap.exists ? runtimeSnap.data() : null;
          if (!require('../../api/_stopControl.js').anyCohortReleased(stopDoc, nowMs())) {
            return jsonReply(res, 409, { ok: false, error: 'FLEET_STOPPED' });
          }
          if (!rtDoc || rtDoc.schema !== 'vdsen-operational-runtime-v1' || rtDoc.enabled !== true ||
              rtDoc.readerVersion !== 1 || rtDoc.runtimeSha !== runtime.sha ||
              rtDoc.deploymentId !== runtime.deploymentId) {
            return jsonReply(res, 503, { ok: false, error: 'EXECUTOR_RUNTIME_INVALID' });
          }

          const sweepResult = await withTimeout(
            () => runSweep({
              db: deps.db,
              enabled: true,
              numericApplyEnabled: cfg.numericApplyEnabled,
              operationalAuthority: { enabled: true, runtime },
              clock: () => new Date(nowMs()).toISOString(),
            }),
            cfg.requestTimeoutMs
          );
          log({
            event: 'VDSEN_CLOUD_RUN_SWEEP',
            scheduler: schedulerIdentity.email,
            processed: sweepResult.processed || 0,
            status: sweepResult.status,
          });
          return jsonReply(res, 200, {
            ok: true,
            runtimeSha: runtime.sha,
            deploymentId: runtime.deploymentId,
            sweep: sweepResult,
          });
        } finally {
          sweepInFlight = false;
        }
      } catch (err) {
        const statusCode = mapDomainErrorStatus(err);
        const code = err && err.message ? String(err.message).split(/\s+/)[0] : 'SWEEP_ERROR';
        return jsonReply(res, statusCode, { ok: false, error: code });
      }
    }

    return jsonReply(res, 404, { error: 'NOT_FOUND' });
  });

  return server;
}

if (require.main === module) {
  const admin = require('firebase-admin');
  const cfg = readRuntimeConfig(process.env);
  const app = admin.apps.length ? admin.apps[0] : admin.initializeApp({ projectId: cfg.projectId });
  const db = require('../../api/_retryClosedTransactions.js').retryClosedTransactions(admin.firestore(app));
  const auth = admin.auth(app);

  // Google OIDC verification for Cloud Run caller / Cloud Scheduler tokens
  const verifyGoogleOidc = async (token, { expectedAudience }) => {
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
    if (!res.ok) throw Object.assign(new Error('OIDC_INVALID'), { statusCode: 401 });
    const info = await res.json();
    assert.equal(info.aud, expectedAudience, 'OIDC_AUDIENCE_INVALID');
    return {
      iss: info.iss,
      aud: info.aud,
      exp: Number(info.exp),
      email: info.email,
      email_verified: info.email_verified === true || info.email_verified === 'true',
      sub: info.sub,
    };
  };

  const server = createOperationalExecutorServer({
    db,
    config: cfg,
    verifyServiceOidcToken: verifyGoogleOidc,
    verifyFirebaseIdToken: (token, opts) => auth.verifyIdToken(token, opts?.checkRevoked === true),
    checkReadiness: async firestore => {
      await firestore.collection('releaseControl').doc('numericOperationalRuntime').get();
      return true;
    },
  });

  server.listen(cfg.port, '0.0.0.0', () => {
    // T920: open the database channel while the instance starts, so the first sign-in does not pay for it.
    db.collection('releaseControl').doc('autoCohortRenewalControl').get().catch(() => {});
    console.info(JSON.stringify({
      event: 'VDSEN_CLOUD_RUN_LISTEN',
      port: cfg.port,
      enabled: cfg.enabled,
      emergencyKill: cfg.emergencyKill,
    }));
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = {
  createOperationalExecutorServer,
  mapDomainErrorStatus,
};
