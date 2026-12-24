// =============================================================
// runNode.ts: run a node script from a test with a time limit and a clean environment.
//
// Why (TSP-1, incident 07.12): a test that started gates.mjs with a blocking spawnSync and no time limit hung whole quick
// gates for 35 to 48 min. vitest's test timeout cannot fire while the worker thread is blocked in spawnSync, so only a limit
// on the spawn itself stops it. And the child inherited the calling gate run's own variables (QUEUE_* locations and
// RAVENSEAT_* run state such as RAVENSEAT_GATE_PARENT or RAVENSEAT_TRACK), so a test could act on the real run's state.
//
// - cleanEnv(): process.env without any QUEUE_* or RAVENSEAT_* variable (RAVENSEAT_HIDE_WINDOWS stays: a user setting, not
//   run state; RAVENSEAT_TEST_WIDTH too), with QUEUE_GATE_QUEUE=off (a test's gate run never waits for the machine's gate slot a real run holds),
//   QUEUE_GATE_DETACH carried from the test run (default off: no detached gate worker outlives a test), then the test's
//   own values on top (undefined deletes). A child with a queue of its own (QUEUE_FOLDER in `set`) also loads
//   programsAbove.cjs: it sees a made list of the programs above it (TEST_PROGRAMS_ABOVE), never the machine's (HOST-ID-1).
// - runNode(): spawnSync of process.execPath with `timeout` and SIGKILL. The output goes to temporary files, not pipes: a
//   grandchild that keeps a pipe open would block spawnSync after the child is killed; with files it returns at once.
//   On a timeout `timedOut` is true and `out` ends with one TIMEOUT line, so the assertion message says what happened.
// =============================================================
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Variables of the calling run that are kept: user settings, not run state, and the test run's width, so a test run a
 * test starts takes it and is not counted as one more run (TEST-WIDTH-1, scripts/lib/testWidth.mjs).
 */
const KEEP = new Set(['RAVENSEAT_HIDE_WINDOWS', 'RAVENSEAT_TEST_WIDTH']);

/** The --require of programsAbove.cjs (forward slashes: NODE_OPTIONS reads a backslash inside quotes as an escape). */
const PROGRAMS_ABOVE = `--require "${path.join(__dirname, 'programsAbove.cjs').replace(/\\/g, '/')}"`;

/** process.env without the calling run's QUEUE_* and RAVENSEAT_* variables, QUEUE_GATE_QUEUE=off, QUEUE_GATE_DETACH
 *  carried (default off), then `set` on top. */
export function cleanEnv(set: Record<string, string | undefined> = {}, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(from)) {
    const up = k.toUpperCase();
    if ((up.startsWith('QUEUE_') || up.startsWith('RAVENSEAT_')) && !KEEP.has(up)) continue;
    env[k] = v;
  }
  env.QUEUE_GATE_QUEUE = 'off';
  // TESTRAM-2: no detached gate worker from a test's child either (a killed or timed-out test would leave a live gates
  // tree). The value of the test run (vitest.config.mjs sets 'off') is carried; a test that sets 'on' in `set` wins.
  env.QUEUE_GATE_DETACH = from.QUEUE_GATE_DETACH || 'off';
  if (set.QUEUE_FOLDER && !env.NODE_OPTIONS?.includes(PROGRAMS_ABOVE)) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} ${PROGRAMS_ABOVE}`.trim();
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/**
 * cleanEnv() for a child that runs git in a test repo: also none of the caller's GIT_* variables (HE-1; a GIT_DIR or
 * GIT_INDEX_FILE from a hook run would point git at the real repo). `dropHome` also leaves out HOME, for tests that
 * must not read the user's global git config. `set` goes on top last, so a test can still give its own GIT_* or HOME.
 */
export function cleanEnvNoGit(set: Record<string, string | undefined> = {}, opts: { dropHome?: boolean } = {}): NodeJS.ProcessEnv {
  const drop = opts.dropHome ? /^(GIT_|HOME$)/i : /^GIT_/i;
  return cleanEnv(set, Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k))));
}

export type NodeRun = { code: number | null; stdout: string; stderr: string; out: string; ms: number; timedOut: boolean };

/** The default limit: under the 120 s the slow tests give vitest, so the test fails with a message, not a hang. */
export const DEFAULT_TIMEOUT_MS = 90_000;

/**
 * Runs `node <script> <args>` and waits at most `timeoutMs` (then SIGKILL). `env` defaults to cleanEnv().
 * Never throws for a red or killed child: the caller asserts on code, timedOut and out.
 */
export function runNode(
  script: string,
  args: string[] = [],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string } = {},
): NodeRun {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-node-'));
  const outFile = path.join(dir, 'stdout.txt');
  const errFile = path.join(dir, 'stderr.txt');
  const o = fs.openSync(outFile, 'w');
  const e = fs.openSync(errFile, 'w');
  const t0 = Date.now();
  let r: ReturnType<typeof spawnSync>;
  try {
    r = spawnSync(process.execPath, [script, ...args], {
      cwd: opts.cwd,
      env: opts.env ?? cleanEnv(),
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', o, e],
      input: opts.input,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
  } finally {
    fs.closeSync(o);
    fs.closeSync(e);
  }
  const ms = Date.now() - t0;
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch {
      return '';
    }
  };
  const stdout = read(outFile);
  const stderr = read(errFile);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    /* left for the OS */
  }
  const err = r.error as NodeJS.ErrnoException | undefined;
  const timedOut = err?.code === 'ETIMEDOUT' || (r.signal === 'SIGKILL' && ms >= timeoutMs);
  const note = timedOut ? `\nTIMEOUT: ${[path.basename(script), ...args].join(' ')} stopped after ${Math.round(ms / 1000)} s (limit ${Math.round(timeoutMs / 1000)} s)\n` : '';
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}${note}`, ms, timedOut };
}
