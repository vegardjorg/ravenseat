// =============================================================
// approvalWait.js: a track that stands still on a permission prompt (blocked on the owner's approval).
//
// THE SIGNAL: Claude Code's Notification hook fires with `notification_type: "permission_prompt"` when a tool call waits
// for approval, also when the call is a background subagent's (tested 2026-11-08: about 6 s after the call, sent to the
// MAIN session's hooks). The input has no agent_id, so hook-approval-wait.mjs finds the agent itself: the subagent
// transcript (<session>/subagents/agent-<id>.jsonl) whose last tool call has no result yet. Only the agent id, the tool
// name and the time are kept, never the prompt text or anything from the conversation.
//
// THE FILE: <dataFolder>/approval-waits.json, { "<agent_id>": { at, tool } }. The board shows a wait as long as the
// agent's transcript has not been written since (an approval or a refusal writes the tool result), and drops one older
// than MAX_AGE_MS. Nothing here blocks or changes the agent.
//
// A prompt with no waiting subagent is the main session's own: it is counted as one time log row (PERM-1, see "Main-session
// permission prompts" below), with the tool, the first command word and the permission mode only.
//
// The transcript rows and the subagent file names are read through the client adapter (its entries and transcripts,
// 0w W2b1; the hook surface client's by default, HN-10), never directly.
// Kept apart from queueLogic.js, so the hook loads next to nothing. Used by: hook-approval-wait.mjs, queue-board.mjs.
// =============================================================

const fs = require('node:fs');
// The 'approval-waits' family of the storage layer (lib/store/families.js): written through FileBackend (sync, no lock:
// the hook path stays fast; the read-modify-write race is plan step 6).
const FB = require('./store/fileBackend.js');
const path = require('node:path');

/**
 * The client adapter (0w W2b1): the transcript rows and the subagent file names are its format, read on first use.
 * HN-3b (form P, plans/host-neutral-2026-12.md): the readers also take it as a `client` option, so a Codex or
 * Antigravity bridge passes its own; the Claude hooks pass none and get this default: the hook surface client
 * (lib/clients/hookSurface.js hookClient, HN-10 round 2), never the host, so a hook reads its own payload under any
 * host. A partial adapter that is passed in reads nothing.
 */
const defaultClient = () => require('./clients/hookSurface.js').hookClient();

const FILE = 'approval-waits.json';
/** How much of the end of a transcript is read: the last tool call and its result are always near the end. */
const TAIL_BYTES = 64 * 1024;
/** A wait older than this is dropped: a prompt nobody answered for a day is no longer news. */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A transcript written this soon after the notification does not count as an answer (clock and flush slack). */
const SLACK_MS = 1500;
/** The most agents a session can have open at once that are looked at. */
const MAX_AGENTS = 40;
/** A subagent transcript untouched longer than this did not trigger a permission prompt firing now. */
const MAX_IDLE_MS = 120_000;
/** When the main session's own transcript has a fresh pending tool call, the prompt is the main session's. */
const MAIN_WAIT_MS = 60_000;

