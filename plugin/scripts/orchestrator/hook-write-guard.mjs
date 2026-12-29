#!/usr/bin/env node
// =============================================================
// hook-write-guard.mjs: PreToolUse hook (matcher Write|Edit|NotebookEdit), the write guard for the queue's trusted
// state files. The rules and the why live in lib/writeGuard.js; see docs/orchestration.md.
//
// Denies a queue agent (every subagent, lib/agentGuard.js: track, track-d, the reviewers and helpers always) a direct write to the
// gate evidence store (gate-evidence.json, anywhere) and to the data folder's queue.json and base-health.json. The main
// session (no agent_type) is never denied by these rules. Inert without a queue project (no queue.config.json and no
// QUEUE_* variable). The main session's own direct write to a main tree control file asks instead (lib/approvalAsk.js,
// approvals.ask): Claude Code's dialog with the path in the reason, a deny in dontAsk and bypassPermissions.
// It also denies them a write to the main tree's control files (lib/controlFiles.js, controlFiles.guard): queue.config.json,
// .claude/ (not .claude/worktrees/), CLAUDE*.md, .git/hooks/, .git/config and the plugin's own scripts (this folder).
// Every denial is one row in the time log (lib/guardLog.js, guardLog.enabled): guard, rule, agent type, task. The
// time-out deny too (rule "timeout"), written after the deny is flushed so a failing log never undoes the block.
// Every row carries the hook's run time (`ms`), and a run that decided nothing but was slow writes one guard-slow row
// (HOOK-TIMEOUT, lib/guardLog.js recordSlow), so a slow guard shows in doctor and on the board.
// A track (track, track-d) also gets a soft warning, never a denial, for a write the merge guard or receive flags later:
// a protected path the task does not own, a new skip or focus marker in a test file, a test file that loses its last
// assertion (lib/writeWarn.js), and with scopeNotes.driftWarn on (off by default) a file outside the task's files and
// reads. Once per agent, file and kind.
// Fails CLOSED on an internal error while it decides (HOOK-FAILCLOSED-1: stdin that does not parse, a rule that throws):
// a deny with one reason line (guards.onHookFailure "allow": no answer). An error in the soft warnings after the
// decision stays open. Fails CLOSED on the slow path too: no answer within 25 s is a deny with how to retry
// (guards.onHookFailure "allow": no answer), never a timer that exits 0.
// Smoke test: echo '{"agent_type":"track","tool_input":{"file_path":"gate-evidence.json"}}' | node scripts/orchestrator/hook-write-guard.mjs
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// Q-U3 (owner 12.12): surely outside a Ravenseat project (lib/outsideProject.js, node builtins only), exit with no
// answer before any other module of ours loads, so a broken install cannot block calls in other projects.
try {
  if (globalThis.RAVENSEAT_HOOK_LIBRARY !== true && require('./lib/outsideProject.js').outside()) process.exit(0);
} catch {
  // error-ignored: not sure, so the full check below decides
}

/**
 * The guard cannot load its libraries (IN-0, finding #27: an ESM project around a copy without its package.json): one
 * line on stderr that says it is Ravenseat's write guard, the cause and the way past (lib/hookFailure.js failureText),
 * then exit 1 as before, so Claude Code's onFailure still decides block or allow. When hookFailure.js will not load
 * either, a shorter line built here says the same. Plugin or vendored: the plugin has .claude-plugin/ two folders up.
 */
function loadFailed(error) {
  const HERE = path.dirname(fileURLToPath(import.meta.url));
  const mode = fs.existsSync(path.join(HERE, '..', '..', '.claude-plugin', 'plugin.json')) ? 'plugin' : 'vendored';
  let text;
  try {
    text = require('./lib/hookFailure.js').failureText({ script: 'hook-write-guard.mjs', cause: error, mode });
  } catch {
    const first = String(error?.message ?? error).split('\n')[0].slice(0, 120);
    text = `Ravenseat's write guard (hook-write-guard.mjs) failed: ${first}. Run ravenseat doctor; guards.onHookFailure "allow" lets calls through.`;
  }
  try {
    fs.writeSync(2, `${text}\n`);
  } catch {
    // error-ignored: no stderr to write to; the exit code below still reports the failure
  }
  process.exit(1);
}

