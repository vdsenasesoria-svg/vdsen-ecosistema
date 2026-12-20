'use strict';
// T1283–T1287: server-side evaluation of a CLOSED session whose browser never produced `progrec_{W}_{D}`.
// It runs the client's own engine text (assets/progression-engine-core.js, derived from vdsen-cliente.html) over the confirmed evidence in Firestore.
// Invariants: never invents sets, closure, post-session answers or recovery data; never overwrites or writes a client entry (the result lives in memory for the
// materialization transaction and is tagged as SERVER_EVALUATOR); a browser-produced progrec always wins; no evidence => an explicit reason, never a guess.
const crypto = require('node:crypto');
const core = require('../assets/progression-engine-core.js');

const SOURCE = 'SERVER_EVALUATOR';

async function loadCoachExercises(db, coachId) {
  if (!coachId) return [];
  const snap = await db.collection('exercises').where('coachId', '==', coachId).get();
  const out = [];
  snap.forEach((d) => { out.push({ id: d.id, data: typeof d.data === 'function' ? d.data() : d.data }); });
  return out;
}

function evidenceTime(entries, week, day) {
  const re = new RegExp('^(log_' + week + '_' + day + '_\\d+_s\\d+|done_' + week + '_' + day + '|postsession_' + week + '_' + day + ')$');
  let max = 0;
  Object.keys(entries).forEach((k) => { if (re.test(k)) { const t = Number(entries[k] && entries[k].ts); if (Number.isFinite(t) && t > max) max = t; } });
  return max > 0 ? new Date(max).toISOString() : null;
}

// What the browser knew when it closed the session: nothing recorded after that instant (later sessions, later check-ins) may influence the evaluation of an earlier one.
function asOf(entries, atIso) {
  const cut = Date.parse(atIso);
  if (!Number.isFinite(cut)) return entries;
  const out = {};
  Object.keys(entries).forEach((k) => {
    const e = entries[k]; let t = e && Number(e.ts);
    if (!Number.isFinite(t) && e && e.calculatedAt) t = Date.parse(e.calculatedAt);
    if (!Number.isFinite(t) || t <= cut) out[k] = e;
  });
  return out;
}

function digestOf(entries, week, day) {
  const keep = Object.keys(entries).filter((k) => new RegExp('^(log_' + week + '_' + day + '_\\d+_s\\d+|done_' + week + '_' + day + '|postsession_' + week + '_' + day + ')$').test(k)).sort();
  return crypto.createHash('sha256').update(JSON.stringify(keep.map((k) => [k, entries[k]]))).digest('hex').slice(0, 24);
}

// entries: sanitized client entries; plan: the plans/{id} document; returns { entries: {progrec_W_D: parent}, outcomes: [{week, dayIndex, status, reason}] }
function deriveMissingProgrecs({ plan, planId, uid, entries, exerciseUnits, coachExercises, now }) {
  entries = entries || {};
  const derived = {}, outcomes = [];
  const closed = Object.keys(entries).map((k) => /^done_(\d+)_(\d+)$/.exec(k)).filter(Boolean).map((m) => ({ week: Number(m[1]), dayIndex: Number(m[2]) }))
    .sort((a, b) => a.week - b.week || a.dayIndex - b.dayIndex);
  for (const s of closed) {
    const key = 'progrec_' + s.week + '_' + s.dayIndex;
    if (entries[key]) { outcomes.push({ week: s.week, dayIndex: s.dayIndex, status: 'BROWSER_PROGREC_PRESENT' }); continue; }
    // calculatedAt is a property of the EVIDENCE (the latest persisted timestamp of this session), never of the clock of the pass: the same evidence gives the same key on every sweep
    const at = evidenceTime(entries, s.week, s.dayIndex) || now;
    let r;
    try { r = core.evaluateSession({ planData: plan, planId, uid, week: s.week, dayIndex: s.dayIndex, logs: evidenceTime(entries, s.week, s.dayIndex) ? asOf(entries, at) : entries, exerciseUnits, coachExercises, now: at }); }
    catch (e) { outcomes.push({ week: s.week, dayIndex: s.dayIndex, status: 'EVALUATION_ERROR', reason: String(e && e.message || e).split('\n')[0].slice(0, 60) }); continue; }
    if (r.status !== 'EVALUATED') { outcomes.push({ week: s.week, dayIndex: s.dayIndex, status: r.status, reason: r.reason, evidence: r.evidence }); continue; }
    const parent = Object.assign({}, r.progrec, { source: SOURCE, evaluator: { core: core.version, engineVersion: r.engineVersion || null, evidenceDigest: digestOf(entries, s.week, s.dayIndex), postsessionPartial: r.evidence.postPartial === true } });
    derived[key] = parent;
    outcomes.push({ week: s.week, dayIndex: s.dayIndex, status: 'DERIVED', recommendations: (r.progrec.recommendations || []).length });
  }
  return { entries: derived, outcomes };
}

module.exports = { deriveMissingProgrecs, loadCoachExercises, SOURCE };
