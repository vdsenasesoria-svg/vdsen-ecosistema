'use strict';
// T1453: the client's expediente is a full PAGE (it used to be a floating window). Presentation only: ids, tabs and logic stay.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const markup = COACH.slice(COACH.indexOf('<div id="clientModal"'), COACH.indexOf('<div class="bottom-nav-mobile"'));

test('T1453-1 the expediente is a page region, not a modal dialog, and keeps the park-on-logout hook', () => {
  assert.match(markup, /<div id="clientModal" class="modal-overlay client-page"/, 'keeps modal-overlay so logout parking still hides it');
  assert.ok(!/aria-modal="true"/.test(markup.slice(0, 300)), 'no longer announced as a modal dialog');
  assert.match(markup.slice(0, 300), /role="region"/);
});

test('T1453-2 header: back to the list, carousel arrows and name; no floating-window close button', () => {
  assert.match(markup, /onclick="closeClientModal\(\)"[^>]*client-page-back[^>]*>← Clientes</, 'back button goes through the unsaved-plan guard');
  assert.ok(markup.includes('onclick="navClient(-1)"') && markup.includes('onclick="navClient(1)"'));
  assert.ok(markup.includes('id="clientNavBar"') && markup.includes('id="modalClientBody"') && markup.includes('id="modalClientName"'));
  assert.ok(!markup.includes('title="Cerrar expediente"'), 'the ✕ of the floating window is gone');
});

test('T1453-3 page CSS: beside the sidebar on desktop, full width on phones above the mobile header, below the bottom nav', () => {
  assert.match(COACH, /#clientModal\.client-page \{[^}]*left: 236px;[^}]*z-index: 30;/);
  assert.match(COACH, /#clientModal\.client-page \{ left: 0; z-index: 36; \}/, 'covers the mobile header (z 35)');
  assert.match(COACH, /\.bottom-nav-mobile \{[^}]*z-index: 50;/, 'bottom navigation stays above the page');
  assert.match(COACH, /#clientModal \.client-page-head \{ position: sticky; top: 0;/);
  assert.match(COACH, /\.client-page-back \{ min-height: 44px;/);
  assert.match(COACH, /calc\(84px \+ env\(safe-area-inset-bottom/, 'content is never hidden under the bottom navigation');
});

test('T1453-4 opening scrolls to the top and adds one history entry; closing and Back return to the list', () => {
  const open = COACH.slice(COACH.indexOf('async function showClientDetail('), COACH.indexOf('async function showClientDetail(') + 3500);
  assert.match(open, /modal\.style\.display = "flex";\s*modal\.scrollTop = 0;\s*_pushClientPageHistory\(\);/);
  const close = COACH.slice(COACH.indexOf('async function closeClientModal()'), COACH.indexOf('async function navClient('));
  assert.match(close, /await _popClientPageHistory\(\);/);
  assert.match(close, /pushState\(\{ vdsenClientPage: 1 \}/);
  assert.match(close, /addEventListener\('popstate'/);
  assert.match(close, /closeClientModal\(\)\)\.then/, 'Back goes through the same guard; if the coach declines, the page gets its entry back');
});

test('T1453-5 other sections leave the page through the same guard (sidebar and bottom nav stay usable)', () => {
  const sec = COACH.slice(COACH.indexOf('async function showSection('), COACH.indexOf('async function showSection(') + 1500);
  assert.match(sec, /await closeClientModal\(\);/);
  assert.match(sec, /_cpage\.style\.display !== 'none'\) return;/, 'declining the unsaved-plan prompt keeps the page');
});

test('T1453-6 Escape and logout still close it; tabs, export and supervision are untouched', () => {
  assert.match(COACH, /cm\.style\.display === 'flex'\) closeClientModal\(\)/);
  assert.match(COACH, /document\.querySelectorAll\('\.modal-overlay'\)\.forEach\(m => \{ m\.style\.display = 'none'; \}\)/);
  for (const id of ['ctab_ficha', 'ctab_plan', 'ctab_seguimiento', 'ctab_mediciones', 'ctab_monitor', 'modalExportClientBtn', 'modalMoreMenu']) assert.ok(COACH.includes(id), id);
  assert.ok(COACH.includes('coachSupervisionBox') && COACH.includes('data-permit-revoke'));
});

test('T1453-7 every module script of the Coach still parses', () => {
  const cp = require('node:child_process'), os = require('node:os');
  const scripts = [...COACH.matchAll(/<script type="module"[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length >= 1);
  scripts.forEach((m, i) => {
    const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't1453-')), 'coach-' + i + '.mjs');
    fs.writeFileSync(p, m[1]);
    const r = cp.spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
});
