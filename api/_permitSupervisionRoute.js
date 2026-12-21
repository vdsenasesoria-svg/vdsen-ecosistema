'use strict';
// T1431c: the part of the individual-permit channel that may exist in ANY environment because it can only REDUCE or READ authority:
//   op 'status' (read-only summary for the owner) and op 'revoke' (the owner withdraws a permit).
// ISSUING a permit never goes through this route: in production it is a protected-lane action (see scripts/pilot/individual-permit-ops.cjs); in the isolated staging
// project it keeps its own gated route. Any other op answers 404 here, exactly as if the route did not exist. The actor is ALWAYS the verified Coach uid.
function createPermitSupervisionRoutes({ db, verifyIdToken, clock = Date.now, executorClient = null } = {}) {
  const failure = (e) => String(e && e.message || e).split('\n')[0].slice(0, 60);
  return {
    enabled: (!!db || !!executorClient) && typeof verifyIdToken === 'function',
    async handle(req, res) {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      if (!this.enabled || (body.op !== 'status' && body.op !== 'revoke')) return res.status(404).json({ error: 'NOT_FOUND' });
      const header = req.headers && req.headers.authorization, m = typeof header === 'string' && /^Bearer\s+(\S+)$/.exec(header.trim());
      if (!m) return res.status(401).json({ error: 'AUTH_MISSING' });
      let identity;
      try { identity = await verifyIdToken(m[1]); } catch (_) { return res.status(401).json({ error: 'AUTH_INVALID' }); }
      if (!identity || typeof identity.uid !== 'string') return res.status(401).json({ error: 'AUTH_INVALID' });
      const P = require('./_individualPermit.js'), clientId = String(body.clientId || '');
      try {
        // T1451: where the web identity cannot write (production), the executor does both reads and revocations with the Coach's own verified token; it re-verifies the actor itself.
        if (executorClient) {
          const ex = await executorClient.execute({ verb: body.op === 'revoke' ? 'individual-permit-revoke' : 'individual-permit-status', firebaseIdToken: m[1], payload: { clientId } });
          if (!ex.confirmed) return res.status(ex.status === 401 ? 401 : 409).json({ error: 'PERMIT_REJECTED', code: String(ex.code || 'EXECUTOR_UNAVAILABLE').slice(0, 60) });
          return res.status(200).json(ex.result);
        }
        if (body.op === 'revoke') return res.status(200).json(await P.revokePermit({ db, coachId: identity.uid, clientId, clock }));
        return res.status(200).json(await P.supervisionStatus({ db, coachId: identity.uid, clientId, clock }));
      } catch (e) { return res.status(409).json({ error: 'PERMIT_REJECTED', code: failure(e) }); }
    },
  };
}
module.exports = { createPermitSupervisionRoutes };
