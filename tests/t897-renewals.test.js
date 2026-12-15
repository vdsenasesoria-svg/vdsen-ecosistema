'use strict';
// T897: advisory renewals — pure rules of validity, process state, notices, message and link; plus the guarantees of
// the pages (no identifier in the URL, nothing that touches plans, membership or the engine). Synthetic data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');
const R = require('../assets/renewals.js');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const validity = (until, today = '2030-03-10', notice = 7) => R.validityState(until, today, notice);

test('validity is its own date, with a configurable notice', () => {
  assert.equal(validity(undefined).code, 'SIN_FECHA');
  assert.equal(validity('2030-02-30').code, 'SIN_FECHA');
  assert.equal(validity('2030-03-09').code, 'VENCIDO');
  assert.equal(validity('2030-03-10').code, 'PROXIMO');
  assert.equal(validity('2030-03-17').code, 'PROXIMO');
  assert.equal(validity('2030-03-18').code, 'VIGENTE');
  assert.equal(validity('2030-03-18', '2030-03-10', 15).code, 'PROXIMO');
  assert.equal(R.noticeDaysOf(0), R.DEFAULT_NOTICE_DAYS);
  assert.equal(R.noticeDaysOf(999), R.DEFAULT_NOTICE_DAYS);
});

test('the suggested next validity is one calendar month after the later of today and the current one', () => {
  assert.equal(R.nextValidUntil('2030-03-20', '2030-03-10'), '2030-04-20');
  assert.equal(R.nextValidUntil('2030-01-05', '2030-03-10'), '2030-04-10');
  assert.equal(R.nextValidUntil('2030-01-31', '2030-01-10'), '2030-02-28');
  assert.equal(R.nextValidUntil(undefined, '2030-12-15'), '2031-01-15');
});

test('every step of a renewal has its own state, and history is never confused with the open one', () => {
  const state = r => R.processState(r).code;
  assert.equal(state(null), 'SIN_PROCESO');
  assert.equal(state({}), 'PENDIENTE');
  assert.equal(state({ sentAt: 1 }), 'ENVIADA');
  assert.equal(state({ sentAt: 1, receivedAt: 2 }), 'RECIBIDA');
  assert.equal(state({ receivedAt: 2, reevaluation: 'PENDIENTE' }), 'REEVALUACION');
  assert.equal(state({ receivedAt: 2, reevaluation: 'COMPLETADA' }), 'LISTA');
  assert.equal(state({ receivedAt: 2, completedAt: 3 }), 'COMPLETADA');
  const list = [{ id: 'old', createdAt: 1, completedAt: 2 }, { id: 'new', createdAt: 3 }, { id: 'gone', createdAt: 4, cancelledAt: 5 }];
  assert.equal(R.currentRenewal(list).id, 'new');
  assert.equal(R.currentRenewal(list.slice(0, 1)).id, 'old');
  assert.equal(R.currentRenewal([]), null);
});

test('one notice per client, the most urgent first, and none when there is nothing to do', () => {
  const n = (until, renewal) => R.notice(validity(until), renewal);
  assert.equal(n('2030-05-01', null), null);
  assert.equal(n(undefined, null), null);
  assert.match(n('2030-03-12', null).detail, /Renovación pendiente · vence en 2 d/);
  assert.equal(n('2030-03-01', null).severity, 0);
  assert.match(n('2030-03-01', { sentAt: 1 }).detail, /vencida.*sin respuesta/);
  assert.equal(n('2030-05-01', { sentAt: 1 }).severity, 2);
  assert.equal(n('2030-05-01', { sentAt: 1, receivedAt: 2 }).cta, 'Revisar ficha');
  assert.equal(n('2030-05-01', { receivedAt: 2, reevaluation: 'PENDIENTE' }).cta, 'Reevaluar');
  assert.equal(n('2030-05-01', { receivedAt: 2, completedAt: 3 }), null);
});

test('the link carries only an unguessable token, after the fragment', () => {
  const a = R.newToken(webcrypto), b = R.newToken(webcrypto);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.notEqual(a, b);
  const url = R.linkUrl('https://example.com', a);
  assert.equal(url, 'https://example.com/renovacion#' + a);
  assert.equal(new URL(url).search, '');
  assert.equal(new URL(url).pathname, '/renovacion');
});

