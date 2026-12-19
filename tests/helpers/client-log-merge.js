'use strict';
// T593-R: the per-entry merge helpers of vdsen-cliente.html (extracted from the real source) for the sandboxes that run the real _doSaveLogs.
const fs = require('node:fs');
const path = require('node:path');
const client = fs.readFileSync(path.join(__dirname, '..', '..', 'vdsen-cliente.html'), 'utf8');
function extract(decl) { const start = client.indexOf(decl), b = client.indexOf('{', start); let d = 0; if (start < 0) throw new Error(decl); for (let i = b; i < client.length; i++) { d += (client[i] === '{') - (client[i] === '}'); if (!d) return client.slice(start, i + 1); } throw new Error(decl); }
const NAMES = ['_cloneJ', '_deepEq', '_hasKey', '_logsMirrorDiverged', '_noSts', '_mapDiff', '_setBaselines', '_resetLogsConcurrencyState', '_applyDiffToBaseline', '_commitSentToBaseline', '_overlayDirty', '_journalLogConflicts', '_adoptRemoteLogs', '_remoteHasNews', '_buildMergeWrite', '_guardedRootWrite'];
// Test-only: lets the transaction double read the sandbox's ACTIVE_PLAN_ID (the plan the sandbox's server binds the client to by default).
const ACTIVE_PLAN_PROBE_SRC = "try { if (typeof FB !== 'undefined' && FB && typeof FB === 'object' && !FB.__activePlanOf) FB.__activePlanOf = function() { return typeof ACTIVE_PLAN_ID !== 'undefined' ? ACTIVE_PLAN_ID : undefined; }; } catch (_e) {}";
const MERGE_HELPERS_SRC = 'var _logsBaseline = null, _unitsBaseline = null, _histBaseline = null, _logsHeal = true, _remoteWeekSeen = 0;\n' + NAMES.map((n) => extract('function ' + n + '(')).join('\n') + '\n' + ACTIVE_PLAN_PROBE_SRC;
// SDK symbols a sandboxed FB needs for the field-path merge write
function FieldPath() { this.segments = Array.prototype.slice.call(arguments); }
const DELETE = { __delete: true };
// T891: the real _guardedRootWrite needs FB.runTransaction. Test double only (never production code): a transaction whose reads see the
// server binding in fb.__server ({ activePlanId, rootPlanId }); by default the client doc is bound to the save's plan and the root is
// absent, i.e. the ordinary single-plan case these sandboxes model. tx.set goes through the sandbox's own setDoc, so its timing, ack and
// rejection behave exactly as the sandbox's direct writes did.
function txDouble(fb) {
  return async function runTransaction(_db, fn) {
    const pendings = []; let planOfSet = null;   // T1077: a transaction may set several documents (root + plan-bound mesocycle)
    const pathOf = (ref) => (typeof ref === 'string' ? ref : (ref && (ref.path || (ref.segments && ref.segments.join('/')))) || String(ref));
    const result = await fn({
      get: async (ref) => {
        const p = pathOf(ref), srv = fb.__server || {};
        if (/^clients\//.test(p) || /(^|\/)clients\/[^/]+$/.test(p)) {
          const bound = Object.prototype.hasOwnProperty.call(srv, 'activePlanId') ? srv.activePlanId : (typeof fb.__activePlanOf === 'function' ? fb.__activePlanOf() : undefined);
          return { exists: () => bound !== undefined, data: () => ({ activePlanId: bound }) };
        }
        const rp = srv.rootPlanId;
        return { exists: () => rp !== undefined && rp !== null, data: () => ({ planId: rp }) };
      },
      set: (ref, data, opts) => { const isMeso = /\/mesos\//.test(pathOf(ref)); if (!isMeso) planOfSet = data && data.planId; pendings.push(fb.setDoc(ref, data, opts)); },
    });
    if (pendings.length) await Promise.all(pendings);
    if (planOfSet && fb.__server && Object.prototype.hasOwnProperty.call(fb.__server, 'rootPlanId')) fb.__server.rootPlanId = planOfSet;
    return result;
  };
}
const withMergeSdk = (fb) => {
  Object.assign(fb, { FieldPath, deleteField: () => DELETE });
  if (typeof fb.runTransaction !== 'function') fb.runTransaction = txDouble(fb);
  return fb;
};
module.exports = { MERGE_HELPERS_SRC, ACTIVE_PLAN_PROBE_SRC, withMergeSdk, txDouble, FieldPath, DELETE };
// the same SDK symbols as source text, for the sandboxes built with new Function(...)
module.exports.FB_SDK_SRC = "function FieldPath() { this.segments = Array.prototype.slice.call(arguments); } var _DEL_SENTINEL = { __delete: true }; function deleteField() { return _DEL_SENTINEL; }";
