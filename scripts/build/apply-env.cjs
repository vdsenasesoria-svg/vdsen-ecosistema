'use strict';
// CLI: node scripts/build/apply-env.cjs apply|verify <production|staging>   |   node scripts/build/apply-env.cjs staging-build
const E = require('./vdsen-env.cjs');
const [cmd, name] = process.argv.slice(2);
try {
  if (cmd === 'apply') { E.applyEnv(name); console.log('applied', name); }
  else if (cmd === 'verify') { const p = E.verifyArtifact(name); if (p.length) { console.error('VERIFY_FAIL', p.join(' ')); process.exit(1); } console.log('VERIFY_OK', name); }
  else if (cmd === 'staging-build') { console.log(JSON.stringify(E.stagingBuild())); }
  else { console.error('usage: apply|verify <production|staging> | staging-build'); process.exit(2); }
} catch (e) { console.error(String(e.message || e)); process.exit(1); }
