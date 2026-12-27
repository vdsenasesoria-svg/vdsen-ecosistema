'use strict';
// T1473 — guided progress photos: athlete flow, coach comparison and app wiring. Synthetic data only; the rules themselves
// are exercised on the emulator by t1473-progress-photos-rules-emulator.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../assets/fotos-avance.js');
const comparator = require('../assets/ux/vdsen-photo-comparator.js');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const tick = () => new Promise(r => setImmediate(r));

// Object URLs are process globals in Node: track what is created and revoked.
function trackUrls(t) {
  const made = [], gone = [];
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
  let n = 0;
  URL.createObjectURL = () => { const u = 'blob:synthetic-' + (++n); made.push(u); return u; };
  URL.revokeObjectURL = u => { gone.push(u); };
  t.after(() => { URL.createObjectURL = create; URL.revokeObjectURL = revoke; });
  return { made, gone, live: () => made.filter(u => !gone.includes(u)) };
}

function fakeHost() {
  const listeners = {};
  return {
    innerHTML: '',
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: type => { delete listeners[type]; },
    querySelector: () => null,
    contains: () => true,
    listeners
  };
}

function athlete(over = {}) {
  const calls = [];
  const docs = new Map();
  const ctx = { uid: 'client-a', coachId: 'coach-a', planId: 'plan-a', week: 3 };
  const deps = Object.assign({
    context: () => ctx,
    store: {
      list: async () => [...docs].map(([id, d]) => Object.assign({ id }, d)),
      create: async (uid, id, record) => { calls.push(['index', uid, id]); docs.set(id, record); },
      remove: async (uid, id) => { calls.push(['unindex', uid, id]); docs.delete(id); }
    },
    storage: async () => ({
      upload: async (p, blob, meta) => { calls.push(['upload', p, meta.contentType]); },
      blob: async p => { calls.push(['download', p]); return { size: 10, type: 'image/jpeg' }; },
      remove: async p => { calls.push(['removeFile', p]); }
    }),
    timestamp: () => 'SERVER_TS',
    online: () => true,
    encode: async () => ({ size: 1000, type: 'image/jpeg' })
  }, over);
  return { api: P.createAthlete(deps), calls, docs, ctx, deps };
}

test('T1473 record and path: strict keys, angle paths under the own coach and athlete', () => {
  const file = P.filePath('coach-a', 'client-a', 'f'.repeat(24), 'image-' + '0'.repeat(16));
  const rec = P.buildRecord({ uid: 'client-a', coachId: 'coach-a', planId: 'plan-a', week: 3 }, 'lado', file, 'TS');
  assert.deepEqual(Object.keys(rec).sort(), ['angle', 'clientId', 'coachId', 'consentAt', 'createdAt', 'path', 'planId', 'week']);
  assert.equal(rec.consentAt, 'TS');
  assert.equal(P.buildRecord({ uid: 'x', coachId: 'y', week: 0 }, 'frente', file, 'TS').week, 1);
  const item = { id: 'f'.repeat(24), path: file };
  assert.equal(P.ownPath(item, 'client-a', 'coach-a'), true);
  assert.equal(P.ownPath(item, 'client-b', 'coach-a'), false);
  assert.equal(P.ownPath(item, 'client-a', 'coach-b'), false);
  assert.equal(P.ownPath({ id: item.id, path: 'exercise-media/coach-a/client-a/x/y' }, 'client-a', 'coach-a'), false);
  assert.match(P.newHex(12, require('node:crypto').webcrypto), /^[a-f0-9]{24}$/);
});

test('T1473 nothing is uploaded without consent, coach or connection', async t => {
  trackUrls(t);
  const a = athlete();
  await a.api.mount(fakeHost());
  await a.api.upload('frente', {});
  assert.match(a.api.getState().msg, /consentimiento/);
  a.api.setConsent(true);
  a.deps.online = () => false;
  await a.api.upload('frente', {});
  assert.match(a.api.getState().msg, /conexión/);
  a.deps.online = () => true;
  a.ctx.coachId = '';
  await a.api.upload('frente', {});
  assert.match(a.api.getState().msg, /coach/);
  await a.api.upload('perfil', {});
  assert.equal(a.calls.length, 0);
});

