// =============================================================
// trackLauncher.js: hardened external track launcher seam (HL-0 & SEAM-5, tracks.launch).
//
// Contract (HL-0 07.12 b):
//   - Config under tracks.*:
//       tracks.launch               null (off) or string[] (argv-only, shell: false)
//       tracks.launchTimeoutSec     integer 1..300 (default 60)
//       tracks.launchEnvPass        string[] of opt-in env var names (always stripped of tokens & internal vars)
//       tracks.launchRoles          string[] subset of ['track', 'reviewer', 'triage'] (default ['track'])
//       tracks.launchPrepareWorktree boolean (default true)
//   - Writes one JSON descriptor file (schema: "ravenseat.launch.v1") to <scratchpad>/launch-<track_id>.json
//     and passes its path in RAVENSEAT_LAUNCH_FILE (safer than stdin pipes on Windows).
//   - Scalar env vars (allowlisted via lib/outsideEnv.js + tracks.launchEnvPass):
//       RAVENSEAT_TASK_ID, RAVENSEAT_PROMPT_FILE, RAVENSEAT_CLASS, RAVENSEAT_WORKTREE, RAVENSEAT_BRANCH,
//       RAVENSEAT_MODEL, RAVENSEAT_EFFORT, RAVENSEAT_REPORT_FILE, RAVENSEAT_OUTPUT_FILE, RAVENSEAT_ROLE,
//       RAVENSEAT_LAUNCH_MODE, RAVENSEAT_LAUNCH_FILE.
//   - Supports mode "local" and mode "cloud" (cloud send passes package path in RAVENSEAT_PROMPT_FILE and parses
//     optional stdout JSON { sessionId?, sessionUrl?, pid?, external_id?, note?, account? }).
//   - Exit 0 = started. Non-zero / timeout / spawn error => ok: false so the caller rolls back the task to waiting
//     and closes the attempt as launch-failed (never leaves an orphaned running task). A cloud send rolls back only a
//     certain failure (`unclear` false): after a time-out a session may run, so its task stays in the cloud.
//   - A task whose launcher ran is held out of every automatic merge (launcherHold), also when the launch then failed.
//   - A plugin the user picked for the point `launch` (pluginDecides, lib/pluginDecide.js) is the command instead of
//     tracks.launch, with the same descriptor, limit and rollback, and its own variables next to these.
//   - Ravenseat has one launcher of its own, client-runner.mjs (lib/clientRunner.js). lib/clientLaunch.js puts it in as the
//     command for a client that has a builder, when the orchestrator host is another client; it follows this contract.
//   - Liveness: not judged here. markLaunched (lib/logic/attempt.js) records pid and heartbeat_file on the attempt;
//     launchedLiveness was removed (LIVE-WIRE, PL-FINDING-8) because nothing called it. A dead launched process as a
//     GONE sign is judged in lib/trackActivity.js goneAttempts (launchedLife: pid_started, report_file, output_file)
//     and lib/logic/attempt.js goneAgent.
//
// Safety boundary: receive + gates + merge stay the binding safety boundary for every producer.
// Tested in lib/__tests__/trackLauncher.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { outsideEnv, parseArgvCommand } = require('./outsideEnv.js');

const DEFAULT_TIMEOUT_SEC = 60;
const MAX_TIMEOUT_SEC = 300;
const ALLOWED_ROLES = Object.freeze(['track', 'reviewer', 'triage']);
const ALLOWED_MODES = Object.freeze(['local', 'cloud']);

/**
 * Resolved tracks.launch config with safe defaults. A plugin the user picked for `launch` (PLUGIN-DECIDE-2) is the command
 * instead of tracks.launch: then `plugin` is its name. One that cannot be used leaves tracks.launch as it is, `plugin` null
 * and `line` why. Without a pick there are no such fields. `deps`: lib/pluginDecide.js launcherOf's (tests).
 */
