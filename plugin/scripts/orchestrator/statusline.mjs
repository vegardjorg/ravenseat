#!/usr/bin/env node
// =============================================================
// statusline.mjs: Claude Code's status line for a queue project. See docs/orchestration.md.
//
// Why: the owner saw the quota use only afterwards. The line shows it as it happens, on one line:
//   ctx 142k 71% | $3.21 | 5h 23% 7d 41% | tracks 2 (+1 review)
//   - context used: context_window.total_input_tokens (input + cache write + cache read in the last call, which is what
//     is in the context now) and context_window.used_percentage (computed from the size when the field is missing),
//   - session cost: cost.total_cost_usd,
//   - quota: rate_limits.five_hour.used_percentage and rate_limits.seven_day.used_percentage ("-" when the field is
//     missing, e.g. before the first answer or without a subscription),
//   - active tracks: tasks with status running (and review) in <dataFolder>/queue.json in the main tree.
// The field names follow the status line payload of Claude Code 2.x (code.claude.com/docs/en/statusline).
//
// Calibration point: when the input has rate_limits, the last reading is saved in <dataFolder>/rate-limits.json (when
// the percentages change, otherwise at most every 15 min; lib/rateLimits.js). `ravenseat capacity --calibrate auto` uses it.
//
// Session cost: the session's cost.total_cost_usd (cumulative for the session id) is saved per session in
// <dataFolder>/session-cost.json when it changes, and a `session` row goes to the time log when it grew by $0.50 or
// more since the last row, or 10 min after the last row when it grew at all (lib/eventRows.js sessionDecision). The
// payload has no cumulative token counts (context_window.total_input_tokens is the context now), so only the cost,
// the durations, the context size and the model are kept. `ravenseat cost` shows it as the orchestration overhead.
//
// Set up: a plugin cannot set `statusLine` itself (it is a user or project setting, not a plugin component), so
// `ravenseat setup --settings` writes it to .claude/settings.json (settings.queue.json has the vendored form). An existing
// status line of your own is kept.
//
// Cheap: the script runs every few seconds in every session. queue.json can be several MB, so the count is cached in a
// small file in tmpdir keyed on the queue file's path, mtime and size; the file is parsed only when the queue has
// actually changed. QUEUE_STATUSLINE_CACHE overrides the cache file (tests). No colours (ANSI codes break in some
// Windows terminals). Fails QUIETLY to a short line, never with a stack trace.
//
// Hiding the cost (GitHub #2). Friction: on a subscription the session $ figure is an API-price estimate, not a bill,
// and some owners find it noise or a worry. `--no-cost` in the statusLine command, or QUEUE_STATUSLINE_COST=0 in the
// environment (e.g. the "env" block of ~/.claude/settings.json, so it is per user), drops the segment and its
// separator. Default: shown, as before (it costs 0 tokens and stops nothing). Only the display changes:
// saveSessionCost still writes session-cost.json and the time log, so `ravenseat cost` keeps working.
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const MISSING = '-';

const number = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const percent = (x) => (number(x) === null ? MISSING : `${Math.round(x)}%`);
/** The payload in the core's names (lib/clients/claude/hookInput.js status, through the adapter), or null. */
const statusOf = (input) => require('./lib/clients/index.js').clientFor().hooks.status(input);

/** "ctx 142k 71%", or "ctx -" when the field is missing (before the first answer). */
export function contextPart(cw) {
  const used = number(cw?.total_input_tokens);
  const size = number(cw?.context_window_size);
  if (used === null || used === 0) return `ctx ${MISSING}`;
  let pct = number(cw?.used_percentage);
  if (pct === null && size) pct = (used / size) * 100;
  return `ctx ${Math.round(used / 1000)}k ${percent(pct)}`;
}

export function costPart(cost) {
  const usd = number(cost?.total_cost_usd);
  return usd === null ? `$${MISSING}` : `$${usd.toFixed(2)}`;
}

export function quotaPart(rl) {
  return `5h ${percent(rl?.five_hour?.used_percentage)} 7d ${percent(rl?.seven_day?.used_percentage)}`;
}

export function tracksPart(t) {
  if (!t) return null;
  return `tracks ${t.running}${t.review ? ` (+${t.review} review)` : ''}`;
}

/** The whole line (pure apart from the count, which is passed in). */
export function makeLine(input, count, { cost = true } = {}) {
  const s = statusOf(input);
  return [contextPart(s?.context), cost && costPart(s?.cost), quotaPart(s?.limits), tracksPart(count)]
    .filter(Boolean)
    .join(' | ');
}

/** The queue's data folder for the session's project, or null when the project does not use the queue. */
function queueFolder(input) {
  const PR = require('./lib/projectRoot.js');
  const s = statusOf(input);
  const cwd = s?.workspace?.project_dir || s?.workspace?.current_dir || s?.cwd || process.cwd();
  const { main } = PR.resolveRoots({ cwd });
  if (!PR.queueActive({ main })) return null;
  const k = require('./lib/queueConfig.js').config({ root: main });
  timeLogFile = require('./lib/queueConfig.js').timeLog(process.env, k);
  return process.env.QUEUE_FOLDER ?? path.join(main, k.dataFolder);
}
/** The project's time log, set by queueFolder (config().timeLog in the main tree; QUEUE_TIME_LOG overrides). */
let timeLogFile = null;

