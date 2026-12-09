#!/usr/bin/env node
// =============================================================
// clients/antigravity/bridge.cjs: the command an Antigravity hooks.json entry would run (`type: "command"`):
// `node bridge.cjs --policy <absolute trusted policy module>`. It reads one hook payload from stdin, asks the policy
// module for the trusted run context and the decision (./hooks.js evaluate), and writes the answer as one JSON line.
//
// Bounds (the waitBounds guard): stdin is read up to MAX_BYTES and for at most STDIN_TIMEOUT_MS; the whole evaluation
// (stdin, resolveContext, decide) has TOTAL_TIMEOUT_MS, under the 10 s hook timeout ./setupPlan.js proposes; and as a
// last line, main() exits on its own at HARD_EXIT_MS if a handle the policy opened keeps the process alive. It starts
// no process and opens no network. Every failure is exit 2 with one fixed line on stderr: the payload and the error
// text are never printed (they can hold secrets). Whether Antigravity treats exit 2 as a block is open question A2.
// The policy module is trusted host code from an explicit absolute path in hooks.json, never from stdin or the model.
// Not wired: no hooks.json names this file yet (build plan B6). Tested in lib/__tests__/antigravityHooks.test.ts.
// =============================================================
'use strict';

const path = require('node:path');
const hooks = require('./hooks.js');

const MAX_BYTES = 1024 * 1024;
const STDIN_TIMEOUT_MS = 3000;
const TOTAL_TIMEOUT_MS = 8000;
const HARD_EXIT_MS = 9000;
const FAILED = 'Ravenseat Antigravity bridge failed to evaluate this hook event. Check trusted policy and conversationId binding.\n';

/**
 * The whole of a readable stream as text, or a rejection when it is larger than maxBytes or not ended in timeoutMs.
 * On either limit the stream is destroyed, so it holds nothing open.
 */
function readBounded(input, { maxBytes = MAX_BYTES, timeoutMs = STDIN_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    let timer = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        input.destroy?.();
        reject(err);
      } else resolve(value);
    };
    timer = setTimeout(() => finish(new Error('Hook input timed out')), timeoutMs);
    input.on('data', (chunk) => {
      if (settled) return;
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) return finish(new Error('Hook input exceeds the size limit'));
      chunks.push(bytes);
    });
    input.on('end', () => finish(null, Buffer.concat(chunks).toString('utf8')));
    input.on('error', (e) => finish(e));
  });
}

/** The promise's value, or a rejection after ms; the timer is cleared either way. */
async function withTimeout(promise, ms) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Hook evaluation timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One hook event: 0 with the answer on output, or 2 with the fixed line on error.
 * @param {{ input: NodeJS.ReadableStream, output: { write: (s: string) => unknown }, error: { write: (s: string) => unknown },
 *   policyModule: { resolveContext: Function, decide: Function }, limits?: { maxBytes?: number, stdinMs?: number, totalMs?: number } }} o
 */
async function run({ input, output, error, policyModule, limits = {} }) {
  const maxBytes = limits.maxBytes ?? MAX_BYTES;
  const stdinMs = limits.stdinMs ?? STDIN_TIMEOUT_MS;
  const totalMs = limits.totalMs ?? TOTAL_TIMEOUT_MS;
  try {
    const answer = await withTimeout(
      (async () => {
        const raw = JSON.parse(await readBounded(input, { maxBytes, timeoutMs: stdinMs }));
        const runContext = await policyModule.resolveContext(raw);
        return hooks.evaluate(raw, { policy: policyModule.decide, runContext });
      })(),
      totalMs,
    );
    output.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch {
    // The raw payload and the error text are left out on purpose: either can hold a secret.
    error.write(FAILED);
    return 2;
  }
}

async function main() {
  // Last line of defence: a policy that leaves a handle open cannot keep the hook running past its deadline.
  setTimeout(() => process.exit(process.exitCode ?? 2), HARD_EXIT_MS).unref();
  const policyPath = process.argv[3];
  if (process.argv.length !== 4 || process.argv[2] !== '--policy' || !path.isAbsolute(policyPath) || !/\.c?js$/.test(policyPath)) {
    process.stderr.write('Usage: node bridge.cjs --policy <absolute trusted integration module (.js or .cjs)>\n');
    process.exitCode = 2;
    return;
  }
  let policyModule;
  try {
    policyModule = require(policyPath);
    if (typeof policyModule.resolveContext !== 'function' || typeof policyModule.decide !== 'function') {
      throw new Error('Invalid policy module');
    }
  } catch {
    process.stderr.write('Ravenseat Antigravity bridge could not load its trusted policy module.\n');
    process.exitCode = 2;
    return;
  }
  process.exitCode = await run({ input: process.stdin, output: process.stdout, error: process.stderr, policyModule });
}

if (require.main === module) {
  main().catch(() => {
    process.exitCode = 2;
  });
}

module.exports = { run, readBounded, withTimeout, MAX_BYTES, STDIN_TIMEOUT_MS, TOTAL_TIMEOUT_MS, HARD_EXIT_MS };