/**
 * GT-M1: imported as a library (the tests set globalThis.RAVENSEAT_HOOK_LIBRARY before the import), the hook only
 * exports its decision function (decideWrite): no stdin, no exit, no time-out timer. A real hook process never has the
 * flag (only code in the same process can set it), so the default is always the full hook.
 */
const AS_LIBRARY = globalThis.RAVENSEAT_HOOK_LIBRARY === true;
const HERE = path.dirname(fileURLToPath(import.meta.url));

// Not a queue project: do nothing. A plugin's hooks run in every project the user opens.
let PR;
try {
  PR = require('./lib/projectRoot.js');
} catch (e) {
  if (AS_LIBRARY) throw e;
  loadFailed(e);
}
if (!AS_LIBRARY && !PR.queueActive()) process.exit(0);

// The slow path fails CLOSED (ARK-1 T1, architecture review B): hooks.json marks this hook `"onFailure": "block"` with a
// 30 s limit, so a guard that is too slow to decide must not let the write through. After BUDGET_MS (25 s, inside the
// 30 s) the hook answers with a deny that says what happened and how to retry. guards.onHookFailure "allow"
// (lib/hookFailure.js) keeps the owner's choice: no answer, the write runs. WRITE_GUARD_BUDGET_MS only shortens the
// budget (the tests use it); it can never make the guard wait past Claude Code's own limit.
// HOOK-TIMEOUT: 25 s (was 8 s under a 10 s limit, too short while gates load the machine). Keep BUDGET_CAP_MS below the
// timeout in hooks/hooks.json and settings.queue.json (hookFailMode.test.ts checks it).
const BUDGET_CAP_MS = 25_000;
const BUDGET_MS = Math.min(BUDGET_CAP_MS, Math.max(50, Number(process.env.WRITE_GUARD_BUDGET_MS) || BUDGET_CAP_MS));
let answered = false;
// The payload once main() has read it (null while stdin is still open): the time-out row names the agent when it can.
let seenInput = null;
// A row of this run is written (a deny or ask): a slow run then writes no guard-slow row of its own.
let logged = false;

/** The hook's run time so far in whole ms (lib/guardLog.js elapsedMs, from node's start); null if it will not load. */
function runMs() {
  try {
    return require('./lib/guardLog.js').elapsedMs();
  } catch {
    return null;
  }
}

/** One decision row (lib/guardLog.js recordHook) with the run time. Never throws. */
function logDecision(rule, decision, input) {
  logged = true;
  try {
    require('./lib/guardLog.js').recordHook({ guard: 'write', rule, decision, input, ms: runMs() });
  } catch {
    // error-ignored: the decision is written; the row is measurement only
  }
}

/**
 * The time-out deny as one guard log row, like every other deny (lib/guardLog.js): guard "write", rule "timeout", the
 * agent type and task when the payload was read ("unknown" when not), never the path or the content. Called only after
 * the deny is on its way, and it never throws: a log that cannot be written leaves the block standing.
 */
function logTimeout(rule = 'timeout') {
  try {
    const GL = require('./lib/guardLog.js');
    logged = true;
    const ms = GL.elapsedMs();
    if (seenInput) GL.recordHook({ guard: 'write', rule, decision: 'deny', input: seenInput, ms });
    else GL.record({ guard: 'write', rule, decision: 'deny', agentType: 'unknown', ms });
  } catch {
    // error-ignored: the row is measurement; the deny stands without it
  }
}

