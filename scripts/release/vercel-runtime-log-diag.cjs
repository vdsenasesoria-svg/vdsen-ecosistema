'use strict';
// STRICTLY READ-ONLY diagnostic. Reports (a) which VDSEN env var NAMES exist in the Vercel Production project (never values),
// (b) redacted deployment metadata, (c) a bounded, redacted tail of the deployment's runtime logs.
// It never prints a token, a variable value, a uid, an email, a phone or a query string.
const fs = require('node:fs');
const path = require('node:path');
const G = require('./numeric-guard.cjs');
const { isDiagnosticCategory, PROGRESSION_STAGES, REQUEST_ID } = require('../../api/_progressionDiagnostics');

const DEPLOYMENT_RE = /^dpl_[A-Za-z0-9]+$/;
const ENV_ALLOWLIST = Object.freeze([
  'AUTONOMOUS_PROGRESSION_ENABLED', 'AUTONOMOUS_PROGRESSION_NUMERIC_APPLY_ENABLED', 'VDSEN_NUMERIC_PILOT_ENABLED',
  'VDSEN_NUMERIC_PILOT_RUNTIME_SHA', 'VDSEN_SINGLE_COACH_DYNAMIC_COHORTS', 'VDSEN_AUTO_COHORT_RENEWAL_ENABLED',
  'VDSEN_AUTO_COHORT_RENEWAL_MODE', 'VDSEN_AUTO_COHORT_RENEWAL_PILOT_SCOPE', 'VDSEN_GH_RENEWAL_APP_ID',
  'VDSEN_GH_RENEWAL_APP_INSTALLATION_ID', 'VDSEN_GH_RENEWAL_APP_PRIVATE_KEY', 'CRON_SECRET',
  'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY', 'FIREBASE_AUTH_MODE',
]);
const PRESERVED_CODES = new Set(['PROGRESSION_PROCESSING_FAILED', 'FUNCTION_INVOCATION_FAILED', 'MODULE_NOT_FOUND',
  'PERMISSION_DENIED', 'DEADLINE_EXCEEDED', 'FIREBASE_ADMIN_NOT_CONFIGURED', 'RUNTIME_NOT_CONFIGURED']);
const MAX_LINES = 500, MAX_MATCHES = 50, MAX_MSG = 240;