test('T1473 upload writes the index first, then the JPEG file', async t => {
  const urls = trackUrls(t);
  const a = athlete();
  const host = fakeHost();
  await a.api.mount(host);
  a.api.setConsent(true);
  await a.api.upload('espalda', {});
  assert.deepEqual(a.calls.map(c => c[0]), ['index', 'upload']);
  const [id, rec] = [...a.docs][0];
  assert.equal(rec.angle, 'espalda');
  assert.equal(rec.week, 3);
  assert.equal(rec.path, a.calls[1][1]);
  assert.match(rec.path, new RegExp('^progress-photos/coach-a/client-a/' + id + '/image-[a-f0-9]{16}$'));
  assert.equal(a.calls[1][2], 'image/jpeg');
  assert.equal(a.api.getState().msg, 'Foto guardada.');
  assert.equal(urls.live().length, 1);
  assert.match(host.innerHTML, /blob:synthetic-1/);
});

test('T1473 an oversized or non JPEG result is never uploaded', async t => {
  trackUrls(t);
  for (const blob of [{ size: P.MAX_BYTES + 1, type: 'image/jpeg' }, { size: 10, type: 'image/png' }]) {
    const a = athlete({ encode: async () => blob });
    await a.api.mount(fakeHost());
    a.api.setConsent(true);
    await a.api.upload('frente', {});
    assert.equal(a.calls.length, 0);
    assert.equal(a.api.getState().error, true);
  }
});

test('T1473 a failed upload removes the index and reports it in plain Spanish', async t => {
  const urls = trackUrls(t);
  const a = athlete();
  const base = await a.deps.storage();
  a.deps.storage = async () => Object.assign({}, base, { upload: async () => { const e = new Error('x'); e.code = 'storage/unauthorized'; throw e; } });
  await a.api.mount(fakeHost());
  a.api.setConsent(true);
  await a.api.upload('frente', {});
  assert.deepEqual(a.calls.map(c => c[0]), ['index', 'removeFile', 'unindex']);
  assert.equal(a.docs.size, 0);
  assert.match(a.api.getState().msg, /No tienes permiso/);
  assert.equal(a.api.getState().busy, '');
  assert.equal(urls.made.length, 0);
});

test('T1473 delete removes the file before the entry; a failing file delete keeps the entry visible', async t => {
  const urls = trackUrls(t);
  const a = athlete();
  await a.api.mount(fakeHost());
  a.api.setConsent(true);
  await a.api.upload('lado', {});
  const id = [...a.docs.keys()][0];
  a.calls.length = 0;
  const base = await a.deps.storage();
  a.deps.storage = async () => Object.assign({}, base, { remove: async () => { const e = new Error('x'); e.code = 'storage/retry-limit-exceeded'; throw e; } });
  await a.api.remove(id);
  assert.equal(a.docs.size, 1);
  assert.match(a.api.getState().msg, /conexión/);
  a.deps.storage = async () => base;
  await a.api.remove(id);
  assert.deepEqual(a.calls.map(c => c[0]), ['removeFile', 'unindex']);
  assert.equal(a.docs.size, 0);
  assert.equal(urls.live().length, 0);
});

test('T1473 only the newest photo per angle is downloaded and logout revokes every object URL', async t => {
  const urls = trackUrls(t);
  const a = athlete();
  for (const [n, at] of [[1, 1000], [2, 2000]]) {
    const id = String(n).repeat(24);
    a.docs.set(id, { angle: 'frente', week: 1, createdAt: at, path: P.filePath('coach-a', 'client-a', id, 'image-' + '0'.repeat(16)) });
  }
  const host = fakeHost();
  await a.api.mount(host);
  assert.equal(a.calls.filter(c => c[0] === 'download').length, 1);
  assert.match(a.calls[0][1], /2{24}/);
  assert.match(host.innerHTML, /Ver anteriores \(1\)/);
  // A re-render of the Check-in tab paints a new host from memory.
  const again = fakeHost();
  await a.api.mount(again);
  assert.equal(a.calls.filter(c => c[0] === 'download').length, 1);
  assert.match(again.innerHTML, /blob:synthetic-1/);
  a.api.reset();
  assert.equal(urls.live().length, 0);
  assert.equal(again.innerHTML, '');
});

