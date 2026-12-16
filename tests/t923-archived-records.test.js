'use strict';
// T923: archiving keeps everything, takes the record out of the daily work and grants or restores no authority.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const eligibility = require('../api/_clientEligibility.js');

const coach = fs.readFileSync('vdsen-coach.html', 'utf8');
const renewals = fs.readFileSync('assets/coach-renewals.js', 'utf8');

test('an archived record is never eligible, whatever else it keeps', () => {
  assert.equal(eligibility.isClientStatusValid({ activePlanId: 'p', archived: true }), false);
  assert.equal(eligibility.isClientStatusValid({ activePlanId: 'p', archived: false }), true);
});

test('reactivating only lifts the archive mark: no plan, membership or authority is written', () => {
  const start = coach.indexOf('reactivateClient');
  const body = coach.slice(coach.indexOf('updateDoc', start), coach.indexOf('updateDoc', start) + 200);
  assert.match(coach, /updateDoc\(doc\(db, 'clients', uid\), \{ archived: false \}\)/);
  assert.doesNotMatch(body, /releaseControl|autoApplyCanary|activePlanId/);
});

test('the home centre and the renewal reminders leave archived records out', () => {
  assert.match(coach, /clients = \(preloaded\.clients \|\| \[\]\)\.filter\(c => c\.archived !== true\);/);
  assert.match(coach, /if \(d\.data\(\)\.archived !== true\) clients\.push/);
  assert.match(renewals, /archived === true\) out\.notice = null;/);
  assert.match(renewals, /c\.archived !== true; \}\)\.map/);
});