/** The count of active tracks, from the cache when queue.json is unchanged. Null when there is no queue. */
function trackCount(folder) {
  const file = path.join(folder, 'queue.json');
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const cache = process.env.QUEUE_STATUSLINE_CACHE ?? path.join(os.tmpdir(), 'queue-statusline-count.json');
  const key = `${file}:${st.mtimeMs}:${st.size}`;
  // OWNER-KEYS-READ: the counts the last queue write left (cli/context.mjs writeCounts), while queue.json is unchanged.
  try {
    const c = JSON.parse(fs.readFileSync(path.join(folder, 'queue-counts.json'), 'utf8'));
    if (c?.key === `${st.mtimeMs}:${st.size}`) return { key, running: c.running, review: c.review };
  } catch {
    // error-ignored: no counts file, count from queue.json below
  }
  try {
    const c = JSON.parse(fs.readFileSync(cache, 'utf8'));
    if (c.key === key) return c;
  } catch {
    // error-ignored: no cache or a broken one, count again
  }
  const queue = JSON.parse(fs.readFileSync(file, 'utf8'));
  let running = 0;
  let review = 0;
  for (const o of queue.tasks ?? []) {
    if (o?.status === 'running') running++;
    else if (o?.status === 'review') review++;
  }
  const answer = { key, running, review };
  try {
    fs.writeFileSync(cache, JSON.stringify(answer));
  } catch {
    // error-ignored: without a cache we just count again next time
  }
  return answer;
}

/**
 * Saves the quota reading for `ravenseat capacity --calibrate auto`, and the bound orchestrator session's own one, which
 * may lift a usage limit pause (lib/rateLimits.js withBound; shouldWrite decides when).
 */
export function saveRateLimits(folder, input, { now = Date.now() } = {}) {
  const RL = require('./lib/rateLimits.js');
  const reading = RL.fromStatusInput(input, now);
  if (!reading) return;
  const previous = RL.readObserved(folder, { anyClient: true });
  const boundSession = require('./lib/usageLimit.js').readCursor(folder)?.session_id;
  const next = RL.withBound(previous, reading, { session: statusOf(input)?.session, boundSession });
  if (!RL.shouldWrite(previous, next, now)) return;
  const file = path.join(folder, RL.FILE);
  // A unique tmp name, renameWithRetry, and the tmp removed when the rename fails: several status lines write at once (GL-3).
  require('./lib/store/fileBackend.js').writeText(file, JSON.stringify(next) + '\n', { mkdir: false });
}

/**
 * Saves the session's cost reading and, when lib/eventRows.js says so, appends a `session` row to the time log.
 * `orchestrator` = the session is the bound orchestrator (<dataFolder>/orchestrator.json session_id).
 */
export function saveSessionCost(folder, input, { now = Date.now(), log = timeLogFile } = {}) {
  const ER = require('./lib/eventRows.js');
  const reading = ER.sessionReading(input, now);
  if (!reading) return false;
  const file = path.join(folder, ER.SESSION_FILE);
  const state = ER.readSessionState(file);
  const d = ER.sessionDecision(state.sessions[reading.session_id], reading, now);
  if (!d.save) return false;
  let logged = false;
  if (d.log) {
    let orchestrator = false;
    try {
      orchestrator = JSON.parse(fs.readFileSync(path.join(folder, 'orchestrator.json'), 'utf8'))?.session_id === reading.session_id;
    } catch {
      orchestrator = false; // no cursor: not the orchestrator
    }
    logged = require('./lib/timeLogRows.js').appendRows(log, ER.sessionRow({ reading, orchestrator, trigger: 'statusline', usage: state.usage?.[reading.session_id] ?? null }));
  }
  ER.writeSessionState(file, ER.withSession(state, reading, { logged }));
  return logged;
}

async function main() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  const input = JSON.parse(s || '{}');
  let count = null;
  try {
    const folder = queueFolder(input);
    if (folder) {
      count = trackCount(folder);
      try {
        saveRateLimits(folder, input);
      } catch {
        // error-ignored: the calibration point is an aid; the line must still be written
      }
      try {
        saveSessionCost(folder, input);
      } catch {
        // error-ignored: the session cost is measurement only; the line must still be written
      }
    }
  } catch {
    count = null; // error-ignored: the status line must never fail on the queue file
  }
  const cost = !process.argv.includes('--no-cost') && process.env.QUEUE_STATUSLINE_COST !== '0';
  process.stdout.write(makeLine(input, count, { cost }) + '\n');
}

// Run as a script (not when a test imports the functions).
const started = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
const isMain =
  process.platform === 'win32' ? started.toLowerCase() === import.meta.url.toLowerCase() : started === import.meta.url;
if (isMain) main().catch(() => process.stdout.write('statusline: -\n'));
