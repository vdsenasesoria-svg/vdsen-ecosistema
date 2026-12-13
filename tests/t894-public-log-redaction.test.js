'use strict';
// T894 — public workflow logs and artifacts never carry client identifiers, and redaction changes no approved byte.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const R = require('../scripts/ci/log-redaction.cjs');
const governance = require('../scripts/pilot/operational-governance.cjs');

// Synthetic identifiers with the real shapes (28-char uid, 20-char auto id).
const UID = 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9J';
const PLAN = 'Qq1Ww2Ee3Rr4Tt5Yy6Uu';
const SHA = '4918d762bb5b2328de5c2d28627ed633b841add5';
const DIGEST = 'a'.repeat(64);
const DPL = 'dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj';
const SA = 'vdsen-release@vdsen-ecosistema.iam.gserviceaccount.com';

test('identifiers are pseudonymized and the evidence stays readable', () => {
  const out = R.redact('clients/' + UID + ' plans/' + PLAN + ' mail a.person@example.com {"displayName": "Persona \\"X\\""} ' + [SHA, DIGEST, DPL, SA].join(' '));
  for (const secret of [UID, PLAN, 'a.person@example.com', 'Persona']) assert.ok(!out.includes(secret), secret);
  for (const kept of [SHA, DIGEST, DPL, SA, '"displayName": "[redacted]"']) assert.ok(out.includes(kept), kept);
  assert.equal(R.redact(UID), R.redact(UID), 'the same record keeps the same pseudonym');
});

test('inputs are masked first and reach the job environment byte for byte', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-redact-'));
  const payload = JSON.stringify({ policyCohorts: [{ cohortId: 'cohort-01', clientIds: [UID] }], planId: PLAN });
  const inputs = { control_payload_json: payload, pilot_uid: 'COHORT:cohort-01', coach_id: UID };
  fs.writeFileSync(path.join(dir, 'event.json'), JSON.stringify({ inputs }));
  const lines = [];
  R.maskInputs({ GITHUB_EVENT_PATH: path.join(dir, 'event.json'), GITHUB_ENV: path.join(dir, 'env') }, (l) => lines.push(l));
  assert.ok(lines.includes('::add-mask::' + UID) && lines.includes('::add-mask::' + PLAN));
  assert.ok(!lines.includes('::add-mask::COHORT:cohort-01'), 'cohort selectors stay readable');
  const written = fs.readFileSync(path.join(dir, 'env'), 'utf8');
  const exported = written.match(/INPUT_CONTROL_PAYLOAD_JSON<<(\w+)\n([\s\S]*?)\n\1\n/)[2];
  assert.equal(exported, payload);
  assert.equal(governance.computeActionPayloadDigest('provision-operational-controls', { controlPayloadJson: exported }),
    governance.computeActionPayloadDigest('provision-operational-controls', { controlPayloadJson: payload }));
});

test('artifacts are redacted, hash-bound custody is left intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-redact-'));
  fs.mkdirSync(path.join(dir, 'custody'));
  fs.writeFileSync(path.join(dir, 'fleet-runtime-prep.json'), JSON.stringify({ pendingPlanAuthorizations: [{ uid: UID }], runtimeSha: SHA }));
  fs.writeFileSync(path.join(dir, 'custody', 'precommit.json'), UID);
  assert.equal(R.redactArtifacts(dir), 1);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'fleet-runtime-prep.json'), 'utf8'));
  assert.equal(report.runtimeSha, SHA);
  assert.ok(!JSON.stringify(report).includes(UID));
  assert.equal(fs.readFileSync(path.join(dir, 'custody', 'precommit.json'), 'utf8'), UID);
});

test('step shell redacts errors and keeps the exit status', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdsen-redact-'));
  const step = path.join(dir, 'step.sh');
  fs.writeFileSync(step, 'node -e "throw new Error(\'clients/' + UID + '\')"\necho not-reached\n');
  const run = spawnSync('bash', [path.join(__dirname, '../scripts/ci/redacted-shell.sh'), step], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.ok(!(run.stdout + run.stderr).includes(UID));
  assert.ok(run.stdout.includes('Error: clients/id#') && !run.stdout.includes('not-reached'));
});

test('the protected workflow masks before any step can print an identifier', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/vdsen-numeric-pilot.yml'), 'utf8').replace(/\r\n/g, '\n');
  for (const [name, input] of Object.entries(R.INPUT_ENV)) assert.ok(!workflow.includes(name + ': ${{ inputs.' + input), name);
  assert.ok(workflow.includes('shell: bash scripts/ci/redacted-shell.sh {0}'));
  assert.ok(workflow.indexOf('log-redaction.cjs mask') < workflow.indexOf('invocation(process.env'));
  assert.ok(workflow.indexOf('log-redaction.cjs artifacts') < workflow.indexOf('- name: Upload evidence artifact'));
  assert.ok(workflow.includes("steps.redact.outcome == 'success'"));
});
