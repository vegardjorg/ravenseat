// =============================================================
// mergeHooks.js: hardened commands at named merge steps (SEAM-4, issue #5 pt 4).
//
// Steps:
//   preGate   after trial merge, before gates
//   postGate  after gates and base gate, before marking done
//   postPush  after a detected push (always async/detached with bound, never blocks fill/detectPushes)
//
// Hardening rules (HL-0 & SEAM-4 07.12):
//   - Commands are argv lists only (string[]), never shell strings (shell: false always).
//   - Named env allowlist via lib/outsideEnv.js (RAVENSEAT_TASK_ID, RAVENSEAT_BASE, RAVENSEAT_SHA,
//     RAVENSEAT_MERGE_RANGE, RAVENSEAT_MERGE_STEP + OS basics; no tokens or internal guard vars).
//   - Bounded timeout (default 60 s, cap 300 s, SIGKILL).
//   - Exit 0 = pass, exit 2 = hold (stdout trimmed & capped for an owner question + merge-hold blocker),
//     any other exit or timeout = fail (stops like a red gate; never bypasses gates or forces).
//
// Tested in lib/__tests__/mergeHooks.test.ts.
// =============================================================
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const { outsideEnv, parseArgvCommand } = require('./outsideEnv.js');

const HOOK_STEPS = Object.freeze(['preGate', 'postGate', 'postPush']);
const STEP_TO_HOOK = Object.freeze({ 'pre-gate': 'preGate', 'post-gate': 'postGate' });
const DEFAULT_TIMEOUT_SEC = 60;
const MAX_TIMEOUT_SEC = 300;
const MAX_HOLD_TEXT = 400;

/** Resolved merge.hooks configuration with clamped timeoutSec. */
function mergeHooksConfig(cfg) {
  const h = cfg?.merge?.hooks;
  const rawTimeout = h?.timeoutSec;
  const timeoutSec =
    Number.isInteger(rawTimeout) && rawTimeout >= 1 && rawTimeout <= MAX_TIMEOUT_SEC
      ? rawTimeout
      : DEFAULT_TIMEOUT_SEC;
  const parsed = {};
  for (const step of HOOK_STEPS) {
    const p = parseArgvCommand(h?.[step] ?? null, `merge.hooks.${step}`);
    parsed[step] = p.ok ? p.argv : null;
  }
  return { ...parsed, timeoutSec };
}

/** Config validation problems for doctor (rejects shell strings and out-of-range timeoutSec). */
function setupProblems(hooksCfg) {
  if (hooksCfg == null) return [];
  if (typeof hooksCfg !== 'object' || Array.isArray(hooksCfg)) {
    return ['merge.hooks must be an object ({ preGate, postGate, postPush, timeoutSec })'];
  }
  const problems = [];
  for (const step of HOOK_STEPS) {
    if (hooksCfg[step] === undefined) continue;
    const p = parseArgvCommand(hooksCfg[step], `merge.hooks.${step}`);
    if (!p.ok) problems.push(p.error);
  }
  if (hooksCfg.timeoutSec !== undefined && hooksCfg.timeoutSec !== null) {
    const t = hooksCfg.timeoutSec;
    if (!Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_SEC) {
      problems.push(`merge.hooks.timeoutSec must be a whole number between 1 and ${MAX_TIMEOUT_SEC}`);
    }
  }
  return problems;
}

/** True when a valid argv hook is configured for `step`. */
function hasHook(cfg, step) {
  return Array.isArray(mergeHooksConfig(cfg)[step]);
}

/** Builds the ravenseat.mergeHook.v1 payload passed on stdin. */
function buildHookPayload({
  step,
  task = null,
  branch = null,
  baseBranch = null,
  trackTip = null,
  mergeCommit = null,
  changedFiles = [],
  gateOk = null,
  from = null,
  tip = null,
  root = null,
}) {
  const base = baseBranch ?? null;
  const sha = mergeCommit ?? tip ?? trackTip ?? null;
  const rangeBase = from ?? base;
  const range = rangeBase && sha ? `${rangeBase}..${sha}` : null;
  return {
    schema: 'ravenseat.mergeHook.v1',
    step,
    task_id: task?.id ?? null,
    task_class: task?.class ?? null,
    branch,
    base_branch: base,
    track_tip: trackTip,
    merge_commit: mergeCommit,
    sha,
    merge_range: range,
    changed_files: Array.isArray(changedFiles) ? [...changedFiles] : [],
    gate_ok: gateOk,
    root,
  };
}

/** Allowlisted environment for a merge hook (exact 5 RAVENSEAT_* vars + OS basics). */
function buildHookEnv(payload, { from = process.env } = {}) {
  return outsideEnv({
    from,
    extra: {
      RAVENSEAT_TASK_ID: payload?.task_id ?? '',
      RAVENSEAT_BASE: payload?.base_branch ?? '',
      RAVENSEAT_SHA: payload?.sha ?? '',
      RAVENSEAT_MERGE_RANGE: payload?.merge_range ?? '',
      RAVENSEAT_MERGE_STEP: payload?.step ?? '',
    },
  });
}