const guard = AS_LIBRARY ? null : setTimeout(() => {
  if (answered) return;
  answered = true;
  // The time-out row (logTimeout) is this run's row: main's end writes no guard-slow row as well.
  logged = true;
  let mode = 'block';
  try {
    mode = require('./lib/hookFailure.js').settingOf(require('./lib/queueConfig.js').config());
  } catch {
    mode = 'block'; // fail-closed: an unreadable setting reads as the default
  }
  if (mode === 'allow') process.exit(0);
  const reason =
    `Ravenseat's write guard (hook-write-guard.mjs): the check did not finish in ${Math.round(BUDGET_MS / 1000)} s (a busy ` +
    'machine or a stalled hook), so the write was stopped instead of let through unchecked. Nothing was written. Try the ' +
    'same write again; if it keeps happening, run `ravenseat doctor` (guards.onHookFailure "allow" lets such writes through).';
  let text;
  try {
    // The deny shape comes from the client adapter, never written by hand here (clientCouplingGate).
    text = JSON.stringify(require('./lib/clients/claude/hookInput.js').deny('PreToolUse', reason));
  } catch {
    // The adapter would not load: exit 2 with the reason on stderr, which also blocks the call (fail-closed).
    process.stderr.write(reason, () => {
      logTimeout();
      process.exit(2);
    });
    return;
  }
  // Exit only once stdout is flushed; if it never flushes, Claude Code's own limit blocks the call (onFailure block).
  // The guard log row comes after the deny is flushed, so a slow or failing log can never hold back or undo the block.
  process.stdout.write(text, () => {
    logTimeout();
    process.exit(0);
  });
}, BUDGET_MS);
guard?.unref();

/** Every answer of main() goes through here, so the budget timer and main never both write. */
function reply(obj) {
  if (answered) return;
  answered = true;
  clearTimeout(guard);
  process.stdout.write(JSON.stringify(obj));
}

async function readIn() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return JSON.parse(s || '{}');
}

// True until decideWrite has returned: an error in that stretch fails closed (decideFailed), one after it stays open.
let deciding = true;

/**
 * HOOK-FAILCLOSED-1 (a): an internal error while the guard decides (stdin that does not parse, a rule that throws) is a
 * deny with one reason line, like the time-out, never a silent allow: Claude Code runs the call on any exit but 2 or a
 * JSON deny. guards.onHookFailure "allow" keeps the owner's choice (no answer). The error's class goes in the reason,
 * never its message (it can hold a path). The guard log row (rule internal-error) is written after the answer.
 */
function decideFailed(error) {
  if (answered) return;
  answered = true;
  clearTimeout(guard);
  let mode = 'block';
  try {
    mode = require('./lib/hookFailure.js').settingOf(require('./lib/queueConfig.js').config());
  } catch {
    mode = 'block'; // fail-closed: an unreadable setting reads as the default
  }
  if (mode === 'allow') return;
  // This run's row is the internal-error row (logTimeout below): main's end writes no guard-slow row as well.
  logged = true;
  const kind = String(error?.code ?? error?.name ?? 'Error').replace(/[^\w.-]/g, '').slice(0, 40) || 'Error';
  const reason =
    `Ravenseat's write guard (hook-write-guard.mjs): its check failed with an internal error (${kind}), so the write was ` +
    'stopped instead of let through unchecked. Nothing was written. Run `ravenseat doctor` and report it; ' +
    'guards.onHookFailure "allow" lets such writes through.';
  let text;
  try {
    text = JSON.stringify(require('./lib/clients/claude/hookInput.js').deny('PreToolUse', reason));
  } catch {
    // The adapter would not load: exit 2 with the reason on stderr, which also blocks the call.
    process.exitCode = 2;
    process.stderr.write(reason, () => logTimeout('internal-error'));
    return;
  }
  process.stdout.write(text, () => logTimeout('internal-error'));
}

async function main() {
  // The hook payload in the core's names and the hook answers (lib/clients/claude/hookInput.js).
  const HK = require('./lib/clients/index.js').clientFor().hooks;
  const input = HK.read(await readIn());
  seenInput = input;
  const r = decideWrite(input, { mainAsk: (i) => mainSessionAsk(HK, i) });
  deciding = false;
  if (!r || r.answered) return;
  // NO-DIALOG-1 (lib/noDialog.js): approvals.dialog off (the default) turns the ask into a one-line deny.
  if (r.decision === 'ask') {
    const cfg = () => require('./lib/queueConfig.js').config();
    const word = overrideWord(HK, input, r.rule, cfg);
    if (word === true) return;
    Object.assign(r, require('./lib/noDialog.js').held(r.decision, r.reason, { cfg, rule: r.rule, word }));
  }
  if (r.decision === 'ask') { reply(HK.ask('PreToolUse', r.reason)); logDecision(r.rule, 'ask', input); return; }
  if (r.decision === 'deny') {
    reply(HK.deny('PreToolUse', r.reason));
    // One row in the time log (lib/guardLog.js): the guard and the rule, never the path or the content.
    logDecision(r.rule, 'deny', input);
    return;
  }
  // Not denied: a track (only track and track-d, not the reviewers) gets a soft warning for a write the merge guard or
  // receive would flag later (lib/writeWarn.js). Never a denial.
  if (!r.warnFor) return;
  // U5: + one soft "Read <file> before you change source." per track (lib/readFirstReminder.js), never a deny.
  const warnings = [...trackWarnings(input, r.warnFor.abs, r.warnFor.folder), ...require('./lib/readFirstReminder.js').forWrite(input, r.warnFor.abs)];
  if (!warnings.length) return;
  reply(HK.context('PreToolUse', warnings.join('\n')));
}

