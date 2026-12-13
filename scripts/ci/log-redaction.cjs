'use strict';
// T894 — the protected workflow runs in a PUBLIC repository: its logs and artifacts must not carry client identifiers.
// This only changes what is PRINTED and UPLOADED. Inputs, approval digests, Firestore reads and writes are untouched.
// It lives outside scripts/pilot on purpose: it is not part of the executor image.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

// Firebase Auth uids are 28 base62 characters; Firestore auto ids are 20 with mixed case and digits.
// SHAs and digests are longer runs and Vercel ids keep their prefix, so evidence stays readable.
const UID = /(?<![A-Za-z0-9])(?<!dpl_)(?<!prj_)(?<!team_)[A-Za-z0-9]{28}(?![A-Za-z0-9])/g;
const AUTO_ID = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{0,19}[a-z])(?=[A-Za-z0-9]{0,19}[A-Z])(?=[A-Za-z0-9]{0,19}[0-9])[A-Za-z0-9]{20}(?![A-Za-z0-9])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*gserviceaccount\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const NAME_KEYS = ['displayName', 'clientName', 'email'];
const NAME_FIELD = new RegExp('("(?:' + NAME_KEYS.join('|') + ')"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"', 'g');

// Stable pseudonym: two lines about the same record can still be correlated.
const alias = (id) => 'id#' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 8);
const redact = (text) => String(text).replace(NAME_FIELD, '$1"[redacted]"').replace(EMAIL, '[email]').replace(UID, alias).replace(AUTO_ID, alias);

// Inputs that may name a client. They reach the job environment only after being masked.
const INPUT_ENV = { INPUT_UID: 'pilot_uid', INPUT_PLAN: 'plan_id', INPUT_COACH: 'coach_id', INPUT_PID: 'prescription_exercise_id', INPUT_CONTROL_PAYLOAD_JSON: 'control_payload_json' };

function identifiers(inputs) {
  const found = new Set();
  for (const value of Object.values(inputs || {})) {
    const text = String(value ?? '');
    for (const pattern of [UID, AUTO_ID, EMAIL]) for (const match of text.match(pattern) || []) found.add(match);
    for (const match of text.matchAll(NAME_FIELD)) found.add(match[0].slice(match[1].length + 1, -1));
  }
  for (const key of ['pilot_uid', 'plan_id', 'coach_id', 'prescription_exercise_id']) {
    const value = String(inputs?.[key] ?? '');
    if (value.length >= 6 && !/^(FLEET|COHORT):/.test(value)) found.add(value);
  }
  return [...found].filter(Boolean);
}

function maskInputs(env, write = (line) => process.stdout.write(line + '\n')) {
  const inputs = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).inputs || {};
  for (const id of identifiers(inputs)) write('::add-mask::' + id.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A'));
  let out = '';
  for (const [name, input] of Object.entries(INPUT_ENV)) {
    const value = String(inputs[input] ?? '');
    const delimiter = 'vdsen_' + crypto.randomBytes(16).toString('hex');
    out += name + '<<' + delimiter + '\n' + value + '\n' + delimiter + '\n';
  }
  fs.appendFileSync(env.GITHUB_ENV, out);
}

// custody/ and encrypted/ are hash-bound or already ciphertext: rewriting them would break their verification.
function redactArtifacts(dir) {
  if (!fs.existsSync(dir)) return 0;
  let changed = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'custody' || entry.name === 'encrypted') continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { changed += redactArtifacts(file); continue; }
    const before = fs.readFileSync(file, 'utf8');
    const after = redact(before);
    if (after !== before) { fs.writeFileSync(file, after); changed += 1; }
  }
  return changed;
}

function stream(input, output) {
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  // Mask registrations must reach the runner intact; it never echoes them.
  lines.on('line', (line) => output.write((line.startsWith('::add-mask::') ? line : redact(line)) + '\n'));
}

if (require.main === module) {
  const [command, argument] = process.argv.slice(2);
  if (command === 'mask') maskInputs(process.env);
  else if (command === 'stream') stream(process.stdin, process.stdout);
  else if (command === 'artifacts' && argument) console.log('REDACTED_FILES=' + redactArtifacts(argument));
  else { console.error('LOG_REDACTION_USAGE'); process.exit(2); }
}

module.exports = { redact, identifiers, maskInputs, redactArtifacts, INPUT_ENV };