/** Classifies a hook exit result into pass (0), hold (2) or fail (other/timeout/spawn error). */
function classifyExit({ code, timedOut = false, error = null }) {
  if (timedOut) return { ok: false, outcome: 'fail', code: 124, reason: 'hook timed out' };
  if (error) return { ok: false, outcome: 'fail', code: 1, reason: error };
  if (code === 0) return { ok: true, outcome: 'pass', code: 0, reason: null };
  if (code === 2) return { ok: false, outcome: 'hold', code: 2, reason: 'hook requested hold' };
  return { ok: false, outcome: 'fail', code: code ?? 1, reason: `hook exited ${code ?? 1}` };
}

/** The owner question a hook hold opens: one per task and hook step, so answering one never passes the other. */
function holdQuestionId(taskId, step) {
  return `${taskId}.merge-hold-${step === 'postGate' ? 'post' : 'pre'}`;
}

/** Extracts a clean, capped owner-question text from a hold hook's stdout. */
function holdQuestionText(stdout, { step = 'preGate', taskId = null } = {}) {
  const cleaned = String(stdout ?? '')
    // ANSI escapes and control characters never reach the owner question (shown in decide and on the board).
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return `Merge hook ${step} held ${taskId ?? 'the merge'} (exit 2). Confirm whether the merge should continue.`;
  }
  return cleaned.length > MAX_HOLD_TEXT ? `${cleaned.slice(0, MAX_HOLD_TEXT - 3)}...` : cleaned;
}

/** Event row for times.jsonl (schema_v: 1). */
function mergeHookRow({ time, step, task = null, tip = null, outcome, code, note = null }) {
  const row = {
    schema_v: 1,
    time: time ?? new Date().toISOString(),
    event: 'mergeHook',
    step,
    outcome,
    code,
  };
  if (task) row.task = task;
  if (tip) row.tip = tip;
  if (note) row.note = String(note).slice(0, 200);
  return row;
}

/**
 * Runs a synchronous merge hook (preGate or postGate) with argv-only execution, allowlisted env, and bounded timeout.
 */
function runMergeHook(step, payload, cfg, { root = process.cwd(), envFrom = process.env } = {}) {
  const raw = cfg?.merge?.hooks?.[step];
  const parsed = parseArgvCommand(raw, `merge.hooks.${step}`);
  if (!parsed.ok) {
    return { ok: false, outcome: 'fail', code: 1, out: parsed.error, stdout: '', stderr: parsed.error, timedOut: false, signal: null };
  }
  if (!parsed.argv) {
    return { ok: true, outcome: 'pass', code: 0, out: '', stdout: '', stderr: '', timedOut: false, signal: null };
  }
  const { timeoutSec } = mergeHooksConfig(cfg);
  const env = buildHookEnv(payload, { from: envFrom });
  const r = spawnSync(parsed.argv[0], parsed.argv.slice(1), {
    cwd: root,
    env,
    input: `${JSON.stringify(payload)}\n`,
    encoding: 'utf8',
    timeout: timeoutSec * 1000,
    killSignal: 'SIGKILL',
    shell: false,
    windowsHide: true,
  });
  const errCode = r.error?.code;
  const timedOut = errCode === 'ETIMEDOUT';
  const errMsg = r.error && !timedOut ? `failed to start ${parsed.argv[0]}: ${r.error.message}` : null;
  const cls = classifyExit({ code: r.status, timedOut, error: errMsg });
  const stdout = r.stdout ?? '';
  const stderr = r.stderr ?? '';
  const detail = timedOut
    ? `Hook ${step} timed out after ${timeoutSec} s (killed).`
    : errMsg ?? '';
  const out = [stdout, stderr, detail].filter(Boolean).join('\n').trim();
  return { ...cls, out, stdout, stderr, timedOut, signal: r.signal ?? null };
}

/**
 * Fires postPush asynchronously (non-blocking, bounded timeout) so detectPushes / fill never stall.
 * Returns { started: boolean, pid?: number, error?: string }.
 */
function runPostPushAsync(payload, cfg, { root = process.cwd(), envFrom = process.env } = {}) {
  const raw = cfg?.merge?.hooks?.postPush;
  const parsed = parseArgvCommand(raw, 'merge.hooks.postPush');
  if (!parsed.ok || !parsed.argv) return { started: false, error: parsed.error ?? undefined };
  const { timeoutSec } = mergeHooksConfig(cfg);
  const capSec = Math.min(timeoutSec, 60);
  const env = buildHookEnv(payload, { from: envFrom });
  try {
    const child = spawn(parsed.argv[0], parsed.argv.slice(1), {
      cwd: root,
      env,
      stdio: ['pipe', 'ignore', 'ignore'],
      shell: false,
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* already exited */
      }
    }, capSec * 1000);
    timer.unref?.();
    child.once('exit', () => clearTimeout(timer));
    child.once('error', () => clearTimeout(timer));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(`${JSON.stringify(payload)}\n`);
    child.unref?.();
    return { started: true, pid: child.pid };
  } catch (e) {
    return { started: false, error: e?.message ?? String(e) };
  }
}

module.exports = {
  HOOK_STEPS,
  STEP_TO_HOOK,
  holdQuestionId,
  DEFAULT_TIMEOUT_SEC,
  MAX_TIMEOUT_SEC,
  MAX_HOLD_TEXT,
  mergeHooksConfig,
  setupProblems,
  hasHook,
  buildHookPayload,
  buildHookEnv,
  classifyExit,
  holdQuestionText,
  mergeHookRow,
  runMergeHook,
  runPostPushAsync,
};