function launchConfig(cfg, deps = {}) {
  const t = cfg?.tracks ?? {};
  const picked = require('./pluginDecide.js').launcherOf(cfg, deps);
  const parsed = parseArgvCommand(picked?.argv ?? t.launch ?? null, 'tracks.launch');
  const rawTimeout = t.launchTimeoutSec;
  const timeoutSec =
    Number.isInteger(rawTimeout) && rawTimeout >= 1 && rawTimeout <= MAX_TIMEOUT_SEC
      ? rawTimeout
      : DEFAULT_TIMEOUT_SEC;
  const envPass = Array.isArray(t.launchEnvPass) ? t.launchEnvPass.filter((x) => typeof x === 'string' && x.trim()) : [];
  const rawRoles = Array.isArray(t.launchRoles) ? t.launchRoles.filter((r) => ALLOWED_ROLES.includes(r)) : ['track'];
  const roles = rawRoles.length ? [...new Set(rawRoles)] : ['track'];
  const prepareWorktree = t.launchPrepareWorktree !== false;
  return {
    argv: parsed.ok ? parsed.argv : null,
    error: parsed.ok ? null : parsed.error,
    timeoutSec,
    envPass,
    roles,
    prepareWorktree,
    ...(picked ? { plugin: picked.argv ? picked.by : null, line: picked.line } : {}),
  };
}

/** Config validation problems for doctor. */
function setupProblems(tracksCfg) {
  if (tracksCfg == null) return [];
  if (typeof tracksCfg !== 'object' || Array.isArray(tracksCfg)) return ['tracks must be an object'];
  const problems = [];
  if (tracksCfg.launch !== undefined) {
    const p = parseArgvCommand(tracksCfg.launch, 'tracks.launch');
    if (!p.ok) problems.push(p.error);
  }
  if (tracksCfg.launchTimeoutSec !== undefined && tracksCfg.launchTimeoutSec !== null) {
    const n = tracksCfg.launchTimeoutSec;
    if (!Number.isInteger(n) || n < 1 || n > MAX_TIMEOUT_SEC) {
      problems.push(`tracks.launchTimeoutSec must be a whole number between 1 and ${MAX_TIMEOUT_SEC}`);
    }
  }
  if (tracksCfg.launchEnvPass !== undefined && tracksCfg.launchEnvPass !== null) {
    if (!Array.isArray(tracksCfg.launchEnvPass) || tracksCfg.launchEnvPass.some((x) => typeof x !== 'string')) {
      problems.push('tracks.launchEnvPass must be a list of environment variable names');
    }
  }
  if (tracksCfg.launchRoles !== undefined && tracksCfg.launchRoles !== null) {
    if (!Array.isArray(tracksCfg.launchRoles) || tracksCfg.launchRoles.some((r) => !ALLOWED_ROLES.includes(r))) {
      problems.push(`tracks.launchRoles must contain only ${ALLOWED_ROLES.join(', ')}`);
    }
  }
  return problems;
}

/** True when a valid argv tracks.launch command is configured for the given role (default 'track'). */
function isEnabled(cfg, role = 'track') {
  const c = launchConfig(cfg);
  return Array.isArray(c.argv) && c.roles.includes(role);
}

/** Default worktree path for an externally launched track. */
function worktreePathFor(root, taskId) {
  return path.join(root, '.claude', 'worktrees', `queue-${taskId}`);
}

