'use strict';
// This repository is public. No client identifier or personal address may be committed to it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('../api/_numericPilotContract.js');

const ROOT = path.join(__dirname, '..');
const UID_SHAPE = /(?<![A-Za-z0-9_\-/+=.])[A-Za-z0-9]{28}(?![A-Za-z0-9_\-/+=])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Invented values only. The owner's own pilot uid is configuration of the numeric contract, not a client's.
const SYNTHETIC_UID = /^(synthetic|unconfirmedClientUid|validate|finalize)/;
const SYNTHETIC_FILES = new Set(['tests/t584-ayrton-canary-script.test.js', 'tests/t894-public-log-redaction.test.js', 'tests/t894-public-repo-privacy.test.js']);
const STAGING_EMULATOR_EVIDENCE = 'docs/t599r-evidence/';
const SAFE_DOMAIN = /(\.invalid|\.test|\.local|\.iam\.gserviceaccount\.com|^(example\.com|test\.com|email\.com|ejemplo\.com|b\.com|x\.com|demo\.local|anthropic\.com|users\.noreply\.github\.com))$/;
const SAFE_ADDRESS = new Set(['someone@gmail.com']);

function exposures(file, text) {
  const found = [];
  if (!SYNTHETIC_FILES.has(file) && !file.startsWith(STAGING_EMULATOR_EVIDENCE)) {
    for (const token of text.match(UID_SHAPE) || []) {
      if (/[a-z]/.test(token) && /[A-Z]/.test(token) && /[0-9]/.test(token) && token !== C.UID && !SYNTHETIC_UID.test(token)) found.push('uid-shaped value');
    }
  }
  for (const address of text.match(EMAIL) || []) {
    const lower = address.toLowerCase();
    if (!SAFE_ADDRESS.has(lower) && !SAFE_DOMAIN.test(lower.split('@')[1])) found.push('email address');
  }
  return [...new Set(found)];
}

test('tracked files carry no client uid or personal email address', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 16 * 1024 * 1024 }).toString().split('\0').filter(Boolean);
  const hits = [];
  for (const file of tracked) {
    let text;
    try { text = fs.readFileSync(path.join(ROOT, file), 'utf8'); } catch (_) { continue; }
    if (text.includes('\0')) continue;
    const found = exposures(file, text);
    // The message names the file only: a failure must not republish what it found.
    if (found.length) hits.push(file + ' (' + found.join(', ') + ')');
  }
  assert.deepEqual(hits, []);
});

test('the guard recognises a uid-shaped value and a personal address', () => {
  const uid = ['Qw3rTy7UiOp9', 'AsDf5GhJk1LzXcVb'].join('');
  assert.deepEqual(exposures('docs/sample.md', 'cliente ' + uid), ['uid-shaped value']);
  assert.deepEqual(exposures('docs/sample.md', ['persona', 'correo.es'].join('@')), ['email address']);
  assert.deepEqual(exposures('docs/sample.md', 'ana@example.com synthetic000000000000000000a1'), []);
});
