#!/usr/bin/env node
// =============================================================
// hook-time.mjs: automatic time log for agents. See docs/orchestration.md.
//
// Called by Claude Code hooks in .claude/settings.json (SubagentStart and SubagentStop). Reads hook JSON from stdin and
// writes one line to the time log (config().timeLog in mainTree, default scripts/.queue/times.jsonl; QUEUE_TIME_LOG
// overrides) in the log-time.mjs format:
//   start:  { time, wave, track, event: "start", agent_id, agent_type }
//   done: { ..., event: "done", cumulative: true, duration_s, active_s, idle_gaps, toolCall, modelTurns, model,
//             byModel { <model>: { turns, tokens, cost_usd } }, tools { <name>: { calls, errors } },
//             api_errors { rate_limit, overloaded, other }, cache_expiry, cache_expiry_usd (the extra cost of the
//             turns that came after an expiry: their cache write minus the read it replaced),
//             cost_usd, tokens { input, output, cache_read, cache_written, cache_written_5m, cache_written_1h },
//             context {...}, first_change_s, call_for_first_change, remark,
//             thinking_tokens (null when the transcript reports none: unknown, not 0), thinking_turns,
//             output_split { thinking, text, tool_args } (estimated, timeCost.analyzeTranscript),
//             cache_read_after_5m (the reads of turns more than 5 min after the previous one), cc_version }
// COST-ORCH-1: after the row, one step of the PARENT session's usage from its own transcript (transcript_path), into
// <dataFolder>/session-usage.json (lib/eventRows.js updateSessionUsage); the session rows take their token columns from it.
//   (killed: true marks a done row ravenseat wrote itself for an agent that never stopped normally: cli/tracks.mjs.)
// The numbers for "done" are computed from the agent's transcript (agent_transcript_path) in lib/timeCost.js.
//
// ALL AGENT_TYPES: the script logs any agent type it is called for (track, reviewer, general-purpose ...); agent_type
// is in the row. Which types are actually logged is controlled by `matcher` in .claude/settings.json (`"*"` or no
// matcher for all types).
//
// CUMULATIVE ROWS: an agent that is resumed (SendMessage) stops several times and gets a "done" row per stop, each
// with the WHOLE transcript. The rows must therefore never be summed raw: use `log-time.mjs --show/--cost`, which
// deduplicates per agent_id (lib/timeCost.js).
//
// Wave: first line in <dataFolder>/wave-active (the orchestrator can write a wave id there at wave start; the file is
// gitignored together with the data folder). If it is missing, the wave is "unknown".
// Track: taken from the mission in the transcript (`prompt-<ID>.md`, the reviewer's `rev-<ID>\reviewer-<type>.md` or
// "track <ID>"); otherwise the agent id. The start row gets the task id when the transcript already has the mission; then
// the first reviewer start gives `t_review` in the task (queue.mjs merge, timeCost.firstReviewStart).
//
// The hook must NEVER block or delay the agent: everything is wrapped in try/catch, it always exits with exit 0
// (exit 2 would stop the agent), and a guard exits after 20 s regardless.
// =============================================================

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Not a queue project (no queue.config.json): do nothing. A plugin's hooks run in every project the user opens.
if (!require('./lib/projectRoot.js').queueActive()) process.exit(0);
const T = require('./lib/timeCost.js');
// The time log's monthly rotation and the reading across its archives (owner decision B5).
const TA = require('./lib/timeLogArchive.js');
const { dataFolder, timeLog } = require('./lib/queueConfig.js');

const guard = setTimeout(() => process.exit(0), 20000);
guard.unref();

const MAX_TRANSCRIPT = 300 * 1024 * 1024; // skips statistics for huge transcripts

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    const done = () => resolve(data);
    const t = setTimeout(done, 5000);
    t.unref();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (data += d));
    process.stdin.on('end', () => {
      clearTimeout(t);
      done();
    });
    process.stdin.on('error', done);
  });
}

/** The idle threshold for active time: fixed at 5 minutes (lib/timeCost.js IDLE_GAP_MIN; metrics.idleGapMin is retired). */
const idleGapMin = () => T.IDLE_GAP_MIN;

/**
 * Computes usage from a transcript (JSONL text or an iterable of its lines). The logic lives in lib/timeCost.js (tested).
 * The hook passes the file as a stream (readLines, TM-1): a whole read of a 25 MB transcript on every SubagentStop was
 * the memory spike in the review of 2026-12-10, section 6.2.
 */
export const analyser = (text) => T.analyzeTranscript(text, { idleGapMin: idleGapMin(), outputSplit: true });
/** The transcript file as a stream of lines (lib/clients/claude/transcript.js readLines, through the adapter). */
const linesOf = (file) => require('./lib/clients/index.js').clientFor().transcripts.readLines(file);

