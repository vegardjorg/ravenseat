#!/usr/bin/env node
// =============================================================
// clients/antigravity/bridge.cjs: the command an Antigravity hooks.json entry would run (`type: "command"`):
// `node bridge.cjs --policy <absolute trusted policy module> [--timeout <the hook's limit in seconds>]`. It reads one hook payload from stdin, asks the policy
// module for the trusted run context and the decision (./hooks.js evaluate), and writes the answer as one JSON line.
//
// Bounds (the waitBounds guard): stdin is read up to MAX_BYTES and for at most STDIN_TIMEOUT_MS; the whole evaluation
// (stdin, resolveContext, decide) has TOTAL_TIMEOUT_MS, under the hook timeout ./setupPlan.js proposes (HOOK_TIMEOUT_SEC); and as a
// last line, main() exits on its own at HARD_EXIT_MS if a handle the policy opened keeps the process alive. The policy
// module may only tighten the limits (`limits: { stdinMs, totalMs }`, each used when smaller), never widen them;
// ./policyAntigravity.js does so for a hook installed with the old 10 s timeout, whose command has no --timeout.
// It starts no process and opens no network.
//
// Fail closed (AGW-FIX-1, agy 1.6.1 docs hooks.md "Error handling"): a user or workspace hook that exits non-zero, times
// out, crashes or prints invalid JSON FAILS OPEN in Antigravity, so exit 2 blocks nothing. Every failure therefore
// prints the event's blocking answer on stdout and exits 0 (blockAnswer): on PreToolUse {"decision":"deny"}, on
// PreInvocation and PostInvocation terminationBehavior "terminate" with an errorMessage step, and when the event is not
// known (an unreadable payload, a refused policy path) the PreToolUse deny, which the other events ignore. Only the
// events with no blocking form (SessionStart, PostToolUse, Stop) still exit 2. One fixed line goes to stderr either
// way. That includes an uncaught exception or an unhandled rejection (a throw in a policy timer, EPIPE on stdout), the
// hard deadline, a refused or unloadable policy module, and a failing require of ./hooks.js. stdout gets at most one
// answer line (answerOnce): a crash after the answer keeps it and exits 0. The payload and the error text are never
// printed (they can hold secrets).
// The policy module is trusted host code from an explicit absolute path in hooks.json, never from stdin or the model.
// AG-SEC-1 (audit 12.12, as codex/bridge.cjs after CX-INT-1b): trustedPolicyPath judges it by its REAL path
// (fs.realpathSync, so a junction or symlink inside the folder that leads outside is refused), takes only a file named
// as a policy host (POLICY_HOST) outside a fixtures/ or __tests__/ folder (fixtures/policyPass.cjs passes everything), and
// refuses a policy in a git worktree (a worker can write the files there; ./setupPlan.js refuses such a path as well).
// Exit (AG-SEC-1): every way out goes through exitWith, which waits for stdout and stderr to flush (at most FLUSH_MS)
// and then ends the process, so a Windows pipe never loses the answer and a handle the policy left open never keeps the
// hook alive; on the totalMs deadline stdin is destroyed.
// Wired by `ravenseat setup --client antigravity --apply` with ./policyAntigravity.js as the policy. Tested in lib/__tests__/antigravityHooks.test.ts and
// antigravitySecurity.test.ts, and as a child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const trust = require('../trust.cjs');
const jsonAnswer = require('../jsonAnswer.cjs');

/**
 * The trust rule's constants, from ../trust.cjs (CLIENT-TRUST-SHARE-1, one copy for both bridges): TRUSTED_ROOT is
 * plugin/scripts/orchestrator, POLICY_HOST the naming rule (policyHost.cjs, policyAntigravity.js), and NOT_HOST_DIRS the
 * folders whose files are never a policy host (test doubles such as fixtures/policyPass.cjs).
 */
const { TRUSTED_ROOT, POLICY_HOST } = trust;
const MAX_BYTES = 1024 * 1024;
const STDIN_TIMEOUT_MS = 3000;
const TOTAL_TIMEOUT_MS = 13_000;
const HARD_EXIT_MS = 14_000;
const FAILED = 'Ravenseat Antigravity bridge failed to evaluate this hook event. Check trusted policy and conversationId binding.\n';
const DENY_REASON = 'Ravenseat guard could not evaluate this tool call, so it is denied (fail closed).';

