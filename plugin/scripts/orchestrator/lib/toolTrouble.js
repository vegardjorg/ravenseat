// =============================================================
// toolTrouble.js: a track whose tool calls auto mode refuses, or that fails the same tool again and again.
//
// THE SIGNALS (Claude Code hooks, docs checked 2026-11-10):
//   - PermissionDenied: auto mode refused a tool call. It does not fire for a "No" in a dialog, a PreToolUse deny or
//     a deny rule. One refusal is worth a card: the track may now work around it or stand still.
//   - PostToolUseFailure: a tool that started failed (a thrown error or an MCP error). An interrupt is left out. One
//     failure is normal work; THREE of the same tool within WINDOW_MS is a card (a track looping on a failing command).
// Both fire inside subagents with agent_id; an event without one is the main session, which the owner already sees.
//
// THE FILE: <dataFolder>/tool-trouble.json, { "<agent_id>": { denied: [{at, tool}], failed: [{at, tool}] } }. Only the
// agent id, the tool name and the time are kept: never the reason, the tool input or the error text (they can hold
// anything the agent read). Events older than WINDOW_MS drop off, and each list keeps the last MAX_EVENTS.
// THE LOOP (A1, lib/loopHint.js): an agent may also have loop: { "<signature id>": { n, edits, at, hinted } }, the same
// normalized failure counted with edits between; only the 12-hex id of the signature is kept, not its text.
//
// Kept apart from queueLogic.js, so the hook loads next to nothing. Used by: hook-tool-trouble.mjs, queue-board.mjs.
// Tested in __tests__/queueToolTrouble.test.ts.
// =============================================================
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const FILE = 'tool-trouble.json';
/** How long an event counts: trouble an hour old is no longer news on the board. */
const WINDOW_MS = 30 * 60 * 1000;
/** The most events kept per agent and kind. */
const MAX_EVENTS = 20;
/** Repeated identical failures without edits between (or legacy tool failures without a signature) that make a card. */
const FAIL_CARD = 3;
/** Repeated identical normalized failures even with file edits between that make a card. */
const FAIL_CARD_WITH_EDITS = 4;
/** Failures of one tool across different signatures, outside the gate commands, that still make a card (a track broken in varied ways). */
const SPREAD_CARD = 8;
/** The most agents kept in the file (the newest). */
const MAX_AGENTS = 60;

/** lib/loopHint.js, loaded when first needed. */
const LH = () => require('./loopHint.js');

const recent = (list, now) =>
  (Array.isArray(list) ? list : []).filter((e) => {
    const t = Date.parse(e?.at ?? '');
    return Number.isFinite(t) && now - t <= WINDOW_MS;
  });

/**
 * The state with one hook event added. Anything that is not a subagent's refusal or failure leaves it as it is.
 * @param {Record<string, {denied?: {at:string,tool:string}[], failed?: {at:string,tool:string}[]}>} state
 * @param {object} input the hook's stdin as sent (read through the adapter's hooks.read)
 * @param {number} [now]
 * @param {{ id: string, edits: number, repeats: number }|null} [loop] a failure's signature id with the agent's edit
 *   count and the threshold (lib/loopHint.js): the agent's `loop` entry for that id is stepped. Only the id, the counts
 *   and the times are kept, never the error text. Entries go with the agent's events (the same window).
 * @param {object|null} [meta]
 * @param {object} [client] the adapter that reads the payload (HN-3b, form P: a Codex or Antigravity bridge passes its
 *   own; default: the host's, lib/hostSession.js hostClient, HN-10). One without hooks (or none: an unknown host id)
 *   reads nothing, so the state stays as it is.
 */
