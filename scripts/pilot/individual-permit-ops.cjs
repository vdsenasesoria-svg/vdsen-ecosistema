#!/usr/bin/env node
'use strict';
// T1431c: PROTECTED CHANNEL for issuing ONE individual numeric permit. It is meant to run ONLY inside the protected release lane (GitHub Environment "Production", OIDC),
// never from a browser and never from an ordinary HTTP route. This file does not publish itself and nothing wires it to production yet: the workflow action that calls it
// needs its own explicit authorization per version.
//   - The request (who, which exercise, which limits) comes from ONE Production environment SECRET (masked by GitHub), never from workflow inputs or logs (this repository is public).
//   - Every identity/binding (plan revision, content hash, STOP epoch, cohort generation, runtime) is read from the LIVE documents by issuePermit() in the same transaction.
//   - First-pilot caps: ONE exercise, ONE application, LOAD only, and the load contract (what the logged number means) must be declared.
//   - The receipt contains only hashes and counts: no uid, no client name.
const crypto = require('node:crypto');
const P = require('../../api/_individualPermit.js');
const L = require('../../api/_individualLane.js');   // T1451: ventana por UID fuera de cohorte; no lee ni toca ninguna cohorte
const M = require('../../api/_standingMandate.js');   // T1466: mandato permanente (atletas del propio Coach; T1489: tambien todo el padron)

const FIRST_PILOT_CAPS = Object.freeze({ maxPids: 1, maxApplications: 1, adjustmentTypes: ['LOAD'] });
const MANDATE_KINDS = Object.freeze(['STANDING_MANDATE', 'MANDATE_RESTAMP', 'MANDATE_REVOKE']);
// T1489: the whole roster of the Coach. No athlete travels in the request, so only the kind is accepted.
const ROSTER_KINDS = Object.freeze(['MANDATE_ROSTER', 'MANDATE_ROSTER_RESTAMP']);
// T1492: the Coach's switch for athletes registered from now on. No athlete and no limit travels either.
const RULE_KINDS = Object.freeze(['NEW_CLIENT_RULE_ON', 'NEW_CLIENT_RULE_OFF']);
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 12);

function validateRequest(req) {
  const bad = (c) => { throw new Error('PERMIT_REQUEST_' + c); };
  if (!req || typeof req !== 'object') bad('MISSING');
  if (typeof req.clientId !== 'string' || !req.clientId) bad('CLIENT');
  if (!Array.isArray(req.pids) || req.pids.length !== FIRST_PILOT_CAPS.maxPids) bad('ONE_EXERCISE_ONLY');
  if (req.maxApplications !== FIRST_PILOT_CAPS.maxApplications) bad('ONE_APPLICATION_ONLY');
  if (!Array.isArray(req.adjustmentTypes) || req.adjustmentTypes.length !== 1 || req.adjustmentTypes[0] !== 'LOAD') bad('LOAD_ONLY');
  if (!req.requiredLoadContract) bad('LOAD_CONTRACT_REQUIRED');
  if (req.requireRepresentable !== true) bad('REPRESENTABLE_REQUIRED');
  return req;
}

// deps: { db, env, clock }. Returns a sanitized receipt.
async function issue({ db, env, clock = Date.now }) {
  if (env.VDSEN_PERMIT_CHANNEL !== 'protected-lane') throw new Error('PERMIT_CHANNEL_NOT_PROTECTED');
  if (env.GITHUB_ACTIONS !== 'true' && env.VDSEN_PERMIT_TEST !== 'true') throw new Error('PERMIT_CHANNEL_NOT_IN_LANE');
  let request; try { request = JSON.parse(env.PERMIT_REQUEST_JSON || ''); } catch (_) { throw new Error('PERMIT_REQUEST_UNREADABLE'); }
  const kind = request && request.kind;
  const roster = ROSTER_KINDS.includes(kind), rule = RULE_KINDS.includes(kind);
  if (kind !== undefined && !roster && !rule && !MANDATE_KINDS.includes(kind)) throw new Error('PERMIT_REQUEST_KIND');
  if (kind === undefined) validateRequest(request);
  else if (roster || rule) { if (Object.keys(request).length !== 1) throw new Error('PERMIT_REQUEST_MANDATE_FIELDS'); }
  else if (typeof request.clientId !== 'string' || !request.clientId || Object.keys(request).some((k) => k !== 'kind' && k !== 'clientId')) throw new Error('PERMIT_REQUEST_MANDATE_FIELDS');   // limits are fixed in code
  const sha1 = env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA, dep = env.VERCEL_DEPLOYMENT_ID;
  if (!/^[0-9a-f]{40}$/.test(sha1 || '') || !dep) throw new Error('PERMIT_RUNTIME_UNBOUND');
  const coachId = env.PERMIT_COACH_ID || env.INPUT_COACH, runtime = { sha: sha1, deploymentId: dep };
  if (roster) {
    const done = await M.rosterMandates({ db, coachId, runtime, restampOnly: kind === 'MANDATE_ROSTER_RESTAMP', clock });
    return { status: done.status, runtime: sha(sha1) };   // no athlete counts in a public log
  }
  if (rule) {
    const done = await M.setNewClientRule({ db, coachId, runtime, on: kind === 'NEW_CLIENT_RULE_ON', clock });
    return { status: done.status, runtime: sha(sha1) };
  }
  if (kind !== undefined) {
    const input = { db, coachId, clientId: request.clientId, runtime, clock };
    const done = kind === 'STANDING_MANDATE' ? await M.issueMandate(input) : kind === 'MANDATE_RESTAMP' ? await M.restampMandate(input) : await P.revokePermit(input);
    return { status: done.status, mandate: sha(P.permitId(request.clientId)), runtime: sha(sha1), ...(done.stopEpoch === undefined ? {} : { stopEpoch: done.stopEpoch }) };
  }
  const out = await L.issueIndividual({ db, coachId, request, runtime, clock });
  return { status: out.status, permit: sha(out.permitId), validityHours: Math.round((Date.parse(request.expiresAt) - Date.parse(request.startsAt)) / 3600000), exercises: request.pids.length,
    maxApplications: request.maxApplications, contract: request.requiredLoadContract, runtime: sha(sha1), stopEpoch: out.stopEpoch, lane: 'INDIVIDUAL' };
}

async function main() {
  // Protected lane: the short-lived Workload Identity access token (never a key file). Local rehearsal against the emulator uses the same driver.
  const db = require('./firestore-rest-protected-db.cjs').create(process.env);
  const receipt = await issue({ db, env: process.env });
  console.log(JSON.stringify(receipt));
}
module.exports = { issue, validateRequest, FIRST_PILOT_CAPS };
if (require.main === module) main().catch((e) => { console.error('FAILED ' + String(e && e.message || e).split('\n')[0].slice(0, 80)); process.exit(1); });