/** The last `bytes` of a file as text, or '' when it cannot be read. */
function readTail(file, bytes = TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** How much of the start of a transcript is read for the mission (the agent's first prompt). */
const HEAD_BYTES = 16 * 1024;

/** The first `bytes` of a file as text, or '' when it cannot be read. */
function readHead(file, bytes = HEAD_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * The task an agent works on, from the mission at the start of its transcript (`prompt-<ID>.md` or "track <ID>", the
 * same rule as the time log). Needed because the time log's start row is often written before the transcript exists,
 * and then carries the agent id instead of the task id (seen in the live run of 2026-11-10).
 * @param {string} head the start of the transcript
 * @param {string[]} ids the tasks it can belong to (running or in review)
 * @param {{ trackFromText: Function, taskIdFor: Function }} tc lib/timeCost.js (passed in, so the hook does not load it)
 * @returns {string|null}
 */
function missionTask(head, ids, { trackFromText, taskIdFor }) {
  const track = trackFromText(head);
  if (!track) return null;
  const known = new Set(ids);
  return taskIdFor(track, (x) => known.has(x));
}

/**
 * The tool call at the end of a transcript that has no result yet, or null. Reads the JSONL lines (a first line cut by
 * the tail is skipped) and pairs `tool_use` ids with `tool_result.tool_use_id`.
 * @param {string} text @param {{ client?: object }} [o] the adapter (default: the default client)
 * @returns {{ tool: string, id: string } | null}
 */
function pendingToolUse(text, { client } = {}) {
  const c = pendingCall(text, { client });
  return c ? { id: c.id, tool: c.tool } : null;
}

/**
 * pendingToolUse with the call's input too (the main-session prompt row reads its command; only the first word is kept).
 * @param {string} text @param {{ client?: object }} [o] the adapter (default: the default client); one without entries
 *   sees no call
 * @returns {{ tool: string, id: string, input: unknown } | null}
 */
function pendingCall(text, { client = defaultClient() } = {}) {
  const E = client?.entries;
  if (!E) return null;
  const open = new Map();
  const openMsgs = new Set();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const j = E.parse(line);
    if (j === undefined) continue;
    const ev = E.entry(j);
    // A completed turn or a subagent handback ends any earlier unanswered call (aborted or interrupted).
    if ((ev.kind === 'system' && ev.subtype === 'turn_duration') || ev.handback) {
      open.clear();
      openMsgs.clear();
      continue;
    }
    if (!ev.parts) continue;
    const hasTool = ev.parts.some((p) => p.kind === 'tool' && p.name !== E.HANDBACK_TOOL);
    const hasText = ev.parts.some((p) => p.kind === 'text' && String(p.text ?? '').trim());
    // A later assistant text-only turn means the agent moved past any stale tool_use without a result.
    if (ev.kind === 'assistant' && !hasTool && hasText && !(ev.messageId && openMsgs.has(ev.messageId))) {
      open.clear();
      openMsgs.clear();
      continue;
    }
    for (const p of ev.parts) {
      if (p.kind === 'tool' && p.id && p.name !== E.HANDBACK_TOOL) {
        open.set(p.id, { tool: String(p.name ?? '?'), input: p.input });
        if (ev.messageId) openMsgs.add(ev.messageId);
      } else if (p.kind === 'result' && p.id) {
        open.delete(p.id);
      }
    }
  }
  const last = [...open.entries()].at(-1);
  return last ? { id: last[0], tool: last[1].tool, input: last[1].input } : null;
}

// ---- Main-session permission prompts (PERM-1) ---------------------------------------------------------------------
//
// THE ROW: a permission prompt with no waiting subagent is the main session's own (the owner or the orchestrator). The
// hook appends one time log row { time, event: "permission-prompt", tool, first, mode }, so "how many prompts per hour"
// can be measured before and after a change (lib/eventStatistics.js promptStatistics). Never the arguments, paths or
// the prompt text: `first` is the command's program name (two words for the WRAPPERS, the second only when it looks like
// a subcommand), an environment assignment in front is skipped, and anything that is no plain name becomes "?".

/** The event name of the row. */
const PROMPT_EVENT = 'permission-prompt';
/** Programs whose second word (the subcommand) says what was done. */
const WRAPPERS = new Set(['git', 'ravenseat', 'npm', 'npx', 'gh', 'node']);
/** A program name: no path, no quote, no shell character. */
const PROGRAM = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
/** A subcommand: lower case letters, digits, - and : (no flag, no file, no path). */
const SUBCOMMAND = /^[a-z][a-z0-9:-]{0,29}$/;
/** An environment assignment in front of a command (NAME=value): skipped, its value never kept. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,80}$/;
const MODE = /^[A-Za-z]{1,30}$/;

/** A token without its quotes and a trailing ; & or |. */
const bare = (t) => t.replace(/^["']|["']$/g, '').replace(/[;&|]+$/, '');

/**
 * The first word of a shell command (the first two for git, ravenseat, npm, npx, gh and node), null for no command,
 * '?' when the program is no plain name (a variable, a subshell, a redirect ...). Never an argument or a path.
 */
function firstWords(command) {
  if (typeof command !== 'string') return null;
  const tokens = command.trim().match(/"[^"]*"?|'[^']*'?|\S+/g) ?? [];
  let i = 0;
  while (i < tokens.length && (ASSIGNMENT.test(tokens[i]) || tokens[i] === '&')) i += 1;
  if (i >= tokens.length) return tokens.length ? '?' : null;
  // A program given by its path keeps only its name.
  const program = bare(tokens[i]).split(/[\\/]/).pop() ?? '';
  if (!PROGRAM.test(program)) return '?';
  const name = program.replace(/\.(exe|cmd|bat|ps1)$/i, '');
  if (!WRAPPERS.has(name.toLowerCase())) return program;
  const next = tokens[i + 1] === undefined ? '' : bare(tokens[i + 1]);
  return SUBCOMMAND.test(next) ? `${name.toLowerCase()} ${next}` : name.toLowerCase();
}

/** The time log row for a main-session prompt: the tool, the first word of its command and the permission mode. */
function promptRow({ tool, input, mode, time }) {
  const command = input && typeof input === 'object' ? input.command : undefined;
  return {
    time: time ?? new Date().toISOString(),
    event: PROMPT_EVENT,
    tool: typeof tool === 'string' && TOOL_NAME.test(tool) ? tool : '?',
    first: firstWords(command),
    mode: typeof mode === 'string' && MODE.test(mode) ? mode : null,
  };
}

/**
 * The prompt row for the main session's transcript: its last tool call without a result, or null when there is none
 * (or the transcript cannot be read). An open Agent/Task call is left out, as in mainSessionPending: the prompt then
 * belongs to the subagent, not to the main session.
 */
function mainPromptRow(transcriptPath, mode, { readTail: tail = readTail, now = Date.now(), client } = {}) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  const c = pendingCall(tail(transcriptPath), { client });
  if (!c || AGENT_TOOLS.has(c.tool)) return null;
  return promptRow({ tool: c.tool, input: c.input, mode, time: new Date(now).toISOString() });
}

/**
 * Does the main session's own transcript show a fresh pending tool call? If so, a permission_prompt firing now is
 * for the main session itself, not a background subagent.
 */
function mainSessionWaiting(transcriptPath, opts = {}) {
  return Boolean(mainSessionPending(transcriptPath, opts));
}

/** Tools that run a subagent: an open call of these in the main session is the subagent working, never a prompt. */
const AGENT_TOOLS = new Set(['Agent', 'Task']);

/**
 * The main session's fresh pending tool call with the transcript's mtime, or null. An open Agent/Task call is left out:
 * a foreground subagent runs then, and a prompt that fires belongs to that subagent, not to the main session.
 * @returns {{ tool: string, id: string, ms: number } | null}
 */
function mainSessionPending(transcriptPath, { now = Date.now(), maxIdleMs = MAIN_WAIT_MS, readTail: tail = readTail, client } = {}) {
  if (!transcriptPath) return null;
  let ms;
  try {
    ms = fs.statSync(transcriptPath).mtimeMs;
  } catch {
    return null;
  }
  if (maxIdleMs > 0 && now - ms > maxIdleMs) return null;
  const p = pendingToolUse(tail(transcriptPath), { client });
  return p && !AGENT_TOOLS.has(p.tool) ? { ...p, ms } : null;
}

/**
 * The waits a permission prompt is credited to. With the main session's own call pending, only a subagent call written
 * after it can be the prompt (a long foreground Bash in the main session must not hide a background track's prompt).
 */
function promptWaits(found, main) {
  if (!main) return found ?? [];
  return (found ?? []).filter((f) => Number.isFinite(f.ms) && f.ms > main.ms);
}

/** How far back a main-session guard ask makes a prompt the main session's own (PL-FINDING-9). */
const GUARD_ASK_MS = 20_000;

/**
 * PL-FINDING-9 (AUTO-1's report): a guard's "ask" in the main session shows a permission prompt about 6 s later, and
 * every running agent with an open call written after the main session's last write looked like that prompt, so one
 * main prompt was booked as a wait on up to 35 agents and PERM-1's row was never written. Now a prompt that follows a
 * main-session `guard-ask` row in the time log within GUARD_ASK_MS is the main session's own. Reads only the log's tail.
 * @param {string|null} timeLogFile @param {{ now?: number, windowMs?: number, readTail?: Function }} [o]
 */
function recentMainGuardAsk(timeLogFile, { now = Date.now(), windowMs = GUARD_ASK_MS, readTail: tail = readTail } = {}) {
  if (typeof timeLogFile !== 'string' || !timeLogFile) return false;
  const lines = String(tail(timeLogFile, 16 * 1024) ?? '').split('\n').reverse();
  for (const line of lines) {
    if (!line.includes('"guard-ask"')) continue;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue; // a cut first line
    }
    if (r?.event !== 'guard-ask' || r.agent_type !== 'main') continue;
    const t = Date.parse(r.time ?? '');
    if (Number.isFinite(t) && t <= now + 1000 && now - t <= windowMs) return true;
  }
  return false;
}

/**
 * The session's subagent transcript folder from the main transcript path (<root>/<session>.jsonl → <root>/<session>/subagents).
 * `client` is the adapter (default: the default client); one without transcripts gives null.
 */
function subagentDir(transcriptPath, { client = defaultClient() } = {}) {
  if (!transcriptPath || !client?.transcripts) return null;
  return client.transcripts.subagentsDirOf(transcriptPath);
}

/** An agent id as the board keeps it: letters, digits, _ and - only (another file name is not an agent of ours). */
const AGENT_ID = /^[A-Za-z0-9_-]+$/;

/** The agent id of a file in the subagents folder, or null (also for an adapter without transcripts). */
function agentOfFile(name, client = defaultClient()) {
  if (!client?.transcripts) return null;
  const id = client.transcripts.agentOfFile(name);
  return id !== null && AGENT_ID.test(id) ? id : null;
}

/**
 * The agents in a session that wait on a tool call: newest transcript first, at most MAX_AGENTS looked at.
 * @returns {{ agent_id: string, tool: string }[]}
 */
function waitingAgents(dir, { readTail: tail = readTail, now = Date.now(), maxIdleMs = MAX_IDLE_MS, client = defaultClient() } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => agentOfFile(n, client) !== null);
  } catch {
    return [];
  }
  const withTime = names
    .map((n) => {
      try {
        return { n, ms: fs.statSync(path.join(dir, n)).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((x) => x && (maxIdleMs <= 0 || now - x.ms <= maxIdleMs))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, MAX_AGENTS);
  const out = [];
  for (const { n, ms } of withTime) {
    const p = pendingToolUse(tail(path.join(dir, n)), { client });
    if (p) out.push({ agent_id: agentOfFile(n, client), tool: p.tool, call: p.id, ms });
  }
  return out;
}

/** The saved waits ({} when the file is missing or unreadable). */
function read(folder) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** The waits with the new ones added, the ones older than MAX_AGE_MS dropped. */
function merge(waits, found, now = Date.now()) {
  const out = {};
  for (const [id, w] of Object.entries(waits ?? {})) {
    const t = Date.parse(w?.at ?? '');
    if (Number.isFinite(t) && now - t < MAX_AGE_MS) out[id] = w;
  }
  for (const f of found ?? []) {
    // Keep the original wait timestamp only for the same open call (its tool_use id), so a repeated notification
    // never resets its age. A new call (even on the same tool) is a new wait with a new time: the old one was answered.
    const old = out[f.agent_id];
    if (old && old.tool === f.tool && f.call && old.call === f.call) continue;
    out[f.agent_id] = { at: new Date(now).toISOString(), tool: f.tool, ...(f.call ? { call: String(f.call) } : {}) };
  }
  return out;
}

/** Writes the file whole (a temp file and a rename, so the board never reads half a file; the tmp removed on a failure). */
function write(folder, waits) {
  FB.writeJson(path.join(folder, FILE), waits);
}

/**
 * SWEEP-APPROVAL-1: the waits less those older than the start of another agent on the same task: the waiting one was stopped
 * and replaced. A reviewer replaces nobody. Shared by the pulse (cli/pulse/collect.mjs approvalWaits) and the board.
 * @param {Record<string, {at: string}>} waits
 * @param {{ rows: object[], agentTask: Map<string, string|null>, taskOf?: (agentId: string) => string|null }} io  rows: the time
 *   log; agentTask and taskOf as in waitingTasks
 */
function withoutReplaced(waits, { rows, agentTask, taskOf = () => null }) {
  const { bare } = require('./agentGuard.js');
  const reviewers = require('./queueLogic.js').REVIEWER_TYPES;
  const starts = (rows ?? []).filter((r) => r?.event === 'start' && r.agent_id && !reviewers.includes(bare(r.agent_type)));
  const idOf = (agentId) => agentTask.get(agentId) ?? taskOf(agentId);
  const replaced = ([agentId, w]) => {
    const id = idOf(agentId);
    const since = Date.parse(w?.at ?? '');
    if (id == null || !Number.isFinite(since)) return false;
    return starts.some((r) => {
      const t = Date.parse(r.time ?? '');
      return Number.isFinite(t) && t > since && r.agent_id !== agentId && idOf(r.agent_id) === id;
    });
  };
  return Object.fromEntries(Object.entries(waits ?? {}).filter((x) => !replaced(x)));
}

/**
 * The tasks that wait on an approval now: a saved wait whose agent belongs to a running task (`agentTask`, from the time
 * log) and whose transcript has not been written since the notification.
 * @param {Record<string, {at: string, tool: string}>} waits
 * @param {{ agentTask: Map<string, string>, taskOf?: (agentId: string) => string|null,
 *   mtimeOf: (agentId: string) => number|null, now?: number }} io  taskOf: the fallback when the time log has no task
 *   for the agent (missionTask on the transcript's start)
 * @returns {{ id: string, tool: string, since: string }[]} one row per task, the oldest wait
 */
function waitingTasks(waits, { agentTask, taskOf = () => null, mtimeOf, endedAt = null, now = Date.now() }) {
  const perTask = new Map();
  for (const [agentId, w] of Object.entries(waits ?? {})) {
    const id = agentTask.get(agentId) ?? taskOf(agentId);
    const t = Date.parse(w?.at ?? '');
    if (!id || !Number.isFinite(t) || now - t >= MAX_AGE_MS) continue;
    const m = mtimeOf(agentId);
    if (m != null && m > t + SLACK_MS) continue; // answered: the tool result (or anything later) was written
    const doneAt = endedAt?.get(agentId);
    if (Number.isFinite(doneAt) && (doneAt >= t - SLACK_MS || m == null || m <= doneAt + SLACK_MS)) continue;
    const prev = perTask.get(id);
    if (!prev || Date.parse(prev.since) > t) perTask.set(id, { id, tool: String(w.tool ?? '?'), since: w.at });
  }
  return [...perTask.values()].sort((a, b) => a.id.localeCompare(b.id));
}

module.exports = {
  FILE,
  MAX_AGE_MS,
  MAX_IDLE_MS,
  MAIN_WAIT_MS,
  SLACK_MS,
  readTail,
  readHead,
  missionTask,
  mainSessionPending,
  recentMainGuardAsk,
  GUARD_ASK_MS,
  promptWaits,
  pendingToolUse,
  mainSessionWaiting,
  pendingCall,
  PROMPT_EVENT,
  firstWords,
  promptRow,
  mainPromptRow,
  subagentDir,
  waitingAgents,
  read,
  merge,
  write,
  withoutReplaced,
  waitingTasks,
};
