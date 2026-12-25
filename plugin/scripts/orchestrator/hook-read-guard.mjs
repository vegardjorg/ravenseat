#!/usr/bin/env node
// =============================================================
// hook-read-guard.mjs: PreToolUse hook (matcher Read|Grep), read & secret guard for the track and review agents.
// See docs/orchestration.md.
//
// Why: files that are loaded automatically (CLAUDE.md, the memory) still get read with Read, and large files are read
// whole instead of in excerpts. Read hygiene is in the mission, but a hook is deterministic.
//
// How it works (the rules live in lib/trackGuard.js, assessReading; the project extends them with config().readGuard):
//   - Only for the agent types in the read guard (track, track-d, the reviewers and helper agents + readGuard.agentTypes). The
//     field agent_type is missing in the main session: no effect there.
//   - Denies Read without offset/limit of files that are loaded automatically (CLAUDE.md, MEMORY.md + readGuard.autoLoaded).
//   - Denies Read without limit of a file in readGuard.largeFiles (and migrations.folder/*.sql) over 300 lines (override
//     with READ_GUARD_MAX_LINES or readGuard.maxLines), and of any text file over readGuard.blockLines (2000).
//     The denial tells the agent what to do instead (Grep, then offset and limit). For those two rules it also carries
//     the file's outline (Markdown headings, JS/TS top-level declarations and exports, SQL create statements, with line
//     numbers, at most 60; lib/readOutline.js). readGuard.outline false gives the text without it; it fails open.
//   - CTX-READ-LIMIT-1: instead of that denial, a whole-file Read (no offset, no limit) of a noise file (lockfiles, *.log,
//     *.jsonl, queue.json, queue-archive.json and its month files, tool-results/*.txt, readGuard.trimPatterns) over
//     readGuard.trimLines (400),
//     or of any text file over blockLines, runs trimmed: allow + updatedInput with limit (the tail of a log or .jsonl) +
//     a note "trimmed to lines A-B of M" (with the outline for a long file). lib/readTrim.js; readGuard.trim false
//     turns it off; it fails open. An ordinary code file under blockLines keeps the denial (never cut silently). A file
//     with a NUL byte is never trimmed, and a link is judged by the file it leads to as well as by its name.
//     The allow is only given when the file's real path is inside the project root or the agent's own session
//     tool-results folder (trimAllowed) and no Read deny or ask rule in the settings files covers it (readRuleBlocks;
//     an unreadable settings file counts as a match): otherwise the Read gets today's answer and Claude Code's own
//     checks run. Both go through the one gate lib/readTrim.js mayAllow.
//   - For track and track-d a Read that is let through gives a SOFT read hint (additionalContext, never block) when a file
//     over about 300 lines is read whole (READ_HINT_MAX_LINES), or the same file is read whole a second time. The logic lives
//     in readHint.js; the state in <Temp>/queue-read-hint/<agent_id>.json (READ_HINT_STATE overrides).
//   - Denies any Read (offset and limit too) under a privatePaths entry with "read": false (lib/privatePaths.js
//     readDenied, H4), also through an agent worktree's copy of the path, so its content never reaches a mission, a
//     report or a transcript. The main session is never stopped (it has no agent_type).
// Every denial is one row in the time log (lib/guardLog.js, guardLog.enabled): guard, rule, agent type, task, never the path.
// TOK-3 step 1 (measurement only): an allowed Read of a saved tool output (tool-results/<id>.txt) without offset and limit
// is one guard-log row with its size in bytes (rule tool-output-whole); it is never denied for that.
// Fails CLOSED on an internal error up to the privatePaths decision (HOOK-FAILCLOSED-1: stdin that does not parse, a
// rule that throws): a deny with one reason line (guards.onHookFailure "allow": no answer). Stdin that does not parse is
// denied for every caller, the main session too, since agent_type is not known at that point. Once the payload parses,
// the main session (no agent_type) and the read-hygiene rules after the privatePaths decision fail OPEN: no output and
// exit 0.
// AGY-HOST-1: decideRead is the privatePaths, board key and guards.secretReads decision with no output. This hook answers it,
// and lib/clients/antigravity/policyAntigravity.js asks it too, importing the file as a library (AS_LIBRARY).
// Smoke test: echo '{"agent_type":"track","tool_input":{"file_path":"CLAUDE.md"}}' | node scripts/orchestrator/hook-read-guard.mjs
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
/**
 * Imported as a library (globalThis.RAVENSEAT_HOOK_LIBRARY set before the import, as for the push and write guards): the
 * file only exports decideRead: no stdin, no exit, no time-out timer. A real hook process never has the flag.
 */
