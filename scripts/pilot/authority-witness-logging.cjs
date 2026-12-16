'use strict';
// T917: a witness for the ledger head kept in Cloud Logging, a plane the database writer does not control and whose
// entries cannot be edited. Retention is that of the log bucket (30 days by default), so it is durable, not permanent.
const LOG_ID = 'vdsen-authority-anchor';

function createLoggingWitness({ project, token, chainId, fetcher = globalThis.fetch, lookbackDays = 30 }) {
  if (!project || !token || !/^[A-Za-z0-9_.-]{1,128}$/.test(String(chainId || ''))) throw new Error('WITNESS_CONFIGURATION');
  const logName = 'projects/' + project + '/logs/' + LOG_ID;
  async function call(method, body) {
    const res = await fetcher('https://logging.googleapis.com/v2/entries:' + method, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('WITNESS_UNAVAILABLE_' + res.status);
    return res.json();
  }
  return {
    publish: (anchor) => call('write', { entries: [{ logName, resource: { type: 'global' },
      jsonPayload: { chainId, seq: anchor.seq, hash: anchor.hash, mac: anchor.mac } }] }),
    // The furthest head ever published for this chain. An unreadable witness is an error, never "nothing seen".
    async latest() {
      const since = new Date(Date.now() - lookbackDays * 86400000).toISOString();
      let best = null, pageToken;
      do {
        const page = await call('list', { resourceNames: ['projects/' + project], pageSize: 1000, pageToken, orderBy: 'timestamp desc',
          filter: 'logName="' + logName + '" AND jsonPayload.chainId="' + chainId + '" AND timestamp>="' + since + '"' });
        for (const entry of page.entries || []) {
          const p = entry.jsonPayload || {}, seq = Number(p.seq);
          if (Number.isSafeInteger(seq) && seq > 0 && (!best || seq > best.seq)) best = { seq, hash: String(p.hash || ''), mac: String(p.mac || '') };
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
      return best;
    },
  };
}

module.exports = { createLoggingWitness, LOG_ID };
