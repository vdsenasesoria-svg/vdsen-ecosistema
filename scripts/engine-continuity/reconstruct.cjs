/* Pure experimental evaluator, usable from CommonJS or a browser with the canonical UMD policies loaded. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../../assets/progression-magnitude-policy.js'),
      require('../../assets/progression-auto-apply-shadow.js'));
  } else {
    root.VDSEN_EXPERIMENTAL_RECOVERY = factory(root.VDSEN_MAGNITUDE_POLICY, root.VDSEN_AUTO_APPLY_SHADOW);
  }
})(globalThis, function (policy, lifecycle) {
  'use strict';
  const VERSION = 'vdsen-recovery-observation-v1';
  const coordinate = (week, day) => Number.isSafeInteger(week) && week > 0 && Number.isSafeInteger(day) && day >= 0;
  const issue = (status, reason) => ({ version: VERSION, status, reason, numericAuthority: false });
  const logPattern = /^log_(\d+)_(\d+)_(\d+)_s(\d+)$/;
  const sessionPattern = /^(?:postsession|done)_(\d+)_(\d+)$/;
  const numberRecorded = x => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '')) &&
    Number.isFinite(Number(x));
  const validDate = v => Number.isSafeInteger(v) && v > 0;
  const isOrdinary = s => s && s.done === true && !s.autoFilled && !s.express && !s.expressFinal &&
    !s.warmup && !s.isWarmup && !s.drop && !s.isDrop && !s.isDropSet && !s.dropSet &&
    !s.intensification && !s.isIntensification && (s.setType === undefined ||
      (typeof s.setType === 'string' && ['WORKING', 'STANDARD', 'NORMAL'].includes(s.setType.toUpperCase()))) &&
    !s.pending && !s.failed && !s.stale && !s.rollback && !s.exType;

  function sourceIdentity({ clientId, planId, revision, week, day }) {
    return JSON.stringify([clientId, planId, revision, week, day]);
  }

  function snapshotEntries(entries, week, day, closedAt) {
    // Mutable, later slots and check-ins with no recorded ordering are outside the frozen snapshot.
    return Object.fromEntries(Object.entries(entries || {}).filter(([key, value]) => {
      const m = logPattern.exec(key) || sessionPattern.exec(key);
      const ci = /^ci_sem_(\d+)$/.exec(key);
      if (m && (Number(m[1]) > week || (Number(m[1]) === week && Number(m[2]) > day))) return false;
      if (!m && !(ci && Number(ci[1]) <= week)) return false;
      return !!value && validDate(value.ts) && value.ts <= closedAt;
    }));
  }

  function evaluatePid({ plan, clientId, planId, week, day, pid, entries, structural = false }) {
    const rx = plan.days.find(d => d.dayIndex === day)?.exercises.find(e => e.prescriptionExerciseId === pid);
    const next = lifecycle.resolveNextExposure(plan, pid, week, day);
    if (!next) return { pid, status: 'NO_NEXT_EXPOSURE', next: null };
    // The synthetic recovery v1 accepts base exercises only and uses the canonical magnitude policy verbatim.
    const exposures = policy.extractExposures(entries, pid, { clientId, planId });
    const result = policy.evaluate({ prescriptionExerciseId: pid, plan, prescription: rx, exposures,
      context: structural ? { structural: { entries, targetWeek: next.week } } : {} });
    const sourceMatches = result.evidence?.week === week && result.evidence?.dayIndex === day;
    if (!sourceMatches) return { pid, status: 'REVIEW', next, rule: result.ruleId, reasons: result.reasonCodes };
    return { pid, status: result.eligible && result.candidates.length === 1 ? 'PROPOSAL'
      : result.ruleId === 'MAINTAIN' && result.reasonCodes.includes('NO_ADJUSTMENT_NEEDED') ? 'NO_CHANGE' : 'REVIEW',
      next, rule: result.ruleId, direction: result.direction, unit: result.evidence.unit,
      sources: result.comparableExposures, evidence: result.evidence, reasons: result.reasonCodes,
      candidate: result.eligible ? result.candidates[0] || null : null };
  }

  function reconstruct({ closure, plan, entries, existing, pids, now }) {
    if (!closure) return issue('INCOMPLETE_OR_UNSYNCED', 'NO_TRUSTED_CLOSURE');
    const { clientId, planId, revision, week, day, closedAt, version } = closure;
    if (version !== VERSION) return issue('REVIEW', 'VERSION_UNSUPPORTED');
    if (!coordinate(week, day) || !validDate(closedAt) || !validDate(now) || closedAt > now ||
      !Number.isSafeInteger(revision) || revision < 1 || !Array.isArray(plan?.days) || week > plan.weeks ||
      plan.clientId !== clientId || !validDate(Date.parse(plan.updatedAt)) || Date.parse(plan.updatedAt) > closedAt) {
      return issue('REVIEW', 'PLAN_OR_TIME_UNPROVEN');
    }
    if (existing !== undefined) {
      return Array.isArray(existing?.recommendations) ? issue('ORIGINAL_PRESENT', 'PRESERVE_ORIGINAL')
        : issue('REVIEW', 'ORIGINAL_AMBIGUOUS');
    }
    const shape = plan.days.filter(d => d.dayIndex === day);
    const post = entries?.['postsession_' + week + '_' + day];
    const done = entries?.['done_' + week + '_' + day];
    if (shape.length !== 1 || !done || done.autoClosed || done.partial || done.skipped || done.fromHistory ||
      !validDate(done.ts) || done.ts > closedAt || !post ||
      post.autoClosed || post.partial || !validDate(post.ts) || post.ts > done.ts) {
      return issue('REVIEW', 'SESSION_CLOSURE_UNPROVEN');
    }
    if (Date.parse(plan.updatedAt) > done.ts) return issue('REVIEW', 'PLAN_CHANGED_AFTER_SESSION');
    if (!post.articularPain || typeof post.articularPain.present !== 'boolean') return issue('REVIEW', 'RECOVERY_SIGNAL_MISSING');
    if (post.articularPain.present) return issue('REVIEW', 'PAIN_REQUIRES_REVIEW');
    const exerciseList = shape[0].exercises;
    if (!Array.isArray(exerciseList) || !Array.isArray(pids) || !pids.length || new Set(pids).size !== pids.length) {
      return issue('REVIEW', 'PID_UNPROVEN');
    }
    const history = snapshotEntries(entries, week, day, done.ts);
    const sessionKeys = Object.keys(history).filter(k => k.startsWith('log_' + week + '_' + day + '_'));
    const decisions = pids.map(pid => {
      const positions = exerciseList.flatMap((ex, i) => ex.prescriptionExerciseId === pid ? [i] : []);
      if (positions.length !== 1) return { pid, status: 'REVIEW', reasons: ['PID_UNPROVEN'] };
      const i = positions[0], rx = exerciseList[i];
      const sets = sessionKeys.filter(k => Number(logPattern.exec(k)[3]) === i);
      if (rx.exerciseType === 'cardio' || !Array.isArray(rx.sets) || !rx.sets.length || sets.length !== rx.sets.length ||
        !sets.every(k => {
          const s = history[k], j = Number(logPattern.exec(k)[4]), target = rx.sets[j];
          return isOrdinary(s) && s.prescriptionExerciseId === pid && !s.substitutedFrom &&
            (!s.executionExerciseId || s.executionExerciseId === pid) && target &&
            numberRecorded(s.reps) && Number(s.reps) > 0 && numberRecorded(s.carga) && Number(s.carga) > 0 &&
            numberRecorded(s.rir_real) && Number(s.rir_real) >= 0 && Number(s.rir_real) <= 5 &&
            numberRecorded(target.repsTarget) && numberRecorded(target.rirTarget) && numberRecorded(target.restSeconds) &&
            ['KG', 'LB'].includes(s.unit);
        })) return { pid, status: 'REVIEW', reasons: ['WORKING_EVIDENCE_INCOMPLETE'] };
      if (new Set(sets.map(k => history[k].unit)).size !== 1) return { pid, status: 'REVIEW', reasons: ['UNIT_MISMATCH'] };
      return evaluatePid({ plan, clientId, planId, week, day, pid, entries: history, structural: true });
    });
    return { ...issue('OBSERVED', 'RECONSTRUCTED'), source: { week, day, closedAt, revision },
      identity: sourceIdentity(closure), provenance: 'TRUSTED_CLOSURE_REPLAY', decisions };
  }

  return { VERSION, sourceIdentity, snapshotEntries, evaluatePid, reconstruct };
});
