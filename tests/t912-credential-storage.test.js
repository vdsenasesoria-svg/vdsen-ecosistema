'use strict';
// T912: no code path of the applications or their servers writes a password into the database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sources = ['vdsen-coach.html', 'vdsen-cliente.html',
  ...['api', 'assets', 'services', 'scripts'].flatMap(function walk(dir) {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
      const file = dir + '/' + entry.name;
      if (entry.isDirectory()) return walk(file);
      return /\.(js|cjs|mjs)$/.test(entry.name) && !/\.test\.js$/.test(entry.name) && !/(e2e|staging)/.test(file) ? [file] : [];
    });
  })];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('CR01 nothing names a stored temporary password', () => {
  assert.ok(sources.length > 50);
  for (const file of sources) assert.ok(!/temp_?password|claveTemporal|passwordTemporal/i.test(read(file)), file);
});

test('CR02 no database write carries a password field', () => {
  const write = /\b(setDoc|updateDoc|addDoc|batch\.set|batch\.update|tx\.set|tx\.update|tx\.create)\s*\(([\s\S]{0,400}?)\);/g;
  for (const file of sources) {
    for (const match of read(file).matchAll(write)) {
      assert.ok(!/(^|[{,]\s*)["']?(password|passwd|contrasena|pass|pwd)["']?\s*[:,}]/i.test(match[2]), file + ': ' + match[0].slice(0, 120));
    }
  }
});

test('CR03 the message to the athlete never pre-fills a password, and the export drops any that exists', () => {
  assert.match(read('vdsen-coach.html'), /const savedPass = '';/);
  const security = require('../assets/client-export/security.js');
  const clean = security.sanitize({ tempPassword: 'x', nested: { contrasena: 'y', name: 'n' } });
  assert.ok(!JSON.stringify(clean).includes('"x"') && !JSON.stringify(clean).includes('"y"'));
});

test('CR04 the rules refuse the field from any signed-in writer', () => {
  const rules = read('firestore.rules');
  assert.equal(rules.match(/noStoredPassword\(\)/g).length, 3, 'defined once, required on create and on the coach update');
});
