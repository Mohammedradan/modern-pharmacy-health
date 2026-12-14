import { performance } from 'node:perf_hooks';
import { hashPassword, verifyPassword } from './src/platform/auth/authentication.js';

const iterations = Number(process.argv[2] ?? 5);
if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 50) {
  throw new Error('Usage: npm run platform:benchmark-scrypt -- [iterations: 1..50]');
}

const password = 'benchmark-only-passphrase-not-a-real-account';
const hashTimes = [];
const verifyTimes = [];

for (let index = 0; index < iterations + 1; index += 1) {
  let started = performance.now();
  const encoded = await hashPassword(password);
  const hashElapsed = performance.now() - started;
  started = performance.now();
  const valid = await verifyPassword(password, encoded);
  const verifyElapsed = performance.now() - started;
  if (!valid) throw new Error('scrypt verification failed during benchmark');
  if (index > 0) {
    hashTimes.push(hashElapsed);
    verifyTimes.push(verifyElapsed);
  }
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    minMs: Number(sorted[0].toFixed(1)),
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(1)),
    maxMs: Number(sorted.at(-1).toFixed(1))
  };
}

console.log(JSON.stringify({
  node: process.version,
  platform: process.platform,
  architecture: process.arch,
  iterations,
  warmupIterations: 1,
  passwordHash: summarize(hashTimes),
  passwordVerify: summarize(verifyTimes),
  note: 'Run on each supported deployment device under representative load; these measurements are not a release threshold.'
}, null, 2));