/**
 * The owner's override word for a write that is about to be held (lib/ownerOverride.js): true when it opened this write,
 * answered here with a line of context and no permission decision, so Claude Code's own rules still stand; else the word
 * the held line names, or null. An error leaves the write held.
 */
function overrideWord(HK, input, rule, cfg) {
  try {
    const OO = require('./lib/ownerOverride.js');
    const o = OO.judge(input, { cfg: cfg(), rule, folder: () => require('./lib/queueConfig.js').dataFolder() });
    if (!o.opened) return o.word;
    reply(HK.context('PreToolUse', OO.openedNote(rule, o.word)));
    logDecision(OO.logRule(rule), 'log', input);
    return true;
  } catch {
    return null; // error-ignored: the write stays held with the usual line
  }
}

/** The real context of decideWrite:the project's config, data folder and agent types, read when asked. */
function writeContext() {
  const KK = () => require('./lib/queueConfig.js');
  return {
    dataFolder: () => KK().dataFolder(),
    config: () => KK().config(),
    configFile: (root) => KK().configFile(root),
    scriptsDir: HERE,
    // AUD-B3-7 (C2): a built-in type (track, reviewer, ask ...) gets the built-in set without the queue.json read.
    guardedTypes: (agentType) => require('./lib/trackGuard.js').queueAgentTypes(agentType),
    // The main session's ask (mainSessionAsk, which answers itself); none unless the hook passes it.
    mainAsk: () => false,
  };
}

/**
 * GT-M1: the write guard's whole decision path, in the hook's order, with no output: what main() answers, and what the
 * tests call (guardsUnparsedFlow.test.ts), so a change to the order or the rules here is what the tests see.
 *   1. away.json or queued-asks.json in the data folder (lib/awayMode.js guardsFile): deny for every session;
 *   2. the main session (no agent_id): ctx.mainAsk (a direct write to a main tree control file asks; it answers itself);
 *   3. a queue agent: the queue's state files (lib/writeGuard.js), then the main tree's control files (lib/controlFiles.js);
 *   4. not denied, a track (track, track-d): the soft warnings follow (warnFor).
 * `ctx` overrides the real context (writeContext). Returns { decision: 'deny', reason, rule }, { answered: true } (the
 * main session's ask answered), { decision: null, warnFor: { abs, folder } }, or null (nothing to say).
 */