const AS_LIBRARY = globalThis.RAVENSEAT_HOOK_LIBRARY === true;
// Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only): exit at once.
try {
  if (!AS_LIBRARY && require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, so the full check below decides
}
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
// V1 (P1-3): queueActive, not hasQueue (U3): a project set up but with no queue.json yet keeps its privatePaths
// read: false, which an agent (one the owner starts by hand) must never read.
if (!AS_LIBRARY && !require('./lib/projectRoot.js').queueActive()) process.exit(0);

// HOOK-FAILCLOSED-1 (c): hooks.json marks this hook `"onFailure": "block"` with a 30 s limit (its privatePaths deny
// guards data), so a run too slow to decide must not let the read through. Before the privatePaths decision the budget
// timer answers with a deny that says what happened and how to retry (guards.onHookFailure "allow": no answer); after
// it, only the read-hygiene rules are left, and the timer lets the read run. READ_GUARD_BUDGET_MS only shortens the
// budget (the tests use it). Keep BUDGET_CAP_MS at least 3 s below the hook timeout (hookFailMode.test.ts checks it).
const BUDGET_CAP_MS = 25_000;
const BUDGET_MS = Math.min(BUDGET_CAP_MS, Math.max(50, Number(process.env.READ_GUARD_BUDGET_MS) || BUDGET_CAP_MS));
let finished = false;
const guard = AS_LIBRARY ? null : setTimeout(() => {
  if (finished) return;
  finished = true;
  if (!deciding) process.exit(0); // the privatePaths decision is made: the hygiene rules fail open
  let mode = 'block';
  try {
    mode = require('./lib/hookFailure.js').settingOf(require('./lib/queueConfig.js').config());
  } catch {
    mode = 'block'; // fail-closed: an unreadable setting reads as the default
  }
  if (mode === 'allow' && !require('./lib/hookFailure.js').FAIL_CLOSED.includes('hook-read-guard.mjs')) process.exit(0);
  const reason =
    `read-guard (hook-read-guard.mjs): the check did not finish in ${Math.round(BUDGET_MS / 1000)} s (a busy machine or ` +
    'a stalled hook), so the read was stopped instead of let through unchecked. Try the same read again; if it keeps ' +
    'happening, run `ravenseat doctor` (the read guard stops such reads whatever guards.onHookFailure says).';
  let text;
  try {
    text = JSON.stringify(require('./lib/clients/claude/hookInput.js').deny('PreToolUse', reason));
  } catch {
    process.stderr.write(reason, () => process.exit(2));
    return;
  }
  process.stdout.write(text, () => process.exit(0));
}, BUDGET_MS);
guard?.unref();

// Loaded in main() only once the payload shows an agent (U3, audit 12.12 P1-1): the main session, which never gets a
// decision here, pays for none of them.
let V, H, HK;
let HINT_LINES;
const MAX = Number(process.env.READ_GUARD_MAX_LINES) || undefined;
const HINT_STATE = process.env.READ_HINT_STATE || path.join(os.tmpdir(), 'queue-read-hint');
/** Files larger than this are not counted (the guard lets them through; Read trims them anyway). */
const MAX_BYTES_COUNT = 50 * 1024 * 1024;

async function readIn() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return JSON.parse(s || '{}');
}

/**
 * Number of lines in the file, or null when it cannot be read (then the guard lets the read through), and whether it
 * holds a NUL byte (no text file: its Read is never trimmed; the denials count its lines as before).
 */
function tallyLines(file) {
  try {
    if (fs.statSync(file).size > MAX_BYTES_COUNT) return { lines: null, binary: false };
    const t = fs.readFileSync(file, 'utf8');
    let n = 1;
    for (let i = 0; i < t.length; i++) if (t.charCodeAt(i) === 10) n++;
    return { lines: n, binary: t.includes('\0') };
  } catch {
    return { lines: null, binary: false };
  }
}

/** Where the path leads (links resolved), or the path itself when it cannot be resolved. */
function realPathOf(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return file; // error-ignored: no such file yet, so only its name is judged
  }
}

