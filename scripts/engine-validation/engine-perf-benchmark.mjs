import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import policy from '../../assets/progression-magnitude-policy.js';
import { freeze, fuzzCase, random } from './overnight-fixtures.cjs';
import { percentiles } from './overnight-long-horizon-sim.mjs';

const COHORTS = [24, 100, 500];
const ROUNDS = 12;
const units = values => Object.fromEntries(Object.entries(percentiles(values)).map(([k, x]) => [k, Number(x.toFixed(6))]));

export function benchmark() {
  const rows = [];
  for (const athletes of COHORTS) {
    const next = random(0x20261015);
    // Reuse the authorized synthetic identity namespace for each block of 120
    // independent inputs. The benchmark shares no state or persistence across them.
    const inputs = Array.from({ length: athletes }, (_, i) => freeze(fuzzCase(i, next).input));
    for (const input of inputs) policy.evaluate(input);
    const decisionMs = [], batchMs = [], heapUsedMiB = [], hashes = new Set();
    for (let run = 0; run < ROUNDS; run++) {
      const hash = createHash('sha256'), batchStart = performance.now();
      for (const input of inputs) {
        const start = performance.now();
        const result = policy.evaluate(input);
        decisionMs.push(performance.now() - start);
        hash.update(JSON.stringify(result));
      }
      batchMs.push(performance.now() - batchStart);
      heapUsedMiB.push(process.memoryUsage().heapUsed / 1024 ** 2);
      hashes.add(hash.digest('hex'));
    }
    rows.push({ athletes, rounds: ROUNDS, decisions: decisionMs.length, decisionMs: units(decisionMs),
      batchMs: units(batchMs), heapUsedMiB: units(heapUsedMiB), stable: hashes.size === 1, digest: hashes.values().next().value });
  }
  const passed = rows.every(row => row.stable && row.decisions === row.athletes * row.rounds &&
    ['decisionMs', 'batchMs', 'heapUsedMiB'].every(key => Object.values(row[key]).every(Number.isFinite)));
  return { status: passed ? 'PASS' : 'FAIL', rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = benchmark();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}
