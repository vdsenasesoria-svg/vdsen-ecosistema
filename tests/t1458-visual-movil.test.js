'use strict';
// T1458: the ten findings of the 375 px visual review of production (touch targets, sub-11 px text, internal jargon, duplicate status chip, profile footer,
// check-in save button and date picker, Coach filter chip contrast / scroll hint, cut placeholders, file input overflow, heading underline, unlabeled selector).
// CSS / markup / copy only: no handler, data path or Firestore contract is touched. The measured pass (computed styles, 375 px) is in the PR description.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const CLIENT = read('vdsen-cliente.html'), COACH = read('vdsen-coach.html'), ERGO = read('assets/ux/vdsen-training-ergonomics.js'), COMP = read('assets/ux/vdsen-components.css');
const count = (s, re) => (s.match(re) || []).length;

test('T1458.1 Cliente: every control the review measured under 44 px now declares at least 44 px', () => {
  assert.match(CLIENT, /style="flex:1;min-height:44px;padding:9px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;border:1px solid '\+\(on\?'var\(--gold\)'/, 'weight-goal buttons');
  assert.match(CLIENT, /id="segTrigBtn_' \+ t\.id \+ '" onclick="_setSegTrigger\(\\'' \+ t\.id \+ '\\'\)" style="min-height:44px;/, 'check-in motive');
  assert.match(CLIENT, /style="flex:1;min-height:44px;border-radius:6px;border:1px so/, '1-5 scales');
  assert.match(CLIENT, /id="seg_nutriNABtn" onclick="_toggleSegNutriNA\(\)" style="min-height:44px;min-width:44px;/, 'N/A');
  assert.match(CLIENT, /flex:1;min-width:44px;min-height:44px;padding:8px 4px;/, '1-7 vulnerability scale');
  assert.match(CLIENT, /gap:' \+ \(n > 6 \? '0' : '4px'\)/, 'a seven-button row fits 312 px at 44 px each');
  assert.match(CLIENT, /button\[role="switch"\]::before\{content:"";position:absolute;inset:-8px -5px\}/, 'switches keep their look, the touch area grows');
  assert.match(CLIENT, /#tabCheckin input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\),#tabCheckin select\{min-height:44px\}/);
});

test('T1458.2 Cliente: no text under 11 px (the micro token and the home kicker)', () => {
  assert.match(CLIENT, /--fs-micro:11px;/); assert.equal(count(CLIENT, /--fs-micro:10(\.5)?px/g), 0);
  assert.match(COMP, /\.ux-home-k\{font-family: var\(--ux-font-mono\);font-size: 11px;/); assert.equal(count(COMP, /font-size:\s*(9|9\.5|10|10\.5)px/g), 0);
});

test('T1458.3 Cliente: no internal jargon on the athlete home, and the sync state is shown once', () => {
  assert.ok(!/Apply OFF/.test(ERGO), 'no "Apply OFF" in the athlete-facing copy'); assert.match(ERGO, /'Observación activa'/);
  assert.match(ERGO, /\(document\.querySelector\('\.hdr-user'\) \? '' : '<span class="ux-sync-pill"/, 'the card chip is only the fallback when the header has no chip');
});

test('T1458.4 Cliente: the profile footer separates Cerrar sesión from the action buttons and gives it a real outline; the floating check-in save clears the bottom bar; date pickers follow the theme', () => {
  assert.match(CLIENT, /\.logout-btn\{width:100%;min-height:48px;padding:12px;margin-top:28px;background:transparent;color:var\(--tx\);/);
  assert.match(CLIENT, /\.ci-float\{left:0;right:0;bottom:calc\(76px \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(CLIENT, /input\[type="date"\]\{color-scheme:dark\}\n:root\.light-mode input\[type="date"\]\{color-scheme:light\}/);
});

test('T1458.5 Coach: the active filter chip is a solid accent fill with dark text, the filter row fades instead of cutting a chip, placeholders fit one line', () => {
  assert.match(COACH, /\.vdsen-chip\.active \{\s*border-color: var\(--accent\);\s*background: var\(--accent\);\s*color: #0A0A0A;/);
  assert.match(COACH, /mask-image: linear-gradient\(to right, #000 calc\(100% - 28px\), transparent\)/); assert.match(COACH, /padding-right: 32px;/);
  assert.match(COACH, /placeholder="Acceso rápido a un cliente"/); assert.match(COACH, /placeholder="Nombre, correo o teléfono"/);
  assert.match(COACH, /aria-label="Buscar cliente"/); assert.match(COACH, /aria-label="Acceso rápido a cliente"/, 'the accessible names are unchanged');
});

test('T1458.6 Coach: file inputs cannot overflow, long headings do not carry a struck-through underline, the plan client selector has a visible label', () => {
  assert.match(COACH, /input\[type="file"\] \{ max-width: 100%; box-sizing: border-box; \}/);
  assert.match(COACH, /\.section h2\.text-2xl::after \{ display: none; \}/);
  assert.match(COACH, /<label for="planClientSelect"[^>]*>Cliente<\/label>\s*<select id="planClientSelect" class="input-field mb-3" aria-label="Cliente"><\/select>/);
});