test('T1473 another account on the same device starts from nothing', async t => {
  const urls = trackUrls(t);
  const a = athlete();
  await a.api.mount(fakeHost());
  a.api.setConsent(true);
  await a.api.upload('frente', {});
  a.ctx.uid = 'client-b';
  a.docs.clear();
  const host = fakeHost();
  await a.api.mount(host);
  assert.equal(a.api.getState().consent, false);
  assert.equal(a.api.getState().items.length, 0);
  assert.equal(urls.live().length, 0);
});

test('T1473 a failed read is not retried by each re-render and offers a button', async t => {
  trackUrls(t);
  let reads = 0;
  const a = athlete({ store: { list: async () => { reads++; const e = new Error('x'); e.code = 'permission-denied'; throw e; } } });
  const host = fakeHost();
  await a.api.mount(host);
  await a.api.mount(host);
  assert.equal(reads, 1);
  assert.match(host.innerHTML, /data-pp-reload/);
});

test('T1473 the athlete section has guide, silhouettes, unchecked consent and escaped data', async t => {
  trackUrls(t);
  const a = athlete();
  const id = 'a'.repeat(24);
  a.docs.set(id, { angle: 'frente', week: '<img src=x>', createdAt: 1000, path: P.filePath('coach-a', 'client-a', id, 'image-' + '0'.repeat(16)) });
  const host = fakeHost();
  await a.api.mount(host);
  const html = host.innerHTML;
  assert.match(html, /FOTOS DE AVANCE/);
  assert.equal((html.match(/<svg /g) || []).length, 3);
  assert.match(html, /data-pp-consent="1" style/);
  assert.match(html, /data-pp-pick="frente"[^>]*disabled/);
  assert.ok(!html.includes('<img src=x>'));
  for (const px of [...html.matchAll(/font-size:(\d+)px/g)].map(m => Number(m[1]))) assert.ok(px >= 11);
  for (const b of html.match(/<button [^>]*>/g)) assert.match(b, /min-height:44px/);
});

function coachFixture() {
  const docs = [];
  const add = (day, angle, n, extra) => {
    const id = n.toString(16).padStart(24, '0');
    const at = new Date(2026, 0, day, 12).getTime();
    docs.push(Object.assign({ id, angle, week: day, createdAt: at, consentAt: at, path: P.filePath('coach-a', 'client-a', id, 'image-' + '0'.repeat(16)) }, extra));
  };
  add(5, 'frente', 1); add(5, 'lado', 2); add(12, 'frente', 3); add(19, 'frente', 4); add(19, 'lado', 5);
  add(19, 'espalda', 6, { consentAt: 0 });
  add(19, 'espalda', 7, { path: 'progress-photos/coach-a/client-b/x/image-0' });
  return docs;
}

test('T1473 coach dates group by day, newest per angle, only consented files of that athlete', () => {
  const days = P.groupByDate(coachFixture(), 'client-a', 'coach-a');
  assert.deepEqual(days.map(d => d.key), ['2026-01-05', '2026-01-12', '2026-01-19']);
  assert.deepEqual(Object.keys(days[2].angles).sort(), ['frente', 'lado']);
});

test('T1473 coach comparison feeds the comparator with two dates and revokes URLs on close', async t => {
  const urls = trackUrls(t);
  const mounted = [];
  const fakeComparator = {
    mount: (box, items, opts) => {
      const state = { ownedObjectUrls: [] };
      mounted.push({ items, opts, state });
      return { getState: () => state, destroy: () => state.ownedObjectUrls.forEach(u => URL.revokeObjectURL(u)) };
    }
  };
  const note = { textContent: '' }, box = {};
  const host = fakeHost();
  host.querySelector = sel => (sel === '[data-pp-compare]' ? box : note);
  const deps = {
    coachId: 'coach-a', list: async () => coachFixture(), removeDoc: async () => {},
    storage: { blob: async () => ({}), remove: async () => {} }, comparator: fakeComparator, confirm: async () => true
  };
  await P.openCoach(host, 'client-a', deps);
  const first = mounted[0];
  assert.equal(first.opts.angle, 'frente');
  assert.deepEqual(first.items.map(x => x.angle).sort(), ['frente', 'frente', 'perfil', 'perfil']);
  assert.match(note.textContent, /Sin foto: Espalda/);
  assert.equal(urls.live().length, 4);

  host.listeners.change({ target: { dataset: { ppDate: 'a' }, value: '2026-01-12' } });
  await tick(); await tick();
  assert.equal(mounted.length, 2);
  assert.equal(mounted[1].items.length, 3);
  assert.equal(urls.live().length, 3);

  P.closeCoach();
  assert.equal(urls.live().length, 0);
  assert.equal(host.innerHTML, '');
  assert.equal(host.listeners.click, undefined);
});

