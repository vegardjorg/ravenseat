#!/usr/bin/env node
// =============================================================
// hook-track-context.mjs: PostToolUse hook, context guard for the queue's track agents. See docs/orchestration.md.
//
// Why: a large part of the track cost accrues when the track context is large, and "deliver PARTIAL at about 300k" was
// only a rule in the mission. hook-context.mjs (UserPromptSubmit) only covers the main sessions; subagents get no
// user messages, so the guard has to sit on the tool calls.
//
// How it works:
//   - Does something only when the hook input has `agent_type` equal to `track` or `track-d` (the field exists only when
//     the hook fires inside a subagent; in the main session it is missing, and the hook exits at once).
//   - Reads the last `usage` in the SUBAGENT's transcript (lib/trackGuard.js, same reading as hook-context.mjs).
//   - Tracks may compact (autoCompactWindow 300k applies to them too, so they compact at about 267k). The PARTIAL
//     message (finish the step, commit, write handover.md and deliver PARTIAL) comes at the SECOND compaction in the
//     transcript (`compact_boundary`), or at the hard limit 280k (TRACK_CONTEXT_WARNING overrides; it only triggers when
//     the window is raised), whichever happens first. After the FIRST compaction one short reminder comes (check the
//     mission path, the branch and what is committed). The rules live in lib/contextGuard.js (assessTrackContext), with
//     tests. The compactions are counted incrementally: the state file remembers the byte position and the count, so
//     each call reads only what is new in the transcript.
//     Once per message per agent: the state lives in <Temp>/queue-track-context-guard/<agent_id>.json (override the
//     folder with TRACK_CONTEXT_STATE).
//   - Each NEW compaction (the count in the state file rises) is logged once in the time log as
//     { time, event: "compact", scope: "track", agent_id, agent_type, track, compactions } (lib/timeLogRows.js), after
//     the state file is written, so a compaction is never logged twice. Once the PARTIAL message is said the transcript
//     is no longer counted, so later compactions of that agent are not logged.
//   - The PARTIAL trigger is logged as one line in the time log (config().timeLog, event "contextGuard", with
//     `compactions` and `cause`; QUEUE_TIME_LOG overrides the file, as in hook-time.mjs). The reminder is not logged.
//   - Soft checkpoint (CTX-SOFT-1), OFF by default: when switched on (suggested trackContext.softK 150 and softTurns 80
//     in queue.config.json), at that context (thousand tokens) or that many model turns, whichever comes first, ONE
//     reminder to commit what works, write handover.md and either finish (when the rest is short) or deliver PARTIAL
//     with the rest as a continuation. Never a stop, never after PARTIAL; the hard limit above is unchanged. 0 switches
//     a trigger off (both 0, the default = off); TRACK_SOFT_CONTEXT (tokens) and TRACK_SOFT_TURNS win; partialK 0
//     switches it off too unless it has its own setting. The turns (one per message id) are counted in the same
//     incremental pass as the compactions (state file: compact.turns / compact.last; older state files count from
//     their position on; a shrunk file starts both over). Marker "soft" in the state file; one time log row with event
//     "softCheckpoint" (context, turns, cause, threshold) when it fires, to measure its effect. Rules and the
//     measurement: lib/contextGuard.js assessSoftCheckpoint.
//   - At about 200k (TRACK_REPORT_WARNING overrides) one reminder comes that the long content belongs in track-result.md and the
//     reply under the report cap (readHint.js, assessReportHint). The marker "report" in the same state file prevents
//     repetition; the reminder is not logged in the time log.
//   - A Bash/PowerShell result over about 15,000 characters (TRACK_BASH_WARNING overrides) gives a soft output hint
//     (| head, grep -m, sed -n 'a,bp'; readHint.js, assessBashHint). At most BASH_HINT_MAX per agent: each hint
//     adds the marker "bash" to the state file. Does not need the transcript. The effect is measured with context-measure.mjs.
//   - A successful Write/Edit/MultiEdit/NotebookEdit bumps the agent's edit count for the loop line (lib/loopHint.js;
//     hook-tool-trouble.mjs gives the line). Nothing is printed for it; loopHint.enabled false turns the count off.
//   - Polling hint (TOKEN-POLL-HINT): a background test start with a redirect to a file records that file, and the 4th
//     check of the same test log or job output inside 60 s from the first gives ONE line (lib/pollGuard.js pollStep):
//     wait for the completion notice or continue independent work. Never a deny or a delay; any other message wins.
//     Stored as `poll` in the same state file and the same single write; other calls write nothing for it.
//     TRACK_POLL_NOW (milliseconds) replaces the clock in tests.
//   - A cost threshold per class is NOT included: the class (K/U, D/D+) cannot be read from the agent type without guessing
//     (track = K or U, track-d = D or D+).
// Fails OPEN: any internal error gives no output and exit 0.
// Not async: tested 2026-11-01 (Claude Code 2.1.286), an `async: true` PostToolUse hook that fires inside a subagent
// delivers its additionalContext to the MAIN session, not to the subagent, so the track would never see the PARTIAL
// message. A synchronous hook reaches the subagent. The cost per call is the Node start (the fast exit below).
// hooks.json runs it in exec form (command node + args, no shell), so Windows does not start Git Bash first; tested
// 2026-11-01 (Claude Code 2.1.316), the exec-form hook's additionalContext reaches the subagent too.
// Smoke test: echo '{"agent_type":"track","agent_id":"x","transcript_path":"<file>"}' | node scripts/orchestrator/hook-track-context.mjs
// =============================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Fast exit: this hook runs on EVERY tool call in every session, and only queue tracks need it. The input is read
// first and the hook stops before the queue's own modules (and before queueActive, which looks for the project root) unless
// agent_type is a track (track/track-d, or ravenseat:track/ravenseat:track-d in a plugin install; trackGuard.CONTEXT_TYPES). A main
// session then pays only for the Node start and reading stdin: the plain prefilter below exits before any require.
let rawInput = '';
for await (const chunk of process.stdin) rawInput += chunk;
let firstInput;
try {
  firstInput = JSON.parse(rawInput || '{}');
} catch {
  process.exit(0); // unreadable input: fail open
}
// Plain prefilter, before any require: every client's payload names the subagent type `agent_type` (claude, codex;
// antigravity has none), and a track is `track`/`track-d`, bare or behind one plugin prefix (`ravenseat:track`). Wider
// than the exact check below (any prefix), so it never drops a real track; everything else exits here with no module
// loaded. Measured in the HOOK-FAST-1 report.
const rawType = firstInput && typeof firstInput === 'object' ? firstInput.agent_type : undefined;
if (typeof rawType !== 'string' || !/^(?:[^:]+:)?track(?:-d)?$/.test(rawType)) process.exit(0);
const require = createRequire(import.meta.url);
// The payload in the core's names and the hook answers (lib/clients/claude/hookInput.js; the registry and the adapter
// load nothing else for it, so the fast exit stays cheap).
const HK = require('./lib/clients/index.js').clientFor().hooks;
if (!/^track(?:-d)?$/.test(String(require('./lib/productNames.js').bareAgentType(HK.read(firstInput)?.agent.type) ?? ''))) process.exit(0);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);
const V = require('./lib/trackGuard.js');
const KV = require('./lib/contextGuard.js');
const H = require('./readHint.js');
const { config, dataFolder, timeLog } = require('./lib/queueConfig.js');

