#!/usr/bin/env node
// =============================================================
// clients/codex/bridge.cjs: the command a Codex hook would run (CX-INT-1, from plans/codex-adapter-prototype/bridge.cjs,
// read line by line). Build plan B6.
//
// `node bridge.cjs --policy <absolute path of a trusted policy module>` reads one hook payload from stdin, asks the
// policy module (resolveContext + decide, see ./policy.js) through ./hooks.js evaluate, and writes the answer as one JSON
// line to stdout. Exit 0 with an answer; exit 2 on any failure, with a fixed message (the payload and the module's
// error text are never echoed: they can hold secrets).
//
// Bounds (the waitBounds guard): stdin is read up to MAX_BYTES (1 MiB) and the whole run (read, resolve, decide) has a
// deadline of DEADLINE_MS, under the 5 s hook timeout in ./setupPlan.js; on the deadline the input is destroyed and the
// run fails. It starts no process, opens no network and writes no file.
// Exit code as a process (fix round 1, M1): it is 2 from the start of main() and turns 0 only after the answer is
// written; main() then ends the process with process.exit, so a policy that never settles (with or without a live
// handle) gives exit 2 with no answer at the deadline, never exit 0 with an empty answer and never a process that lives on.
// Hardened over the prototype: the deadline (the prototype waited for stdin and the policy without one), and the policy
// module must be a .js/.cjs file inside the orchestrator's own scripts folder (the prototype loaded any absolute path).
// CX-INT-1b (review L1): the policy is judged by its real path (fs.realpathSync, so a junction or symlink that leads
// outside the folder is refused) and must be named as a policy host (POLICY_HOST). A bridge that itself runs from a
// worktree trusts files the worker can write; the bridge cannot see that, so ./setupPlan.js refuses to register a
// bridge or policy path inside a worktree.
// CX-SEC-1 (audit 12.12, P1): the payload is read and checked (./hooks.js read, ids without a path separator or `..`)
// before the policy's resolveContext sees it; a file in a fixtures/ or __tests__/ folder is never a policy host, and a
// policy path that is a folder is refused; EPIPE on stdout or stderr, an uncaught exception and an unhandled rejection
// end the process with exit 2 (failClosedOn), not Node's exit 1. serve() is the process path after the policy is
// loaded, so the test host in tests/fixtures/clients/codex/ can run it with a fixture policy that main() refuses.
//
// NOT VERIFIED (build plan A3, B6): what Codex does with exit code 2, a timeout or a crash (fail closed or open).
// INERT: no hook registers this file and no setup writes it anywhere (./setupPlan.js only returns data).
// Tested in lib/__tests__/clientCodexBridge.test.ts and clientCodexSec.test.ts (run() with in-memory streams), and as a
// child process in clientCodexBridge.e2e.test.ts (main() and, through the test host, serve() with ./fixtures/).
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const hooks = require('./hooks.js');

const MAX_BYTES = 1024 * 1024;
const DEADLINE_MS = 4000;
/**
 * The folder a trusted policy module must live in: plugin/scripts/orchestrator. It holds ./fixtures/ too: the fixtures
 * are kept out by NOT_HOST_DIRS in trustedPolicyPath, not by this root (CX-SEC-1 review: the A2 wording).
 */
const TRUSTED_ROOT = path.resolve(__dirname, '..', '..', '..');
/** The naming rule for a policy host: policy.js, policyHost.cjs. */
const POLICY_HOST = /^policy[A-Za-z0-9]*\.c?js$/;
/**
 * Folders whose files are never a policy host, whatever their name (CX-SEC-1, audit 12.12, as antigravity/bridge.cjs):
 * the test doubles in ./fixtures/ (policyDeny.cjs and the hanging policies) sit inside TRUSTED_ROOT.
 */
const NOT_HOST_DIRS = new Set(['fixtures', '__tests__', '__fixtures__']);

/**
 * Throws unless raw is a hook payload ./hooks.js reads, with a session and agent id that cannot name a path (no
 * separator, no `..`). CX-SEC-1 (audit 12.12): run() checks this BEFORE resolveContext, so the trusted lookup never
 * gets an unread payload.
 */
function checkPayload(raw) {
  hooks.read(raw);
  for (const id of [raw.session_id, raw.agent_id]) {
    if (id == null) continue;
    if (typeof id !== 'string' || /[\\/]/.test(id) || id.includes('..')) throw new Error('Invalid hook identity');
  }
  return raw;
}

/**
 * Settle with the promise, or reject after ms (calling onTimeout first). The timer is NOT unref'd: it keeps the process
 * alive until the deadline, so a policy promise with no handle cannot let Node exit before the run has failed (M1).
 */
function withDeadline(promise, ms, onTimeout) {
  let timer = null;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout?.();
      } finally {
        reject(new Error('Hook deadline passed'));
      }
    }, ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The whole input as one buffer, refused over maxBytes. */
