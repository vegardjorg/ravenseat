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
//       RAVENSEAT_MODEL, RAVENSEAT_EFFORT, RAVENSEAT_REPORT_FILE, RAVENSEAT_ROLE, RAVENSEAT_LAUNCH_MODE,
//       RAVENSEAT_LAUNCH_FILE.
//   - Supports mode "local" and mode "cloud" (cloud send passes package path in RAVENSEAT_PROMPT_FILE and parses
//     optional stdout JSON { sessionId?, sessionUrl?, pid?, external_id?, note?, account? }).
//   - Exit 0 = started. Non-zero / timeout / spawn error => ok: false so the caller rolls back the task to waiting
//     and closes the attempt as launch-failed (never leaves an orphaned running task).
//   - Liveness: launchedLiveness checks PID via lib/pidIdentity.js holderAlive plus optional heartbeat/report mtime.
//
// Safety boundary: receive + gates + merge stay the binding safety boundary for every producer.
// Tested in lib/__tests__/trackLauncher.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { outsideEnv, parseArgvCommand } = require('./outsideEnv.js');
const PI = require('./pidIdentity.js');

const DEFAULT_TIMEOUT_SEC = 60;
const MAX_TIMEOUT_SEC = 300;
const ALLOWED_ROLES = Object.freeze(['track', 'reviewer', 'triage']);
const ALLOWED_MODES = Object.freeze(['local', 'cloud']);

/** Resolved tracks.launch config with safe defaults. */
function launchConfig(cfg) {
  const t = cfg?.tracks ?? {};
  const parsed = parseArgvCommand(t.launch ?? null, 'tracks.launch');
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
  const resolvedReport =
    reportFile ?? (scratchpad && trackId ? path.join(scratchpad, trackId, 'track-result.md') : null);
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
    model: descriptor.model ?? null,
    effort: descriptor.effort ?? null,
    branch: descriptor.branch ?? null,
    base_branch: baseBranch,
    base_sha: descriptor.base_sha ?? null,
    root,
    worktree: worktree ?? descriptor.worktree ?? null,
    prompt_file: descriptor.prompt_file ?? null,
    report_file: resolvedReport,
    scratchpad,
    // Accounts at their usage limit (UL-2): [{ account, until }]; the launcher starts this work on another one or later.
    paused_accounts: (pausedAccounts ?? []).map((x) => ({ account: x.account, until: x.until })),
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
      RAVENSEAT_ROLE: payload.role ?? 'track',
      RAVENSEAT_LAUNCH_MODE: payload.mode ?? 'local',
      RAVENSEAT_LAUNCH_FILE: launchFile ?? '',
    },
  });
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

/**
 * Invokes tracks.launch with RAVENSEAT_LAUNCH_FILE, allowlisted env, argv-only spawn and bounded timeout.
 */
function launchTrack(payload, cfg, { root = process.cwd(), launchDir = null, envFrom = process.env } = {}) {
  const c = launchConfig(cfg);
  if (c.error) return { ok: false, code: 1, error: c.error, timedOut: false, launchFile: null };
  if (!c.argv) return { ok: false, code: 1, error: 'tracks.launch is not configured', timedOut: false, launchFile: null };
  let launchFile;
  try {
    launchFile = writeLaunchFile(payload, launchDir);
  } catch (e) {
    return { ok: false, code: 1, error: `could not write launch file: ${e?.message ?? e}`, timedOut: false, launchFile: null };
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
  if (timedOut) {
    return { ok: false, code: 124, error: `tracks.launch timed out after ${c.timeoutSec} s (killed)`, timedOut: true, launchFile };
  }
  if (r.error) {
    return { ok: false, code: 1, error: `failed to start ${c.argv[0]}: ${r.error.message}`, timedOut: false, launchFile };
  }
  if (r.status !== 0) {
    const msg = String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ');
    return {
      ok: false,
      code: r.status ?? 1,
      error: `tracks.launch exited ${r.status ?? 1}${msg ? `: ${msg.slice(0, 200)}` : ''}`,
      timedOut: false,
      launchFile,
    };
  }
  const meta = parseLaunchStdout(r.stdout);
  return { ok: true, code: 0, error: null, timedOut: false, launchFile, ...meta };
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

/**
 * Checks whether an externally launched attempt is still alive (PID via pidIdentity.holderAlive + optional heartbeat file).
 * Returns { state: 'alive' | 'dead' | 'stale' | 'unknown', reason: string|null }.
 */
function launchedLiveness(attempt, { now = Date.now(), staleMs = 30 * 60_000, isAlive } = {}) {
  const info = attempt?.launched;
  if (!info || typeof info !== 'object') return { state: 'unknown', reason: null };
  if (Number.isInteger(info.pid) && info.pid > 0) {
    const alive = PI.holderAlive({ pid: info.pid, started: info.at ?? attempt.started }, isAlive ? { isAlive } : undefined);
    if (!alive) return { state: 'dead', reason: `launched process pid ${info.pid} is no longer running` };
    return { state: 'alive', reason: null };
  }
  if (typeof info.heartbeat_file === 'string' && info.heartbeat_file) {
    try {
      const mtime = fs.statSync(info.heartbeat_file).mtimeMs;
      if (now - mtime > staleMs) {
        return { state: 'stale', reason: `heartbeat ${info.heartbeat_file} has not updated for over ${Math.round(staleMs / 60_000)} min` };
      }
      return { state: 'alive', reason: null };
    } catch {
      const age = now - Date.parse(info.at ?? attempt.started ?? '');
      if (Number.isFinite(age) && age > staleMs) {
        return { state: 'stale', reason: `heartbeat file ${info.heartbeat_file} missing after ${Math.round(staleMs / 60_000)} min` };
      }
    }
  }
  return { state: 'unknown', reason: null };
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
  launchedLine,
  launchedRow,
  launchedLiveness,
};
