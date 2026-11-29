'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const stubDir = path.join(root, 'scripts/image-upload-e2e/stubs');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const barriers = moduleUrl(fs.readFileSync(path.join(stubDir, 'barriers.js'), 'utf8'));
async function loadStub(name) {
  const source = fs.readFileSync(path.join(stubDir, name), 'utf8');
  return import(moduleUrl(source.replace("'./barriers.js'", JSON.stringify(barriers))));
}

test('image harness exports every Firebase binding imported by the real Coach page', async () => {
  const coach = fs.readFileSync(path.join(root, 'vdsen-coach.html'), 'utf8');
  const imports = [...coach.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\/(firebase-[^"']+\.js)["']/g)];
  assert.ok(imports.length >= 3, 'Firebase import inventory must not be empty');
  for (const [, bindings, file] of imports) {
    const namespace = await loadStub(file);
    for (const binding of bindings.split(',')) {
      const name = binding.trim().split(/\s+as\s+/)[0];
      assert.ok(Object.hasOwn(namespace, name), `${file} is missing the Coach import ${name}`);
    }
  }
});

test('image fixture refuses batch writes outside its supported scope', async () => {
  const { writeBatch } = await loadStub('firebase-firestore.js');
  assert.throws(() => writeBatch(), /outside the image-upload harness/);
});