export function decideWrite(input, ctx = {}) {
  const c = { ...writeContext(), ...ctx };
  const WG = require('./lib/writeGuard.js');
  const file = WG.targetPath(input.tool.input);
  const absOf = (f) => (path.isAbsolute(f) ? f : path.resolve(input.cwd || process.cwd(), f));
  // Away mode's own record (AUTO-2 r3, SEC-H1): closed to the file tools of every session, the main one too. They bind
  // the owner's answers to the exact queued lines; only `ravenseat away` and the guards write them. Any error: the rules
  // below still run.
  try {
    const AW = require('./lib/awayMode.js');
    const name = file ? AW.guardsFile(absOf(file), c.dataFolder()) : null;
    if (name) return { decision: 'deny', reason: `Write guard: ${AW.guardedReason(name)}`, rule: 'away-file' };
  } catch {
    // error-ignored: no away file decision; the rules below still run
  }
  const ownerRecord = file ? require('./lib/approvalAsk.js').ownerRecordWriteFinding({ filePath: absOf(file), transcript: input.transcript, folderOf: c.dataFolder }) : null;
  if (ownerRecord) {
    const agent = typeof input.agent.id === 'string' && input.agent.id !== '';
    // HF2-PUSH (HF2-OWNER find): the main session's owner-record ask goes through away mode like the control-file ask
    // below: denied and queued as ask-<n> with the path and "proposed write", never the content.
    let away = null;
    if (!agent && ownerRecord.decision === 'ask') {
      try {
        away = require('./lib/awayMode.js').hookAway({
          cfg: c.config(),
          folder: c.dataFolder(),
          finding: ownerRecord,
          command: `${String(input.tool.name ?? 'Write')} ${absOf(file)} (proposed write)`,
          tool: 'Write',
          cwd: input.cwd || process.cwd(),
        });
      } catch {
        away = null; // error-ignored: no config or folder, the ask stays
      }
    }
    const shown = agent ? { ...ownerRecord, decision: 'deny' } : require('./lib/approvalAsk.js').forMode(ownerRecord, input.permissionMode, { away });
    return { decision: shown.decision, reason: `Write guard: ${shown.reason}`, rule: ownerRecord.rule };
  }
  // The main session (no agent_id): never denied by the agent rules below, but a direct write to a main tree control
  // file asks (lib/approvalAsk.js, approvals.ask).
  // A main session started with --agent has an agent_type and no agent_id: after the ask it goes on as before.
  const subagent = typeof input.agent.id === 'string' && input.agent.id !== '';
  if (!subagent && c.mainAsk(input)) return { answered: true };
  const agentType = PR.bareAgentType(input.agent.type);
  if (!agentType || !file) return null;
  const abs = absOf(file);
  let folder = null;
  try {
    folder = c.dataFolder();
  } catch {
    folder = null; // the store is still guarded anywhere
  }
  const guardedTypes = c.guardedTypes(input.agent.type);
  // Every subagent is guarded unless agentGuard excepts its type (owner decision B3, lib/agentGuard.js); agent_id is only
  // sent inside a subagent, so a main session started with --agent is not.
  const AG = require('./lib/agentGuard.js');
  let policy = {};
  try {
    policy = AG.policyOf(c.config());
  } catch {
    policy = {}; // an unreadable config: the default, every subagent guarded
  }
  // The state file rule (lib/writeGuard.js) is always on (SAFETY-ALWAYS-ON-1, owner 14.12): guards.stateFiles false in
  // the config is ignored and doctor names it (lib/alwaysOn.js). The control file rule below is separate and on as well.
  const stateFiles = true;
  const agentGuard = { ...policy, subagent };
  // The queue's state files first, then the main tree's control files (lib/controlFiles.js, controlFiles.guard).
  const answer =
    WG.assessWrite({ agentType: input.agent.type, filePath: abs, folder, guardedTypes, agentGuard, enabled: stateFiles }) ??
    budgetLogAnswer(input.agent.type, abs, folder, guardedTypes, agentGuard, stateFiles) ??
    controlAnswer(input.agent.type, abs, guardedTypes, agentGuard, c);
  if (answer) return { decision: 'deny', reason: answer.reason, rule: answer.rule ?? 'state-file' };
  // V1 (P0-3, owner decision Q-U2): a subagent the agent guard leaves out (the default for the user's own subagents)
  // gets the main session's rules, never weaker ones: its direct write to a main tree control file asks as the main
  // session's does.
  if (subagent && !AG.isGuarded(input.agent.type, { queueTypes: new Set(['track', 'track-d', ...(guardedTypes ?? [])]), policy, subagent }) && c.mainAsk(input))
    return { answered: true };
  if (agentType !== 'track' && agentType !== 'track-d') return null;
  return { decision: null, warnFor: { abs, folder } };
}

/**
 * The main session's write of a main tree control file: "ask" (Claude Code's own dialog), or a deny in dontAsk and
 * bypassPermissions (lib/approvalAsk.js). approvals.ask false: nothing. Any error: nothing (the guard fails open).
 * Returns true when it answered.
 */
