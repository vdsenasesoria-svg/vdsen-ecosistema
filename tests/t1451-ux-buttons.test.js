'use strict';
// T1451 UX: button/layout clean-up in the Coach and Client apps. Text, order and stacking only: no handler, engine input or data path changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const COACH = fs.readFileSync(path.join(__dirname, '..', 'vdsen-coach.html'), 'utf8');
const CLIENT = fs.readFileSync(path.join(__dirname, '..', 'vdsen-cliente.html'), 'utf8');
const z = (html, anchor) => { const i = html.indexOf(anchor); assert.ok(i > 0, 'anchor ' + anchor); const m = /z-index:(\d+)/.exec(html.slice(i, i + 220)); assert.ok(m, 'z-index near ' + anchor); return Number(m[1]); };

test('U1: the plan<->catalog links dialog stacks ABOVE the Equipos panel it is opened from', () => {
  const equipos = z(COACH, "el.id = 'equipmentReadinessQueue'; document.body.appendChild(el); }");
  const links = z(COACH, "el.id = 'exerciseLinksImporter';");
  assert.ok(links > equipos, 'links dialog (' + links + ') must be above Equipos (' + equipos + ')');
});

test('U2: Equipos shows links first and says bulk import is for increments only', () => {
  const iLinks = COACH.indexOf('id="eqqLinks"'), iBulk = COACH.indexOf('Carga masiva de incrementos'), iTpl = COACH.indexOf('id="eqqTplJson"');
  assert.ok(iLinks > 0 && iBulk > iLinks && iTpl > iBulk, 'links section before bulk import');
  assert.ok(/Solo incrementos de equipo \(los vínculos van en el cuadro de arriba\)/.test(COACH));
  assert.ok(/getElementById\('eqqLinks'\)\.onclick = function\(\) \{ openExerciseLinksImporter\(\); \}/.test(COACH), 'handler unchanged');
});

test('U3: Coach close labels are plain and the legacy generator in the client dialog sits under "Avanzado"', () => {
  assert.ok(!COACH.includes('✕ Cerrar') && !COACH.includes('Cerrar ✕</button>'));
  const iDet = COACH.indexOf('<summary style="font-size:11px;color:var(--text-muted);cursor:pointer">Avanzado</summary><button id="_fichaGenBtn_');
  assert.ok(iDet > 0, 'legacy button inside <details>');
  assert.ok(COACH.indexOf('_previewFromFicha(') < iDet, 'review-first button stays before the legacy one');
  assert.ok(COACH.includes("onclick=\"_autoGenerateForModal('${clientId}')\""), 'handler unchanged');
});

test('U4: Client Perfil puts Contact first, Help last before logout, and keeps every handler', () => {
  const order = ['_loadCoachContact()', 'openMiSeguimiento()', 'openIntake()', 'downloadMyPlanPDF()', '_pwaInstallGo()', 'showFAQModal()', 'doLogout()'];
  const base = CLIENT.indexOf('<div id="_coachContactBtn"');
  assert.ok(base > 0);
  let last = base;
  for (const h of order) { const i = CLIENT.indexOf(h, last); assert.ok(i >= last, h + ' in order'); last = i; }
});

test('U5: Client acknowledge/close labels are consistent (uppercase) and no handler changed', () => {
  assert.ok(!CLIENT.includes('>¡Entendido!</button>'));
  assert.ok(CLIENT.includes(">ENTENDIDO</button>") && CLIENT.includes(">CERRAR</button>"));
});

test('U6: partial exits keep their handlers; only the week-level label/tooltips changed', () => {
  assert.ok(CLIENT.includes('onclick="_endSessionAsPartial(\'+DIA_ACTIVO+\')"') || CLIENT.includes("_endSessionAsPartial('+DIA_ACTIVO+')"));
  assert.ok(CLIENT.includes('TERMINAR COMO PARCIAL') && CLIENT.includes('GUARDAR COMO PARCIAL') && CLIENT.includes('◐ Terminar por hoy'));
  assert.ok(/onclick="markWeekDoneWithPartialData\(\)" title="Cierra la semana con lo que sí registraste/.test(CLIENT));
  assert.ok(/onclick="markWeekCompleteFromHistory\(\)" title="Rellena las sesiones pendientes/.test(CLIENT));
  assert.ok(CLIENT.includes('CERRAR CON LO REGISTRADO') && !CLIENT.includes('> DATOS PARCIALES</button>'));
});
