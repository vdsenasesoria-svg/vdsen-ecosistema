// VDSEN coach client list: who is listed, how search works and what the screen says about it. Display only; it reads
// nothing by itself and grants nothing.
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
    if (!listed) return { stage: 'server', text: 'Está en el servidor pero no en la lista cargada: toca Actualizar.' };
    var flags = listed.flags || {};
    if (!matches(listed.hay, query)) return { stage: 'search', text: 'Está cargado; el texto del buscador no coincide.' };
    if (!inFilter(flags, filter)) return { stage: 'filtered', text: flags.archived ? 'Está archivado: míralo en el filtro Archivados.' : 'Está cargado; el filtro activo lo oculta: toca Todos.' };
    return { stage: 'shown', text: 'Está en la lista.' };
  }

  return { normalize: normalize, haystack: haystack, matches: matches, inFilter: inFilter, view: view, countText: countText, explain: explain };
});