/** Builds the ravenseat.launch.v1 descriptor object. */
function buildLaunchPayload(
  descriptor,
  { root = null, baseBranch = 'main', scratchpad = null, worktree = null, reportFile = null, mode = 'local', role = 'track', reason = 'fill', pausedAccounts = [] } = {},
) {
  const trackId = descriptor.track_id ?? descriptor.task_id;
  // CLIENT-AUDIT-FIX-1: the descriptor's report_file is the attempt's own path (<scratch>/<id>/a<N>/), the one receive reads.
  const resolvedReport =
    reportFile ?? descriptor.report_file ?? (scratchpad && trackId ? path.join(scratchpad, trackId, 'track-result.md') : null);
  return {
    schema: 'ravenseat.launch.v1',
    mode: ALLOWED_MODES.includes(mode) ? mode : 'local',
    role: ALLOWED_ROLES.includes(role) ? role : 'track',
    reason,
    task_id: descriptor.task_id,
    track_id: trackId,
    attempt_id: descriptor.attempt_id ?? null,
    client: descriptor.client ?? 'claude',
    class: descriptor.class ?? 'K',
    // What the task hands in (code, report, code-and-report): lib/clientRunner.js needs a commit unless it is report.
    delivery: descriptor.delivery ?? null,
    model: descriptor.model ?? null,
    effort: descriptor.effort ?? null,
    // Only a chosen effort, for a client that gets none by default (Antigravity): `effort` always holds one, from the task's class.
    ...(descriptor.explicit_effort ? { explicit_effort: descriptor.explicit_effort } : {}),
    branch: descriptor.branch ?? null,
    base_branch: baseBranch,
    base_sha: descriptor.base_sha ?? null,
    root,
    worktree: worktree ?? descriptor.worktree ?? null,
    prompt_file: descriptor.prompt_file ?? null,
    report_file: resolvedReport,
    scratchpad,
    // SCRATCH-OUT-TEMP: the one folder outside the worktree this run may write in (its report, handover, context pack).
    work_folder: scratchpad && trackId ? path.join(scratchpad, trackId) : null,
    // Accounts at their usage limit (UL-2): [{ account, until }]; the launcher starts this work on another one or later.
    paused_accounts: (pausedAccounts ?? []).map((x) => ({ account: x.account, until: x.until })),
    // MACH-START-1: the other machine the plugin `machines` runs it on (start --machine). Every other launch has no such field.
    ...(descriptor.machine ? { machine: descriptor.machine } : {}),
  };
}