test('the message greets by first name, signs as the coach and carries the individual link', () => {
  const text = R.message(R.firstName('Cliente Sintético'), 'https://example.com/renovacion#abc', 'Coach Demo');
  assert.match(text, /^Hola, Cliente\. Ya nos toca renovar/);
  assert.match(text, /https:\/\/example\.com\/renovacion#abc/);
  assert.match(text, /fotografías actualizadas .* si estás de acuerdo/);
  assert.match(text, /\| VDSEN$/);
  assert.equal(R.firstName('alguien@example.com'), '');
  assert.match(R.message('', 'x', ''), /^Hola\. /);
  assert.match(R.message('', 'x', ''), /\nCoach \| VDSEN$/);
  assert.match(R.message('', 'x', 'Coach Demo'), /\nCoach Demo \| VDSEN$/);
  assert.match(R.message('', 'x', 'Ana Sintética'), /\nCoach Ana \| VDSEN$/);
});

test('answers keep only known text fields, bounded, and the rules accept exactly those keys', () => {
  const clean = R.cleanAnswers({ objetivos: '  fuerza  ', molestias: 'x'.repeat(5000), otro: 'x', adherencia: '' });
  assert.deepEqual(Object.keys(clean).sort(), ['molestias', 'objetivos']);
  assert.equal(clean.objetivos, 'fuerza');
  assert.equal(clean.molestias.length, R.MAX_ANSWER);
  const rules = read('firestore.rules');
  const block = rules.slice(rules.indexOf('match /renewal_responses/{token}'));
  const listed = block.slice(block.indexOf('hasOnly([', block.indexOf('function validAnswers')), block.indexOf('])', block.indexOf('function validAnswers')));
  const inRules = [...listed.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort();
  assert.deepEqual(inRules, R.ANSWER_FIELDS.map(f => f.key).sort());
  for (const f of R.ANSWER_FIELDS) assert.ok(block.includes("shortText(a, '" + f.key + "')"), f.key);
});

test('renewals never write plans, client documents, membership or engine state', () => {
  const app = read('assets/coach-renewals.js');
  const written = [...app.matchAll(/ref\('([a-z_]+)'/g)].map(m => m[1]);
  assert.deepEqual([...new Set(written)].sort(), ['advisory', 'coaches', 'renewal_links', 'renewals']);
  assert.doesNotMatch(app, /ref\('(plans|clients|logs|releaseControl)'|releaseControl|NUMERIC|autoApplyCanary/);
  // The only place touched under clients/ is the private photo library; on the coach document only the notice days.
  assert.deepEqual([...new Set([...app.matchAll(/'clients', [a-zA-Z.]+, '([a-z_]+)'/g)].map(m => m[1]))], ['exercise_photos']);
  assert.match(app, /updateDoc\(ref\('coaches', state\.uid\), \{ renewalNoticeDays: days \}\)/);
  const page = read('renovacion.html');
  assert.doesNotMatch(page, /firebase-auth|clients\/|'clients'|'plans'|localStorage|persistentLocalCache/);
  assert.match(page, /name="referrer" content="no-referrer"/);
});

test('the Coach app loads the module and the route is published', () => {
  const coach = read('vdsen-coach.html');
  assert.ok(coach.indexOf('assets/renewals.js') < coach.indexOf('assets/coach-renewals.js'));
  for (const id of ['id="renewalsPanel"', 'id="advisoryRenewalBlock"', '_startRenewals(user.uid)', 'VDSENCoachRenewals.stop()']) assert.ok(coach.includes(id), id);
  const vercel = JSON.parse(read('vercel.json'));
  assert.ok(vercel.rewrites.some(r => r.source === '/renovacion' && r.destination === '/renovacion.html'));
});

test('T898: renewal photographs are private Storage files indexed without image bytes or links', () => {
  const app = read('assets/coach-renewals.js'), coach = read('vdsen-coach.html'), client = read('vdsen-cliente.html'), rules = read('firestore.rules');
  assert.doesNotMatch(app, /toDataURL|getDownloadURL|renewal_photos/);
  assert.match(app, /'exercise-media\/' \+ state\.uid \+ '\/clients\/' \+ clientId \+ '\/' \+ photoId \+ '\/image-'/);
  assert.match(app, /MAX_PHOTO_BYTES = 500 \* 1024/);
  assert.match(app, /if \(!\(await deps\.confirm\('¿Confirmas que el cliente envió estas fotografías voluntariamente/);
  assert.match(coach, /blob: path => getBlob\(storageRef\(getStorage\(app\), path\)\)/);
  // The photo library is also the exercise photo override list: both apps leave renewal entries out of it.
  assert.match(coach, /snap\.docs\.filter\(d => d\.data\(\)\.kind !== 'renewal'\)/);
  assert.match(client, /d\.data\(\)\.kind === 'renewal'\) return;/);
  assert.doesNotMatch(rules, /renewal_photos/);
});

test('T899 commercial classification is stated by the coach, pending by default, and grants nothing', () => {
  const R = require('../assets/renewals.js');
  assert.equal(R.commercialState(undefined).code, 'PENDIENTE');
  assert.equal(R.commercialState('PREMIUM').code, 'PENDIENTE');
  assert.equal(R.commercialState('ACTIVO').code, 'ACTIVO');
  assert.equal(R.commercialState('INACTIVO').code, 'INACTIVO');
  const coach = require('node:fs').readFileSync('assets/coach-renewals.js', 'utf8');
  assert.match(coach, /notice: commercial\.code === 'INACTIVO' \? null : R\.notice\(validity, renewal\)/);
  assert.match(coach, /No activa planes ni cambia quién usa el motor\./);
  assert.doesNotMatch(coach, /private_config|commercialRoster|ref\('(clients|plans)'/);
});
