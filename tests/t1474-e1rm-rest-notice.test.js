'use strict';
// T1474: estimated 1RM per exercise and week in Resumen, and a tap-only "Activar aviso de descanso". Synthetic data only.
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const vm = require('node:vm');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8'), SW = fs.readFileSync('sw.js', 'utf8');
function fnSrc(name) {
  const i = SRC.indexOf('function ' + name + '('); assert.ok(i > -1, 'missing function ' + name);
  let d = 0, q = null, esc = false;
  for (let k = SRC.indexOf('{', i); k < SRC.length; k++) { const c = SRC[k];
    if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = null; continue; }
    if (c === '/' && SRC[k + 1] === '/') { k = SRC.indexOf('\n', k); continue; }
    if (c === '/' && '(,=:[!&|?{};'.includes(SRC.slice(0, k).trimEnd().slice(-1))) { let cls = false; for (k++; k < SRC.length; k++) { const r = SRC[k]; if (r === '\\') k++; else if (r === '[') cls = true; else if (r === ']') cls = false; else if (r === '/' && !cls) break; } continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === '{') d++; else if (c === '}' && --d === 0) return SRC.slice(i, k + 1); }
  throw new Error('unbalanced ' + name);
}
const load = (names, ctx) => { vm.createContext(ctx); vm.runInContext(names.map(fnSrc).join('\n'), ctx); return ctx; };

// ---------------- e1RM ----------------
const set = (carga, reps, extra) => Object.assign({ carga: String(carga), reps: String(reps), done: true, unit: 'KG' }, extra || {});
function history(exercises, logs, weeks) {
  const contenido = exercises.map((e, i) => (i + 1) + '. ' + e.nombre + ' | 3x8 | RIR 2').join('\n');
  const ctx = load(['_removedFromAthleteApp', '_athleteName', '_getExType', '_escHTml', '_avgArr', '_e1rmApplies', '_bestE1rmKg', '_e1rmChartHtml', '_buildExerciseWeekMap', 'buildHistorialWidget'], {
    window: { VDSEN_HIDE_CARDIO_AND_AB_WHEEL: true }, LOGS: logs, CURRENT_WEEK: weeks || 3, PLAN: { entrenamiento: {} },
    getTotalWeeks: () => 6, getExUnit: () => 'KG', getSesiones: () => [{ contenido, exercises }] });
  return { map: ctx._buildExerciseWeekMap(), html: ctx.buildHistorialWidget(), ctx };
}

test('T1474.1 best e1RM of the week (same Epley formula as the set hints), only done sets with load and reps, lb converted to kg', () => {
  const r = history([{ nombre: 'Press sintetico' }], {
    log_1_0_0_s0: set(100, 6), log_1_0_0_s1: set(90, 12), log_1_0_0_s2: set(200, 5, { done: false }),
    log_1_0_0_s3: set(300, 5, { autoFilled: true }), log_1_0_0_s4: set(0, 10), log_1_0_0_s5: set(100, 0),
    log_2_0_0_s0: set(220, 6, { unit: 'LB' }) });
  const wk = r.map['Press sintetico'].weeks;
  assert.equal(wk[1].bestE1rm, 90 * (1 + 12 / 30));
  assert.ok(Math.abs(wk[2].bestE1rm - 220 * 0.453592 * 1.2) < 1e-9);
  assert.ok(/data-e1rm="1"/.test(r.html) && />126</.test(r.html) && />119,7</.test(r.html), 'values printed on the chart');
  assert.ok((SRC.match(/\* \(1 \+ reps \/ 30\)/g) || []).length >= 3, 'no second formula');
});
test('T1474.2 the chart needs two weeks with data', () => {
  const r = history([{ nombre: 'Press sintetico' }], { log_1_0_0_s0: set(100, 6) });
  assert.ok(!/data-e1rm/.test(r.html) && /Press sintetico/.test(r.html));
});
test('T1474.3 bodyweight, assisted, isometric, non-strength and substituted exposures get no e1RM', () => {
  const names = ['Dominadas lastradas', 'Fondos', 'Plancha con disco', 'Jalon asistido', 'Sentadilla isométrica', 'Flexiones'];
  const exercises = names.map(n => ({ nombre: n })).concat([{ nombre: 'Curl', technique: 'iso-hold' }, { nombre: 'Lagartija', exerciseType: 'calistenia' }, { nombre: 'Remo' }]);
  const logs = {};
  exercises.forEach((e, i) => { logs['log_1_0_' + i + '_s0'] = set(20, 8); logs['log_2_0_' + i + '_s0'] = set(25, 8); });
  logs['exsub_2_0_' + (exercises.length - 1)] = { nombre: 'Otro remo', original: 'Remo' };
  const r = history(exercises, logs);
  assert.ok(!/data-e1rm/.test(r.html));
  const ok = load(['_e1rmApplies'], {})._e1rmApplies;
  ['Flexión de rodilla tumbado', 'Flexiones de piernas sentado', 'Press banca', 'Pullover en polea'].forEach(n => assert.ok(ok(n), n));
});
test('T1474.4 hidden exercises stay hidden, combined names go through _athleteName, and names are escaped', () => {
  const exercises = [{ nombre: 'Rueda abdominal' }, { nombre: 'Press <b> + rueda abdominal' }];
  const logs = {}; [0, 1].forEach(i => { logs['log_1_0_' + i + '_s0'] = set(40, 8); logs['log_2_0_' + i + '_s0'] = set(45, 8); });
  const r = history(exercises, logs);
  assert.equal(r.map['Rueda abdominal'].weeks[1].bestE1rm, null);
  assert.ok(!/rueda abdominal/i.test(r.html) && /Press &lt;b&gt;/.test(r.html) && !/Press <b>/.test(r.html));
  assert.equal(r.html.split('data-e1rm').length - 1, 1);
});
test('T1474.5 the same exercise on two days keeps the best of the week', () => {
  const ctx = load(['_e1rmApplies', '_bestE1rmKg', '_avgArr', '_buildExerciseWeekMap'], { CURRENT_WEEK: 1, getTotalWeeks: () => 6, getExUnit: () => 'KG',
    LOGS: { log_1_0_0_s0: set(100, 6), log_1_1_0_s0: set(60, 6) }, getSesiones: () => [0, 1].map(() => ({ contenido: '1. Press sintetico | 3x8 | RIR 2' })) });
  assert.equal(ctx._buildExerciseWeekMap()['Press sintetico'].weeks[1].bestE1rm, 120);
});

