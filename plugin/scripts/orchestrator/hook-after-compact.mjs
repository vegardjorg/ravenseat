#!/usr/bin/env node
// =============================================================
// hook-after-compact.mjs: SessionStart hook (matcher `compact`) that adds the queue state and a resume instruction
// back after the orchestrator session has been compacted. See docs/orchestration.md.
//
// Why: compaction is the default for the orchestrator session (hook-context.mjs proposes /compact at about 280k,
// every time; a new session is only an emergency measure). The summary loses details and drifts more with every compaction.
// This hook therefore adds the most fragile parts back as additionalContext, read from the source and not from the
// summary:
//   - the resume instruction: read the handover block, `queue.mjs orchestrator pulse`, take in delivered tracks,
//     `queue.mjs fill` and start what it lists, without waiting for the owner,
//   - the queue view from `queue.mjs show` (short view: active ones, startable and counts),
//   - open owner questions (queueLogic.questionOverview, the ones not resolved),
//   - number of unpushed commits: `git rev-list --count <remote>/<baseBranch>..<baseBranch>` in mainTree,
//   - how many compactions the session has behind it, and the mode (limits.autocompact, `queue.mjs compact auto|manual`),
//   - the handover block (HANDOVER-PRUNE-1, lib/queueHandover.js handoverBlock, at most 1,500 characters, right after
//     the resume instruction): handover.json's rules and notes with its age (a warning when it is older than the newest
//     merge or owner-log row) and the last round built from queue.json; unbound main sessions get the rules and notes,
//   - never the retired free-text note handover-ongoing.md (HANDOVER-LOG-RETIRE-1: handover.json and queue.json only),
//   - the "## Orchestrator rules" block of CLAUDE.queue.md, read at run time (one source; the skills are summarized away),
//   - the reviewer reports held until the last one of their round is in (REPORT-JOIN-1, lib/reportJoin.js heldNotice),
//   - once per session, the name of a skill over 20,000 characters that is not Ravenseat's (contextGuard.foreignSkillNotice).
// The text is built and trimmed (about 3k tokens) in lib/contextGuard.js (afterCompactText), with tests. TOKEN-17: the
// stop or drain state, the active tasks, the next decision and the owner's last messages are a core with room reserved
// first; the rules, the snapshot, the other questions and the queue view each have their own cap. The
// compaction forgets the quiet reminder records of this session only (ownerWait.forgetQuiet with the session id), and
// the decide line counts as given only when it fitted in the text.
//
// Automatic resume: an automatic compaction
// in the middle of a turn continues the turn by itself, so the instruction works at once. A SessionStart hook can NOT start
// a new turn after a manual /compact (initialUserMessage is read only at startup), so then the instruction applies to the
// reply to the first message.
//
// PreCompact (same file, hook_event_name = PreCompact): writes one fixed, general focus for the summary
// (contextGuard.COMPACT_FOCUS, about 330 tokens) to stdout for EVERY session, with no binding check: the user's own
// words, running work, done versus verified on which sha, and what is not committed, pushed or merged. Claude Code adds
// stdout from a PreCompact hook to the compaction instruction, also on automatic compaction. Nothing when the user
// typed /compact <focus> (custom_instructions not blank); the old compact.focus switch is retired. Static on purpose: live state
// comes back through SessionStart below, read from source. The hook NEVER blocks a compaction (exit 2 would stop it,
// and with a small autocompact window the session could then lock up). Registered in plugin/hooks/hooks.json.
//
// Once per compaction (COMPACT-HOOK-ONCE): the file is registered on two events, but they do different jobs. PreCompact
// runs BEFORE the summary and only shapes it (the static focus, no queue view, no time-log row, no cursor change, and it
// never starts `queue.mjs show`); SessionStart(compact) runs AFTER it and is the one run that injects the resume context
// and writes the compaction row. Claude Code's hook docs: PreCompact (matcher manual|auto) has no additionalContext
// output, and SessionStart with source `compact` is the event for context after a compaction.
//
// SessionStart only for the active orchestrator: the cursor <dataFolder>/orchestrator.json must be bound to this session (session_id =
// session_id), or this session made the newest orchestrator call and is bound here (contextGuard.afterCompactBinding,
// BIND-KEEP-1: after over 2 h idle the next queue command drops the id, and no message has bound it yet). Other sessions get no queue view (a queue track gets the U5 block below).
// If the orchestrator had gone into wind-down (the emergency brake at 350k), it is lifted for the session regardless of
// the number of compactions: compaction is the normal way out of wind-down, and queue.mjs next/start/fill must then work again.
//
// Time log: EVERY main session's compaction (not only the orchestrator's) appends one row to the time log
// (config().timeLog; QUEUE_TIME_LOG overrides): { time, event: "compact", scope: "session", session_id, orchestrator }
// (lib/timeLogRows.js), with orchestrator = this session is the bound one. Track compactions are logged by
// hook-track-context.mjs; a subagent's payload (agent_id, the parent's session_id) writes no session row (COMPACT-ROW-1). It also appends a `session` row (trigger compact) with the session's last cost reading the
// status line saved in <dataFolder>/session-cost.json (lib/eventRows.js), when there is one.
//
// U5 (lib/compactRestore.js): PreCompact also writes a 10-15 line snapshot of the session (git status --short, active
// runs in <dataFolder>/runs/, last 3 commits) to <dataFolder>/compact-snapshot.json, keyed by session and, inside a
// subagent (which shares the parent's session_id), by its agent id too; a subagent is never bound. SessionStart(compact) adds, for the
// bound orchestrator, the shell and git bullets (about 120 tokens), that snapshot (about 150) and the owner's last 5
// messages verbatim and redacted (at most about 250). A session that works on a queue task (RAVENSEAT_TASK_ID, or a
// linked worktree whose branch is a task's) gets the track block instead (id, owned files, acceptance, done command, git
// status, last 3 commits; about 200 tokens) and the same bullets. Every other session still gets nothing.
// COMPACT-INJECT-1: the track block names every owned file (no cut at 8), the files edited on the branch since the
// attempt's base_sha or head_start (at most 40, then "N more"; a git error leaves the owned list only), the mission
// prompt and handover.md paths, and the re-read rule. The orchestrator's text is not touched.
//
// CLEAR-WINDOW-1 (lib/clearWindow.js): the same file also runs on PostToolUse for the shell tools (matcher
// Bash|PowerShell). After a push of the base branch by a main session it records the push in
// <dataFolder>/clear-window.json and, when the session log is over 150 MB and nothing is active or in review, adds one
// line that offers /clear (a plugin cannot run /clear; the owner types it). SessionStart(clear) then injects the same
// resume text as after a compaction, only inside the window (the last push under 1 h ago, or an offer not used yet);
// the binding, the snapshot and the owner's last lines come from the session that pushed.
// CLEAR-WINDOW-2: the hooks.json filter is `git *`, so `git -C <path> push` and other option forms reach the push parser
// (clearWindow.isBasePush); the offer is a systemMessage the owner sees; a clear of the bound orchestrator re-binds
// orchestrator.json to the fresh session; the clear gets its own text and the git state taken now.
// CLEAR-WINDOW-3 (lib/clearHolder.js): only the session that holds the role continues after /clear. The same file runs on
// SessionEnd (reason `clear` only) and records the OLD session id; SessionStart(clear) continues only when that record
// names the cursor's session. A /clear in a second main session inside the window gets one hint line (systemMessage
// and context) and changes nothing. The push match is done here (`\bpush\b`, then isBasePush), so an env-prefixed or
// path-qualified git works once the hooks.json filter lets the shell call through.
//
// BASE-CONTEXT-1 (lib/sessionLogSize.js): one line a day when the context started large after a compaction, or when the
// session log is large. The SessionStart text carries only the session log line (the new period has no call to measure
// yet). The pulse prints either one to the model, and PostToolUse after `orchestrator pulse` gives it to the owner as a
// systemMessage, together with the clear window offer when the same call also pushed.
//
// Fails OPEN: any internal error gives no output and exit 0.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// CLEAR-WINDOW-1: stdin first, so a shell call without "push" (PostToolUse runs after every Bash and PowerShell call
// whose hook `if` filter lets it through) returns before any config or client module loads. Unreadable input: {}.
const RAW = await readIn().catch(() => ({}));
// CLEAR-WINDOW-3: the push match lives here, not only in the hooks.json `if` filter, so `GIT_DIR=x git push` and
// `/usr/bin/git push` reach the push parser (clearWindow.isBasePush) once the filter lets every shell call through.
// BASE-CONTEXT-1: `orchestrator pulse` passes too, for the line the pulse printed to the model only.
if (RAW?.hook_event_name === 'PostToolUse' && !/\bpush\b|\borchestrator\s+pulse\b/.test(String(RAW?.tool_input?.command ?? ''))) process.exit(0);
// CLEAR-WINDOW-3: SessionEnd matters only for a /clear (the record of which session cleared); every other end returns.
if (RAW?.hook_event_name === 'SessionEnd' && RAW?.reason !== 'clear') process.exit(0);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);
const { config, dataFolder, timeLog } = require('./lib/queueConfig.js');
// queueLogic and timeLogRows are only for the SessionStart run, so they are loaded there (main below): the PreCompact
// run of the same file stays a short process that writes the fixed focus and nothing else (COMPACT-HOOK-ONCE).
// CLEAR-WINDOW-1: contextGuard is loaded in main too, after the PostToolUse run (every shell call) has returned.
let KV;
let L;
let TL;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const K = config();
// Main tree (config().root is always mainTree, also from a worktree) and the data folder (QUEUE_FOLDER overrides).
const MAIN_TREE = K.root;
const QUEUE_FOLDER = dataFolder();
const CURSOR = path.join(QUEUE_FOLDER, 'orchestrator.json');
const QUEUE_FILE = path.join(QUEUE_FOLDER, 'queue.json');
// Same override as queue.mjs (QUEUE_GIT) for the git root, so the tests never read the real repo.
const GIT_ROOT = process.env.QUEUE_GIT ?? MAIN_TREE;