function record(state, input, now = Date.now(), loop = null, meta = null, client = require('./hostSession.js').hostClient()) {
  // The payload in the core's names (lib/clients/claude/hookInput.js, through the adapter).
  const h = typeof client?.hooks?.read === 'function' ? client.hooks.read(input) : null;
  const id = h?.agent.id;
  const agent = typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : null;
  const kind = h?.event === 'PermissionDenied' ? 'denied' : h?.event === 'PostToolUseFailure' ? 'failed' : null;
  if (!agent || !kind || (kind === 'failed' && h.tool.interrupted === true)) return state ?? {};
  const tool = String(h.tool.name ?? '?').slice(0, 80);
  const out = {};
  for (const [id, x] of Object.entries(state ?? {})) {
    const d = recent(x?.denied, now);
    const f = recent(x?.failed, now);
    if (!d.length && !f.length) continue;
    out[id] = { denied: d, failed: f };
    const lp = LH().prune(x?.loop, now, WINDOW_MS);
    if (Object.keys(lp).length) out[id].loop = lp;
  }
  const cur = out[agent] ?? { denied: [], failed: [] };
  const at = new Date(now).toISOString();
  const entry = { at, tool };
  // Only store the 12-hex signature id, numeric edit count and boolean gate flag: never raw error text or commands.
  if (kind === 'failed' && meta && typeof meta === 'object') {
    if (/^[0-9a-f]{12}$/.test(String(meta.sig ?? ''))) entry.sig = String(meta.sig);
    if (Number.isInteger(meta.edits) && meta.edits >= 0) entry.edits = meta.edits;
    if (meta.gate === true) entry.gate = true;
  }
  cur[kind] = [...cur[kind], entry].slice(-MAX_EVENTS);
  if (kind === 'failed' && loop && /^[0-9a-f]{12}$/.test(String(loop.id))) {
    const lp = { ...(cur.loop ?? {}) };
    const entry = LH().step(lp[loop.id], Number(loop.edits) || 0, loop.repeats, at);
    delete lp[loop.id];
    lp[loop.id] = entry; // the newest last, so the cap keeps the newest signatures
    cur.loop = LH().prune(lp, now, WINDOW_MS);
  }
  delete out[agent];
  out[agent] = cur; // last written goes last, so the cap keeps the newest agents
  const ids = Object.keys(out);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_AGENTS))) delete out[id];
  return out;
}

/** The saved state ({} when the file is missing or unreadable). */
function read(folder) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(folder, FILE), 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/**
 * Writes the file whole (a temp file and a rename, so the board never reads half a file), through
 * lib/store/fileBackend.js writeText: a unique tmp name and the tmp removed when the write or rename fails (GL-3).
 */
function write(folder, state) {
  require('./store/fileBackend.js').writeText(path.join(folder, FILE), JSON.stringify(state, null, 2) + '\n');
}

/** How long a hook waits for the store lock before it writes without it (under the hook's own 8 s guard). */
const LOCK_WAIT_MS = 4000;

/**
 * One hook event, read, added and written under the store lock (lib/store/index.js withLock, the one lock
 * implementation), so two agents whose tools fail at the same moment both keep their rows (A4: a plain read, record and
 * write lost one of them). The hook must never stand in the way: when the lock cannot be had in LOCK_WAIT_MS, it writes
 * as before, without it. Returns the state written, or the one read when nothing changed.
 * @param {string} folder the data folder
 * @param {object} input the hook's stdin as sent
 * @param {{ now?: number, lockWaitMs?: number, loop?: { id: string, edits: number, repeats: number }|null, meta?: object|null,
 *   client?: object }} [o] loop, meta and client (the adapter, HN-3b): see record
 */
function update(folder, input, { now = Date.now(), lockWaitMs = LOCK_WAIT_MS, loop = null, meta = null, client } = {}) {
  let ran = false;
  const step = () => {
    ran = true;
    const before = read(folder);
    const after = record(before, input, now, loop, meta, client);
    if (after !== before) write(folder, after);
    return after;
  };
  let locked;
  try {
    locked = require('./store/index.js').openStore({ folder, lockWaitMs });
  } catch {
    return step();
  }
  try {
    return locked.withLock(step);
  } catch (e) {
    // The lock was not had (a holder for longer than the wait): write as before rather than drop the row.
    if (!ran) return step();
    throw e;
  }
}

/**
 * The tasks with tool trouble now. The agent is mapped to its task as for approval waits (lib/approvalWait.js).
 * @returns {{ id: string, denied: {count:number,tool:string,last:string}|null,
 *   failing: {count:number,tool:string,last:string}|null }[]}
 */
