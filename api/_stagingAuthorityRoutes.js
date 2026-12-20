'use strict';
// T1137–T1144: the two new authority routes (activation intent + evidence sweep hook), reachable ONLY in the isolated staging project.
// Technically inert anywhere else: the gate needs BOTH an explicit flag AND the Firebase project the Admin app is ACTUALLY bound to being the staging project.
// A production configuration (project vdsen-ecosistema, or any other) can never open it, whatever environment variables say. When closed, routes answer 404 as if absent.
const STAGING_PROJECT = 'vdsen-ecosistema-staging';

function stagingAuthorityGate({ env, appProjectId } = {}) {
  env = env || {};
  if (env.VDSEN_STAGING_AUTHORITY_ROUTES !== 'true') return { enabled: false, reason: 'FLAG_OFF' };
  if (appProjectId !== STAGING_PROJECT) return { enabled: false, reason: 'NOT_STAGING_PROJECT' };
  if (env.FIREBASE_PROJECT_ID && env.FIREBASE_PROJECT_ID !== STAGING_PROJECT) return { enabled: false, reason: 'ENV_PROJECT_MISMATCH' };
  return { enabled: true, reason: 'STAGING' };
}

function createStagingAuthorityRoutes({ db, verifyIdToken, runtime, clock = Date.now, gate }) {
  const enabled = !!(gate && gate.enabled === true) && !!db;
  const Intent = () => require('../scripts/pilot/activation-intent.cjs');
  const failure = (e) => String(e && e.message || e).split('\n')[0].slice(0, 60);
  return {
    enabled,
    // POST ?action=activation-intent  { op: 'record' | 'revoke', cohortId, activation | intentId }  Authorization: Bearer <Coach ID token>
    async handleIntent(req, res) {
      if (!enabled) return res.status(404).json({ error: 'NOT_FOUND' });
      const header = req.headers && req.headers.authorization, m = typeof header === 'string' && /^Bearer\s+(\S+)$/.exec(header.trim());
      if (!m) return res.status(401).json({ error: 'AUTH_MISSING' });
      let identity;
      try { identity = await verifyIdToken(m[1]); } catch (_) { return res.status(401).json({ error: 'AUTH_INVALID' }); }
      if (!identity || typeof identity.uid !== 'string') return res.status(401).json({ error: 'AUTH_INVALID' });
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      try {
        // The actor is ALWAYS the verified uid. Nothing in the body can name another Coach; a client account has no policy and is rejected by the module.
        if (body.op === 'revoke') return res.status(200).json(await Intent().revokeActivationIntent({ db, verifyIdToken, idToken: m[1], coachId: identity.uid, intentId: String(body.intentId || ''), clock }));
        if (body.op === 'record') return res.status(200).json(await Intent().recordActivationIntent({ db, verifyIdToken, idToken: m[1], coachId: identity.uid, cohortId: body.cohortId, activation: body.activation, runtime, clock }));
        return res.status(400).json({ error: 'OP_INVALID' });
      } catch (e) { return res.status(409).json({ error: 'INTENT_REJECTED', code: failure(e) }); }
    },
    // POST { op: 'issue' | 'revoke', cohortId, request | clientId }  Authorization: Bearer <Coach ID token>.  T1340: the individual numeric permit (an extra requirement; see _individualPermit.js).
    async handlePermit(req, res) {
      if (!enabled) return res.status(404).json({ error: 'NOT_FOUND' });
      const header = req.headers && req.headers.authorization, m = typeof header === 'string' && /^Bearer\s+(\S+)$/.exec(header.trim());
      if (!m) return res.status(401).json({ error: 'AUTH_MISSING' });
      let identity;
      try { identity = await verifyIdToken(m[1]); } catch (_) { return res.status(401).json({ error: 'AUTH_INVALID' }); }
      if (!identity || typeof identity.uid !== 'string') return res.status(401).json({ error: 'AUTH_INVALID' });
      const body = req.body && typeof req.body === 'object' ? req.body : {}, P = require('./_individualPermit.js');
      try {
        if (body.op === 'issue') return res.status(200).json(await P.issuePermit({ db, coachId: identity.uid, cohortId: body.cohortId, request: body.request, runtime, clock }));
        if (body.op === 'revoke') return res.status(200).json(await P.revokePermit({ db, coachId: identity.uid, clientId: String(body.clientId || ''), clock }));
        if (body.op === 'status') return res.status(200).json(await P.supervisionStatus({ db, coachId: identity.uid, clientId: String(body.clientId || ''), clock }));
        return res.status(400).json({ error: 'OP_INVALID' });
      } catch (e) { return res.status(409).json({ error: 'PERMIT_REJECTED', code: failure(e) }); }
    },
    // Runs inside the already-authenticated scheduled sweep (cron secret), before it evaluates evidence. Counts only.
    async beforeSweep() {
      if (!enabled) return null;
      try {
        const r = await Intent().consumePendingIntents({ db, runtime, clock });
        // Counts and enumerated reason codes only (never a uid, plan or path): enough to tell WHY an intent is still waiting.
        const reasons = {};
        for (const x of r.results) { const code = /^[A-Z0-9_:]{3,80}$/.test(String(x.reason || x.status)) ? String(x.reason || x.status) : 'OTHER'; reasons[code] = (reasons[code] || 0) + 1; }
        return { intents: r.results.length, activated: r.results.filter((x) => x.status === 'ACTIVATED').length, reasons };
      }
      catch (e) { return { intents: 0, error: failure(e) }; }
    },
  };
}

module.exports = { stagingAuthorityGate, createStagingAuthorityRoutes, STAGING_PROJECT };
