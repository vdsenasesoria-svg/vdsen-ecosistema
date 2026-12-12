'use strict';

// T894: transactional in-memory Firestore double for OFFLINE tests of the protected operational transactions.
// It models the properties those transactions depend on: per-document revisions exposed as `updateTime`,
// reads-before-writes, optimistic concurrency with automatic retry (a read document changed by someone else
// forces the whole transaction function to run again), atomic commit, `create` conflicts, and shallow `set`/`merge`.
// It is NOT a substitute for the Firestore emulator; it removes the network and the JVM, nothing else.

const BASE_SECONDS = 1_800_000_000;

function mergeDeep(dst, src) {
  const out = { ...(dst || {}) };
  for (const [k, v] of Object.entries(src)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? mergeDeep(out[k], v) : v;
  }
  return out;
}

function createMemoryDb(initial = {}, { projectId = 'demo-t894-offline', maxAttempts = 5 } = {}) {
  const store = new Map();
  let tick = 0;
  const bump = () => ++tick;
  for (const [path, value] of Object.entries(initial)) store.set(path, { data: structuredClone(value), rev: bump() });
  const db = {
    projectId, store, committedPaths: [], commits: 0, attempts: 0, beforeCommit: null,
    doc: path => ({ path, id: path.split('/').pop(), get: async () => ({ exists: store.has(path), data: () => structuredClone(store.get(path).data) }) }),
    raw: path => (store.has(path) ? structuredClone(store.get(path).data) : null),
    put(path, value) { store.set(path, { data: structuredClone(value), rev: bump() }); },
    touch(path) { const e = store.get(path); if (e) e.rev = bump(); },
    remove(path) { store.delete(path); bump(); },
    dump() { return JSON.stringify([...store.entries()].map(([p, e]) => [p, e.data]).sort(([a], [b]) => (a < b ? -1 : 1))); },
    async runTransaction(fn, options = {}) {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        db.attempts++;
        const reads = new Map();
        const buffered = [];
        const tx = {
          async get(ref) {
            if (buffered.length > 0) throw new Error('FIRESTORE_READS_AFTER_WRITES');
            const entry = store.get(ref.path);
            reads.set(ref.path, entry ? entry.rev : 0);
            const snap = {
              exists: Boolean(entry), ref,
              data: () => (entry ? structuredClone(entry.data) : undefined),
              updateTime: entry ? { seconds: BASE_SECONDS + entry.rev, nanoseconds: 0 } : undefined,
            };
            return snap;
          },
          set(ref, value, opts) { buffered.push({ kind: 'set', path: ref.path, value, merge: opts?.merge === true }); },
          update(ref, value) { buffered.push({ kind: 'update', path: ref.path, value }); },
          create(ref, value) { buffered.push({ kind: 'create', path: ref.path, value }); },
        };
        const result = await fn(tx);
        if (options.readOnly === true) return result;
        if (typeof db.beforeCommit === 'function') await db.beforeCommit({ attempt, db });
        const stale = [...reads].some(([path, rev]) => (store.has(path) ? store.get(path).rev : 0) !== rev);
        if (stale) {
          if (attempt === maxAttempts) throw new Error('FIRESTORE_ABORTED_CONTENTION');
          continue;
        }
        for (const w of buffered) {
          if (w.kind === 'create' && store.has(w.path)) throw new Error('FIRESTORE_ALREADY_EXISTS:' + w.path);
          if (w.kind === 'update' && !store.has(w.path)) throw new Error('FIRESTORE_NOT_FOUND:' + w.path);
        }
        const revision = bump();
        for (const w of buffered) {
          const current = store.get(w.path)?.data;
          const data = w.kind === 'update' ? { ...current, ...structuredClone(w.value) }
            : w.kind === 'set' && w.merge ? mergeDeep(current, structuredClone(w.value)) : structuredClone(w.value);
          store.set(w.path, { data, rev: revision });
          db.committedPaths.push(w.path);
        }
        if (buffered.length > 0) db.commits++;
        return result;
      }
      throw new Error('FIRESTORE_ABORTED_CONTENTION');
    },
  };
  return db;
}

module.exports = { createMemoryDb };
