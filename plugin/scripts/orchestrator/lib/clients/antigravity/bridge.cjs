#!/usr/bin/env node
// =============================================================
// clients/antigravity/bridge.cjs: the command an Antigravity hooks.json entry would run (`type: "command"`):
// `node bridge.cjs --policy <absolute trusted policy module>`. It reads one hook payload from stdin, asks the policy
// module for the trusted run context and the decision (./hooks.js evaluate), and writes the answer as one JSON line.
//
// Bounds (the waitBounds guard): stdin is read up to MAX_BYTES and for at most STDIN_TIMEOUT_MS; the whole evaluation
// (stdin, resolveContext, decide) has TOTAL_TIMEOUT_MS, under the 10 s hook timeout ./setupPlan.js proposes; and as a
// last line, main() exits on its own at HARD_EXIT_MS if a handle the policy opened keeps the process alive. The policy
// module may only tighten the limits (`limits: { stdinMs, totalMs }`, each used when smaller), never widen them.
// It starts no process and opens no network.
//
// Fail closed (fix round 1, security M1): every failure is exit 2 with one fixed line on stderr, and on a PreToolUse
// event a deny answer on stdout as well, so a client that reads stdout and not the exit code still sees a deny. That
// includes an uncaught exception or an unhandled rejection (a throw in a policy timer, EPIPE on stdout): main() installs
// handlers that do the same and exit 2, where node itself would exit 1. ./hooks.js is loaded inside the guarded path, so
// a failing require is exit 2 too. The payload and the error text are never printed (they can hold secrets). Whether
// Antigravity treats exit 2 as a block is open question A2.
// The policy module is trusted host code from an explicit absolute path in hooks.json, never from stdin or the model.
// Not wired: no hooks.json names this file yet (build plan B6). Tested in lib/__tests__/antigravityHooks.test.ts,
// also as a child process.
// =============================================================
'use strict';

const path = require('node:path');

const MAX_BYTES = 1024 * 1024;
const STDIN_TIMEOUT_MS = 3000;
const TOTAL_TIMEOUT_MS = 8000;
const HARD_EXIT_MS = 9000;
const FAILED = 'Ravenseat Antigravity bridge failed to evaluate this hook event. Check trusted policy and conversationId binding.\n';
const DENY_REASON = 'Ravenseat guard could not evaluate this tool call, so it is denied (fail closed).';

/** The event of the payload being evaluated, once known: the crash handlers use it to answer a deny on PreToolUse. */
const current = { event: null };

/** Exit 2's answer: the fixed stderr line, and a deny on stdout when the event is PreToolUse. Never throws. */
function failClosed(output, error, event) {
  try {
    if (event === 'PreToolUse') output.write(`${JSON.stringify({ decision: 'deny', reason: DENY_REASON })}\n`);
  } catch {
    // stdout is gone (EPIPE): the exit code still says no.
  }
  try {
    error.write(FAILED);
  } catch {
    // stderr is gone too: the exit code still says no.
  }
  return 2;
}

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

/** The smaller of the default and a positive integer the caller or policy gives; never larger than the default. */
const tighter = (fallback, given) => (Number.isSafeInteger(given) && given > 0 ? Math.min(fallback, given) : fallback);

/** The limits for one run: the caller's (tests), then the policy module's, each only tightening. */
function limitsFor(limits = {}, policyModule = {}) {
  const fromPolicy = policyModule && typeof policyModule.limits === 'object' && policyModule.limits ? policyModule.limits : {};
  const maxBytes = tighter(tighter(MAX_BYTES, limits.maxBytes), fromPolicy.maxBytes);
  const stdinMs = tighter(tighter(STDIN_TIMEOUT_MS, limits.stdinMs), fromPolicy.stdinMs);
  const totalMs = tighter(tighter(TOTAL_TIMEOUT_MS, limits.totalMs), fromPolicy.totalMs);
  return { maxBytes, stdinMs, totalMs, hardMs: Math.min(HARD_EXIT_MS, totalMs + 1000) };
}

/**
 * One hook event: 0 with the answer on output, or 2 (failClosed) on any error.
 * @param {{ input: NodeJS.ReadableStream, output: { write: (s: string) => unknown }, error: { write: (s: string) => unknown },
 *   policyModule: { resolveContext: Function, decide: Function, limits?: object },
 *   limits?: { maxBytes?: number, stdinMs?: number, totalMs?: number } }} o
 */
async function run({ input, output, error, policyModule, limits = {} }) {
  const { maxBytes, stdinMs, totalMs } = limitsFor(limits, policyModule);
  current.event = null;
  try {
    const answer = await withTimeout(
      (async () => {
        const raw = JSON.parse(await readBounded(input, { maxBytes, timeoutMs: stdinMs }));
        current.event = raw && typeof raw.hookEventName === 'string' ? raw.hookEventName : null;
        const hooks = require('./hooks.js');
        const runContext = await policyModule.resolveContext(raw);
        return hooks.evaluate(raw, { policy: policyModule.decide, runContext });
      })(),
      totalMs,
    );
    output.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch {
    // The raw payload and the error text are left out on purpose: either can hold a secret.
    return failClosed(output, error, current.event);
  }
}

/** Uncaught errors end the hook with exit 2 and the fail-closed answer, never with node's exit 1. */
function installCrashHandlers() {
  const crash = () => {
    failClosed(process.stdout, process.stderr, current.event);
    process.exit(2);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
}

async function main() {
  installCrashHandlers();
  // Last line of defence: a policy that leaves a handle open cannot keep the hook running past its deadline.
  setTimeout(() => process.exit(process.exitCode ?? 2), HARD_EXIT_MS).unref();
  const policyPath = process.argv[3];
  // The policy must lie inside the orchestrator folder, as in the Codex bridge (trustedPolicyPath): any absolute .js
  // path was loaded before (audit, 11.12).
  const trustedRoot = path.resolve(__dirname, '..', '..', '..');
  const rel = typeof policyPath === 'string' ? path.relative(trustedRoot, path.resolve(policyPath)) : '..';
  const inside = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  if (process.argv.length !== 4 || process.argv[2] !== '--policy' || !path.isAbsolute(policyPath) || !/\.c?js$/.test(policyPath) || !inside) {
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
  setTimeout(() => process.exit(process.exitCode ?? 2), limitsFor({}, policyModule).hardMs).unref();
  process.exitCode = await run({ input: process.stdin, output: process.stdout, error: process.stderr, policyModule });
}

if (require.main === module) {
  main().catch(() => {
    process.exitCode = failClosed(process.stdout, process.stderr, current.event);
  });
}

module.exports = { run, readBounded, withTimeout, limitsFor, MAX_BYTES, STDIN_TIMEOUT_MS, TOTAL_TIMEOUT_MS, HARD_EXIT_MS };
