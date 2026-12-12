'use strict';
// T894 línea A — gobernanza y digest de shorten-cohort-window-operational (sin Firestore).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../scripts/pilot/operational-governance.cjs');

const H = c => c.repeat(64), SHA = c => c.repeat(40);
const payload = (o = {}) => JSON.stringify({ deploymentId: 'dpl_GccSiVTgaH19tcyFn1diLs5ZhSqj', inventoryDigest: H('a'), productionRuntimeSha: SHA('b'),
  stopEpoch: 2, windowsDigest: H('c'), windowKind: 'TEMPORARY', envelopeStartsAt: '2026-12-05T00:00:00Z', envelopeExpiresAt: '2027-01-04T00:00:00Z', ...o });
const base = (o = {}) => ({ pilotUid: 'COHORT:cohort-02', generation: 11, coachId: 'coach-uid-0001', operationId: 'v2-op-prev',
  migrationId: 'shorten-op-2', workflowSha: SHA('d'), startsAt: '2026-12-13T15:00:00Z', expiresAt: '2026-12-13T17:00:00Z',
  controlPayloadJson: payload(), ...o });
const dig = o => G.computeShortenWindowDigest(base(o));

test('el digest es determinista y de 64 hex', () => { assert.match(dig(), /^[a-f0-9]{64}$/); assert.equal(dig(), dig()); });

const CHANGES = {
  coachId: { coachId: 'coach-uid-0002' }, cohort: { pilotUid: 'COHORT:cohort-01' }, operationId: { operationId: 'v2-op-other' },
  authorizationId: { migrationId: 'shorten-op-3' }, generation: { generation: 12 }, workflowSha: { workflowSha: SHA('e') },
  startsAt: { startsAt: '2026-12-13T15:00:01Z' }, expiresAt: { expiresAt: '2026-12-13T17:00:01Z' },
  stopEpoch: { controlPayloadJson: payload({ stopEpoch: 3 }) }, runtime: { controlPayloadJson: payload({ productionRuntimeSha: SHA('f') }) },
  deployment: { controlPayloadJson: payload({ deploymentId: 'dpl_Other1' }) }, inventory: { controlPayloadJson: payload({ inventoryDigest: H('9') }) },
  windows: { controlPayloadJson: payload({ windowsDigest: H('8') }) },
  windowKind: { controlPayloadJson: payload({ windowKind: 'RESTORE' }) },
  envelopeStartsAt: { controlPayloadJson: payload({ envelopeStartsAt: '2026-12-05T00:00:01Z' }) },
  envelopeExpiresAt: { controlPayloadJson: payload({ envelopeExpiresAt: '2027-01-05T00:00:00Z' }) },
};
for (const [name, change] of Object.entries(CHANGES)) {
  test('cambiar ' + name + ' invalida el digest', () => assert.notEqual(dig(change), dig()));
}

test('payload estricto: claves extra, faltantes, tipos y JSON inválido se rechazan', () => {
  for (const bad of ['{}', 'no-json', JSON.stringify({ ...JSON.parse(payload()), extra: 1 }), payload({ stopEpoch: '2' }), payload({ inventoryDigest: 'xyz' }),
    payload({ deploymentId: 'notdpl' }), payload({ productionRuntimeSha: 'abc' })]) {
    assert.throws(() => dig({ controlPayloadJson: bad }), /SHORTEN_PAYLOAD_INVALID/);
  }
});

test('fechas: formato canónico por segundo, inicio < expiración', () => {
  for (const [s, e] of [['2026-12-13T15:00:00.000Z', '2026-12-13T17:00:00Z'], ['2026-12-13T17:00:00Z', '2026-12-13T15:00:00Z'], ['2026-12-13T15:00:00Z', '2026-12-13T15:00:00Z'], ['', '']]) {
    assert.throws(() => dig({ startsAt: s, expiresAt: e }), /SHORTEN_WINDOW_DATES_INVALID/);
  }
});

test('alcance: solo COHORT:cohort-NN con generación explícita', () => {
  assert.throws(() => dig({ pilotUid: 'some-uid' }));
  assert.throws(() => dig({ generation: undefined, targetGeneration: undefined }));
});

test('compatibilidad: digests históricos (vectores medidos con el código previo a T894) NO cambiaron y no usan el dominio nuevo', () => {
  const in1 = { pilotUid: 'COHORT:cohort-02', operationId: 'op-a', migrationId: 'mig-a', generation: 7, controlPayloadJson: '' };
  assert.equal(G.computeActionPayloadDigest('align-closed-cohort', in1), 'c85e0316c5a1a5b309ecb494b1aa9c03d0ae9a63155564273f090d3c5519d692');
  assert.equal(G.computeActionPayloadDigest('migrate-cohort-operational', in1), '3c476abca48ba0272c6a2961fbbfb85013e378a736cb3b8787be6538baa3acf1');
  assert.equal(G.computeActionPayloadDigest('rollback-cohort-operational', in1), '65de14f4dfc40ea6ea10b01c41c431edec97d04bad2ea66ef43e8baf94e95584');
  assert.equal(G.computeActionPayloadDigest('release-operational-stop', { controlPayloadJson: JSON.stringify({ expectedStopEpoch: 2, releaseReason: 'x' }) }),
    '8240ce022cd0e75eff7047f0bdce2c4b4fb0b0d829e7bca2ff1ed4e5a96b0aaf');
  assert.equal(G.SHORTEN_DIGEST_SCHEMA, 'vdsen-shorten-window-approval-digest-v1');
  assert.notEqual(dig(), G.computeActionPayloadDigest('align-closed-cohort', { ...in1, migrationId: 'shorten-op-2', operationId: 'v2-op-prev', generation: 11 }));
});

test('cableado: la acción está registrada en governance, dispatch, workflow y release-gate', () => {
  const root = path.join(__dirname, '..');
  const rd = f => fs.readFileSync(path.join(root, f), 'utf8');
  assert.ok(rd('scripts/pilot/operational-governance.cjs').includes("'shorten-cohort-window-operational'"));
  assert.ok(rd('scripts/pilot/numeric-cohort-ops.cjs').includes('shorten-cohort-window-operational'));
  assert.ok(rd('scripts/pilot/numeric-pilot-ops.cjs').includes('shorten-cohort-window-operational'));
  const wf = rd('.github/workflows/vdsen-numeric-pilot.yml');
  assert.ok(wf.includes('- shorten-cohort-window-operational') && wf.includes("inputs.action == 'shorten-cohort-window-operational'"));
  assert.ok(rd('scripts/pilot/operational-source-migration.cjs').includes('STOP_RELEASE_BEFORE_AUTHORIZED_START'));
});
