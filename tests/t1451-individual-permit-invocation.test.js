'use strict';
// T1451: the workflow action that issues ONE individual permit is authorized only for the accredited owner, on the canonical branch/workflow, with every release switch OFF.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { invocation } = require('../scripts/pilot/numeric-pilot-ops.cjs');
const G = require('../scripts/pilot/operational-governance.cjs');
const SHA = 'a'.repeat(40);
const ENV = (o) => Object.assign({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: G.CANONICAL_REPO, GITHUB_REF: G.CANONICAL_BRANCH, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA,
  INPUT_RUNTIME: SHA, GITHUB_ENVIRONMENT: G.CANONICAL_ENVIRONMENT, GITHUB_WORKFLOW_REF: G.CANONICAL_REPO + '/' + G.CANONICAL_WORKFLOW_PATH + '@' + G.CANONICAL_BRANCH,
  GITHUB_ACTOR: G.ACCREDITED_OWNER.githubLogin, GITHUB_ACTOR_ID: G.ACCREDITED_OWNER.githubActorId, GITHUB_TRIGGERING_ACTOR: G.ACCREDITED_OWNER.githubLogin, INPUT_COACH: G.ACCREDITED_OWNER.coachId,
  INPUT_DEPLOYMENT: 'dpl_Abc123', VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'false', VDSEN_AUTO_COHORT_RENEWAL_WORKFLOW_ENABLED: 'false', VDSEN_V2_PROTECTED_RENEWAL_ENABLED: 'false' }, o || {});
const A = 'issue-individual-permit';

test('T1451.7 authorized only for the accredited owner on the canonical lane with every release switch OFF', () => {
  assert.deepEqual(invocation(ENV(), A), { authorized: true, action: A });
  const deny = (o, re) => assert.throws(() => invocation(ENV(o), A), re);
  deny({ GITHUB_REF: 'refs/heads/main' }, /canonical branch/);
  deny({ GITHUB_EVENT_NAME: 'push' }, /INDIVIDUAL_PERMIT_DISPATCH_REQUIRED/);
  deny({ GITHUB_RUN_ATTEMPT: '2' }, /NO_JOB_RERUNS/);
  deny({ INPUT_RUNTIME: 'b'.repeat(40) }, /INDIVIDUAL_PERMIT_SHA_MISMATCH/);
  deny({ GITHUB_ACTOR: 'someone-else' }, /OWNER_IDENTITY_UNVERIFIED/);
  deny({ GITHUB_TRIGGERING_ACTOR: 'someone-else' }, /OWNER_IDENTITY_UNVERIFIED/);
  deny({ INPUT_COACH: 'another-coach' }, /INDIVIDUAL_PERMIT_COACH_INVALID/);
  deny({ INPUT_DEPLOYMENT: '' }, /DEPLOYMENT_REQUIRED/);
  deny({ GITHUB_WORKFLOW_REF: G.CANONICAL_REPO + '/.github/workflows/other.yml@' + G.CANONICAL_BRANCH }, /WORKFLOW_UNAUTHORIZED/);
  deny({ VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: 'true' }, /REQUIRES_OFF/);
  deny({ VDSEN_NUMERIC_PILOT_RELEASE_ENABLED: undefined }, /REQUIRES_OFF/);
});

test('T1451.8 the workflow wires the action to an ENVIRONMENT SECRET (masked) and the access token only; no identifier is ever written into the YAML environment', () => {
  const y = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'vdsen-numeric-pilot.yml'), 'utf8');
  const i = y.indexOf("if: inputs.action == 'issue-individual-permit'");
  assert.ok(i > 0 && y.includes('          - issue-individual-permit\n'));
  const step = y.slice(i, y.indexOf('\n\n', i));
  assert.match(step, /PERMIT_REQUEST_JSON: \$\{\{ secrets\.VDSEN_INDIVIDUAL_PERMIT_REQUEST \}\}/);
  assert.ok(!/vars\.VDSEN_INDIVIDUAL_PERMIT_REQUEST|PERMIT_COACH_ID|inputs\.coach_id/.test(step), 'a variable or the coach id in the step environment would print in the public log');
  assert.match(step, /GOOGLE_ACCESS_TOKEN: \$\{\{ steps\.google\.outputs\.access_token \}\}/);
  assert.match(step, /VDSEN_PERMIT_CHANNEL: protected-lane/);
  assert.match(step, /run: node scripts\/pilot\/individual-permit-ops\.cjs/);
  assert.ok(!/inputs\.(pilot_uid|prescription_exercise_id|plan_id)/.test(step), 'no request data from inputs');
});