const guard = setTimeout(() => process.exit(0), 8000);
guard.unref();

// Hard limit: only triggers when autoCompactWindow is raised above it. TRACK_CONTEXT_WARNING wins, then
// trackContext.partialK (0 = no PARTIAL at all; lib/contextGuard.js trackPartial). An unreadable config: the default.
let PARTIAL = { off: false, hardLimit: KV.TRACK_HARD_LIMIT };
try {
  PARTIAL = KV.trackPartial(process.env, config());
} catch {
  PARTIAL = KV.trackPartial(process.env, {});
}
const THRESHOLD = PARTIAL.hardLimit;
// Soft checkpoint (one reminder, lib/contextGuard.js trackSoft): trackContext.softK / softTurns, the TRACK_SOFT_*
// variables win. An unreadable config: the defaults (off).
let SOFT;
try {
  SOFT = KV.trackSoft(process.env, config());
} catch {
  SOFT = KV.trackSoft(process.env, {});
}
const REPORT_THRESHOLD = Number(process.env.TRACK_REPORT_WARNING) || H.REPORT_THRESHOLD;
const REPORT_KEY = 'report'; // marker in the triggered list for the report reminder
const BASH_THRESHOLD = Number(process.env.TRACK_BASH_WARNING) || H.BASH_THRESHOLD;
const BASH_KEY = 'bash'; // one marker per output hint given
// The tools the polling hint looks at (lib/pollGuard.js HINT_TOOLS); the cheap test before pollGuard is loaded.
const POLL_TOOLS = /^(?:Read|Grep|Bash|PowerShell|TaskOutput|BashOutput)$/;
/** The largest stored poll state (JSON characters) written back unchanged; a cleaned one is far smaller. */
const POLL_STATE_MAX = 4096;
const STATE =
  process.env.TRACK_CONTEXT_STATE || path.join(os.tmpdir(), 'queue-track-context-guard');