async function readIn() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return JSON.parse(s || '{}');
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/** Output from `queue.mjs show` (short view is the default), or a short error text. */
function queueShow() {
  try {
    return execFileSync(process.execPath, [path.join(HERE, 'queue.mjs'), 'show'], {
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      // QUEUE_HOOK: show keeps the update notice out of hook output (cli/update.mjs).
      env: { ...process.env, COLUMNS: '110', QUEUE_HOOK: '1' },
    });
  } catch {
    return '(ravenseat show failed; run it yourself)';
  }
}

/** Number of commits on baseBranch that are not pushed, or null if git does not answer. */
function unpushed() {
  try {
    const out = execFileSync(
      'git',
      ['-C', GIT_ROOT, 'rev-list', '--count', `${K.remote}/${K.baseBranch}..${K.baseBranch}`],
      {
        encoding: 'utf8',
        timeout: 5_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const n = Number(out.trim());
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * HANDOVER-PRUNE-1: the handover block (lib/queueHandover.js handoverBlock): handover.json's age, rules and notes, a
 * warning when it is older than the newest merge or owner-log row, and (round) the last round from queue.json. Without
 * a round (an unbound session) only when there are rules or notes, or a file that cannot be read: a warning line then
 * says so. '' on any other error (fails open).
 */
function handoverBlockFor({ queue, round, questions = [], unpushed: behind = null }) {
  try {
    const HO = require('./lib/queueHandover.js');
    const now = Date.now();
    const file = HO.readHandover(QUEUE_FOLDER, new Date(now));
    if (!round && !file?.broken && !(file && file.data.rules.length + file.data.notes.length)) return '';
    const r = round ? HO.lastRound(queue) : null;
    // The parse error can quote the file, so it is put on one line and cut.
    const warning = file?.broken
      ? `WARNING: the owner rules and notes are missing here: ${file.broken.why.replace(/\s+/g, ' ').slice(0, 400)}. Tell the owner.\n`
      : '';
    const block = HO.handoverBlock({
      max: HO.BLOCK_MAX - warning.length,
      data: file?.data ?? null,
      updatedMs: file?.updatedMs ?? null,
      round: r ? { ...r, questions, unpushed: behind } : null,
      ownerAt: HO.newestOwnerRow(readJson(path.join(QUEUE_FOLDER, 'owner-log.json'))),
      now,
      cli: require('./lib/projectRoot.js').cliCommand(),
    });
    // A file that cannot be read is given as empty data, so the block's last line would say there are none.
    return file?.broken ? warning + block.replace(/\nNo owner rules or notes\.$/, '') : block;
  } catch {
    return '';
  }
}

/**
 * Compactions in the transcript, counted incrementally with the same cache as hook-context.mjs
 * (<dataFolder>/compact-count.json, lib/trackGuard.js cachedCompactions), so only the new bytes are read. 0 on error.
 */
function compactions(filePath) {
  try {
    if (!filePath) return 0;
    return require('./lib/trackGuard.js').cachedCompactions(path.join(QUEUE_FOLDER, 'compact-count.json'), filePath).n;
  } catch {
    return 0;
  }
}

/** The session row with the last saved cost reading (lib/eventRows.js). Fail open. */
function logSessionCost({ sessionId, orchestrator }) {
  try {
    const ER = require('./lib/eventRows.js');
    const row = ER.sessionRowFromState(ER.readSessionState(path.join(QUEUE_FOLDER, ER.SESSION_FILE)), sessionId, {
      trigger: 'compact',
      orchestrator,
    });
    if (row) TL.appendRows(timeLog(), row);
  } catch {
    // error-ignored: measurement only
  }
}

async function main() {
  // The payload in the core's names (lib/clients/claude/hookInput.js, through the adapter).
  const HK = require('./lib/clients/index.js').clientFor().hooks;
  const input = HK.read(RAW);
  const sessionId = input.session ?? null;
  // CLEAR-WINDOW-1: after a shell call, the clear window offer when it pushed the base branch. Nothing else runs here.
  if (input.event === 'PostToolUse') {
    const line = /\borchestrator\s+pulse\b/.test(String(input.tool?.input?.command ?? '')) && !input.agent?.id
      ? require('./lib/sessionLogSize.js').ownerLine({ file: input.transcript, config: K, folder: QUEUE_FOLDER, session: sessionId })
      : null;
    const offer = afterPush(input);
    const answer = line ? { ...offer, ...HK.message([line, offer?.systemMessage].filter(Boolean).join('\n')) } : offer;
    if (answer) process.stdout.write(JSON.stringify(answer));
    return;
  }
  // CLEAR-WINDOW-3: SessionEnd(clear) names the OLD session id (the one that typed /clear); SessionStart(clear) checks it.
  if (input.event === 'SessionEnd') return afterClearEnd(input);
  KV = require('./lib/contextGuard.js');
  if (input.event === 'PreCompact') {
    // The fixed focus for the summary, for every session (always on: compact.focus is retired since SETTINGS-CUT-A2).
    // Never blocks (always exit 0).
    const text = KV.compactFocus({ customInstructions: input.customInstructions, on: true });
    if (text) process.stdout.write(text);
    // U5 (lib/compactRestore.js): a 10-15 line snapshot (git status, active runs, last commits) for this session, read
    // back below after the compaction, independent of the handover note. Fails open.
    // A subagent (a track) shares its parent's session_id, so its snapshot is keyed by its agent id too and never
    // overwrites the orchestrator's (V3, P0-6).
    require('./lib/compactRestore.js').takeSnapshot({
      folder: QUEUE_FOLDER,
      sessionId,
      agentId: input.agent?.id ?? null,
      cwd: process.env.QUEUE_GIT ?? input.cwd ?? MAIN_TREE,
    });
    return;
  }
  // The matcher in hooks.json is `compact`; the check here makes the hook safe also without a matcher. `source` is a
  // SessionStart field only, so the resume context comes from SessionStart(compact) alone: once per compaction.
  // CLEAR-WINDOW-1: source `clear` gets the same text, only inside the clear window (lib/clearWindow.js clearResume: the
  // last push under 1 h ago, or an offered window not used yet). The fresh session has a new id and an empty transcript,
  // so the binding, the snapshot and the owner's last lines come from the session that pushed. A track (a subagent,
  // RAVENSEAT_TASK_ID, or a linked worktree) never takes the window, and only a clear from the pushing session's project
  // cwd and transcripts folder does (clearResume); the window is used once.
  const clear = input.source === 'clear';
  if (!clear && input.source !== 'compact') return;
  let cursor = readJson(CURSOR);
  let resume = null;
  if (clear) {
    if (input.agent?.id || process.env.RAVENSEAT_TASK_ID) return;
    if (require('./lib/ownerWait.js').inTrackSession(input)) return;
    const CW = require('./lib/clearWindow.js');
    const CH = require('./lib/clearHolder.js');
    const now = Date.now();
    resume = CW.clearResume({
      record: CW.readState(QUEUE_FOLDER),
      cursor,
      now,
      cwd: input.cwd ?? null,
      session: sessionId,
      transcript: input.transcript ?? null,
    });
    const holder = CH.clearHolder({ cursor, ended: CH.readClearEnd(QUEUE_FOLDER), now, cwd: input.cwd ?? null });
    if (!resume || (!resume.bound && holder.allow && holder.holder)) {
      // FIXROUND-5M-CLAMP-1: allow the bound orchestrator to /clear and rebind cleanly whenever the queue is idle
      // (0 active, 0 in review), even if an unused push window from an earlier session is still on disk.
      const idle = CW.idleClearResume({ cursor, holder, queue: readJson(QUEUE_FILE) });
      if (idle) resume = idle;
      else if (!resume) return;
    } else if (!holder.allow) {
      // CLEAR-WINDOW-3: only the session that holds the role continues. The new session id is always new after a clear,
      // so the check uses the SessionEnd(clear) record of the old one (lib/clearHolder.js). Another session gets one hint
      // line and changes nothing: no window marked used, no orchestrator.json write.
      const hint = CH.holderHint({ holder: holder.holder, cli: require('./lib/projectRoot.js').cliCommand() });
      process.stdout.write(JSON.stringify({ ...HK.context('SessionStart', hint), ...HK.message(hint) }));
      return;
    }
    try {
      CH.consumeClearEnd(QUEUE_FOLDER);
    } catch {
      return; // error-ignored: a record that cannot be removed could let a later clear continue, so this one does not
    }
    if (!resume.idle) {
      try {
        CW.markUsed(QUEUE_FOLDER);
      } catch {
        return; // error-ignored: a window that cannot be marked used is not used, so a second clear cannot take it again
      }
    }
  }
  L = require('./lib/queueLogic.js');
  TL = require('./lib/timeLogRows.js');
  // A subagent track has the orchestrator's session_id plus its own agent id: never bound (V3, P0-6).
  // BIND-KEEP-1: the session that runs the queue is bound here when the marker lost its id (over 2 h idle, then a command).
  const binding = clear
    ? null
    : KV.afterCompactBinding({
        cursor,
        sessionId,
        agentId: input.agent?.id ?? null,
        isTrack: () => Boolean(process.env.RAVENSEAT_TASK_ID) || require('./lib/ownerWait.js').inTrackSession(input),
        readTail: () => require('./lib/trackGuard.js').readTail(input.transcript),
      });
  const bound = clear ? resume.bound : binding.bound;
  if (binding?.changed) {
    cursor = binding.cursor;
    try {
      require('./lib/store/fileBackend.js').writeText(CURSOR, JSON.stringify(cursor, null, 2) + '\n', { mkdir: false });
    } catch {
      // error-ignored: the resume text still comes; the next message binds the marker (hook-context.mjs)
    }
  }
  // CLEAR-WINDOW-2 (H3): a clear of the bound orchestrator re-binds the cursor to the fresh session at once, so it is the
  // orchestrator now and not only after the next pulse. A failed write leaves the old binding (the next pulse takes over).
  let rebound = false;
  if (clear) {
    ({ cursor, rebound } = KV.applyClearRebind({
      cursor,
      bound,
      from: resume.session,
      to: sessionId,
      write: (c) => require('./lib/store/fileBackend.js').writeText(CURSOR, JSON.stringify(c, null, 2) + '\n', { mkdir: false }),
    }));
  }
  // The session the cursor holds: after a clear the fresh one once re-bound (else the one that pushed), else this one.
  const boundSession = clear && !rebound ? resume.session : sessionId;
  const from = clear ? { ...input, session: resume.session, transcript: resume.transcript } : input;
  // One compaction row for every main session (a clear is no compaction). Fail open: the log is for measurement only.
  // COMPACT-ROW-1: a subagent (a track) shares its parent's session_id; its payload carries an agent id, and its
  // compaction is logged by hook-track-context.mjs (scope track), so it writes neither the session row nor the cost row.
  if (!clear && !input.agent?.id) {
    try {
      TL.appendRows(timeLog(), TL.sessionCompactRow({ sessionId, orchestrator: bound }));
    } catch {
      // error-ignored: the re-injection below is what matters
    }
    logSessionCost({ sessionId, orchestrator: bound });
  }
  if (!bound) {
    // HOST-REV-1: a helper Ravenseat started itself is no track and not the owner's session: neither block is for it.
    if (require('./lib/ownerWait.js').isHelperRun()) return;
    // U5: a queue track (a session in a worktree whose branch, or RAVENSEAT_TASK_ID, is a queue task) gets its own block.
    const track = trackRestore(input);
    if (track) process.stdout.write(JSON.stringify(HK.context('SessionStart', track)));
    // HANDOVER-PRUNE-1: unbound means no queue state, but the owner's rules and notes still show (a main session only;
    // a subagent shares the session id and never gets them).
    else if (!input.agent?.id) {
      const block = handoverBlockFor({ queue: null, round: false });
      if (block)
        process.stdout.write(
          JSON.stringify(HK.context('SessionStart', `[hook-after-compact] Not the bound orchestrator, so no queue state here.\n${block}`)),
        );
    }
    return;
  }

  const revoke = KV.withoutWindDown(cursor, boundSession);
  if (revoke.changed) {
    try {
      require('./lib/store/fileBackend.js').writeText(CURSOR, JSON.stringify(revoke.cursor, null, 2) + '\n', { mkdir: false });
    } catch {
      // error-ignored: the wind-down then remains; queue.mjs orchestrator pulse --session resets it
    }
  }

  // TOKEN-17: only this session's quiet records go (the hook's and the cursor's key for this session id); another
  // session that shares the data folder keeps its own, so it is not reminded again by this compaction.
  try { require('./lib/ownerWait.js').forgetQuiet(QUEUE_FOLDER, { session: boundSession }); } catch { /* error-ignored: OQ-QUIET, the next pulse then stays quiet on an unchanged set */ }
  try { require('./lib/pulseSaid.js').forget(QUEUE_FOLDER); } catch { /* error-ignored: TOKEN-5, the shown lines then come back after 60 min */ }
  const queue = readJson(QUEUE_FILE);
  // A checkpoint whose stage is not done yet (PG-4) is not an open question for the owner yet.
  const question = queue ? L.questionOverview(queue).filter((r) => !r.resolved && !r.hidden) : [];
  // The owner reminder (REMIND-HOOK): the same decide-list line as hook-context.mjs, from one lib function (REMIND-LIB).
  const at = Date.now();
  const reminder = K.ownerQuestions?.reminder;
  const decide = (() => {
    try {
      const OW = require('./lib/ownerWait.js');
      if (reminder === 'off' || OW.inTrackSession(input)) return null;
      return OW.decideLine(queue, { reminder, now: at });
    } catch {
      return null; // error-ignored: a reminder only, the hook fails open
    }
  })();
  const behind = unpushed();
  // OUTPUT-REPEAT-1: a large skill that is not Ravenseat's, named once per session (after /clear nothing is carried along).
  const skill = clear ? null : KV.foreignSkillNotice({ transcript: input.transcript, sessionId, folder: QUEUE_FOLDER });
  const text = KV.afterCompactText({
    show: queueShow(),
    focusOrder: queue?.focus?.order,
    skill: skill?.text,
    // REPORT-JOIN-1: reviewer reports held until the last one of their round is in; '' when none (never throws).
    held: heldReports(queue),
    question,
    unpushed: behind,
    // HANDOVER-PRUNE-1: rules, notes and the last round from queue.json, at most 1,500 characters, reserved in the core.
    handover: handoverBlockFor({ queue, round: true, questions: question.map((q) => String(q.sp)), unpushed: behind }),
    base: K.baseBranch,
    compactions: compactions(input.transcript),
    windDownRevoked: revoke.changed,
    mode: KV.compactMode(queue),
    g: KV.limits(process.env),
    // The "## Orchestrator rules" block, read now from its one source: the project's CLAUDE.queue.md (the file its
    // CLAUDE.md imports), else the plugin's own copy. Bound orchestrator only (the return above).
    ownerQuestions: K.ownerQuestions,
    // IN-18: the queue-wide drain, one line (null when not drained). Bound orchestrator only (the return above).
    drain: queue ? L.drainLine(queue) : null,
    rules: KV.readOrchestratorRules([
      // The root or the opt-in .ravenseat/ folder (IN-5): projectRoot.configHome decides.
      require('./lib/projectRoot.js').configHome(MAIN_TREE).rulesFile,
      path.join(HERE, '..', '..', 'CLAUDE.queue.md'),
    ]),
    // TOKEN-17: the core parts (active tasks, the next decision, the owner's last messages, the away rule) are kept
    // apart, so afterCompactText reserves their room first and a long rule block or question list never cuts them.
    active: KV.activeTasks(queue),
    decide,
    owner: ownerRestore(from),
    away: awayRule(),
    // V3 (P0-5): inside the capped text, before the queue view, so Claude Code's 10,000-character limit never cuts them.
    // CLEAR-WINDOW-2 (M2): after a clear the state now, not the pushing session's older PreCompact snapshot.
    restore: clear ? clearRestore(input) : orchestratorRestore(from),
    clear,
    idle: Boolean(resume?.idle),
  });
  // BASE-CONTEXT-1: the session log line only; the start line is the pulse's (lib/sessionLogSize.js).
  // SESSION-SIZE-WARN-1, M4 (review 18.12): the advice goes to the owner as a systemMessage too (as CLEAR-WINDOW-2
  // does), since the auto mode text tells the model to say nothing about the context size; the once-a-day record is then
  // spent on a line the owner really saw.
  const sizeWarning = (() => {
    try {
      const SLS = require('./lib/sessionLogSize.js');
      const file = SLS.transcriptFor({ transcript: input.transcript });
      return file ? SLS.warnOnce({ file, config: K, folder: QUEUE_FOLDER, session: sessionId, start: false }) : null;
    } catch {
      return null; // error-ignored: advice only
    }
  })();
  const brief = sizeWarning ? `${text}\n\n${sizeWarning}` : text;
  process.stdout.write(JSON.stringify({ ...HK.context('SessionStart', brief), ...(sizeWarning ? HK.message(sizeWarning) : {}) }));
  skill?.save();
  // TOKEN-17: the reminder counts as given only when it fitted; then the next unchanged turn in hook-context.mjs, which
  // uses the same session key (ownerWait.hookQuietSession), does not repeat it. Reminder "full" gives it every turn.
  if (decide && text.includes(decide)) {
    try {
      const OW = require('./lib/ownerWait.js');
      OW.decideLine(queue, { reminder, now: at, quiet: { folder: QUEUE_FOLDER, session: OW.hookQuietSession(sessionId) } });
    } catch {
      // error-ignored: the next turn then gives the line once more
    }
  }
}

/** REPORT-JOIN-1 (lib/reportJoin.js): the held reviewer reports named in one text, '' when none is held. Fails open. */
function heldReports(queue) {
  try {
    const RJ = require('./lib/reportJoin.js');
    return RJ.heldNotice(RJ.liveOf(QUEUE_FOLDER, queue));
  } catch {
    return ''; // error-ignored: a notice only
  }
}

/**
 * CLEAR-WINDOW-1 (lib/clearWindow.js), PostToolUse on the shell tools: after a push of the base branch by a main
 * session, record the push (the clear window's start) and, when the session log is over 150 MB and nothing is active or
 * in review, end the push output with the one line that offers /clear. Only an offer: the owner types /clear. A subagent
 * (a track never pushes) and every other shell call return at once. Returns the hook answer or null. Fails open.
 */
function afterPush(input) {
  try {
    if (input.agent?.id) return null;
    const command = input.tool?.input?.command;
    if (typeof command !== 'string' || !/\bpush\b/.test(command)) return null;
    let bytes = null;
    try {
      bytes = input.transcript ? fs.statSync(input.transcript).size : null;
    } catch {
      bytes = null; // error-ignored: no size, no offer
    }
    // CLEAR-WINDOW-2: every push form (git -C <path> push too; the hooks.json filter is `git *`) is decided here, and
    // the offer goes to the owner as a systemMessage as well as to the model.
    return require('./lib/contextGuard.js').afterPushClearWindow({
      command,
      output: input.tool?.response,
      base: K.baseBranch,
      session: input.session ?? null,
      transcript: input.transcript ?? null,
      cwd: input.cwd ?? null,
      bytes,
      queue: readJson(QUEUE_FILE),
      folder: QUEUE_FOLDER,
    });
  } catch {
    return null; // error-ignored: an offer only, the hook fails open
  }
}

/**
 * CLEAR-WINDOW-3 (lib/clearHolder.js), SessionEnd with reason `clear`: record which session typed /clear (the old id),
 * so the SessionStart(clear) right after can tell the holder's own clear from a clear in a second main session. A
 * subagent or a track never records. Fails open (no record: the clear then gets the hint, never the role).
 */
function afterClearEnd(input) {
  try {
    if (input.reason !== 'clear' || input.agent?.id || process.env.RAVENSEAT_TASK_ID) return;
    require('./lib/clearHolder.js').recordClearEnd(QUEUE_FOLDER, { session: input.session ?? null, cwd: input.cwd ?? null });
  } catch {
    // error-ignored: without the record the next clear is treated as another session's (the safe side)
  }
}

/** U5 (lib/compactRestore.js) for the bound orchestrator: the owner's last messages verbatim (redacted); '' on any error. */
function ownerRestore(input) {
  try {
    return require('./lib/compactRestore.js').ownerBlockFromFile(input.transcript, { client: require('./lib/clients/index.js').clientFor() }) || '';
  } catch {
    return '';
  }
}

/**
 * U5 (lib/compactRestore.js) for the bound orchestrator: the shell and git bullets and the PreCompact snapshot. Each
 * part bounded; '' on any error.
 */
function orchestratorRestore(input) {
  try {
    const CR = require('./lib/compactRestore.js');
    return [CR.SHELL_GIT_BLOCK, CR.readSnapshot(QUEUE_FOLDER, input.session)].filter(Boolean).join('\n\n');
  } catch {
    return '';
  }
}

/**
 * CLEAR-WINDOW-2 (M2) for the bound orchestrator after /clear: the shell and git bullets and the git state and active
 * runs taken now (the PreCompact snapshot is from before the push). '' on any error.
 */
function clearRestore(input) {
  try {
    const CR = require('./lib/compactRestore.js');
    const facts = CR.gitFacts(process.env.QUEUE_GIT ?? input.cwd ?? MAIN_TREE);
    const lines = CR.snapshotLines({ ...facts, runs: CR.activeRuns(QUEUE_FOLDER), at: new Date().toISOString() });
    lines[0] = String(lines[0]).replace('Snapshot before the compaction', 'State at the clear');
    return [CR.SHELL_GIT_BLOCK, lines.join('\n')].join('\n\n');
  } catch {
    return '';
  }
}

/** U5: the track block and the shell and git bullets for a session that works on a queue task, or null. Never throws. */
function trackRestore(input) {
  try {
    const OW = require('./lib/ownerWait.js');
    if (!process.env.RAVENSEAT_TASK_ID && !OW.inTrackSession(input)) return null;
    const CR = require('./lib/compactRestore.js');
    const cwd = input.cwd ?? process.cwd();
    const facts = CR.gitFacts(cwd);
    const task = CR.trackTaskFor(readJson(QUEUE_FILE), { branch: facts.branch });
    if (!task) return null;
    // COMPACT-INJECT-1: the block's own owned line stops at 8; this one names every owned file, the files edited on the
    // branch, the mission and handover paths and the re-read rule. The short block is built without the owned files
    // (its 900-character cap then never cuts what follows), and its "none" line is swapped for the full list.
    const block = CR.trackBlock({ ...task, owned_files: [] }, facts);
    const files = trackFileLines(task, { edited: editedFiles(cwd, trackBase(task)) });
    // M3 (review 18.12): swapped by position (a `$` in a path is never a replacement pattern) and capped at 9,500
    // characters with the tail (acceptance, done, git status, the shell block) kept (lib/compactRestore.js).
    return CR.trackRestoreText({ block, files, shell: CR.SHELL_GIT_BLOCK });
  } catch {
    return null;
  }
}

/** COMPACT-INJECT-1: at most this many edited files are named; the rest is one "N more". */
const EDITED_MAX = 40;
const SHA = /^[0-9a-f]{7,64}$/i;

/** The sha the track started from: the current attempt's base_sha, else head_start; null when neither is a sha. */
function trackBase(task) {
  try {
    const at = require('./lib/logic/attempt.js').current(task)?.base_sha;
    const base = typeof at === 'string' && SHA.test(at) ? at : task?.head_start;
    return typeof base === 'string' && SHA.test(base) ? base : null;
  } catch {
    return null;
  }
}

/**
 * The files changed on the branch since `base` (`git diff --name-only <base>`, so the commits and the uncommitted
 * edits of tracked files), or null when there is no base or git does not answer (fails closed to the owned list).
 */
function editedFiles(cwd, base) {
  if (!base) return null;
  try {
    const out = execFileSync('git', ['-C', cwd, 'diff', '--name-only', '-z', base, '--'], {
      encoding: 'utf8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    // -z: NUL-separated and unquoted, so a path with a space or a non-ASCII letter keeps its real name (HF-6).
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/**
 * COMPACT-INJECT-1: the track's file lines after a compaction. Every owned file, the edited files (at most EDITED_MAX,
 * then "N more"; a note when git did not answer), the mission prompt and handover.md paths from the task's scratchpad,
 * and the re-read rule of the readHint duplicate-read guard.
 * @param {object} task the queue task
 * @param {{ edited: string[]|null }} o edited = editedFiles(), null when unknown
 */
function trackFileLines(task, { edited }) {
  const owned = (Array.isArray(task?.owned_files) ? task.owned_files : []).filter((v) => typeof v === 'string' && v.trim());
  const lines = [`- Owned files (${owned.length}): ${owned.length ? owned.join(', ') : 'none'}`];
  if (edited == null) lines.push('- Edited on the branch: unknown (git did not answer); work from the owned files above');
  else if (!edited.length) lines.push('- Edited on the branch: none yet');
  else {
    const shown = edited.slice(0, EDITED_MAX).join(', ');
    const rest = edited.length > EDITED_MAX ? ` +${edited.length - EDITED_MAX} more` : '';
    lines.push(`- Edited on the branch (${edited.length}): ${shown}${rest}`);
  }
  const scratch = typeof task?.scratchpad === 'string' && task.scratchpad.trim() ? task.scratchpad.trim() : null;
  const id = String(task?.id ?? '');
  // SCRATCH-OUT-TEMP: a task in the default scratchpad has its own folder under the temp work root (lib/scratchRoots.js).
  const work = scratch && (require('./lib/scratchRoots.js').workRootFor(scratch, { folder: QUEUE_FOLDER, gitRoot: GIT_ROOT, make: false }) ?? scratch);
  lines.push(
    scratch
      ? `- Mission: ${path.join(scratch, `prompt-${id}.md`)}; handover: ${path.join(work, id, 'handover.md')}`
      : `- Mission: prompt-${id}.md in the scratchpad; handover: <scratchpad>/${id}/handover.md`,
  );
  lines.push('- Files you read before the compaction: re-read only what you will change (the readHint guard counts repeat reads).');
  return lines.join('\n');
}

/**
 * AUTO-2 (lib/awayMode.js): while the owner is away, or asks are still queued, the rule for a queued deny survives the
 * compaction (the skill that says it is summarized away). Empty at home with nothing queued. Never throws.
 */
function awayRule() {
  try {
    const s = require('./lib/awayMode.js').summary(K, require('./lib/queueConfig.js').dataFolder());
    if (!s.on && !s.open) return '';
    const rule =
      'A guard deny that says "Queued for the owner as ask-<n>" is final for that line: work on ' +
      'with everything else and name the ask in your summary; never retry the denied line another way, never answer an ' +
      'ask-<n> yourself and never run away apply (the owner does, after /ravenseat:decide).';
    // cicd-RV15: the state text (it can hold a long read error) is cut first, so the cap (AFTER_COMPACT_CAPS.away) never
    // cuts the rule itself.
    const room = Math.max(0, KV.AFTER_COMPACT_CAPS.away - rule.length - 'Away mode: . '.length);
    const state = String(s.text ?? '');
    return `Away mode: ${state.length > room ? `${state.slice(0, Math.max(0, room - 1))}…` : state}. ${rule}`;
  } catch {
    return '';
  }
}

main().catch(() => process.exit(0));
