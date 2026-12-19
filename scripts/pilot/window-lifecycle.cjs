'use strict';
// T1112: lifecycle of a temporary observation window as an explicit state machine.
// A released STOP is NOT an observable window. A window is observable only when the integration is effectively active, the independent
// close is armed and the trigger path was verified. Pure functions: no I/O, the clock is always injected.
//
//   PREPARED -> WINDOW_SHORTENED -> STOP_RELEASED -> INTEGRATION_PENDING -> INTEGRATION_ACTIVE -> OBSERVATION_READY -> OBSERVING
//   any released state -> CLOSING -> CLOSED -> RESTORED          (ABORTED: a close that was ordered because of an abort condition)

const STATES = Object.freeze(['PREPARED', 'WINDOW_SHORTENED', 'STOP_RELEASED', 'INTEGRATION_PENDING', 'INTEGRATION_ACTIVE', 'OBSERVATION_READY', 'OBSERVING', 'CLOSING', 'CLOSED', 'RESTORED', 'ABORTED']);

const RELEASED_STATES = Object.freeze(['STOP_RELEASED', 'INTEGRATION_PENDING', 'INTEGRATION_ACTIVE', 'OBSERVATION_READY', 'OBSERVING']);
const OBSERVABLE_STATES = Object.freeze(['OBSERVATION_READY', 'OBSERVING']);

const TRANSITIONS = Object.freeze({
  PREPARED: ['WINDOW_SHORTENED', 'ABORTED'],
  WINDOW_SHORTENED: ['STOP_RELEASED', 'CLOSED', 'RESTORED', 'ABORTED'],
  STOP_RELEASED: ['INTEGRATION_PENDING', 'INTEGRATION_ACTIVE', 'CLOSING'],
  INTEGRATION_PENDING: ['INTEGRATION_ACTIVE', 'CLOSING'],
  INTEGRATION_ACTIVE: ['OBSERVATION_READY', 'CLOSING'],
  OBSERVATION_READY: ['OBSERVING', 'CLOSING'],
  OBSERVING: ['CLOSING'],
  CLOSING: ['CLOSED', 'ABORTED'],
  CLOSED: ['RESTORED'],
  RESTORED: [],
  ABORTED: ['RESTORED'],
});

const isReleased = (state) => RELEASED_STATES.includes(state);
// The only states from which anything may be claimed about the engine. STOP_RELEASED and INTEGRATION_PENDING never qualify.
const isObservable = (state) => OBSERVABLE_STATES.includes(state);
const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);
function assertTransition(from, to) {
  if (!STATES.includes(from) || !STATES.includes(to)) throw new Error('WINDOW_STATE_UNKNOWN');
  if (!canTransition(from, to)) throw new Error('WINDOW_TRANSITION_INVALID:' + from + '->' + to);
}

// What counts as an effective activation (observed in the emulator after the real activation path): the cohort is enabled, every member window is
// enabled and the governing operation is an activation operation. The shortened window alone (operation of the shortening) never counts.
function integrationActive(numeric, autonomous) {
  if (!numeric || numeric.enabled !== true) return false;
  if (!autonomous || autonomous.enabled !== true) return false;
  if (!/^v2-activation-/.test(String(numeric.operationId || ''))) return false;
  const members = Object.values(numeric.windows || {});
  return members.length > 0 && members.every((w) => w && w.enabled === true);
}

// Derives the state from facts only. `obs` is built by the caller from the control documents plus what the operator verified.
//   obs.stopStopped, obs.releaseScope ({ cohortId, windowOperationId }), obs.windowShortened, obs.integrationChecked, obs.integrationActive,
//   obs.closeArmed, obs.triggerPathVerified, obs.sessionObserved, obs.closeOrdered, obs.restored, obs.abortReason, obs.wasReleased
function deriveState(obs = {}) {
  const released = obs.stopStopped === false;
  if (obs.restored === true && obs.stopStopped === true) return 'RESTORED';
  if (obs.stopStopped === true && obs.wasReleased === true) return obs.abortReason ? 'ABORTED' : 'CLOSED';
  if (released) {
    if (obs.closeOrdered === true || obs.abortReason) return 'CLOSING';
    if (obs.integrationChecked !== true) return 'STOP_RELEASED';
    if (obs.integrationActive !== true) return 'INTEGRATION_PENDING';
    if (obs.closeArmed === true && obs.triggerPathVerified === true) return obs.sessionObserved === true ? 'OBSERVING' : 'OBSERVATION_READY';
    return 'INTEGRATION_ACTIVE';
  }
  return obs.windowShortened === true ? 'WINDOW_SHORTENED' : 'PREPARED';
}

// Deadlines of one authorization. activationDeadline: the instant by which an observable window must exist (08:15 in the W3 authorization).
// closeStartMax: the latest instant to start the close. Times are epoch milliseconds.
function policyFor({ startsAt, expiresAt, activationGraceMs = 15 * 60 * 1000, closeMarginMs = 10 * 60 * 1000 }) {
  const s = Date.parse(startsAt), e = Date.parse(expiresAt);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new Error('WINDOW_POLICY_INVALID');
  return Object.freeze({ startsAt: s, expiresAt: e, activationDeadline: s + activationGraceMs, closeStartMax: e - closeMarginMs });
}

// The decision the system takes on its own. It can only ever ask to close; opening is never an output.
function decide(state, nowMs, policy) {
  if (!isReleased(state)) return { action: 'NONE', reason: null };
  if (nowMs >= policy.expiresAt) return { action: 'CLOSE_SAFE', reason: 'WINDOW_EXPIRED' };
  if (nowMs >= policy.closeStartMax) return { action: 'CLOSE_SAFE', reason: 'CLOSE_START_REACHED' };
  if (nowMs >= policy.activationDeadline && !isObservable(state)) {
    return { action: 'CLOSE_SAFE', reason: state === 'INTEGRATION_ACTIVE' ? 'OBSERVATION_NOT_READY' : 'ACTIVATION_NOT_ACCREDITED' };
  }
  return { action: 'NONE', reason: null };
}

module.exports = { STATES, RELEASED_STATES, OBSERVABLE_STATES, TRANSITIONS, isReleased, isObservable, canTransition, assertTransition, integrationActive, deriveState, policyFor, decide };