/** The hook input, already read and parsed at the top (the fast exit). */
async function readIn() {
  return HK.read(firstInput);
}

const stateFile = (id) => path.join(STATE, `${String(id).replace(/[^\w.-]/g, '_')}.json`);

function readState(id) {
  const empty = { pos: 0, n: 0, turns: 0, last: null };
  try {
    const o = JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));
    const c = o.compact;
    return {
      triggered: Array.isArray(o.triggered) ? o.triggered : [],
      // The polling hint's state, kept as stored (lib/pollGuard.js cleanPoll checks it); never read by the checks above.
      poll: o.poll && typeof o.poll === 'object' ? o.poll : null,
      // State files from before the soft checkpoint have no turns/last: the turns then count from that position on.
      compact:
        c && Number.isFinite(c.pos) && Number.isFinite(c.n)
          ? {
              pos: c.pos,
              n: c.n,
              turns: Number.isFinite(c.turns) ? c.turns : 0,
              last: typeof c.last === 'string' ? c.last : null,
            }
          : empty,
    };
  } catch {
    return { triggered: [], compact: empty, poll: null };
  }
}

/**
 * The number of compactions and model turns in the transcript, counted incrementally from the previous position in ONE
 * pass (whole lines only; lib/trackGuard.js countCompactionsFrom, shared with hook-context.mjs; the turns through its
 * count callback, lib/contextGuard.js countTurns). If the file has shrunk, counting starts over.
 */
function countCompactions(tp, compact) {
  let turns = compact.turns;
  let last = compact.last;
  const r = V.countCompactionsFrom(tp, compact, {
    // The size is read once on the open file, before any text is counted. When the file shrank (a new file under the
    // same name; countCompactionsFrom then reads it from the start) the turn count AND the last message id start over,
    // so the first turn of the new file is never taken for the rest of an old one.
    fsImpl: {
      openSync: fs.openSync,
      readSync: fs.readSync,
      closeSync: fs.closeSync,
      fstatSync: (fd) => {
        const st = fs.fstatSync(fd);
        if (st.size < compact.pos) {
          turns = 0;
          last = null;
        }
        return st;
      },
    },
    count: (text) => {
      const t = KV.countTurns(text, last);
      turns += t.n;
      last = t.last;
      return KV.countCompactions(text);
    },
  });
  return { pos: r.pos, n: r.n, turns, last };
}

/**
 * One row in the time log (config().timeLog, through the monthly rotation of lib/timeLogArchive.js, owner decision B5),
 * with the active wave and the task from the mission. Never throws: the log is only for measurement.
 */
function appendTimeLogRow(input, tp, fields) {
  try {
    let wave = 'unknown';
    try {
      wave =
        fs
          .readFileSync(path.join(dataFolder(), 'wave-active'), 'utf8')
          .split(/\r?\n/)[0]
          .trim() || wave;
    } catch {
      // no active wave set
    }
    let track = null;
    try {
      track = require('./lib/timeCost.js').trackFromText(V.readHeader(tp));
    } catch {
      track = null;
    }
    require('./lib/timeLogArchive.js').appendText(
      timeLog(),
      JSON.stringify({
        time: new Date().toISOString(),
        wave,
        track: track ?? String(input.agent.id).slice(0, 12),
        ...fields,
      }) + '\n',
    );
  } catch {
    // error-ignored: the log is only for measurement; the message to the agent is what matters
  }
}

