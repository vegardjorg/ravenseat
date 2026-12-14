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
// AG-SEC-1 (audit 12.12, as codex/bridge.cjs after CX-INT-1b): trustedPolicyPath judges it by its REAL path
// (fs.realpathSync, so a junction or symlink inside the folder that leads outside is refused), takes only a file named
// as a policy host (POLICY_HOST) outside a fixtures/ or __tests__/ folder (fixtures/policyPass.cjs passes everything), and
// refuses a policy in a git worktree (a worker can write the files there; ./setupPlan.js refuses such a path as well).
// Exit (AG-SEC-1): every way out goes through exitWith, which waits for stdout and stderr to flush (at most FLUSH_MS)
// and then ends the process, so a Windows pipe never loses the answer and a handle the policy left open never keeps the
// hook alive; on the totalMs deadline stdin is destroyed.
// Not wired: no hooks.json names this file yet (build plan B6). Tested in lib/__tests__/antigravityHooks.test.ts and
// antigravitySecurity.test.ts, and as a child process in antigravityBridge.e2e.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** The folder a trusted policy module must live in: plugin/scripts/orchestrator. */
const TRUSTED_ROOT = path.resolve(__dirname, '..', '..', '..');
/** The naming rule for a policy host (as in codex/bridge.cjs): policyHost.cjs, policyAntigravity.js. */
const POLICY_HOST = /^policy[A-Za-z0-9]*\.c?js$/;
/** Folders whose files are never a policy host, whatever their name: test doubles such as fixtures/policyPass.cjs. */
const NOT_HOST_DIRS = new Set(['fixtures', '__tests__', '__fixtures__']);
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
      // AG-SEC-1 (audit P1): a stdin that is still open at the deadline holds nothing after it.
      () => input.destroy?.(),
    );
    output.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch {
    // The raw payload and the error text are left out on purpose: either can hold a secret.
    return failClosed(output, error, current.event);
  }
}

/**
 * The real path of file, following every link; a file that does not exist yet keeps its name under its folder's real
 * path (the isFile check refuses it then). Null when neither can be resolved.
 */
function realPath(file) {
  try {
    return fs.realpathSync(file);
  } catch {
    try {
      return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    } catch {
      return null;
    }
  }
}

/**
 * True when rel (a path below the trusted root, either separator) names a policy host: the file name matches
 * POLICY_HOST and no folder on the way is a test folder (NOT_HOST_DIRS, case folded).
 */
function isPolicyHost(rel) {
  if (typeof rel !== 'string' || !rel) return false;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!POLICY_HOST.test(parts[parts.length - 1] ?? '')) return false;
  return !parts.slice(0, -1).some((p) => NOT_HOST_DIRS.has(p.toLowerCase()));
}

/**
 * Does the real path lie in a git worktree: under `.claude/worktrees/` (the queue's layout), or below a `.git` FILE that
 * names a `worktrees/` folder (`git worktree add`; a submodule's names `modules/`). A `.git` file that cannot be read
 * counts as a worktree (fail closed).
 */
function inWorktree(real) {
  const parts = real.split(/[\\/]+/).map((p) => p.toLowerCase());
  for (let i = 0; i + 1 < parts.length; i++) if (parts[i] === '.claude' && parts[i + 1] === 'worktrees') return true;
  let dir = path.dirname(real);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let stat = null;
    try {
      stat = fs.statSync(dotGit);
    } catch {
      stat = null;
    }
    if (stat) {
      if (stat.isDirectory()) return false;
      try {
        return /^gitdir:.*[\\/]worktrees[\\/]/im.test(fs.readFileSync(dotGit, 'utf8').slice(0, 4096));
      } catch {
        return true;
      }
    }
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/**
 * The real path of the policy module when it is a policy host (isPolicyHost) that is a FILE whose REAL path lies inside
 * the real root and in no git worktree, else null (AG-SEC-1, as codex/bridge.cjs trustedPolicyPath).
 */
function trustedPolicyPath(file, root = TRUSTED_ROOT) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0') || !POLICY_HOST.test(path.basename(file))) return null;
  const real = realPath(path.resolve(file));
  const realRoot = realPath(path.resolve(root));
  if (!real || !realRoot) return null;
  const rel = path.relative(realRoot, real);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !isPolicyHost(rel)) return null;
  try {
    if (!fs.statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  return inWorktree(real) ? null : real;
}

/** How long the exit waits for stdout and stderr to flush before it exits anyway. */
const FLUSH_MS = 500;

/** End the process with code once stdout and stderr have flushed (at most FLUSH_MS), whatever handles are still open. */
function exitWith(code) {
  process.exitCode = code;
  let pending = 2;
  const done = () => {
    if (--pending === 0) process.exit(code);
  };
  setTimeout(() => process.exit(code), FLUSH_MS).unref();
  try {
    process.stdout.write('', done);
  } catch {
    done();
  }
  try {
    process.stderr.write('', done);
  } catch {
    done();
  }
}

/** Uncaught errors end the hook with exit 2 and the fail-closed answer, never with node's exit 1. */
function installCrashHandlers() {
  const crash = () => {
    failClosed(process.stdout, process.stderr, current.event);
    exitWith(2);
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
}

/**
 * One hook run as the process, for a policy module main() has trusted and loaded (the e2e test host calls it with a
 * fixture, which main() refuses). Exit 2 until the answer is written; the process ends at the latest at hardMs.
 */
async function serve(policyModule) {
  process.exitCode = 2;
  installCrashHandlers();
  if (!policyModule || typeof policyModule.resolveContext !== 'function' || typeof policyModule.decide !== 'function') {
    process.stderr.write('Ravenseat Antigravity bridge could not load its trusted policy module.\n');
    return exitWith(2);
  }
  // Last line of defence: a policy that leaves a handle open cannot keep the hook running past its deadline.
  setTimeout(() => process.exit(process.exitCode ?? 2), limitsFor({}, policyModule).hardMs).unref();
  return exitWith(await run({ input: process.stdin, output: process.stdout, error: process.stderr, policyModule }));
}

async function main() {
  process.exitCode = 2;
  setTimeout(() => process.exit(process.exitCode ?? 2), HARD_EXIT_MS).unref();
  const file = process.argv.length === 4 && process.argv[2] === '--policy' ? trustedPolicyPath(process.argv[3]) : null;
  if (!file) {
    process.stderr.write('Usage: node bridge.cjs --policy <absolute trusted policy host (policy*.js or .cjs) in the orchestrator folder>\n');
    return exitWith(2);
  }
  let policyModule;
  try {
    policyModule = require(file);
  } catch {
    process.stderr.write('Ravenseat Antigravity bridge could not load its trusted policy module.\n');
    return exitWith(2);
  }
  return serve(policyModule);
}

if (require.main === module) {
  main().catch(() => {
    failClosed(process.stdout, process.stderr, current.event);
    exitWith(2);
  });
}

module.exports = {
  run,
  serve,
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
