'use strict';

const crypto = require('node:crypto');

function isValidExecutorUrl(rawUrl, allowLocalHttp = false) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') return true;
    if (allowLocalHttp && parsed.protocol === 'http:' &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return true;
    }
    return false;
  } catch (_) {
    return false;
  }
}

function isOperationalExecutorEnabled(env = process.env, opts = {}) {
  const flag = env && (env.VDSEN_OPERATIONAL_EXECUTOR_ENABLED === 'true' || env.VDSEN_EXECUTOR_ENABLED === 'true');
  if (!flag) return false;
  return isValidExecutorUrl(env.VDSEN_OPERATIONAL_EXECUTOR_URL, Boolean(opts.allowLocalHttp));
}

function hasConfirmedReceipt(verb, result) {
  if (!result || typeof result !== 'object') return false;
  if (verb === 'activate-plan') {
    return Boolean(
      typeof result.status === 'string' &&
      (result.status === 'COMMITTED' ||
       result.status === 'COMMITTED_CLOSED' ||
       result.status === 'ALREADY_COMMITTED' ||
       result.status === 'OPERATIONAL_ENROLLED') &&
      typeof result.operationId === 'string' &&
      result.operationId.length > 0
    );
  }
  if (verb === 'materialize-progression') {
    return typeof result.status === 'string' && result.status.length > 0;
  }
  if (verb === 'apply-pending' || verb === 'consume-pending') {
    return Array.isArray(result);
  }
  return false;
}

function createOperationalExecutorClient({
  baseUrl,
  getServiceOidcToken,
  timeoutMs = 15000,
  fetchImpl = globalThis.fetch,
  allowLocalHttp = false,
} = {}) {
  if (!isValidExecutorUrl(baseUrl, allowLocalHttp)) {
    throw new Error('EXECUTOR_CLIENT_URL_INVALID');
  }
  if (typeof getServiceOidcToken !== 'function') {
    throw new Error('EXECUTOR_CLIENT_OIDC_PROVIDER_REQUIRED');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('EXECUTOR_CLIENT_FETCH_REQUIRED');
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');

  return {
    async execute({ verb, payload = {}, firebaseIdToken, expectedPlanRevision } = {}) {
      if (!firebaseIdToken || typeof firebaseIdToken !== 'string') {
        return { ok: false, confirmed: false, status: 401, code: 'FIREBASE_TOKEN_MISSING' };
      }
      let oidcToken;
      try {
        oidcToken = await getServiceOidcToken(normalizedBase);
      } catch (_) {
        return { ok: false, confirmed: false, status: 503, code: 'EXECUTOR_OIDC_UNAVAILABLE' };
      }
      if (!oidcToken || typeof oidcToken !== 'string') {
        return { ok: false, confirmed: false, status: 503, code: 'EXECUTOR_OIDC_UNAVAILABLE' };
      }

      const bodyObj = { ...payload, verb };
      const rawBody = JSON.stringify(bodyObj);
      const bodyDigest = crypto.createHash('sha256').update(rawBody, 'utf8').digest('hex');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl(normalizedBase + '/v1/execute', {
          method: 'POST',
          headers: {
            'Authorization': 'Bearer ' + oidcToken,
            'X-Vdsen-Firebase-Token': firebaseIdToken,
            'X-Vdsen-Body-Sha256': bodyDigest,
            'Content-Type': 'application/json',
          },
          body: rawBody,
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        return {
          ok: false,
          confirmed: false,
          status: 503,
          code: err && err.name === 'AbortError' ? 'EXECUTOR_TIMEOUT' : 'EXECUTOR_UNAVAILABLE',
        };
      }
      clearTimeout(timer);

      let data = null;
      try {
        data = await res.json();
      } catch (_) {
        return {
          ok: false,
          confirmed: false,
          status: res.status || 502,
          code: 'EXECUTOR_INDETERMINATE',
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          confirmed: false,
          status: res.status,
          code: (data && data.error) || 'EXECUTOR_REJECTED',
        };
      }

      // Never treat HTTP 200/202 as confirmed without verified receipt/result and exact revision if requested
      if (!data || data.ok !== true || data.verb !== verb || !hasConfirmedReceipt(verb, data.result)) {
        return {
          ok: false,
          confirmed: false,
          status: 502,
          code: 'EXECUTOR_INDETERMINATE',
        };
      }
      if (expectedPlanRevision !== undefined && verb === 'activate-plan' &&
          data.result && data.result.planRevision !== undefined &&
          data.result.planRevision !== expectedPlanRevision) {
        return {
          ok: false,
          confirmed: false,
          status: 409,
          code: 'EXECUTOR_REVISION_MISMATCH',
        };
      }

      return {
        ok: true,
        confirmed: true,
        status: 200,
        runtimeSha: data.runtimeSha || null,
        deploymentId: data.deploymentId || null,
        result: data.result,
      };
    },
  };
}

module.exports = {
  isValidExecutorUrl,
  isOperationalExecutorEnabled,
  hasConfirmedReceipt,
  createOperationalExecutorClient,
};
