#!/usr/bin/env node
'use strict';
// T1431c: PROTECTED CHANNEL for issuing ONE individual numeric permit. It is meant to run ONLY inside the protected release lane (GitHub Environment "Production", OIDC),
// never from a browser and never from an ordinary HTTP route. This file does not publish itself and nothing wires it to production yet: the workflow action that calls it
// needs its own explicit authorization per version.
//   - The request (who, which exercise, which limits) comes from ONE protected variable, never from workflow inputs or logs (this repository is public).
//   - Every identity/binding (plan revision, content hash, STOP epoch, cohort generation, runtime) is read from the LIVE documents by issuePermit() in the same transaction.
//   - First-pilot caps: ONE exercise, ONE application, LOAD only, and the load contract (what the logged number means) must be declared.
//   - The receipt contains only hashes and counts: no uid, no client name.
const crypto = require('node:crypto');
const P = require('../../api/_individualPermit.js');

const FIRST_PILOT_CAPS = Object.freeze({ maxPids: 1, maxApplications: 1, adjustmentTypes: ['LOAD'] });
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
  validateRequest(request);
  const sha1 = env.VDSEN_NUMERIC_PILOT_RUNTIME_SHA, dep = env.VERCEL_DEPLOYMENT_ID;
  if (!/^[0-9a-f]{40}$/.test(sha1 || '') || !dep) throw new Error('PERMIT_RUNTIME_UNBOUND');
  const out = await P.issuePermit({ db, coachId: env.PERMIT_COACH_ID, cohortId: env.PERMIT_COHORT_ID, request, runtime: { sha: sha1, deploymentId: dep }, clock });
  return { status: out.status, permit: sha(out.permitId), validityHours: Math.round((Date.parse(request.expiresAt) - Date.parse(request.startsAt)) / 3600000), exercises: request.pids.length,
    maxApplications: request.maxApplications, contract: request.requiredLoadContract, runtime: sha(sha1) };
}

async function main() {
  const admin = require('firebase-admin');
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.applicationDefault(), projectId: process.env.FIREBASE_PROJECT_ID });
  const receipt = await issue({ db: admin.firestore(), env: process.env });
  console.log(JSON.stringify(receipt));
}
module.exports = { issue, validateRequest, FIRST_PILOT_CAPS };
if (require.main === module) main().catch((e) => { console.error('FAILED ' + String(e && e.message || e).split('\n')[0].slice(0, 80)); process.exit(1); });