function redactLogLine(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  s = s.replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]');
  s = s.replace(/[^\s@"']+@[^\s@"']+\.[^\s@"']+/g, '[EMAIL_REDACTED]');
  s = s.replace(/\+?\d[\d\s-]{7,}\d/g, '[PHONE_REDACTED]');
  s = s.replace(/\?[^\s"']+/g, '?[QUERY_REDACTED]');
  s = s.replace(/\b[A-Za-z0-9_-]{20,}\b/g, m => (PRESERVED_CODES.has(m) || !/\d/.test(m) ? m : '[ID_REDACTED]'));
  return s.length > MAX_MSG ? s.slice(0, MAX_MSG) + '…' : s;
}

function structuredTrigger(message) {
  const m = /\{[^{}]*"event"\s*:\s*"VDSEN_(?:PROGRESSION_TRIGGER|PLAN_ACTIVATION_SYNC|PLAN_ACTIVATION_STATUS)"[^{}]*\}/.exec(String(message || ""));
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    if (!["VDSEN_PROGRESSION_TRIGGER", "VDSEN_PLAN_ACTIVATION_SYNC", "VDSEN_PLAN_ACTIVATION_STATUS"].includes(o.event)) return null;
    const out = {
      event: o.event,
      requestId: typeof o.requestId === "string" && REQUEST_ID.test(o.requestId) ? o.requestId : null,
      httpStatus: Number.isInteger(o.httpStatus) && o.httpStatus >= 100 && o.httpStatus <= 599 ? o.httpStatus : null,
      errorCategory: isDiagnosticCategory(o.errorCategory) ? o.errorCategory : null,
    };
    if (o.event !== "VDSEN_PROGRESSION_TRIGGER") return out;
    if (o.httpStatus === 500 && typeof o.failureStage === "string" && Object.hasOwn(PROGRESSION_STAGES, o.failureStage)) out.failureStage = o.failureStage;
    for (const key of ["created", "applied", "consumed"]) out[key] = Number.isSafeInteger(o[key]) && o[key] >= 0 ? o[key] : null;
    const auth = new Set(["MISSING", "NOT_CHECKED", "REJECTED", "VERIFIED"]);
    const outcomes = new Set(["OUT_OF_ALLOWLIST", "AUTH_REJECTED", "RUNTIME_NOT_CONFIGURED", "PROCESSING_FAILED", "REQUEST_REJECTED", "PROCESSED", "DISARMED",
      "MATERIALIZED", "NO_CHANGE", "PLAN_MISMATCH", "SOURCE_INVALID", "OUT_OF_CANARY", "INACTIVE_CLIENT", "NO_VERIFIABLE_APP_USAGE",
      "AWAITING_FIRST_ACTIVITY", "NEW_CLIENT_AWAITING_FIRST_ACTIVITY", "NEEDS_VERIFIED_ACTIVITY", "NO_TEMPORAL_EVIDENCE", "SAFETY_HOLD",
      "NOT_ELIGIBLE", "READ_FAILED", "STARTS_READ_FAILED", "OUT_OF_NUMERIC_PILOT"]);
    out.authentication = auth.has(o.authentication) ? o.authentication : null;
    out.outcome = outcomes.has(o.outcome) ? o.outcome : null;
    for (const key of ["processingEnabled", "numericApplyEnabled"]) out[key] = typeof o[key] === "boolean" ? o[key] : null;
    return out;
  } catch (_) { return null; }
}

const TRIGGER_PATH = "/api/autonomous-progression-trigger";
const ACTIVATION_PATH = "/api/plan-activation-sync";
const METHODS = new Set(["GET", "POST", "OPTIONS", "HEAD", "PUT", "PATCH", "DELETE"]);
const SOURCES = new Set(["function", "daemon", "edge", "static", "middleware"]);
const LEVELS = new Set(["debug", "info", "warning", "error", "fatal"]);

function summarizeRuntimeLogs(entries) {
  const out = [];
  for (const e of entries || []) {
    if (!e || typeof e !== "object") continue;
    const rp = String(e.requestPath || "").split("?")[0];
    const targetRoute = rp === TRIGGER_PATH || rp === ACTIVATION_PATH;
    const status = Number(e.responseStatusCode);
    const trig = structuredTrigger(e.message);
    if (!trig && !targetRoute && e.level !== "error" && !(status >= 500)) continue;
    const legacyCode = trig ? null : String(e.message || "").match(/\b[A-Z][A-Z_]+\b/g)?.find(code => PRESERVED_CODES.has(code));
    out.push({ timestampInMs: Number.isSafeInteger(e.timestampInMs) ? e.timestampInMs : null,
      level: LEVELS.has(e.level) ? e.level : null, source: SOURCES.has(e.source) ? e.source : null,
      requestMethod: METHODS.has(e.requestMethod) ? e.requestMethod : null, requestPath: targetRoute ? rp : null,
      responseStatusCode: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
      structuredTrigger: trig, redactedMessage: legacyCode || null });
  }
  return out.slice(-MAX_MATCHES);
}

function summarizeProjectEnvKeys(envs, scope) {
  const list = Array.isArray(envs) ? envs : [];
  const keys = {};
  for (const name of ENV_ALLOWLIST) {
    const hit = list.filter(e => e && e.key === name && (!Array.isArray(e.target) || e.target.includes('production')))[0];
    keys[name] = { presentInProduction: !!hit, type: hit ? (hit.type || null) : null };
  }
  let guard = 'UNKNOWN';
  try { guard = G.evaluateProductionEnv(list, scope).status; } catch (_) { guard = 'ERROR'; }
  return { keys, numericGuardStatus: guard };
}

