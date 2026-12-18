#!/usr/bin/env node
'use strict';
// T953: read-only reconciliation of client identities across accounts, profiles, plans, logbooks and the phone index.
// It only reads (GET) with field masks, keeps everything in memory, writes nothing anywhere and repairs nothing.
//   node scripts/audit/identity-reconciliation.cjs --project <id> [--detail]
// --detail prints four characters of each id and its findings. Names, addresses and numbers are never printed.

const normalize = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// input: { coaches:[{id}], clients:[{id,coachId,displayName,email,phone,archived,activePlanId}], plans:[{id,clientId,status}],
//          phones:[{uid,email}], accounts:[{id,email,disabled}]|null, logs:[{id,planId,activeMesocycle}] }
// → { records:[{id, findings:[...]}], totals:{ finding: count } }
function reconcile(input) {
  const { coaches = [], clients = [], plans = [], phones = [], accounts = null, logs = [] } = input || {};
  const coachIds = new Set(coaches.map((c) => c.id)), profiles = new Map(clients.map((c) => [c.id, c]));
  const planById = new Map(plans.map((p) => [p.id, p])), accountById = new Map((accounts || []).map((a) => [a.id, a]));
  const logById = new Map(logs.map((l) => [l.id, l]));
  const found = new Map();
  const add = (id, finding) => { if (!found.has(id)) found.set(id, new Set()); found.get(id).add(finding); };
  const groups = new Map();
  for (const c of clients) {
    found.set(c.id, found.get(c.id) || new Set());
    if (!c.coachId || !coachIds.has(c.coachId)) add(c.id, 'LIST_VISIBILITY_ERROR');   // no coach list can show it
    if (!normalize(c.displayName)) add(c.id, 'MISSING_DISPLAY_NAME');
    if (c.archived === true) add(c.id, 'ARCHIVED');
    if (accounts && !accountById.has(c.id)) add(c.id, 'MISSING_AUTH');
    const account = accountById.get(c.id);
    if (account && account.email && c.email && normalize(account.email) !== normalize(c.email)) add(c.id, 'IDENTITY_MISMATCH');
    if (c.activePlanId) {
      const plan = planById.get(c.activePlanId);
      if (!plan || (plan.clientId && plan.clientId !== c.id)) add(c.id, 'PLAN_BINDING_MISMATCH');
    }
    const log = logById.get(c.id);
    // A logbook still on another plan with the new mesocycle not created is a normal, not yet trained, new plan.
    if (c.activePlanId && log && log.planId && log.planId !== c.activePlanId && !log.activeMesocycle) add(c.id, 'UNSTARTED_MESOCYCLE');
    for (const key of [c.email && 'email:' + normalize(c.email), c.phone && 'phone:' + String(c.phone).replace(/\D/g, '')].filter(Boolean)) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c.id);
    }
  }
  for (const ids of groups.values()) if (ids.length > 1) ids.forEach((id) => add(id, 'DUPLICATE_PROFILE'));
  for (const entry of phones) {
    if (!entry.uid) continue;
    if (!profiles.has(entry.uid)) { add(entry.uid, 'MISSING_PROFILE'); continue; }
    const account = accountById.get(entry.uid);
    if (account && account.email && entry.email && normalize(account.email) !== normalize(entry.email)) add(entry.uid, 'IDENTITY_MISMATCH');
  }
  for (const plan of plans) if (plan.clientId && !profiles.has(plan.clientId) && !coachIds.has(plan.clientId)) add(plan.clientId, 'MISSING_PROFILE');
  const records = [...found].map(([id, set]) => ({ id, findings: set.size ? [...set].sort() : ['CONSISTENT'] }));
  const totals = {};
  for (const r of records) for (const f of r.findings) totals[f] = (totals[f] || 0) + 1;
  return { records, totals };
}

async function read(project) {
  const { execSync } = require('node:child_process');
  const token = execSync((process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud') + ' auth print-access-token', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  const headers = { authorization: 'Bearer ' + token, 'x-goog-user-project': project };
  const base = 'https://firestore.googleapis.com/v1/projects/' + project + '/databases/(default)/documents/';
  const plain = (v) => { const [k, x] = Object.entries(v)[0]; return k === 'integerValue' || k === 'doubleValue' ? Number(x) : k === 'nullValue' ? null : x; };
  const list = async (collection, fields) => {
    const out = []; let page = '';
    do {
      const query = new URLSearchParams({ pageSize: '300' });
      for (const f of fields) query.append('mask.fieldPaths', f);
      if (page) query.set('pageToken', page);
      const r = await fetch(base + collection + '?' + query, { headers });
      if (!r.ok) throw new Error(collection + ' HTTP ' + r.status);
      const j = await r.json();
      for (const d of j.documents || []) out.push(Object.assign({ id: d.name.split('/').pop() }, Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, plain(v)]))));
      page = j.nextPageToken || '';
    } while (page);
    return out;
  };
  const coaches = await list('coaches', ['role']);
  const clients = await list('clients', ['coachId', 'displayName', 'email', 'phone', 'archived', 'activePlanId']);
  const plans = await list('plans', ['clientId', 'status']);
  const phones = await list('phone_index', ['uid', 'email']);
  const logs = await list('logs', ['planId']);
  for (const log of logs) {
    const client = clients.find((c) => c.id === log.id);
    if (!client || !client.activePlanId || log.planId === client.activePlanId) continue;
    const r = await fetch(base + 'logs/' + log.id + '/mesos/' + client.activePlanId + '?mask.fieldPaths=planId', { headers });
    log.activeMesocycle = r.ok;
  }
  // Accounts: only the identifier, address and state are requested, so no password data is transferred.
  let accounts = [], page = '';
  do {
    const url = 'https://identitytoolkit.googleapis.com/v1/projects/' + project + '/accounts:batchGet?maxResults=1000&fields=users(localId,email,disabled),nextPageToken' + (page ? '&nextPageToken=' + encodeURIComponent(page) : '');
    const r = await fetch(url, { headers });
    if (!r.ok) { accounts = null; break; }
    const j = await r.json();
    accounts.push(...(j.users || []).map((u) => ({ id: u.localId, email: u.email, disabled: !!u.disabled })));
    page = j.nextPageToken || '';
  } while (page);
  return { coaches, clients, plans, phones, accounts, logs };
}

async function main() {
  const i = process.argv.indexOf('--project');
  const project = i > 0 ? process.argv[i + 1] : '';
  if (!/^[a-z0-9-]+$/.test(project || '')) throw new Error('Indica el proyecto: --project <id>');
  const input = await read(project);
  const result = reconcile(input);
  console.log('perfiles ' + input.clients.length + ' · planes ' + input.plans.length + ' · entradas telefónicas ' + input.phones.length
    + ' · cuentas ' + (input.accounts ? input.accounts.length : 'no disponibles'));
  console.log(Object.entries(result.totals).sort().map(([k, v]) => k + ' ' + v).join(' · '));
  if (process.argv.includes('--detail')) {
    for (const r of result.records) if (r.findings[0] !== 'CONSISTENT') console.log('·' + r.id.slice(0, 4) + ' ' + r.findings.join(', '));
  }
}

module.exports = { reconcile };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
