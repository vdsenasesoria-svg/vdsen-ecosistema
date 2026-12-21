'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ALLOWED_VERBS,
  FORBIDDEN_OVERRIDE_KEYS,
  EXECUTOR_IAM_BOUNDARY,
  createIsolatedOperationalExecutor,
} = require('../scripts/pilot/isolated-operational-executor.cjs');
const { fixture, readOnlyDb, paths, uid, planId, cohortId } = require('./helpers/operational-shadow.cjs');

test('EXECUTOR_IAM_BOUNDARY documents true Cloud Firestore database-level IAM limits', () => {
  assert.equal(EXECUTOR_IAM_BOUNDARY.databaseScoped, true);
  assert.equal(EXECUTOR_IAM_BOUNDARY.perDocumentIamRestriction, false);
  assert.equal(EXECUTOR_IAM_BOUNDARY.crossDatabaseAtomicity, false);
  assert.equal(EXECUTOR_IAM_BOUNDARY.vercelRuntimeRole, 'roles/datastore.viewer');
  assert.equal(EXECUTOR_IAM_BOUNDARY.executorRequiresDatabaseWriteOnDefault, true);
  assert.deepEqual(ALLOWED_VERBS, [
    'activate-plan',
    'materialize-progression',
    'apply-pending',
    'consume-pending',
    'individual-permit-status',
    'individual-permit-revoke',
  ]);
});

test('isolated operational executor enforces fail-closed enablement, verb whitelist, and client override rejection', async () => {
  const s = fixture();
  const db = readOnlyDb(s.docs);
  const verifyIdToken = async token => ({ uid: token === 'coach-tok' ? s.window.coachId : uid });

  const disabledExec = createIsolatedOperationalExecutor({
    db,
    verifyIdToken,
    runtime: s.input.runtime,
    enabled: false,
  });
  await assert.rejects(
    () => disabledExec({ verb: 'materialize-progression', idToken: 'coach-tok', clientId: uid, planId }),
    /EXECUTOR_DISABLED/
  );

  const badRuntimeExec = createIsolatedOperationalExecutor({
    db,
    verifyIdToken,
    runtime: { sha: 'bad', deploymentId: 'bad' },
    enabled: true,
  });
  await assert.rejects(
    () => badRuntimeExec({ verb: 'materialize-progression', idToken: 'coach-tok', clientId: uid, planId }),
    /EXECUTOR_RUNTIME_INVALID/
  );

  const exec = createIsolatedOperationalExecutor({
    db,
    verifyIdToken,
    runtime: s.input.runtime,
    enabled: true,
  });

  for (const forbiddenVerb of ['write-doc', 'set-stop', 'issue-policy', 'delete-client', '']) {
    await assert.rejects(
      () => exec({ verb: forbiddenVerb, idToken: 'coach-tok', clientId: uid, planId }),
      /EXECUTOR_VERB_FORBIDDEN/
    );
  }

  for (const key of FORBIDDEN_OVERRIDE_KEYS) {
    await assert.rejects(
      () => exec({ verb: 'materialize-progression', idToken: 'coach-tok', clientId: uid, planId, [key]: { forged: true } }),
      /EXECUTOR_CLIENT_AUTHORITY_OVERRIDE_FORBIDDEN/
    );
  }
});

test('isolated operational executor enforces tenant isolation, authentication, and STOP', async () => {
  const s = fixture();
  s.docs[paths.stop].stopped = true;
  const db = readOnlyDb(s.docs);
  db.runTransaction = async (fn) => fn(db.tx);

  const verifyIdToken = async token => {
    if (token === 'coach-tok') return { uid: s.window.coachId };
    if (token === 'athlete-tok') return { uid };
    if (token === 'foreign-tok') return { uid: 'foreign-actor' };
    throw new Error('BAD_TOKEN');
  };

  const exec = createIsolatedOperationalExecutor({
    db,
    verifyIdToken,
    runtime: s.input.runtime,
    clock: s.input.clock,
    enabled: true,
  });

  await assert.rejects(
    () => exec({ verb: 'materialize-progression', clientId: uid, planId }),
    /EXECUTOR_UNAUTHENTICATED/
  );
  await assert.rejects(
    () => exec({ verb: 'materialize-progression', idToken: 'foreign-tok', clientId: uid, planId }),
    /EXECUTOR_TENANT_ISOLATION_DENIED/
  );
  await assert.rejects(
    () => exec({ verb: 'activate-plan', idToken: 'athlete-tok', coachId: s.window.coachId, cohortId, activation: {} }),
    /EXECUTOR_COACH_IDENTITY_MISMATCH/
  );

  const stoppedRes = await exec({
    verb: 'materialize-progression',
    idToken: 'athlete-tok',
    clientId: uid,
    planId,
  });
  assert.equal(stoppedRes.verb, 'materialize-progression');
  assert.equal(stoppedRes.result.status, 'OUT_OF_NUMERIC_PILOT');
  assert.equal(stoppedRes.result.created, undefined);
});