async function main() {
  // Manual analysis of a transcript (for checking): node hook-time.mjs --analyser <file>. It prints analyzeTranscript's
  // default fields (the same as every other reader); the done row adds output_split and cache_read_after_5m.
  const i = process.argv.indexOf('--analyser');
  if (i >= 0) {
    console.log(JSON.stringify(T.analyzeTranscript(linesOf(process.argv[i + 1]), { idleGapMin: idleGapMin() }), null, 1));
    return;
  }
  // The payload in the core's names (lib/clients/claude/hookInput.js, through the adapter).
  const input = require('./lib/clients/index.js').clientFor().hooks.read(JSON.parse((await readStdin()) || '{}'));
  const event = input.event === 'SubagentStart' ? 'start' : input.event === 'SubagentStop' ? 'done' : null;
  if (!event) return;
  // QUEUE_TIME_LOG overrides the log file (tests), as in log-time.mjs and queue.mjs (timeLog() reads it).
  const log = timeLog();
  fs.mkdirSync(path.dirname(log), { recursive: true });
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
  // On "done": use the wave the agent STARTED in (from the start row with the same agent_id). With a continuous queue
  // wave-active may have changed while the agent ran, and then the done row would end up in the wrong wave.
  // First the sidecar index of start rows (lib/store/logBackend.js AGENT_STARTS, times.jsonl.starts.idx), which reads
  // only the rows since its last call; with no entry there (or an index that cannot be read) the backward scan below.
  let indexed = null;
  if (event === 'done' && input.agent.id) {
    try {
      const LB = require('./lib/store/logBackend.js');
      indexed = LB.byId(log, LB.AGENT_STARTS, input.agent.id)?.wave ?? null;
    } catch {
      indexed = null;
    }
    if (indexed) wave = indexed;
  }
  if (event === 'done' && input.agent.id && !indexed) {
    try {
      // The last week is enough: an agent's start row is never older than that (the archives before it are skipped).
      const rows = TA.readText(log, { from: Date.now() - 7 * 86_400_000 }).split('\n');
      for (let i = rows.length - 1; i >= 0; i--) {
        if (!rows[i].includes(input.agent.id)) continue;
        const r = JSON.parse(rows[i]);
        if (r.agent_id === input.agent.id && r.event === 'start' && r.wave) {
          wave = r.wave;
          break;
        }
      }
    } catch {
      // no log yet: keep wave-active
    }
  }
  let stat = null;
  const tp = input.agent.transcript;
  try {
    if (tp && fs.existsSync(tp) && fs.statSync(tp).size <= MAX_TRANSCRIPT) {
      stat = analyser(linesOf(tp));
    }
  } catch {
    stat = null;
  }
  const summaryId = String(input.agent.id ?? '').slice(0, 12) || 'unknown';
  const row = {
    schema_v: 1,
    time: new Date().toISOString(),
    wave,
    track: stat?.track ?? summaryId,
    event,
    agent_id: input.agent.id ?? null,
    agent_type: require('./lib/projectRoot.js').bareAgentType(input.agent.type) ?? null, // bare name: "ravenseat:track" is logged as "track"
  };
  Object.assign(row, T.runSettingsFor?.({ agentType: input.agent.type, root: input.cwd || process.cwd(), hookEffort: input.effort?.level ?? null, observedTtl: stat?.cache_ttl ?? null }));
  if (event === 'done' && stat) {
    const { track: _track, ...counts } = stat;
    row.cumulative = true;
    Object.assign(row, counts);
    row.remark =
      `${counts.toolCall} calls, ${counts.modelTurns} turns, cache-read ${(counts.tokens.cache_read / 1e6).toFixed(1)}M, ` +
      `${counts.cache_expiry} cache-expiry, about $${counts.cost_usd} (cumulative)`;
  }
  TA.appendText(log, JSON.stringify(row) + '\n');
  // COST-ORCH-1: one step of the parent (main) session's own usage from its transcript (lib/eventRows.js
  // updateSessionUsage, at most 16 MB per call), so its session rows carry tokens, cost by kind and pulse turns.
  try {
    if (input.session && input.transcript && input.transcript !== tp)
      require('./lib/eventRows.js').updateSessionUsage(dataFolder(), {
        session: input.session,
        transcript: input.transcript,
        idleGapMin: idleGapMin(),
      });
  } catch {
    // error-ignored: measurement only; the next subagent event reads the same bytes
  }
}

main()
  .catch(() => undefined) // error-ignored: a time log hook must never stop or delay an agent
  .finally(() => process.exit(0));