async function main() {
  const input = await readIn();
  const agentType = require('./lib/projectRoot.js').bareAgentType(input.agent.type); // "ravenseat:track" (plugin) -> "track"
  if (!agentType || !V.CONTEXT_TYPES.has(agentType) || !input.agent.id) return; // main session: no effect
  // A successful edit counts toward the loop line (lib/loopHint.js) and the tool-trouble card (lib/toolTrouble.js,
  // GitHub #10: a red-gate fix loop edits between failures). Counted whether or not loopHint is on, since the card
  // needs it either way. One small file per agent.
  try {
    const LH = require('./lib/loopHint.js');
    if (LH.isEdit(input.tool.name)) LH.noteEdit(input.agent.id);
  } catch {
    // error-ignored: a lost edit count only delays the loop line
  }
  const state = readState(input.agent.id);
  const triggered = state.triggered;
  let compact = state.compact;
  const reportSaid = triggered.includes(REPORT_KEY);
  // Output hint for large Bash/PowerShell results (readHint.js). Reads only the hook input.
  const bashHint = H.assessBashHint({
    agentType,
    tool: input.tool.name,
    command: input.tool.input?.command,
    length: H.outputLength(input.tool.response),
    given: triggered.filter((x) => x === BASH_KEY).length,
    threshold: BASH_THRESHOLD,
  });
  // Polling hint (lib/pollGuard.js pollStep): only a recognized check of a test log or job output, or a background
  // test start with a redirected log, changes `poll`. The tool name is tested first; every other call loads nothing
  // and writes nothing for it. A broken poll state or an error here leaves the other checks as they were.
  let pollNext = null;
  if (POLL_TOOLS.test(String(input.tool.name ?? ''))) {
    try {
      pollNext = require('./lib/pollGuard.js').pollStep({
        agentType,
        name: input.tool.name,
        input: input.tool.input,
        cwd: input.cwd ?? null,
        poll: state.poll,
        now: Number(process.env.TRACK_POLL_NOW) || Date.now(),
      });
    } catch {
      pollNext = null; // error-ignored: no hint is the safe side
    }
  }
  let answer = null;
  let softHint = null;
  let reportHint = null;
  let context = null;
  let tp = null;
  // Everything about the context has been said (PARTIAL and the report reminder): skip reading the transcript.
  if (!(KV.partialSaid(triggered) && reportSaid)) {
    tp = V.subagentTranscript(input);
    if (tp) {
      context = V.lastContextFromFile(tp); // AUD-B5-2: a 256 KB tail first, the 4 MB read only as a fallback
      if (!KV.partialSaid(triggered)) {
        try {
          compact = countCompactions(tp, compact);
        } catch {
          // error-ignored: without the count only the hard limit applies
        }
      }
      answer = KV.assessTrackContext({
        agentType,
        compactions: compact.n,
        context,
        hardLimit: THRESHOLD,
        triggered,
        partialOff: PARTIAL.off,
      });
      // The soft checkpoint, once, never together with or after PARTIAL (the hard limit's message covers it).
      if (!answer || answer.key !== KV.KEY_PARTIAL) {
        softHint = KV.assessSoftCheckpoint({ agentType, context, turns: compact.turns, triggered, soft: SOFT });
      }
      // One reminder about the report cap at about 200k (readHint.js), independent of the context guard.
      reportHint = H.assessReportHint({
        agentType,
        context,
        said: reportSaid,
        threshold: REPORT_THRESHOLD,
      });
    }
  }
  const compactChanged = compact.pos !== state.compact.pos || compact.n !== state.compact.n;
  // Any other message matters more: the hint waits for the next check (hinted stays false).
  let pollHint = pollNext?.hint ?? null;
  if (pollHint && (answer || softHint || reportHint || bashHint)) {
    pollNext.poll = { ...pollNext.poll, hinted: false };
    pollHint = null;
  }
  if (!answer && !softHint && !reportHint && !bashHint && !compactChanged && !pollNext) return;

  // Remember the trigger BEFORE the message is written, so an error in the logging never gives repeated messages.
  const newTriggered = [...triggered];
  if (bashHint) newTriggered.push(BASH_KEY);
  if (reportHint) newTriggered.push(REPORT_KEY);
  if (softHint) newTriggered.push(softHint.key);
  if (answer) newTriggered.push(answer.key);
  // Old state files of earlier agents go (older than 7 days, at most once a day; lib/stateSweep.js, never throws).
  require('./lib/stateSweep.js').sweepState(STATE);
  fs.mkdirSync(STATE, { recursive: true });
  // One write: `poll` survives a triggered/compact update, and the other way round.
  // KS-S23 (review TOKEN-POLL-HINT security#1 L1): the stored poll is written back only while small (pollGuard's
  // cleanPoll checks its fields on every read); an oversized one is dropped, so the state file cannot grow.
  const keep = (p) => {
    try {
      return p && typeof p === 'object' && JSON.stringify(p).length <= POLL_STATE_MAX ? p : null;
    } catch {
      return null; // error-ignored: an unreadable poll state is dropped
    }
  };
  const poll = pollNext ? pollNext.poll : keep(state.poll);
  // AUD-B5-2: tmp plus rename (lib/store/fileBackend.js writeText), so a parallel hook never reads a torn file. No lock:
  // a lost update between two parallel calls costs at most one repeated hint.
  require('./lib/store/fileBackend.js').writeText(
    stateFile(input.agent.id),
    JSON.stringify({ agent_id: input.agent.id, triggered: newTriggered, compact, ...(poll ? { poll } : {}) }),
    { mkdir: false },
  );
  // One time log row per new compaction (the state above is written first, so a row is never repeated).
  if (compact.n > state.compact.n) {
    try {
      let track = null;
      try {
        track = require('./lib/timeCost.js').trackFromText(V.readHeader(tp));
      } catch {
        track = null;
      }
      const TL = require('./lib/timeLogRows.js');
      TL.appendRows(
        timeLog(),
        TL.trackCompactRows({ agentId: input.agent.id, agentType, track, before: state.compact.n, after: compact.n }),
      );
    } catch {
      // error-ignored: the log is for measurement only; the guard goes on
    }
  }
  if (!answer && !softHint && !reportHint && !bashHint) {
    // Only a new count position or poll state, or the one polling hint of the episode.
    if (pollHint) process.stdout.write(JSON.stringify(HK.context('PostToolUse', pollHint)));
    return;
  }
  const hint = [bashHint, reportHint, softHint?.message].filter(Boolean).join('\n');
  // The soft checkpoint is logged as one "softCheckpoint" row, so its effect can be measured before it is switched on
  // by default (the state above is written first, so the row is never repeated). It never comes with PARTIAL.
  if (softHint) {
    appendTimeLogRow(input, tp, {
      event: 'softCheckpoint',
      agent_id: input.agent.id,
      agent_type: agentType,
      context,
      turns: compact.turns,
      cause: softHint.cause,
      threshold: softHint.cause === 'context' ? SOFT.context : SOFT.turns,
      remark:
        softHint.cause === 'context'
          ? `softCheckpoint at about ${Math.round(context / 1000)}k (soft limit ${Math.round(SOFT.context / 1000)}k, ` +
            `${compact.turns} turns)`
          : `softCheckpoint at ${compact.turns} turns (soft limit ${SOFT.turns})`,
    });
  }
  // The reminder after the first compaction is not logged; the PARTIAL message is a contextGuard event.
  if (!answer || answer.key !== KV.KEY_PARTIAL) {
    const text = [hint, answer?.message].filter(Boolean).join('\n');
    process.stdout.write(JSON.stringify(HK.context('PostToolUse', text)));
    return;
  }

  appendTimeLogRow(input, tp, {
    event: 'contextGuard',
    agent_id: input.agent.id,
    agent_type: agentType,
    context,
    compactions: answer.compactions,
    cause: answer.cause,
    threshold: answer.cause === 'hard' ? THRESHOLD : null,
    remark:
      answer.cause === 'hard'
        ? `contextGuard at about ${Math.round(context / 1000)}k (hard limit ${Math.round(THRESHOLD / 1000)}k, ` +
          `${answer.compactions} compactions)`
        : `contextGuard at compaction no. ${answer.compactions}`,
  });

  process.stdout.write(JSON.stringify(HK.context('PostToolUse', hint ? `${hint}\n${answer.message}` : answer.message)));
}

main()
  // No process.exit here: stdout must be flushed before the process exits (the guard timer is unref'd).
  .catch(() => undefined); // error-ignored: the guard fails open and must never stop an agent