const hintFile = (id) => path.join(HINT_STATE, `${String(id).replace(/[^\w.-]/g, '_')}.json`);

/**
 * Soft read hint (never block) for a Read that is let through: whole file over about 300 lines, or the same file whole a
 * second time. The files the agent has read whole are remembered in <Temp>/queue-read-hint/<agent_id>.json.
 */
function readHint(input, agentType, abs, ti, countLines) {
  if (!input.agent.id || !H.TRACK_TYPES.has(agentType)) return;
  let readWhole = [];
  try {
    const o = JSON.parse(fs.readFileSync(hintFile(input.agent.id), 'utf8'));
    if (Array.isArray(o.readWhole)) readWhole = o.readWhole;
  } catch {
    // no state yet
  }
  const r = H.assessReadHint({
    agentType,
    filePath: abs,
    offset: ti.offset,
    limit: ti.limit,
    countLines,
    readWhole,
    maxLines: HINT_LINES,
  });
  if (!r) return;
  if (r.key) {
    // Old state files of earlier agents go (older than 7 days, at most once a day; lib/stateSweep.js, never throws).
    require('./lib/stateSweep.js').sweepState(HINT_STATE);
    fs.mkdirSync(HINT_STATE, { recursive: true });
    fs.writeFileSync(
      hintFile(input.agent.id),
      JSON.stringify({ agent_id: input.agent.id, readWhole: [...readWhole, r.key] }),
    );
  }
  if (!r.hint) return;
  process.stdout.write(JSON.stringify(HK.context('PreToolUse', r.hint)));
}

// HOOK-FAILCLOSED-1 (a, c): true while the guard reads the payload and, for an agent, decides the privatePaths deny. An
// error in that stretch fails closed (decideFailed); one in the read-hygiene rules after it stays open.
let deciding = true;
let seenInput = null;

/**
 * An internal error before the privatePaths decision (stdin that does not parse, a rule that throws): a deny with one
 * reason line, never a silent allow, since a private file must not reach an agent unchecked. guards.onHookFailure
 * "allow" keeps the owner's choice (no answer). The error's class goes in the reason, never its message (it can hold a
 * path).
 */
function decideFailed(error) {
  let mode = 'block';
  try {
    mode = require('./lib/hookFailure.js').settingOf(require('./lib/queueConfig.js').config());
  } catch {
    mode = 'block'; // fail-closed: an unreadable setting reads as the default
  }
  if (mode === 'allow' && !require('./lib/hookFailure.js').FAIL_CLOSED.includes('hook-read-guard.mjs')) return;
  const kind = String(error?.code ?? error?.name ?? 'Error').replace(/[^\w.-]/g, '').slice(0, 40) || 'Error';
  const reason =
    `read-guard (hook-read-guard.mjs): its check failed with an internal error (${kind}), so the read was stopped ` +
    'instead of let through unchecked. Run `ravenseat doctor` and report it; the read guard stops such reads whatever guards.onHookFailure says.';
  let text;
  try {
    text = JSON.stringify(require('./lib/clients/claude/hookInput.js').deny('PreToolUse', reason));
  } catch {
    // The adapter would not load: exit 2 with the reason on stderr, which also blocks the call.
    process.exitCode = 2;
    process.stderr.write(reason);
    return;
  }
  process.stdout.write(text);
  try {
    const GL = require('./lib/guardLog.js');
    if (seenInput) GL.recordHook({ guard: 'read', rule: 'internal-error', decision: 'deny', input: seenInput });
    else GL.record({ guard: 'read', rule: 'internal-error', decision: 'deny', agentType: 'unknown' });
  } catch {
    // error-ignored: measurement only; the deny stands without it
  }
}

/** The absolute path a Read or Grep call names (a Grep with no path: the folder it runs in), or null when it names none. */
function readTarget(input) {
  const ti = input.tool.input || {};
  const here = input.cwd || process.cwd();
  const grepPath = typeof ti.path === 'string' && ti.path.trim() ? ti.path : here;
  const named = input.tool.name === 'Grep' ? grepPath : ti.file_path;
  if (typeof named !== 'string' || !named) return null;
  return path.isAbsolute(named) ? named : path.resolve(here, named);
}