/**
 * The event of the payload being evaluated, once known, and whether stdout has its answer line: the crash handlers and
 * the hard deadline use both (one answer line at most; a second line would make the output invalid JSON).
 */
const current = { event: null, answered: false };

/** The events whose hook output has no blocking form: a failure there can only exit non-zero (fail open). */
const NO_BLOCK_FORM = new Set(['SessionStart', 'PostToolUse', 'Stop']);
/** The events that block with terminationBehavior "terminate" (strict PreInvocationHookResult shape). */
const TERMINATE_EVENTS = new Set(['PreInvocation', 'PostInvocation']);

/**
 * The answer that blocks on this event (agy 1.6.1 hooks.md), or null when the event has none. An unknown event (null:
 * the payload could not be read) gets the PreToolUse deny: PreToolUse honours it, the strict events ignore it.
 */
function blockAnswer(event) {
  if (TERMINATE_EVENTS.has(event)) {
    return { injectSteps: [{ errorMessage: { userMessage: DENY_REASON } }], terminationBehavior: 'terminate' };
  }
  if (NO_BLOCK_FORM.has(event)) return null;
  return { decision: 'deny', reason: DENY_REASON };
}

/** Writes the one answer line; false when an answer was already written or stdout is gone (EPIPE). Never throws. */
function answerOnce(output, answer) {
  if (current.answered) return false;
  try {
    output.write(`${JSON.stringify(answer)}\n`);
    current.answered = true;
    return true;
  } catch {
    return false;
  }
}

/**
 * The fail-closed answer: the event's blocking answer on stdout and exit 0, as Antigravity only blocks on exit 0; exit 2
 * when the event has no blocking form or stdout is gone. The fixed line goes to stderr. Never throws.
 */
function failClosed(output, error, event) {
  // A failure after the answer line (a policy timer that throws later) keeps that answer: exit 0, or Antigravity
  // would drop it (a deny among them).
  const answer = blockAnswer(event);
  const code = current.answered || (answer && answerOnce(output, answer)) ? 0 : 2;
  try {
    error.write(FAILED);
  } catch {
    // stderr is gone: the answer (or the exit code) still says no.
  }
  return code;
}

/**
 * The whole of a readable stream as text, or a rejection when it is larger than maxBytes or not ended in timeoutMs.
 * On either limit the stream is destroyed, so it holds nothing open. The one copy is ../jsonAnswer.cjs (HOOKS-1).
 */
function readBounded(input, { maxBytes = MAX_BYTES, timeoutMs = STDIN_TIMEOUT_MS } = {}) {
  return jsonAnswer.readBounded(input, { maxBytes, timeoutMs });
}

/** The promise's value, or a rejection after ms (calling onTimeout first); the timer is cleared either way. */
async function withTimeout(promise, ms, onTimeout) {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            onTimeout?.();
          } catch {
            // The deadline still rejects.
          }
          reject(new Error('Hook evaluation timed out'));
        }, ms);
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
 * One hook event: 0 with the answer on output (a policy deny included), or failClosed's code on any error (0 with the
 * event's blocking answer, 2 only for an event with no blocking form or a stdout that is gone).
 * @param {{ input: NodeJS.ReadableStream, output: { write: (s: string) => unknown }, error: { write: (s: string) => unknown },
 *   policyModule: { resolveContext: Function, decide: Function, limits?: object },
 *   limits?: { maxBytes?: number, stdinMs?: number, totalMs?: number } }} o
 */
async function run({ input, output, error, policyModule, limits = {} }) {
  const { maxBytes, stdinMs, totalMs } = limitsFor(limits, policyModule);
  current.event = null;
  current.answered = false;
  try {
    const answer = await withTimeout(
      (async () => {
        const raw = jsonAnswer.parseObject(await readBounded(input, { maxBytes, timeoutMs: stdinMs }), { maxBytes });
        current.event = raw && typeof raw.hookEventName === 'string' ? raw.hookEventName : null;
        const hooks = require('./hooks.js');
        const runContext = await policyModule.resolveContext(raw);
        return hooks.evaluate(raw, { policy: policyModule.decide, runContext });
      })(),
      totalMs,
      // AG-SEC-1 (audit P1): a stdin that is still open at the deadline holds nothing after it.
      () => input.destroy?.(),
    );
    if (answerOnce(output, answer)) return 0;
    return failClosed(output, error, current.event);
  } catch {
    // The raw payload and the error text are left out on purpose: either can hold a secret.
    return failClosed(output, error, current.event);
  }
}