async function readBounded(res, timeoutMs, ctrl) {
  const lines = []; let timedOut = false, buf = '';
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  try {
    const dec = new TextDecoder();
    for await (const chunk of res.body) {
      buf += typeof chunk === 'string' ? chunk : dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { lines.push(buf.slice(0, i)); buf = buf.slice(i + 1); if (lines.length >= MAX_LINES) { ctrl.abort(); return { lines, timedOut: false, capped: true }; } }
    }
    if (buf.trim()) lines.push(buf);
  } catch (e) {
    if (!(e && (e.name === 'AbortError' || timedOut || lines.length >= MAX_LINES))) throw e;
  } finally { clearTimeout(timer); }
  return { lines, timedOut, capped: false };
}

async function collectRuntimeLogDiagnostics(opts) {
  const { token, projectId, teamId, deploymentId, fetcher = fetch, timeoutMs = 10000 } = opts;
  if (!DEPLOYMENT_RE.test(deploymentId || '')) throw new Error('DIAG_DEPLOYMENT_ID_INVALID');
  const headers = { Authorization: 'Bearer ' + token };
  const get = (url, extra) => fetcher(url, Object.assign({ method: 'GET', headers, redirect: 'error' }, extra || {}));
  const report = { schema: 'vdsen-runtime-log-diag-v1', deploymentId, readOnly: true };
  const envRes = await get(`https://api.vercel.com/v9/projects/${projectId}/env?decrypt=false&teamId=${teamId}`);
  report.envHttpStatus = envRes.status;
  if (envRes.status === 200) { const b = await envRes.json(); Object.assign(report, summarizeProjectEnvKeys(b.envs, { project: projectId, team: teamId })); }
  const depRes = await get(`https://api.vercel.com/v13/deployments/${deploymentId}?teamId=${teamId}`);
  report.deploymentHttpStatus = depRes.status;
  if (depRes.status === 200) {
    const d = await depRes.json(), m = d.meta || {};
    report.deployment = { id: d.id || d.uid || null, readyState: d.readyState || null, target: d.target || null, createdAt: d.createdAt || null,
      meta: { githubCommitSha: m.githubCommitSha || null, vdsenPilotOperation: m.vdsenPilotOperation || null, vdsenCohortId: m.vdsenCohortId || null } };
  }
  const ctrl = new AbortController();
  const logRes = await get(`https://api.vercel.com/v1/projects/${projectId}/deployments/${deploymentId}/runtime-logs?teamId=${teamId}`, { signal: ctrl.signal });
  report.logsHttpStatus = logRes.status;
  report.entries = [];
  if (logRes.status === 200 && logRes.body) {
    const r = await readBounded(logRes, timeoutMs, ctrl);
    const parsed = [];
    for (const ln of r.lines) { if (!ln.trim()) continue; try { parsed.push(JSON.parse(ln)); } catch (_) { /* partial fragment */ } }
    report.totalLinesRead = r.lines.length; report.streamTimedOutCleanly = r.timedOut; report.streamCapped = r.capped;
    report.entries = summarizeRuntimeLogs(parsed); report.matchedCount = report.entries.length;
  }
  return report;
}

async function main() {
  const env = process.env;
  const rep = await collectRuntimeLogDiagnostics({ token: env.VERCEL_TOKEN, projectId: env.VERCEL_PROJECT_ID, teamId: env.VERCEL_ORG_ID, deploymentId: env.DIAG_DEPLOYMENT_ID });
  const out = env.OUT_FILE || 'release-output/vercel-runtime-log-diag.json';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(rep, null, 2) + '\n');
  console.log(JSON.stringify(rep, null, 2));
}

if (require.main === module) main().catch(e => { console.error('DIAG_FAILED: ' + redactLogLine(e && e.message)); process.exit(1); });
module.exports = { redactLogLine, summarizeRuntimeLogs, summarizeProjectEnvKeys, collectRuntimeLogDiagnostics, ENV_ALLOWLIST };