/**
 * What closes a file to an agent, with no output and no log row: the owner's private paths, the stored board key, then
 * guards.secretReads. The caller decides who counts as an agent. An error throws, and the caller fails closed.
 * Returns { decision: 'deny', reason, rule, guard }, { decision: 'log', rule, guard } (guards.secretReads "log": the read
 * goes on and gets a row), or null.
 * @param {object} input the payload in the core's names (HK.read), tool.name Read or Grep
 * @param {{ config?: () => object, dataFolder?: () => string }} [ctx] the project's own by default
 */
export function decideRead(input, ctx = {}) {
  const abs = readTarget(input);
  if (!abs) return null;
  const ti = input.tool.input || {};
  const isGrep = input.tool.name === 'Grep';
  const cfg = (ctx.config ?? require('./lib/queueConfig.js').config)();
  // A private path the owner closed to the agents (privatePaths read:false): deny before anything else.
  // For Grep, also check `glob` (e.g. `vault/**`, `**/vault/**`, `{src,vault}/**`, `vau?t/**`).
  // Known limit: a Grep above a private path is not denied. With no glob, ripgrep honors `.gitignore` (setup and doctor
  // add the privatePaths entries there) and skips it; with a broad glob (`*`, `**`) it does not, since a glob overrides
  // the ignore rules, so such a Grep does search the private files.
  const PP = require('./lib/privatePaths.js');
  const closed =
    PP.readDenied(abs, { root: cfg.root, cfg }) ||
    (isGrep && ti.glob ? PP.globDenied(ti.glob, { abs, root: cfg.root, cfg }) : null);
  if (closed) {
    const reason =
      `read-guard: ${closed.line} is private, and the owner has closed it to the queue's agents (privatePaths, "read": false). ` +
      'Do not read it another way either; if the task needs something from it, say so in your report and the owner decides.';
    return { decision: 'deny', reason, rule: 'private-path', guard: 'read' };
  }
  const SR = require('./lib/secretReads.js');
  // BOARD-KEY-1: the stored board key is never read by an agent, in every guards.secretReads mode (still fails closed).
  const folder = (ctx.dataFolder ?? require('./lib/queueConfig.js').dataFolder)();
  const boardKey = isGrep
    ? SR.grepReadsBoardKey({ path: abs, glob: ti.glob, type: ti.type, cwd: input.cwd || process.cwd(), folder })
    : SR.isBoardKey(abs, folder);
  if (boardKey) return { decision: 'deny', reason: `read-guard: ${SR.boardKeyReason()}`, rule: 'key-file-read', guard: 'secrets' };
  return checkSecretRead(abs, SR, SR.modeOf(cfg), isGrep ? ti.glob : null);
}

/** The row in the time log for what decideRead closed or logged. Never throws. */
function logClosed(input, { guard, rule, decision }) {
  try {
    require('./lib/guardLog.js').recordHook({ guard, rule, decision, input });
  } catch {
    // error-ignored: measurement only
  }
}