// ---------------- rest notification ----------------
function row(permission, extra) {
  const ctx = load(['_restNotifRowHtml', '_askRestNotifPermission'], Object.assign({ window: permission === null ? {} : { Notification: { permission, requestPermission() {} } } }, extra || {}));
  return { ctx, html: ctx._restNotifRowHtml() };
}
test('T1474.6 the button shows only while the permission can still be asked; denied explains; unsupported shows nothing', () => {
  const d = row('default').html;
  assert.ok(/Activar aviso de descanso/.test(d) && /min-height:44px/.test(d) && /mientras la app siga abierta/.test(d));
  assert.ok(!/<button/.test(row('granted').html) && /mientras la app siga abierta/.test(row('granted').html));
  assert.ok(!/<button/.test(row('denied').html) && /bloqueadas/.test(row('denied').html));
  assert.equal(row(null).html, '');
  assert.ok(!/font-size:(?:\d|10)px/.test(d));
  assert.ok(fnSrc('renderPerfil').includes('_restNotifRowHtml()'));
});
test('T1474.7 permission is requested only by the tap, and the row is redrawn with the answer (promise or callback browsers)', async () => {
  for (const style of ['promise', 'callback']) {
    let asked = 0; const el = {};
    const N = { permission: 'default', requestPermission(cb) { asked++; N.permission = 'denied'; if (style === 'callback') { cb('denied'); return undefined; } return Promise.resolve('denied'); } };
    const { ctx } = row('default', { window: { Notification: N }, document: { getElementById: () => el } });
    assert.equal(asked, 0, 'drawing the row never asks');
    ctx._askRestNotifPermission(); await new Promise(r => setImmediate(r));
    assert.equal(asked, 1); assert.match(el.outerHTML, /bloqueadas/);
  }
  assert.equal(SRC.split('_askRestNotifPermission()').length - 1, 2, 'only the definition and the button call it');
});
async function notify(o) {
  const shown = [], made = [];
  function N(title, opts) { if (o.ctorThrows) throw new TypeError('Illegal constructor'); made.push(opts.tag); }
  N.permission = o.permission || 'granted';
  const reg = o.reg === null ? undefined : { showNotification: (t, opts) => { if (o.swFails) return Promise.reject(new Error('no active worker')); shown.push(opts.tag); return Promise.resolve(); } };
  const ctx = load(['_notifyRestDone'], { window: { Notification: N }, Notification: N, setTimeout() {}, navigator: o.noSw ? {} : { serviceWorker: { getRegistration: () => Promise.resolve(reg) } } });
  ctx._notifyRestDone(); await new Promise(r => setImmediate(r));
  return { shown, made };
}
test('T1474.8 exactly one notification: the service worker when there is one, the constructor otherwise, nothing without permission', async () => {
  assert.deepEqual(await notify({ ctorThrows: true }), { shown: ['vdsen-rest-timer'], made: [] });
  assert.deepEqual(await notify({}), { shown: ['vdsen-rest-timer'], made: [] });
  assert.deepEqual(await notify({ noSw: true }), { shown: [], made: ['vdsen-rest-timer'] });
  assert.deepEqual(await notify({ reg: null }), { shown: [], made: ['vdsen-rest-timer'] });
  assert.deepEqual(await notify({ swFails: true }), { shown: [], made: ['vdsen-rest-timer'] });
  assert.deepEqual(await notify({ permission: 'default' }), { shown: [], made: [] });
  await notify({ noSw: true, ctorThrows: true });   // never throws
});
test('T1474.9 tapping the rest notification returns to the open app', async () => {
  const handlers = {}; let focused = 0, closed = 0, waited;
  const self = { location: { href: 'https://example.test/sw.js' }, addEventListener: (n, f) => { handlers[n] = f; },
    clients: { matchAll: () => Promise.resolve([{ url: 'https://example.test/cliente', focus: () => { focused++; } }]), openWindow: () => assert.fail('must reuse the open window') } };
  vm.createContext({ self, URL }); vm.runInNewContext(SW, { self, URL, caches: {} });
  handlers.notificationclick({ notification: { tag: 'vdsen-rest-timer', close: () => closed++ }, waitUntil: p => { waited = p; } });
  await waited; assert.deepEqual([focused, closed], [1, 1]);
  handlers.notificationclick({ notification: { tag: 'other', close: () => closed++ }, waitUntil: () => assert.fail('not ours') });
  assert.equal(closed, 1);
});