function troubleTasks(state, { agentTask, taskOf = () => null, now = Date.now() }) {
  const perTask = new Map();
  for (const [agentId, x] of Object.entries(state ?? {})) {
    const d = recent(x?.denied, now);
    const f = recent(x?.failed, now);
    if (!d.length && !f.length) continue;
    const id = agentTask.get(agentId) ?? taskOf(agentId);
    if (!id) continue;
    const row = perTask.get(id) ?? { id, deniedAll: [], failedAll: [] };
    row.deniedAll.push(...d);
    row.failedAll.push(...f);
    perTask.set(id, row);
  }
  const out = [];
  for (const { id, deniedAll, failedAll } of perTask.values()) {
    const byTime = (a, b) => Date.parse(a.at) - Date.parse(b.at);
    deniedAll.sort(byTime);
    let denied = null;
    if (deniedAll.length) {
      const last = deniedAll.at(-1);
      denied = { count: deniedAll.length, tool: last.tool, last: last.at };
    }
    // Distinguish real stuck loops from normal red-gate fix loops (GitHub #10):
    //   - Events carrying a normalized signature id only trigger when the SAME signature repeats:
    //     either FAIL_CARD (3) times with no edits in between (stuck retrying), or FAIL_CARD_WITH_EDITS (4)
    //     edit rounds hitting the exact same failure signature. Different failures during a fix loop never trigger.
    //   - Legacy events without a signature keep the per-tool count threshold (FAIL_CARD).
    const sortedFailed = failedAll.sort(byTime);
    const bySig = new Map();
    const legacyCounts = new Map();
    // Failures outside the expected check commands (the gate flag), per tool, whatever the signature: a track that
    // fails many different commands is stuck too, while a red-gate fix loop (gate: true) never counts here.
    const spread = new Map();
    for (const e of sortedFailed) {
      if (typeof e.sig === 'string' && /^[0-9a-f]{12}$/.test(e.sig) && e.gate !== true)
        spread.set(e.tool, { count: (spread.get(e.tool)?.count ?? 0) + 1, last: e.at });
      if (typeof e.sig === 'string' && /^[0-9a-f]{12}$/.test(e.sig)) {
        const key = `${e.tool}:${e.sig}`;
        const g = bySig.get(key) ?? {
          tool: e.tool,
          total: 0,
          stagnant: 0,
          maxStagnant: 0,
          withEdits: 0,
          lastEdits: null,
          last: e.at,
        };
        g.total += 1;
        g.last = e.at;
        const ed = Number.isInteger(e.edits) ? e.edits : null;
        if (g.total === 1) {
          g.stagnant = 1;
          g.maxStagnant = 1;
          g.withEdits = 1;
          g.lastEdits = ed;
        } else if (ed !== null && g.lastEdits !== null && ed > g.lastEdits) {
          g.withEdits += 1;
          g.stagnant = 1;
          g.lastEdits = ed;
        } else {
          g.stagnant += 1;
          if (g.stagnant > g.maxStagnant) g.maxStagnant = g.stagnant;
          if (ed !== null) g.lastEdits = ed;
        }
        bySig.set(key, g);
      } else {
        legacyCounts.set(e.tool, { count: (legacyCounts.get(e.tool)?.count ?? 0) + 1, last: e.at });
      }
    }
    let failing = null;
    const better = (cand) =>
      !failing || cand.count > failing.count || (cand.count === failing.count && cand.last > failing.last);
    for (const g of bySig.values()) {
      if (g.maxStagnant >= FAIL_CARD || g.withEdits >= FAIL_CARD_WITH_EDITS) {
        const cand = { count: g.total, tool: g.tool, last: g.last, sameSignature: true };
        if (better(cand)) failing = cand;
      }
    }
    for (const [tool, c] of spread) {
      if (c.count >= SPREAD_CARD) {
        const cand = { count: c.count, tool, last: c.last };
        if (better(cand)) failing = cand;
      }
    }
    for (const [tool, c] of legacyCounts) {
      if (c.count >= FAIL_CARD) {
        const cand = { count: c.count, tool, last: c.last };
        if (better(cand)) failing = cand;
      }
    }
    if (denied || failing) out.push({ id, denied, failing });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** True when this failure crossed the loop threshold just now (the entry's hinted is its own time): give the line once. */
function loopHintDue(state, agent, id) {
  const e = state?.[agent]?.loop?.[id];
  return Boolean(e?.hinted) && e.hinted === e.at;
}

module.exports = { FILE, WINDOW_MS, MAX_EVENTS, FAIL_CARD, FAIL_CARD_WITH_EDITS, SPREAD_CARD, record, read, write, update, troubleTasks, loopHintDue };