async function main() {
  const raw = await readIn();
  // The main session (no agent_type) is never stopped here: decide that before loading the guard modules.
  if (!raw || !raw.agent_type) return;
  // The hook payload in the core's names and the hook answers (lib/clients/claude/hookInput.js).
  HK = require('./lib/clients/index.js').clientFor().hooks;
  const input = HK.read(raw);
  seenInput = input;
  const agentType = require('./lib/projectRoot.js').bareAgentType(input.agent.type); // "ravenseat:track" (plugin) -> "track"
  if (!agentType) return; // main session: no effect
  V = require('./lib/trackGuard.js');
  H = require('./readHint.js');
  HINT_LINES = Number(process.env.READ_HINT_MAX_LINES) || H.HINT_LINES;
  // AUD-B3-7 (C2): a built-in type skips the queue.json read for the type list (lib/trackGuard.js queueAgentTypes).
  const rules = V.readRules(undefined, undefined, { agentType });
  const inReadTypes = rules.types.has(agentType);
  const cfg = require('./lib/queueConfig.js').config();
  const AG = require('./lib/agentGuard.js');
  const guardedByAgentGuard =
    !inReadTypes && AG.isGuarded(input.agent.type, { queueTypes: rules.types, policy: AG.policyOf(cfg), subagent: Boolean(input.agent?.id) });
  if (!inReadTypes && !guardedByAgentGuard) return;
  const ti = input.tool.input || {};
  const isGrep = input.tool.name === 'Grep';
  const abs = readTarget(input);
  if (!abs) return;
  // privatePaths, the board key and guards.secretReads, before anything else. An error in here fails closed (deciding).
  const closed = decideRead(input, { config: () => cfg });
  if (closed?.decision === 'deny') process.stdout.write(JSON.stringify(HK.deny('PreToolUse', closed.reason)));
  if (closed) logClosed(input, closed);
  if (closed?.decision === 'deny') return;
  deciding = false; // privatePaths and blocking secretReads decisions are made; read-hygiene rules below fail open
  // Grep and non-queue subagents guarded via agentGuard.enabled get privatePaths + secretReads above, not read-hygiene caps.
  if (isGrep || !inReadTypes) return;

  // readGuard.enabled false (lib/trackGuard.js readRules): no denial and no read hint; the private paths above still hold.
  if (rules.enabled === false) {
    logToolOutputRead(input, abs, ti);
    return;
  }
  // The line count is needed when limit is missing (large files, the block limit and the read hint).
  const { lines: countLines, binary } = ti.limit == null ? tallyLines(abs) : { lines: null, binary: false };
  // A link is judged by its own name and by the file it leads to (lib/readTrim.js assessBoth).
  const realPath = realPathOf(abs);
  const answer = require('./lib/readTrim.js').assessBoth(
    (filePath) => V.assessReading({ agentType, filePath, offset: ti.offset, limit: ti.limit, countLines, maxLines: MAX, rules }),
    abs,
    realPath,
  );
  // CTX-READ-LIMIT-1: a noise file or a file over blockLines read whole is trimmed instead (allow + limit + a note),
  // never an auto-loaded denial; an ordinary code file under blockLines keeps its denial. Fails open to the rules above.
  if (!answer || answer.rule === 'large-file' || answer.rule === 'long-file') {
    if (trimRead(input, abs, ti, { countLines, binary, realPath }, rules, cfg)) return;
  }
  if (!answer) {
    logToolOutputRead(input, abs, ti);
    readHint(input, agentType, abs, ti, countLines);
    return;
  }
  process.stdout.write(JSON.stringify(HK.deny('PreToolUse', denyText(answer, abs, cfg))));
  logDeny(input, answer.rule ?? 'read-limit');
}

/**
 * The denial text: for a whole-file Read of a large or long file, today's text plus the file's outline (headings and
 * top-level declarations with line numbers, lib/readOutline.js), so the agent can go straight to offset and limit.
 * readGuard.outline false, another rule (auto-loaded) or anything that goes wrong gives today's text unchanged.
 */
function denyText(answer, abs, cfg) {
  if (answer.rule !== 'large-file' && answer.rule !== 'long-file') return answer.reason;
  try {
    return require('./lib/readOutline.js').withOutline(answer.reason, abs, { enabled: cfg?.readGuard?.outline !== false });
  } catch {
    return answer.reason; // error-ignored: the outline only adds text and must never change a denial
  }
}

/**
 * CTX-READ-LIMIT-1: let a whole-file Read of a noise file (lockfile, log, .jsonl, queue.json, a saved tool output,
 * readGuard.trimPatterns) or of any text file over blockLines run trimmed (lib/readTrim.js): allow + updatedInput with
 * limit (and offset for the tail of a log) + a note "trimmed to lines A-B of M", with the outline for a long file.
 * Returns true when it answered. Fails open: any error answers nothing and the guard goes on as before.
 */
