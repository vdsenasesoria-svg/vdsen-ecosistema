'use strict';

// Fixture for a provider that reports terminal, identity-bearing jobs.
function aliasProvider({ previous, clock = Date.now, getAlias, setAlias, onPromote, onRollback }) {
  let alias = previous, job = null, published, sequence = 0;
  const jobs = new Map();
  const currentAlias = getAlias || (() => alias);
  const move = setAlias || (id => { alias = id; });
  return {
    currentAlias,
    rollbackIdentity: async () => 'b'.repeat(40),
    readJob: async () => job,
    readJobById: async id => jobs.get(id),
    async post(type, toDeploymentId) {
      const fromDeploymentId = await currentAlias();
      const jobId = 'synthetic-alias-job-' + ++sequence;
      job = { jobId, type, fromDeploymentId, toDeploymentId, requestedAt: Math.max(clock(), (job?.requestedAt || 0) + 1),
        jobStatus: 'succeeded' };
      jobs.set(jobId, job);
      if (type === 'promote') {
        if (onPromote) {
          published = await onPromote({ deploymentId: toDeploymentId });
          if (!getAlias && published?.promoted === true) move(toDeploymentId);
        } else move(toDeploymentId);
      } else if (onRollback) await onRollback({ previousDeploymentId: toDeploymentId, candidateDeploymentId: fromDeploymentId });
      else move(toDeploymentId);
      return { httpStatus: 201, jobId };
    },
    verifyPromotion: async ({ deploymentId }) => published ?? { promoted: true, deploymentId,
      productionAliasDeploymentId: deploymentId, verifiedPublicPaths: 46 },
  };
}

function mapTransactions(store, beforeWrite = () => {}) {
  const doc = key => ({ key, async get() {
    return { exists: store.has(key), data: () => structuredClone(store.get(key)) };
  } });
  let tail = Promise.resolve();
  return { doc, runTransaction(fn) {
    const result = tail.then(async () => {
      const writes = [];
      const res = await fn({ get: ref => ref.get(), set(ref, value, opts) { writes.push({ ref, value, opts }); } });
      for (const { ref, value } of writes) beforeWrite(ref.key, value);
      for (const { ref, value, opts } of writes) store.set(ref.key,
        structuredClone(opts?.merge ? { ...store.get(ref.key), ...value } : value));
      return res;
    });
    tail = result.catch(() => {});
    return result;
  } };
}

module.exports = { aliasProvider, mapTransactions };