async function readBounded(input, maxBytes) {
  let size = 0;
  const chunks = [];
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new Error('Hook input exceeds the size limit');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/**
 * One hook call. policyModule is trusted integration code, never chosen by the payload or by model output.
 * @returns {Promise<0|2>} the exit code
 */
async function run({ input, output, error, policyModule, timeoutMs = DEADLINE_MS, maxBytes = MAX_BYTES }) {
  try {
    const answer = await withDeadline(
      (async () => {
        const raw = checkPayload(JSON.parse((await readBounded(input, maxBytes)).toString('utf8')));
        // The resolver binds the Codex session and agent to a trusted Ravenseat attempt or orchestrator record.
        const runContext = await policyModule.resolveContext(raw);
        return hooks.evaluate(raw, { policy: policyModule.decide, runContext });
      })(),
      timeoutMs,
      () => input.destroy?.(),
    );
    output.write(`${JSON.stringify(answer)}\n`);
    return 0;
  } catch {
    // Do not echo payloads or module error messages, which may contain secrets.
    error.write('Ravenseat Codex bridge failed to evaluate this event. Check the trusted policy and session binding.\n');
    return 2;
  }
}

/**
 * The real path of file, following every link; a file that does not exist yet keeps its name under its folder's real
 * path (requiring it fails anyway, so the bridge exits 2). Null when neither can be resolved.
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
 * The real path of the policy module when it is a policy host (POLICY_HOST) whose REAL path is inside the real root,
 * else null. CX-INT-1b (review L1): a link inside the root that leads outside is judged by where it leads, and a module
 * in the root that is not named as a policy host (a CLI or a lib file with side effects on load) is never loaded.
 */
function trustedPolicyPath(file, root = TRUSTED_ROOT) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || !POLICY_HOST.test(path.basename(file))) return null;
  const real = realPath(path.resolve(file));
  const realRoot = realPath(path.resolve(root));
  if (!real || !realRoot || !POLICY_HOST.test(path.basename(real))) return null;
  const rel = path.relative(realRoot, real);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  // CX-SEC-1: no folder on the way is a test folder, and a path that exists is a file (require of a folder named
  // policyX.js would load its index.js or package main, a module not named as a policy host). A missing file stays as
  // it was: requiring it fails, so the bridge exits 2.
  if (rel.split(/[\\/]+/).slice(0, -1).some((part) => NOT_HOST_DIRS.has(part.toLowerCase()))) return null;
  let stat = null;
  try {
    stat = fs.statSync(real, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
  return stat && !stat.isFile() ? null : real;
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
  setTimeout(() => process.exit(code), FLUSH_MS);
  process.stdout.write('', done);
  process.stderr.write('', done);
}

/**
 * Fail closed on a broken stream or a crash (CX-SEC-1, audit 12.12): an `error` on stdout or stderr (EPIPE when Codex
 * closed the pipe), an uncaught exception or an unhandled rejection ends the process with exit 2, never Node's exit 1.
 * Nothing is written on the way out: the stream that failed may be the one written to.
 * @param {{ stdout: import('node:events').EventEmitter, stderr: import('node:events').EventEmitter,
 *   proc?: import('node:events').EventEmitter, exit: (code: number) => void }} o
 */
function failClosedOn({ stdout, stderr, proc, exit }) {
  const fail = () => exit(2);
  stdout.on('error', fail);
  stderr.on('error', fail);
  proc?.on('uncaughtException', fail);
  proc?.on('unhandledRejection', fail);
}

let guarded = false;
/** failClosedOn for this process, once (main() and serve() both ask for it). */
function guardProcess() {
  if (guarded) return;
  guarded = true;
  failClosedOn({ stdout: process.stdout, stderr: process.stderr, proc: process, exit: (code) => process.exit(code) });
}

/**
 * The process path for a loaded policy module: stdio, the fail-closed handlers, run() and exitWith. main() calls it
 * after trustedPolicyPath; the test host (tests/fixtures/clients/codex/bridgeHost.cjs) calls it with a fixture policy,
 * which main() refuses.
 */
async function serve(policyModule) {
  process.exitCode = 2;
  guardProcess();
  let code = 2;
  try {
    if (typeof policyModule?.resolveContext !== 'function' || typeof policyModule?.decide !== 'function')
      throw new Error('Invalid policy');
    code = await run({ input: process.stdin, output: process.stdout, error: process.stderr, policyModule });
  } catch {
    process.stderr.write('Ravenseat Codex bridge could not load its trusted policy.\n');
    code = 2;
  }
  return exitWith(code);
}

async function main() {
  // Fail closed until an answer is written: any way out before that (a crash, an empty event loop) exits 2.
  process.exitCode = 2;
  guardProcess();
  const file = process.argv.length === 4 && process.argv[2] === '--policy' ? trustedPolicyPath(process.argv[3]) : null;
  if (!file) {
    process.stderr.write('Usage: node bridge.cjs --policy <absolute trusted policy module in the orchestrator folder>\n');
    return exitWith(2);
  }
  let policyModule;
  try {
    policyModule = require(file);
  } catch {
    process.stderr.write('Ravenseat Codex bridge could not load its trusted policy.\n');
    return exitWith(2);
  }
  return serve(policyModule);
}

if (require.main === module) main().catch(() => exitWith(2));
module.exports = {
  run,
  serve,
  readBounded,
  withDeadline,
  trustedPolicyPath,
  checkPayload,
  failClosedOn,
  MAX_BYTES,
  DEADLINE_MS,
  TRUSTED_ROOT,
  POLICY_HOST,
  NOT_HOST_DIRS,
};
