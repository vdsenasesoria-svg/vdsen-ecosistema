// T554: ICS / Pump / RIR of the previous set must NEVER silently become the next set's value (untouched must stay absent).
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs');
const SRC = fs.readFileSync('vdsen-cliente.html', 'utf8');
test('T554.1 the live set card derives ICS and Pump ONLY from the set own saved record', () => {
  assert.ok(!/_prevSesIcs/.test(SRC), 'no previous-set ICS default');
  assert.ok(!/_prevSesPump/.test(SRC), 'no previous-set Pump default');
  assert.ok(SRC.includes("_icsChoiceHtml('ics_'+key, saved.ics)"), 'ICS value = saved.ics only');
  assert.ok(/var _initPump = saved\.pump \|\| null;/.test(SRC), 'Pump selection = saved.pump only');
});
// Simple logging (owner request): load / reps of the previous set of THIS session are offered as a visible grey placeholder that is saved only when the athlete
// taps RIR or GUARDAR with the field blank. RIR, ICS and Pump are never carried, and no input is ever pre-filled with a value.
test('T554.2 the only carry is load / reps as a visible placeholder (data-same), announced on screen', () => {
  assert.ok(/data-same="'\+_escHTml\(_same\.c\)/.test(SRC) && /data-same="'\+_escHTml\(_same\.r\)/.test(SRC));
  assert.equal((SRC.match(/data-same="/g) || []).length, 2, 'only the load and reps inputs can carry');
  assert.ok(/Si hiciste eso, solo toca tu RIR\./.test(SRC));
});
test('T554.3 no previous-set value feeds an input value; RIR is not carried; only straight, homogeneous sets repeat', () => {
  assert.ok(!/_prevSesRir/.test(SRC.replace(/var _prevSesRir\s*=[^\n]*\n/g, '')), 'previous-set RIR is never wired');
  assert.ok(/var carga\s*=\s*saved\.carga\s*\|\|\s*'';/.test(SRC) && /var reps\s*=\s*saved\.reps\s*\|\|\s*'';/.test(SRC));
  assert.ok(/var _simpleSet = \(_techLower === '' \|\| _techLower === 'straight'\) && !_isY3T && !_isHeteroSets && !setIsDrop;/.test(SRC));
});
test('T554.4 nutrition tab: the kcal fallback needs REAL numeric macros (an empty plan must not render "NaN kcal")', () => {
  assert.ok(/isFinite\(parseFloat\(prot\)\) && isFinite\(parseFloat\(carb\)\) && isFinite\(parseFloat\(gras\)\)/.test(SRC));
  assert.ok(/!isFinite\(parseFloat\(kcal\)\)\) kcal = '—';/.test(SRC));
});
