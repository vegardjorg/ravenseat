// =============================================================
// logic/missionDescriptor.js: the client-neutral mission descriptor that fill, start and resume build for a track
// BEFORE any client format.
//
// missionDescriptor (task -> descriptor), effortFor (class -> effort), fillRecord (the neutral queue-fill.json fields),
// handInLine (the task's delivery field as the mission line that says what to hand in; missionText.js missionChecklist)
// and EXPECTS (what the queue expects back from every track).
//
// Why: the client adapters (lib/clients/<client>/) turn ONE neutral description of a mission into their own format
// (for Claude: subagent_type, model, the agent message and the "same turn" block). The core never builds a client
// format itself, so a new client is a new adapter, not a change in cli/run.mjs (plans: client adapters, "Kontrakt").
//
// Everything here is pure: the task and the paths in, a plain object out. No config, no files, no git.
// Used by cli/run.mjs (fill, start, resume) and lib/clients/<client>/ (the adapters read the descriptor).
// Tested in lib/__tests__/missionDescriptor.test.ts and, through the Claude output, claudeDispatchCompat.test.ts.
// =============================================================
'use strict';

const { deliveryOf } = require('../taskFields.js');

/** What the queue expects back from every track: track-result.md, handover.md and the RESULT line. */
const EXPECTS = Object.freeze(['report', 'handover', 'result']);

/**
 * The thinking effort for a class: D and D+ are high, K and U medium. The adapter maps it to its own setting (Claude:
 * the agent `track-d` for high, `track` for medium).
 * @param {string} cls the task class (K, D, D+, U)
 */
function effortFor(cls) {
  return cls === 'D' || cls === 'D+' ? 'high' : 'medium';
}

/** What a track hands in per delivery (lib/taskFields.js deliveryOf), for the mission's closing checklist. */
const HAND_IN = Object.freeze({
  code: 'Hand in code: commits on your branch, which receive checks and merge takes in.',
  report: 'Hand in a report: track-result.md, no commit and no merge. Where the mission asks for commits or gates, that does not apply here.',
  'code-and-report': 'Hand in code and a report: commits on your branch and track-result.md. Without the report the delivery counts as PARTIAL.',
});

/**
 * The line that tells the track what to hand in. null for a task without a delivery field, class U too: the class text of
 * the mission says it, and an older task's mission stays as it was (owner 22.12, taskFields.js). An unknown value gives
 * the class's own delivery (deliveryOf).
 */
const handInLine = (task) => (task?.delivery == null ? null : HAND_IN[deliveryOf(task)]);

/**
 * The mission descriptor for a track. The optional fields (worktree, model, sandbox, attempt_id, report_file) are left
 * out when they are not given, so the descriptor only says what is known. `attempt_id` is the attempt that start, fill,
 * resume and (for a hand-run client, CLW-1) pick reserved (lib/logic/attempt.js); the Claude format does not print it.
 * `report_file` is that attempt's own report path (attempt.artifacts.report); a hand-run adapter names it instead of
 * <scratch>/<track>/track-result.md.
 * @param {object} task the queue task (id, class, branch, migr_block ...)
 * @param {{ client: string, trackId?: string, role?: string, branch?: string|null, promptFile?: string|null, baseSha?: string|null,
 *   worktree?: string|null, isNew?: boolean, warning?: boolean, model?: string|null, sandbox?: string|null,
 *   attemptId?: string|null, reportFile?: string|null }} o
 *   `client` is the adapter id (lib/clients/index.js clientFor resolves it). `trackId` is the track label, `<id>` for
 *   a start and `<id>-r<N>` for a resume round (the report folder and the agent message use it).
 */
function missionDescriptor(task, o) {
  const opt = (key, v) => (v == null ? {} : { [key]: v });
  return {
    task_id: task.id,
    ...opt('attempt_id', o.attemptId),
    track_id: o.trackId ?? task.id,
    role: o.role ?? 'track',
    client: o.client,
    class: task.class,
    ...opt('worktree', o.worktree),
    branch: o.branch ?? task.branch ?? null,
    base_sha: o.baseSha ?? null,
    prompt_file: o.promptFile ?? null,
    ...opt('report_file', o.reportFile),
    delivery: deliveryOf(task),
    expects: [...EXPECTS],
    ...opt('model', o.model),
    effort: o.effort ?? effortFor(task.class),
    ...opt('explicit_effort', o.explicitEffort),
    ...opt('sandbox', o.sandbox),
    migr_block: task.migr_block ?? null,
    new: o.isNew ?? true,
    warning: !!o.warning,
  };
}

/**
 * The neutral fields of one queue-fill.json track entry (the head is the file's own top-level field, from base_sha).
 * The adapter adds its own fields (Claude: subagent_type, model, message) in its fillEntry.
 * @param {ReturnType<typeof missionDescriptor>} d
 */
function fillRecord(d) {
  return {
    id: d.task_id,
    class: d.class,
    prompt: d.prompt_file,
    branch: d.branch,
    migr_block: d.migr_block,
    new: d.new,
    warning: d.warning,
  };
}

module.exports = { EXPECTS, handInLine, effortFor, missionDescriptor, fillRecord };
