// VDSEN coach client list: who is listed, how search works and what the screen says about it. Display only; it grants
// nothing and only reads when the page asks it to, with the signed-in Coach's own session.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.VDSENCoachClientList = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Lower case, without accents, single spaces.
  function normalize(value) {
    return String(value == null ? '' : value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function haystack(client) {
    var c = client || {};
    return normalize([c.displayName, c.email, c.phone].filter(Boolean).join(' '));
  }

  // Every word typed must appear, in any order.
  function matches(hay, query) {
    var words = normalize(query).split(' ').filter(Boolean);
    return words.every(function (w) { return String(hay || '').indexOf(w) !== -1; });
  }

  // flags: { archived, pending, status, noplan, renew, logerr }. "all" is every record that is not archived, whatever its
  // plan, commercial or engine state; archived records have their own filter.
  function inFilter(flags, filter) {
    var f = flags || {};
    if (filter === 'archived') return !!f.archived;
    if (f.archived) return false;
    if (!filter || filter === 'all') return true;
    if (filter === 'active' || filter === 'inactive') return f.status === filter;
    return !!f[filter];
  }

  // rows: [{ hay, flags }] → { visible: [indexes], shown, total, archived, archivedMatches }
  function view(rows, filter, query) {
    var out = { visible: [], shown: 0, total: 0, archived: 0, archivedMatches: 0 };
    (rows || []).forEach(function (row, i) {
      var archived = !!(row.flags && row.flags.archived);
      if (archived) out.archived += 1;
      if (archived === (filter === 'archived')) out.total += 1;
      var found = matches(row.hay, query);
      if (archived && found && filter !== 'archived' && normalize(query)) out.archivedMatches += 1;
      if (found && inFilter(row.flags, filter)) out.visible.push(i);
    });
    out.shown = out.visible.length;
    return out;
  }

  function countText(state) {
    var noun = state.total === 1 ? ' cliente' : ' clientes';
    return 'Mostrando ' + state.shown + ' de ' + state.total + noun + (state.archived ? ' · archivados: ' + state.archived : '');
  }

  // Why a record the server has is not on screen. stage: 'server' (not in the app's list) | 'filtered' | 'search' | 'shown'.
  function explain(client, listed, filter, query) {
    if (!listed) return { stage: 'server', text: 'Está en el servidor pero no en la lista cargada.' };
    var flags = listed.flags || {};
    if (!matches(listed.hay, query)) return { stage: 'search', text: 'Está cargado; el texto del buscador no coincide.' };
    if (!inFilter(flags, filter)) return { stage: 'filtered', text: flags.archived ? 'Está archivado: míralo en el filtro Archivados.' : 'Está cargado; el filtro activo lo oculta: toca Todos.' };
    return { stage: 'shown', text: 'Está en la lista.' };
  }

  // T951: the list as the server holds it, read without the app's stored copy (plain REST with the Coach's own token, so
  // the same security rules apply and nothing cached or unsent on this device can change the answer).
  var LIST_FIELDS = ['displayName', 'email', 'phone', 'archived', 'activePlanId'];

  function plain(value) {
    var v = value || {};
    if ('stringValue' in v) return v.stringValue;
    if ('booleanValue' in v) return v.booleanValue;
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return v.doubleValue;
    return null;
  }

  function parseServerList(rows) {
    return (Array.isArray(rows) ? rows : []).filter(function (r) { return r && r.document; }).map(function (r) {
      var out = { id: String(r.document.name).split('/').pop() }, fields = r.document.fields || {};
      LIST_FIELDS.forEach(function (k) { if (fields[k]) out[k] = plain(fields[k]); });
      return out;
    });
  }

  // options: { fetch, projectId, coachId, token }
  function fetchServerList(options) {
    var url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(options.projectId) + '/databases/(default)/documents:runQuery';
    var query = { from: [{ collectionId: 'clients' }],
      where: { fieldFilter: { field: { fieldPath: 'coachId' }, op: 'EQUAL', value: { stringValue: options.coachId } } },
      select: { fields: LIST_FIELDS.map(function (f) { return { fieldPath: f }; }) } };
    return options.fetch(url, { method: 'POST', cache: 'no-store',
      headers: { authorization: 'Bearer ' + options.token, 'content-type': 'application/json' },
      body: JSON.stringify({ structuredQuery: query }) }).then(function (response) {
      if (!response.ok) throw new Error('SERVER_LIST_HTTP_' + response.status);
      return response.json();
    }).then(parseServerList);
  }

  // What the server has and the screen lacks, and the other way round.
  function compare(serverRecords, shownIds) {
    var shown = {}, server = {};
    (shownIds || []).forEach(function (id) { shown[id] = true; });
    (serverRecords || []).forEach(function (r) { server[r.id] = true; });
    return { missing: (serverRecords || []).filter(function (r) { return !shown[r.id]; }),
      extra: (shownIds || []).filter(function (id) { return !server[id]; }) };
  }

  // 'ok' | 'recheck' (a record may have changed between both reads) | 'switch' (stop using the stored copy) | 'warn'.
  function nextStep(diff, rechecked, serverOnly) {
    if (!diff || (!diff.missing.length && !diff.extra.length)) return 'ok';
    if (!rechecked) return 'recheck';
    return serverOnly ? 'warn' : 'switch';
  }

  // Writes stored on this device and not yet sent, by any account on it (both apps share the store). Read only.
  function countPendingWrites(idb, projectId) {
    var name = 'firestore/[DEFAULT]/' + projectId + '/main';
    if (!idb || typeof idb.databases !== 'function') return Promise.resolve(null);
    return idb.databases().then(function (all) {
      if (!all.some(function (d) { return d.name === name; })) return 0;
      return new Promise(function (resolve) {
        var open = idb.open(name);
        open.onerror = function () { resolve(null); };
        open.onsuccess = function () {
          var db = open.result, done = function (value) { db.close(); resolve(value); };
          try {
            var count = db.transaction(['mutations'], 'readonly').objectStore('mutations').count();
            count.onsuccess = function () { done(count.result); };
            count.onerror = function () { done(null); };
          } catch (e) { done(null); }
        };
      });
    }).catch(function () { return null; });
  }

  // A diagnosis that can be pasted anywhere: figures and states only, never names, contacts, tokens or full ids.
  function report(facts) {
    var f = facts || {}, n = function (v) { return v === null || v === undefined ? 'sin dato' : String(v); };
    return ['VDSEN Coach · diagnóstico de clientes',
      'versión: ' + n(f.build) + ' · origen: ' + n(f.host),
      'lectura: ' + (f.serverOnly ? 'directa del servidor' : 'con copia guardada en el dispositivo') + ' · conexión: ' + (f.online ? 'en línea' : 'sin conexión'),
      'última carga confirmada: ' + n(f.confirmedAt),
      'servidor (lectura directa): ' + n(f.server) + ' · archivadas: ' + n(f.archived),
      'cargadas: ' + n(f.loaded) + ' · únicas: ' + n(f.unique) + ' · pasan el filtro: ' + n(f.filtered) + ' · dibujadas: ' + n(f.drawn),
      'faltan en pantalla: ' + n(f.missing) + ' · sobran: ' + n(f.extra),
      'cambios sin enviar en el dispositivo: ' + n(f.pending),
      'service worker: ' + n(f.worker),
      'error de carga: ' + n(f.error),
      'navegador: ' + n(f.agent)].join('\n');
  }

  return { normalize: normalize, haystack: haystack, matches: matches, inFilter: inFilter, view: view, countText: countText, explain: explain,
    parseServerList: parseServerList, fetchServerList: fetchServerList, compare: compare, nextStep: nextStep,
    countPendingWrites: countPendingWrites, report: report };
});