/** Writes the launch descriptor JSON file atomically next to the prompt files. */
function writeLaunchFile(payload, dir) {
  const targetDir = dir || payload.scratchpad || path.dirname(payload.prompt_file || process.cwd());
  fs.mkdirSync(targetDir, { recursive: true });
  const safeId = String(payload.track_id ?? payload.task_id ?? 'track').replace(/[^A-Za-z0-9._-]/g, '_');
  const file = path.join(targetDir, `launch-${safeId}.json`);
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`);
  return file;
}

/** Builds the allowlisted env for tracks.launch with exact HL-0 scalar variables. */
function buildLaunchEnv(payload, launchFile, cfg, { from = process.env } = {}) {
  const c = launchConfig(cfg);
  return outsideEnv({
    from,
    allowPass: c.envPass,
    extra: {
      RAVENSEAT_TASK_ID: payload.task_id ?? '',
      RAVENSEAT_PROMPT_FILE: payload.prompt_file ?? '',
      RAVENSEAT_CLASS: payload.class ?? '',
      RAVENSEAT_WORKTREE: payload.worktree ?? '',
      RAVENSEAT_BRANCH: payload.branch ?? '',
      RAVENSEAT_MODEL: payload.model ?? '',
      RAVENSEAT_EFFORT: payload.effort ?? '',
      RAVENSEAT_REPORT_FILE: payload.report_file ?? '',
      // CLIENT-EVENTS-1: where the launcher writes a Codex/Antigravity run's event stream (lib/clientLaunch.js withOutputFile).
      RAVENSEAT_OUTPUT_FILE: payload.output_file ?? '',
      RAVENSEAT_ROLE: payload.role ?? 'track',
      RAVENSEAT_LAUNCH_MODE: payload.mode ?? 'local',
      RAVENSEAT_LAUNCH_FILE: launchFile ?? '',
      ...(c.plugin ? pluginEnv(c.plugin, cfg.root, from) : {}),
    },
  });
}

/** What a plugin's script always gets: its folder, the command line, its name and the plugins that led to it. */
function pluginEnv(plugin, root, from) {
  const { CHAIN_ENV } = require('./pluginEvents.js');
  return { ...require('./userHooks.js').chainEnv({ plugin }, { [CHAIN_ENV]: from?.[CHAIN_ENV] }, root), RAVENSEAT_HOOK_EVENT: 'launch' };
}

/** Parses optional JSON handle from the last non-empty JSON line of launcher stdout. */
function parseLaunchStdout(stdout) {
  const lines = String(stdout ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const o = JSON.parse(lines[i]);
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        const pid = Number.isInteger(o.pid) && o.pid > 0 ? o.pid : null;
        const sessionId = typeof o.sessionId === 'string' && o.sessionId.trim() ? o.sessionId.trim() : null;
        const sessionUrl = typeof o.sessionUrl === 'string' && o.sessionUrl.trim() ? o.sessionUrl.trim() : null;
        const externalId =
          typeof o.external_id === 'string' && o.external_id.trim()
            ? o.external_id.trim()
            : sessionId;
        const heartbeatFile = typeof o.heartbeat_file === 'string' && o.heartbeat_file.trim() ? o.heartbeat_file.trim() : null;
        const note = typeof o.note === 'string' && o.note.trim() ? o.note.trim().slice(0, 200) : null;
        // The account the track runs on (UL-2): an opaque id for per-account usage limits; anything else is dropped.
        const account = require('./usageLimit.js').accountOf(o.account);
        return { pid, sessionId, sessionUrl, externalId, heartbeatFile, note, account };
      }
    } catch {
      /* ignore non-JSON output lines */
    }
  }
  return { pid: null, sessionId: null, sessionUrl: null, externalId: null, heartbeatFile: null, note: null, account: null };
}

/** Why a start on another machine cannot go: the plugin's own reason, without the words that another way is used, and the command that turns it on. */
function machinesOff(c) {
  const why = String(c.line ?? '').replace(/^.*? is used\. The plugin /, 'the plugin ') || 'the plugin machines cannot be used.';
  const enable = 'ravenseat plugins enable machines';
  return `${why}${why.includes(enable) ? '' : ` Next: ${enable}`}`;
}

/**
 * Invokes tracks.launch with RAVENSEAT_LAUNCH_FILE, allowlisted env, argv-only spawn and bounded timeout.
 * `ran`: the program's process started, so its agent may run whatever it answered (markStarted). `unclear`: it ended without
 * an exit status of its own (time-out, killed), so nobody knows whether it started its agent.
 */
function launchTrack(payload, cfg, { root = process.cwd(), launchDir = null, envFrom = process.env } = {}) {
  const c = launchConfig(cfg);
  const notRun = (error, launchFile = null) => ({ ok: false, code: 1, error, timedOut: false, ran: false, unclear: false, launchFile });
  if (c.error) return notRun(c.error);
  if (!c.argv) return notRun(payload.machine ? machinesOff(c) : 'tracks.launch is not configured');
  let launchFile;
  try {
    launchFile = writeLaunchFile(payload, launchDir);
  } catch (e) {
    return notRun(`could not write launch file: ${e?.message ?? e}`);
  }
  const env = buildLaunchEnv(payload, launchFile, cfg, { from: envFrom });
  const r = spawnSync(c.argv[0], c.argv.slice(1), {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: c.timeoutSec * 1000,
    killSignal: 'SIGKILL',
    shell: false,
    windowsHide: true,
  });
  const timedOut = r.error?.code === 'ETIMEDOUT';
  const who = c.plugin ? `the plugin ${c.plugin}` : 'tracks.launch';
  if (timedOut) {
    return { ok: false, code: 124, error: `${who} timed out after ${c.timeoutSec} s (killed)`, timedOut: true, ran: true, unclear: true, launchFile };
  }
  if (r.error) {
    const failed = notRun(`failed to start ${c.argv[0]}: ${r.error.message}`, launchFile);
    // With a pid the process did start (its output was too long, for one).
    return r.pid > 0 ? { ...failed, ran: true, unclear: true } : failed;
  }
  if (r.status !== 0) {
    const msg = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ');
    return {
      ok: false,
      code: r.status ?? 1,
      error: `${who} exited ${r.status ?? 1}${msg ? `: ${msg.slice(0, 200)}` : ''}`,
      timedOut: false,
      ran: true,
      unclear: r.status === null,
      launchFile,
    };
  }
  const meta = parseLaunchStdout(r.stdout);
  return { ok: true, code: 0, error: null, timedOut: false, ran: true, unclear: false, launchFile, ...meta };
}

/**
 * The mark on a task whose launcher ran without a `launched` attempt to show for it: it timed out or failed, or it was a
 * cloud send, which makes no attempt. It stays when the task goes back to waiting: the agent it started may still work.
 * @param {object} task changed in place @param {{ now: string, mode: 'local'|'cloud' }} o @returns {object} the task
 */
function markStarted(task, { now, mode }) {
  task.launcher_started = { at: now, mode };
  return task;
}

/**
 * The one rule for every automatic merge (run --once --auto-merge, the pulse's batch and its merge of one): why this task
 * waits for a merge by hand, or null. Held when any launcher (tracks.launch, a plugin, clients.<id>.launch) started one of
 * its rounds, whatever the config starts now, unless tracks.autoMerge is exactly true. A merge by hand never asks about that.
 * MACH-MERGE-1: a task built on another machine waits for the owner's yes first, also with tracks.autoMerge on
 * (lib/machineHold.js mergeStop, which a merge by hand asks too). Without `queue` no yes can be read, so it is held.
 * @param {object|null} config @param {{ attempts?: { launched?: object }[], launcher_started?: object }|null} task
 * @param {object|null} [queue] the queue with the owner's answers
 */
function launcherHold(config, task, queue = null) {
  const machine = require('./machineHold.js').mergeStop(task, queue);
  if (machine) return machine;
  if (config?.tracks?.autoMerge === true) return null;
  if (!task?.launcher_started && !(task?.attempts ?? []).some((x) => x?.launched)) return null;
  return 'a launcher started it, so it ran without the agent guards, and tracks.autoMerge is off: merge it by hand after a look';
}

/** One-line summary printed when a track launches externally. */
function launchedLine(payload, res) {
  const bits = [`mode=${payload.mode}`, `role=${payload.role}`];
  if (res.pid) bits.push(`pid=${res.pid}`);
  if (res.externalId) bits.push(`id=${res.externalId}`);
  if (res.sessionUrl) bits.push(res.sessionUrl);
  if (res.note) bits.push(res.note);
  return `LAUNCHED ${payload.track_id} (${bits.join(', ')})`;
}

/** Event row for times.jsonl (schema_v: 1). */
function launchedRow({ time, track, mode = 'local', role = 'track', pid = null, externalId = null, note = null }) {
  const row = {
    schema_v: 1,
    time: time ?? new Date().toISOString(),
    event: 'launched',
    track,
    mode,
    role,
  };
  if (pid) row.pid = pid;
  if (externalId) row.external_id = externalId;
  if (note) row.note = String(note).slice(0, 200);
  return row;
}

module.exports = {
  DEFAULT_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  ALLOWED_ROLES,
  ALLOWED_MODES,
  launchConfig,
  setupProblems,
  isEnabled,
  worktreePathFor,
  buildLaunchPayload,
  writeLaunchFile,
  buildLaunchEnv,
  parseLaunchStdout,
  launchTrack,
  markStarted,
  launcherHold,
  launchedLine,
  launchedRow,
};
