// =============================================================
// sinkRegister.js: the register of write sites for agent text (roadmap 0æ N2).
//
// Why: agent text (a transcript, a track's report or last answer, a gate or done command's output, a remark any agent
// can pass to the time log) can hold a secret the agent printed. Redaction existed in several places, but nothing
// listed where agent text is stored, so a new module could store it raw and nobody would notice. This register is
// that list, and the guard test (lib/__tests__/sinkRegister.test.ts) keeps it true:
//   - a module that writes files AND reads agent text (AGENT_TEXT below) must have a row here;
//   - a row's `route` must be one of ROUTES, and its `token` must appear in the module (the call that redacts);
//   - a row for a module that does not store agent text (route `metadata`) must say why.
// A new write site is added here with the route it takes; the default route is lib/storeText.js (redact first, cut
// after, withheld when the redaction fails).
//
// Data only, no I/O. Paths are relative to scripts/orchestrator/.
// =============================================================
'use strict';

/** The routes: how a write site keeps secrets out. */
const ROUTES = Object.freeze({
  storeText: 'lib/storeText.js: the shared redaction (lib/askBundle.js redact), cut after it, withheld on failure',
  tailOf: 'lib/doneCheck.js tailOf: only the tail is kept, redacted first through lib/storeText.js',
  redact: 'lib/askBundle.js redact directly (the same patterns), with its own size cap',
  own: 'its own stricter redaction (named in `token`), documented in the module header',
  metadata: 'stores no agent text: ids, counts, times or state only (`why` says what)',
});

