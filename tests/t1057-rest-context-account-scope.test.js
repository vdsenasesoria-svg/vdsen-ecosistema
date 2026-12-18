'use strict';
// T1057: the rest-timer context (exercise name, last set text) lives in localStorage, which is shared by every account
// that signs in on the same device. It must never be painted for a different account or before the account is known,
// and signing out must discard it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets', 'ux', 'vdsen-rest-timer.js'), 'utf8');
const CLIENT = fs.readFileSync(path.join(ROOT, 'vdsen-cliente.html'), 'utf8');

function el(extra) {
  const noop = () => {};
  const e = Object.assign({
    textContent: '', innerHTML: '', className: '', style: {}, dataset: {},
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, remove: noop,
    appendChild: noop, insertBefore: noop, prepend: noop, append: noop, focus: noop,
    querySelector: () => null, querySelectorAll: () => [],
  }, extra || {});
  // A parent exists lazily so DOM-placement code in the module has somewhere to insert into.
  let parent = null;
  Object.defineProperty(e, 'parentElement', { get() { return parent || (parent = el()); }, configurable: true });
  Object.defineProperty(e, 'parentNode', { get() { return e.parentElement; }, configurable: true });
  return e;
}

function boot(ctx, currentPlanId) {
  const store = new Map();
  if (ctx) store.set('vdsen_rest_ctx_v1', JSON.stringify(ctx));
  store.set('vdsen_restEnd', String(Date.now() + 60000));
  const pause = el();
  const bar = el({ querySelector: () => pause });
  const ov = el({ querySelector: () => null });
  const nodes = { restTimerOverlay: ov, restCurrentEx: el(), restLastSet: el(), nextActionHint: el() };
  const sandbox = {
    console, Date, Math, Number, JSON, String, Object, Array, Error, Promise,
    setTimeout() { return 0; }, clearTimeout() {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    document: {
      readyState: 'complete', visibilityState: 'visible',
      getElementById: (id) => nodes[id] || null,
      createElement: () => Object.assign(el(), { querySelector: () => pause }),
      querySelector: () => null, addEventListener() {},
    },
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  sandbox.addEventListener = () => {};
  sandbox._uxClientCtx = () => ({ ACTIVE_PLAN_ID: currentPlanId });
  vm.runInNewContext(SRC, sandbox);
  return { sandbox, store, nodes, bar };
}

const OTHER_ACCOUNT_CTX = () => ({ planId: 'plan-A', endAt: Date.now() + 60000, total: 90, paused: false, exerciseName: 'Press de banca', lastSetText: '80 kg x 8', nextActionText: '', updatedAt: Date.now() });

test('T1057 a context saved by another account (different plan) is discarded and never painted', () => {
  const r = boot(OTHER_ACCOUNT_CTX(), 'plan-B');
  r.sandbox.window.VDSEN_REST_TIMER_UX_RUNTIME.restoreContextIfActive();
  assert.equal(r.store.has('vdsen_rest_ctx_v1'), false);
  assert.equal(r.nodes.restCurrentEx.textContent, '');
  assert.equal(r.nodes.restLastSet.textContent, '');
});

test('T1057 before the account/plan is known nothing from a stored context is painted', () => {
  const r = boot(OTHER_ACCOUNT_CTX(), null);
  r.sandbox.window.VDSEN_REST_TIMER_UX_RUNTIME.restoreContextIfActive();
  assert.equal(r.nodes.restCurrentEx.textContent, '', 'the previous account\'s exercise must not appear before sign-in resolves');
  assert.equal(r.nodes.restLastSet.textContent, '');
});

test('T1057 the same plan still restores its own context after a reload (no regression)', () => {
  const r = boot(OTHER_ACCOUNT_CTX(), 'plan-A');
  r.sandbox.window.VDSEN_REST_TIMER_UX_RUNTIME.restoreContextIfActive();
  assert.equal(r.nodes.restCurrentEx.textContent, 'Press de banca');
  assert.equal(r.nodes.restLastSet.textContent, '80 kg x 8');
  assert.equal(r.store.has('vdsen_rest_ctx_v1'), true);
});

test('T1057 signing out discards the rest context and the timer keys', () => {
  const m = /async function doLogout\(\) \{[\s\S]*?\n\}\n/.exec(CLIENT);
  assert.ok(m, 'doLogout found');
  const body = m[0];
  for (const key of ['vdsen_rest_ctx_v1', 'vdsen_restEnd', 'vdsen_restTotal']) {
    assert.ok(body.includes("removeItem('" + key + "')"), 'doLogout must remove ' + key);
  }
});