/**
 * The real path of the policy module when it is a policy host (isPolicyHost) that is a FILE whose REAL path lies inside
 * the real root and in no git worktree, else null (AG-SEC-1). The check is ../trust.cjs, shared with codex/bridge.cjs
 * (CLIENT-TRUST-SHARE-1); this bridge also refuses a missing file and a policy in a worktree.
 */
function trustedPolicyPath(file, root = TRUSTED_ROOT) {
  return trust.trustedPolicyPath(file, root, { refuseWorktree: true });
}

const { isPolicyHost, exitWith } = trust;

/** The process ends with the fail-closed answer (exit 0 with a block, or 2): crashes, refusals and the hard deadline. */
function failProcess(note) {
  if (note) {
    try {
      process.stderr.write(note);
    } catch {
      // stderr is gone: the answer still says no.
    }
  }
  return exitWith(failClosed(process.stdout, process.stderr, current.event));
}

/** Uncaught errors end the hook with the fail-closed answer, never with node's exit 1. */
function installCrashHandlers() {
  const crash = () => failProcess();
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
}

/** Last line of defence: a policy that leaves a handle open cannot keep the hook running past ms, nor fail open. */
function hardDeadline(ms) {
  setTimeout(() => failProcess(), ms).unref();
}

/**
 * One hook run as the process, for a policy module main() has trusted and loaded (the e2e test host calls it with a
 * fixture, which main() refuses). Exit 2 until an answer is written; the process ends at the latest at hardMs.
 */
async function serve(policyModule) {
  process.exitCode = 2;
  installCrashHandlers();
  if (!policyModule || typeof policyModule.resolveContext !== 'function' || typeof policyModule.decide !== 'function') {
    return failProcess('Ravenseat Antigravity bridge could not load its trusted policy module.\n');
  }
  hardDeadline(limitsFor({}, policyModule).hardMs);
  return exitWith(await run({ input: process.stdin, output: process.stdout, error: process.stderr, policyModule }));
}

async function main() {
  process.exitCode = 2;
  hardDeadline(HARD_EXIT_MS);
  // B8-4: the flag check is on its own line, so the line that names the computed path has no literal (the test picker's
  // seam check, scripts/codeScanner.mjs REPO_BOUND, would read a quote there as a repo path).
  const [, , flag, , ...rest] = process.argv;
  const timed = rest.length === 2 && rest[0] === '--timeout' && /^\d{1,3}$/.test(rest[1]);
  const hasPolicy = flag === '--policy' && process.argv.length > 3 && (!rest.length || timed);
  const file = hasPolicy ? trustedPolicyPath(process.argv[3]) : null;
  // AGW-FIX-1: a refused or unloadable policy is a deny (exit 0), not exit 2, which Antigravity would let through.
  if (!file) {
    return failProcess('Usage: node bridge.cjs --policy <absolute trusted policy host (policy*.js or .cjs) in the orchestrator folder> [--timeout <seconds>]\n');
  }
  let policyModule;
  try {
    // test-pick: computed load of the trusted policy module (path from argv, checked by trustedPolicyPath)
    policyModule = require(file);
  } catch {
    return failProcess('Ravenseat Antigravity bridge could not load its trusted policy module.\n');
  }
  return serve(policyModule);
}

if (require.main === module) {
  main().catch(() => failProcess());
}

module.exports = {
  run,
  serve,
  blockAnswer,
  failClosed,
  readBounded,
  withTimeout,
  limitsFor,
  trustedPolicyPath,
  isPolicyHost,
  MAX_BYTES,
  STDIN_TIMEOUT_MS,
  TOTAL_TIMEOUT_MS,
  HARD_EXIT_MS,
  TRUSTED_ROOT,
  POLICY_HOST,
};