function trimRead(input, abs, ti, { countLines, binary, realPath }, rules, cfg) {
  let text;
  let plan;
  try {
    const T = require('./lib/readTrim.js');
    plan = T.planTrim({
      filePath: abs,
      realPath,
      offset: ti.offset,
      limit: ti.limit,
      countLines,
      binary,
      blockLines: rules.blockLines,
      settings: T.trimSettings(cfg?.readGuard),
    });
    if (!plan) return false;
    // Security review H1 and r2 M1: "allow" skips Claude Code's own permission checks, so only inside the root (real
    // path) or the agent's own tool-results, and only when no Read deny or ask rule in the settings files matches (an
    // unreadable rule file counts as a match); anything else gets today's answer.
    const configDir = require('./lib/clients/claude/folder.js').claudeDir();
    const scope = { root: cfg?.root, cwd: input.cwd, session: input.session, configDir, home: os.homedir(), fs };
    if (!T.mayAllow(abs, scope)) return false;
    let note = T.trimNote(plan, abs);
    if (plan.kind === 'long') {
      try {
        note = require('./lib/readOutline.js').withOutline(note, abs, { enabled: cfg?.readGuard?.outline !== false });
      } catch {
        // error-ignored: the outline only adds text
      }
    }
    text = JSON.stringify(T.trimAnswer(ti, plan, note));
  } catch {
    return false; // error-ignored: fail open to today's rules
  }
  process.stdout.write(text);
  logToolOutputRead(input, abs, ti);
  try {
    require('./lib/guardLog.js').recordHook({ guard: 'read', rule: `trim-${plan.kind}`, decision: 'log', input });
  } catch {
    // error-ignored: measurement only
  }
  return true;
}

/** A saved large tool output in Claude Code's session layout: projects/<project>/<session>/tool-results/<id>.txt. */
const TOOL_RESULTS_FILE = /[\\/]projects[\\/][^\\/]+[\\/][^\\/]+[\\/]tool-results[\\/][^\\/]+$/i;

/**
 * TOK-3 step 1 (measurement only, never a deny): an allowed Read of a saved tool output without offset and limit is one
 * guard-log row (guard read, rule tool-output-whole) with the file size in bytes, never the path. Same switches as the
 * other guard rows (guardLog.enabled, and no row from a test run without its own log). Never throws.
 */
function logToolOutputRead(input, abs, ti) {
  try {
    if (ti.offset != null || ti.limit != null || !TOOL_RESULTS_FILE.test(abs)) return;
    const GL = require('./lib/guardLog.js');
    if (GL.testRunWithoutLog()) return;
    const QC = require('./lib/queueConfig.js');
    if (!GL.enabled(QC.config())) return;
    const row = GL.row({ guard: 'read', rule: 'tool-output-whole', decision: 'log', agentType: input.agent.type, agentId: input.agent.id, task: GL.taskFor(input) });
    try {
      row.bytes = fs.statSync(abs).size;
    } catch {
      // no size (the file is gone): the row still counts the read
    }
    require('./lib/timeLogArchive.js').appendText(QC.timeLog(), `${JSON.stringify(row)}\n`);
  } catch {
    // error-ignored: measurement only, the read goes on
  }
}

/**
 * guards.secretReads for Read and Grep tools (lib/secretReads.js fileRule/globRule): logs or blocks a guarded agent
 * reading or grepping a .env (excluding .example/.sample/.template) or *.pem/*.key file so Read/Grep do not silently
 * bypass Bash logging. decideRead's answer, or null. Fails closed when mode === 'block', fails open in log/off.
 */
function checkSecretRead(abs, SR, mode, glob = null) {
  if (mode === 'off') return null;
  const run = () => {
    let rule = SR.fileRule(abs);
    if (!rule && glob) rule = SR.globRule(glob);
    if (!rule) {
      try {
        const real = fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
        if (real && real !== abs) rule = SR.fileRule(real);
      } catch {
        // file may not exist yet; lexical check already ran
      }
    }
    if (!rule) return null;
    if (mode === 'block') return { decision: 'deny', reason: SR.blockReason(rule), rule, guard: 'secrets' };
    return { decision: 'log', rule, guard: 'secrets' };
  };
  if (mode === 'block') return run();
  try {
    return run();
  } catch {
    return null; // error-ignored: log mode fails open after privatePaths
  }
}

/** One row in the time log for a denial (lib/guardLog.js, guardLog.enabled): the rule, never the path. Never throws. */
function logDeny(input, rule) {
  try {
    require('./lib/guardLog.js').recordHook({ guard: 'read', rule, decision: 'deny', input });
  } catch {
    // error-ignored: measurement only
  }
}

if (!AS_LIBRARY) {
  main()
    // No process.exit here: stdout must be flushed before the process exits (the guard timer is unref'd).
    // HOOK-FAILCLOSED-1: an error before the privatePaths decision is a deny (decideFailed); one in the read-hygiene
    // rules after it stays open (they only shape how an agent reads).
    .catch((e) => {
      if (deciding && !finished) decideFailed(e);
    })
    .finally(() => {
      finished = true;
      clearTimeout(guard);
    });
}
