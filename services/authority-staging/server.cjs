'use strict';
// T906: isolated staging entry point for the authority model. It is not part of the executor image and cannot serve the
// production project. Evaluation only: there is no route that reserves or applies anything.
const http = require('node:http');
const A = require('../../scripts/pilot/authority-grant.cjs');

const PRODUCTION_PROJECT = 'vdsen-ecosistema';
const COLLECTION = 'authorityStaging';

function configuration(env) {
  const project = String(env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || '');
  const isolated = project.startsWith('demo-') || (project !== PRODUCTION_PROJECT && /(^|-)staging(-|$)/.test(project));
  if (!isolated) throw new Error('AUTHORITY_STAGING_NOT_ISOLATED');
  return { project, enabled: env.VDSEN_AUTHORITY_STAGING === 'true', macKey: String(env.VDSEN_AUTHORITY_LEDGER_KEY || '') };
}

// verifyIdentity(authorizationHeader) resolves to { identityKey } from a verified token, or null.
function createServer({ env, db, verifyIdentity, clock, log, trustedAnchor }) {
  const config = configuration(env);
  const ledger = config.enabled ? A.createLedger({ store: A.firestoreStore(db, COLLECTION), clock, macKey: config.macKey, trustedAnchor }) : null;
  const reply = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  return http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/authority/evaluate') return reply(res, 404, { error: 'NOT_FOUND' });
    if (!ledger) return reply(res, 503, { error: 'AUTHORITY_STAGING_DISABLED' });
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= 16384) chunks.push(c); });
    req.on('end', async () => {
      try {
        const principal = await verifyIdentity(String(req.headers.authorization || ''));
        if (!principal) return reply(res, 401, { error: 'UNAUTHENTICATED' });
        if (size > 16384) return reply(res, 413, { error: 'TOO_LARGE' });
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { return reply(res, 400, { error: 'BAD_JSON' }); }
        const decision = await ledger.evaluate(body, principal);
        // The anchor goes to the log, which the database writer cannot rewrite.
        if (log) log(JSON.stringify({ event: 'authority_anchor', anchor: await ledger.anchor() }));
        return reply(res, 200, { ok: true, allow: decision.allow, mode: decision.mode, reasons: decision.reasons, replay: !!decision.replay });
      } catch (e) {
        return reply(res, 503, { error: e && e.message === 'LEDGER_COMPROMISED' ? 'LEDGER_COMPROMISED' : 'UNAVAILABLE' });
      }
    });
  });
}

module.exports = { createServer, configuration, COLLECTION };