function mainSessionAsk(HK, input) {
  try {
    const WG = require('./lib/writeGuard.js');
    const file = WG.targetPath(input.tool.input);
    if (!file) return false;
    const KK = require('./lib/queueConfig.js');
    const k = KK.config();
    const AA = require('./lib/approvalAsk.js');
    if (!AA.setupOf(k).ask) return false;
    const abs = path.isAbsolute(file) ? file : path.resolve(input.cwd || process.cwd(), file);
    const finding = AA.controlWriteFinding({
      filePath: abs,
      mainTree: k.root,
      scriptsDir: path.dirname(fileURLToPath(import.meta.url)),
      configFile: KK.configFile(k.root),
    });
    if (!finding) return false;
    // Away mode (AUTO-2, lib/awayMode.js): the write is denied and queued as ask-<n> with the path and "proposed
    // write", never the content; the owner makes the write after the answer.
    const away = require('./lib/awayMode.js').hookAway({
      cfg: k,
      folder: KK.dataFolder(),
      finding,
      command: `${String(input.tool.name ?? 'Write')} ${abs} (proposed write)`,
      tool: 'Write',
      cwd: input.cwd || process.cwd(),
    });
    const answer = AA.forMode(finding, input.permissionMode, { away });
    let reason = `Write guard: ${answer.reason}`;
    // FL-9 (lib/guardLog.js askHint, guards.askRepeatHint): the Nth ask of the same write in this session gets one more
    // line with the smallest fix (the guard's setting, or queue a fix). It only adds text; the answer stays an ask.
    if (answer.decision === 'ask') {
      const GL = require('./lib/guardLog.js');
      const hint = GL.askHint({
        guard: 'write',
        rule: answer.rule,
        // The tool and the control file's name (CLAUDE.md, queue.config.json): a file name, never its content.
        shape: `${String(input.tool.name ?? '*').toLowerCase()} ${path.basename(abs)}`,
        session: input.session,
        cfg: k,
      });
      if (hint) reason = `${reason}\n${hint}`;
    }
    // NO-DIALOG-1 (lib/noDialog.js): approvals.dialog off (the default) turns the ask into a one-line deny.
    const word = answer.decision === 'ask' ? overrideWord(HK, input, answer.rule, () => k) : null;
    if (word === true) return true;
    const held = require('./lib/noDialog.js').held(answer.decision, reason, { cfg: k, rule: answer.rule, word });
    reply(held.decision === 'ask' ? HK.ask('PreToolUse', held.reason) : HK.deny('PreToolUse', held.reason));
    logDecision(answer.rule, held.decision, input);
    return true;
  } catch {
    return false; // error-ignored: the guard fails open and must never stop the main session by a bug of its own
  }
}

/**
 * The denial for a write to one of the main tree's control files (lib/controlFiles.js), or null. The plugin's own
 * scripts are the folder this hook lives in. Any error: null (the guard fails open).
 */
function budgetLogAnswer(agentType, abs, folder, guardedTypes, agentGuard, enabled) {
  // BATCH-S5 fix round 2 (review M1): the gate budget history (lib/gateBudget.js BUDGET_LOG) in the data folder, under the
  // state file rule's conditions (guards.stateFiles, the guarded agent types and agentGuard).
  if (!enabled || !folder) return null;
  const AG = require('./lib/agentGuard.js');
  const queueTypes = new Set(['track', 'track-d', ...(guardedTypes ?? [])]);
  if (!AG.isGuarded(agentType, { queueTypes, policy: agentGuard ?? AG.DEFAULTS, subagent: agentGuard?.subagent })) return null;
  const reason = require('./lib/gateBudget.js').budgetLogWriteReason({ filePath: abs, folder });
  return reason ? { reason, rule: 'state-file' } : null;
}

function controlAnswer(agentType, abs, guardedTypes, agentGuard, c = writeContext()) {
  try {
    const k = c.config();
    return require('./lib/controlFiles.js').assessControlWrite({
      agentType,
      filePath: abs,
      mainTree: k.root,
      scriptsDir: c.scriptsDir,
      configFile: c.configFile(k.root),
      guardedTypes,
      agentGuard,
      // Always on (SAFETY-ALWAYS-ON-1, owner 14.12): controlFiles.guard false in the config is ignored (lib/alwaysOn.js).
      enabled: true,
    });
  } catch {
    return null;
  }
}