/** What marks a module as reading agent text. */
const AGENT_TEXT = /\b(tailOf|transcriptTail|lastTrackReply|trackReport|readTail)\(|track-result\.md|handover\.md|val\('--remark'\)/;
/** What marks a module as writing files. */
const WRITES = /\b(writeFileSync|appendFileSync|writeFile|appendFile|createWriteStream|appendText)\(/;

const row = (file, route, token, what) => Object.freeze({ file, route, token, what });

const SINKS = Object.freeze([
  // Stores agent text, through a redaction.
  row('lib/doneCheck.js', 'storeText', 'storeText(', 'the tail of a done command or gate run (done-<id>.md, gates-<id>.md, the fix brief)'),
  // cli/merge.mjs is split by step (SPLIT-1): the receive and merge write sites live in cli/merge/.
  row('cli/merge/receive.mjs', 'storeText', 'storeText(', "the track's last answer in the review package (trackReply.md)"),
  row('cli/merge/evidence.mjs', 'tailOf', 'tailOf(', "the red quick gates' tail at receive and merge (gates-<id>.md); the done tail through lib/doneCheck.js"),
  row('cli/merge/mergeSteps.mjs', 'tailOf', 'tailOf(', "the red quick gates' tail after the merge, in the base gate's report"),
  row('cli/run.mjs', 'tailOf', 'tailOf(', 'the done and gate tails in the fix brief'),
  row('log-time.mjs', 'storeText', 'storeText(', "the time log's remark (any agent can pass one)"),
  row('lib/askBundle.js', 'redact', 'redact(', 'the ask bundle: mission, report, handover, transcript tail'),
  row('cli/ask.mjs', 'redact', 'buildBundle(', 'writes the bundle lib/askBundle.js built and redacted'),
  row('cli/xreview.mjs', 'storeText', 'forStore', 'the change package for a review run by hand: diff and report excerpt, through lib/xreview.js packText'),
  row('lib/findingLog.js', 'redact', 'redact(', 'the finding excerpt (redact plus the secret scan per word; withheld on a hit)'),
  row('lib/failureSignature.js', 'redact', 'redact(', 'the short first error line per red command and CI job'),
  row('lib/ciWatch.js', 'redact', 'redact(', 'the failed CI jobs\' log tail'),
  row('lib/silentSnapshot.js', 'own', 'redactText(', 'the SILENT snapshot: transcript tail, jobs, process command lines (Y4)'),
  row('lib/reportJoin.js', 'storeText', 'storeText(', "the FINDINGS and FINDING lines of a held reviewer report (report-join.json, REPORT-JOIN-1)"),
  row('lib/advReview.js', 'storeText', 'forStore(', 'the adversarial review (ADV-REVIEW-1): the diff in its packages, the answers of its agents and the joint list made from them'),
  row('lib/scratchRoots.js', 'storeText', 'forStore(', 'the copy of a track-result.md (or the old report.md) and handover.md in the data folder (mission/tracks/<id>/, SCRATCH-OUT-TEMP)'),
  // Reads agent text, but what it writes is metadata.
  row('lib/approvalWait.js', 'metadata', null, 'agent id, tool name and time of a permission wait'),
  row('lib/trackGuard.js', 'metadata', null, 'the compaction count cache: transcript positions and counts'),
  row('lib/sessionLogSize.js', 'metadata', null, 'the once-a-day record: day, size, which line was shown and the session id, no text from the transcript'),
  row('lib/usageLimit.js', 'metadata', null, 'the usage-limit pause: times only'),
  row('lib/testRegression.js', 'metadata', null, "the base version of a changed test file (from git) into a temporary copy; reads the report only for its Test changes line"),
  // Names track-result.md only in the update task's mission text; it reads no agent text.
  // Names track-result.md only as the report path in the launch descriptor; it reads no agent text (SEAM-5).
  row('lib/trackLauncher.js', 'metadata', null, 'the tracks.launch descriptor: ids, paths, mode and role, no agent text'),
  // Names track-result.md only in a line's text; what it writes is its memory file (stuck-sweep.json).
  row('lib/stuckSweep.js', 'metadata', null, 'the stuck sweep memory: the heartbeat and the once-keys (state, task id, times), no agent text'),
  row('lib/osv.js', 'metadata', null, 'the dependency audit cache: package names, versions and OSV.dev advisories, no agent text'),
  row('cli/orchestrator.mjs', 'metadata', null, "the orchestrator's own handover note and follow reports, no track text"),
  row('cli/merge/blocks.mjs', 'metadata', null, "migr move rewrites the block number in ravenseat's own prompt files; names track-result.md only in a message"),
  row('hook-context.mjs', 'metadata', null, 'the pulse cursor and the compaction count cache'),
  // Reads track reports for the stuck sweep; what it writes is the said-runs memory (PULSE-NOISE, FR-57).
  row('cli/pulseCheck.mjs', 'metadata', null, "the said-runs memory (pulse-check-said.json): run ids and times only; the shown-lines memory (pulse-check-shown.json, lib/pulseSaid.js, TOKEN-5): kinds, states, task ids, hashes and times; the stuck fix's log holds ravenseat's own output"),
  row('hook-track-context.mjs', 'metadata', null, 'per-agent state: which notices fired, compaction counts'),
  row('hook-track-end.mjs', 'metadata', null, 'per-agent state: the track id and the time of a block'),
  row('hook-owner-first.mjs', 'metadata', null, "the deny-once mark per transcript: the owner message's time only"),
  row('cli/draftResult.mjs', 'metadata', null, "the track-result.md skeleton: branch, commits, changed files, gate run and test counts from git and ravenseat's own logs, no agent text"),
  row('cli/merge/receiveChecks.mjs', 'tailOf', 'tailOf(', "the reused red quick gates' tail at receive on an unchanged tip (gates-<id>.md, RCV-DEDUP-1)"),
  row('cli/wiring.mjs', 'redact', 'redact(', "wiring --apply puts the track's exact-text WIRE lines (anchor once, else refused) into the item's target file on the base branch; text that matches a secret pattern refuses the apply"),
  row('lib/wiringApply.js', 'redact', 'redact(', "auto-wire (autonomy.transitions full) puts the same exact-text WIRE lines into a file outside the protected paths in the merge staging copy; text that matches a secret pattern refuses the apply"),
  // LOCK-GUARD-1: reads the transcript tail for the owner's newest line; writes the spend marks and owner-said-auto.jsonl.
  row('lib/approval/spend.js', 'redact', 'redact(', "the owner line a --by owner call with no --owner-said ran on (owner-said-auto.jsonl, savedSaid: cut, then redacted) and the owner-said-spent marks (hashes only)"),
  // SELF-REST-1: reads a Codex session's tail for the owner's own push word, as it always has read Claude Code's transcript.
  row('lib/pushBatch.js', 'metadata', null, "the chat word's hint and use marks: the owner's own push line, keys, commits and times, no agent text"),
  // RECEIVE-STOP-1: reads track-result.md only for its RESULT status and gates; writes no report text.
  row('hook-time.mjs', 'metadata', null, "the time log row (counts, tokens, times) and the stop-started auto-receive child's log of ravenseat's own lines, no agent text"),
  row('lib/autoReceiveStart.js', 'metadata', null, "one line with a start error in the auto-receive child's log, no agent text"),
]);

module.exports = { ROUTES, AGENT_TEXT, WRITES, SINKS };