test('T1473 closing while photos are still downloading leaves no object URL behind', async t => {
  const urls = trackUrls(t);
  let release;
  const gate = new Promise(r => { release = r; });
  const host = fakeHost();
  host.querySelector = () => ({});
  const opening = P.openCoach(host, 'client-a', {
    coachId: 'coach-a', list: async () => coachFixture(), removeDoc: async () => {},
    storage: { blob: async () => { await gate; return {}; }, remove: async () => {} },
    comparator: { mount: () => assert.fail('must not mount after close') }, confirm: async () => true
  });
  await tick();
  P.closeCoach();
  release();
  await opening;
  assert.equal(urls.live().length, 0);
});

test('T1473 deleting a client removes each own file and then its entry', async () => {
  const calls = [];
  await P.removeAllForClient('client-a', {
    coachId: 'coach-a', list: async () => coachFixture().slice(0, 2),
    storage: { remove: async p => { calls.push('file'); if (calls.length === 1) { const e = new Error('x'); e.code = 'storage/object-not-found'; throw e; } } },
    removeDoc: async () => { calls.push('doc'); }
  });
  assert.deepEqual(calls, ['file', 'doc', 'file', 'doc']);
});

test('T1473 changing angle keeps oldest as reference and newest as comparison', () => {
  const items = [
    { id: 'f1', angle: 'frente', dateTs: 1, src: 'blob:f1' }, { id: 'b1', angle: 'espalda', dateTs: 1, src: 'blob:b1' },
    { id: 'f2', angle: 'frente', dateTs: 2, src: 'blob:f2' }, { id: 'b2', angle: 'espalda', dateTs: 2, src: 'blob:b2' }
  ];
  const host = fakeHost();
  const view = comparator.mount(host, items, { angle: 'frente' });
  host.listeners.click({ target: { closest: () => ({ dataset: { pcAngle: 'espalda' } }) } });
  assert.equal(view.getState().leftId, 'b1');
  assert.equal(view.getState().rightId, 'b2');
});

test('T1473 app wiring: guarded hooks, lazy Storage, no download links, closed on leave', () => {
  const client = read('vdsen-cliente.html'), coach = read('vdsen-coach.html'), module_ = read('assets/fotos-avance.js');
  assert.match(client, /<div id="progressPhotosHost"><\/div>/);
  assert.match(client, /typeof _mountProgressPhotos === 'function'/);
  assert.match(client, /typeof _resetProgressPhotos === 'function'/);
  assert.match(client, /import\('https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-storage\.js'\)/);
  assert.ok((coach.match(/typeof _closeProgressPhotos === 'function'/g) || []).length >= 4);
  assert.ok(coach.indexOf('assets/ux/vdsen-photo-comparator.js') < coach.indexOf('assets/fotos-avance.js'));
  assert.ok(!/getDownloadURL\s*\(|localStorage|sessionStorage|indexedDB/.test(module_));
  assert.match(read('sw.js'), /'\/assets\/fotos-avance\.js'/);
});

test('T1473 rules: create-once JPEG up to 512 KiB, own space only, no update grant', () => {
  const fsRules = read('firestore.rules'), st = read('storage.rules');
  const block = fsRules.slice(fsRules.indexOf('match /clients/{clientId}/progress_photos/{photoId}'));
  assert.match(block, /angle in \['frente', 'lado', 'espalda'\]/);
  assert.ok(!/allow [^:]*update/.test(block));
  const create = st.slice(st.indexOf('match /progress-photos/'), st.indexOf('match /exercise-media/{coachId}/clients/'));
  assert.match(create, /resource == null/);
  assert.match(create, /512 \* 1024/);
  assert.match(create, /contentType == 'image\/jpeg'/);
});
