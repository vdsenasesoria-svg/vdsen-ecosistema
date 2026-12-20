'use strict';
// T1239/T1236: the pages no longer carry a literal Firebase config; they read window.VDSEN_ENV from /assets/vdsen-env.js.
// Browser E2E scripts patch their IN-MEMORY copy of a page (production files stay untouched) and swap that script tag for an inline
// DEMO env that points at the local emulators' demo project. Nothing here can name a real project: the demo id must start with "demo-".
const ENV_TAG = '<script src="/assets/vdsen-env.js"></script>';
function demoEnvTag(project) {
  if (!/^demo-[a-z0-9-]+$/.test(String(project))) throw new Error('E2E guard: not a demo project');
  const cfg = { env: 'e2e-demo', firebase: { apiKey: 'demo-key', authDomain: project + '.firebaseapp.com', projectId: project, storageBucket: project + '.appspot.com', messagingSenderId: '0', appId: '1:0:web:demo' }, fallbackBaseUrl: 'http://127.0.0.1' };
  return '<script>window.VDSEN_ENV=' + JSON.stringify(cfg) + ';</script>';
}
module.exports = { ENV_TAG, demoEnvTag };