/** The warnings not yet given to this agent for this file and kind (state per agent in WRITE_WARN_STATE). */
function trackWarnings(input, abs, folder) {
  const WW = require('./lib/writeWarn.js');
  const rel = WW.repoRelative(abs);
  if (!rel) return [];
  const TG = require('./lib/trackGuard.js');
  // The task: from the mission at the top of the agent's own transcript (the same rule as the time log).
  const K = require('./lib/queueConfig.js').config();
  let task = null;
  let helperPaths = [];
  let tasks = [];
  try {
    // HOOK-READ-1: the queue through the one cached hook read (lib/hookQueueRead.js). Missing or broken: null, the case
    // where the inline parse threw before, so nothing below runs: no task, no helper paths, only the test warnings.
    const HQ = require('./lib/hookQueueRead.js');
    const queue = HQ.queueOf(folder);
    if (!queue) throw new Error('queue.json could not be read');
    tasks = queue.tasks ?? [];
    // The custom helpers' agent files are protected like .claude/, as in merge-track.mjs.
    const HELP = require('./lib/queueHelpers.js');
    helperPaths = HELP.customPaths(HELP.helperSetup(K, queue));
    const tp = TG.subagentTranscript(input);
    const id = tp ? require('./lib/timeCost.js').trackFromText(TG.readHeader(tp)) : null;
    if (id) task = HQ.taskOf(queue, id, { rounds: true });
  } catch {
    task = null; // only the test warnings, which need no task
  }
  const ti = input.tool.input ?? {};
  let before = null;
  try {
    before = fs.readFileSync(abs, 'utf8');
  } catch {
    before = null; // a new file
  }
  const tool = String(input.tool.name ?? '');
  const after =
    typeof ti.content === 'string' ? ti.content : tool === 'Edit' || typeof ti.old_string === 'string' ? WW.afterEdit(before, ti) : null;
  const found = WW.assessTrackWrite({
    rel,
    task,
    before,
    after,
    protectedPaths: require('./lib/mergeGuard.js').withPaths(Array.isArray(K.protectedPaths) ? K.protectedPaths : undefined, helperPaths),
    migrations: K.migrations ?? null,
    dependencyFiles: K.dependencyFiles,
    testSetup: K.testWeakening ?? {},
    hotspots: require('./lib/hotspots.js').hotspotsOf(K),
    tasks,
    // V7, opt-in (lib/scopeNotes.js): a file outside the task's files and reads.
    driftWarn: require('./lib/scopeNotes.js').setupOf(K).driftWarn,
  });
  if (!found.length) return [];
  // Once per agent, file and kind: a track that edits the same file ten times reads the warning once.
  const dir = process.env.WRITE_WARN_STATE || path.join(os.tmpdir(), 'queue-write-warn');
  const file = path.join(dir, `${String(input.agent.id ?? 'unknown').replace(/[^\w.-]/g, '_')}.json`);
  let seen = [];
  try {
    seen = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    seen = [];
  }
  const fresh = found.filter((w) => !seen.includes(`${w.kind}:${rel}`));
  if (!fresh.length) return [];
  try {
    // Old state files of earlier agents go (older than 7 days, at most once a day; lib/stateSweep.js, never throws).
    require('./lib/stateSweep.js').sweepState(dir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...seen, ...fresh.map((w) => `${w.kind}:${rel}`)].slice(-500)));
  } catch {
    // error-ignored: without the state the warning may come again, which is harmless
  }
  return fresh.map((w) => w.text);
}

if (!AS_LIBRARY) main()
  // No process.exit here: stdout must be flushed before the process exits (the guard timer is unref'd).
  // HOOK-FAILCLOSED-1: an error while deciding is a deny (decideFailed); one in the soft warnings after it stays open.
  .catch((e) => {
    if (deciding) decideFailed(e);
  })
  // Decided (an answer or none): the budget timer may no longer answer.
  .finally(() => {
    answered = true;
    clearTimeout(guard);
    // HOOK-TIMEOUT: a run that decided nothing but was slow writes one guard-slow row with its run time. A run the
    // budget timer answered has its own row (rule timeout, `logged` set by the timer).
    if (!logged) {
      try {
        require('./lib/guardLog.js').recordSlow({ guard: 'write', ms: runMs(), input: seenInput });
      } catch {
        // error-ignored: the row is measurement only
      }
    }
  });
