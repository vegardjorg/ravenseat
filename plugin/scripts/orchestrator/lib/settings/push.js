// =============================================================
// settings/push.js: the rows of Merge and push (section 8; Private and sharing, 9, sit in plans.js with History).
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. A new row goes into the area file of its category, inside the section of that category,
// with its "Friction:" comment, as row(key, category, type, title, explanation, options) from ./rowKit.js; its default
// goes into lib/queueConfig.js STANDARD and its table row into plugin/docs/queue.md. A `requires` goes into
// ./requires.js. The row's place in this list is its place on the board and in `ravenseat settings`.
//
// Used by: lib/settingsRegistry.js.
// Tested in: lib/__tests__/settingsRegistry.test.ts (coverage, complete rows).
// =============================================================
'use strict';

const { row, BASIC, offWeakens, onWeakens, rankWeakens } = require('./rowKit.js');

// ---- advise(facts, { now, config }) for `ravenseat settings advise` (ST-1, lib/settingsAdvise.js) ----

/** Off: on again when the project has no CI config or no gates (the same two as lib/controls.js missing()). */
function adviseControlsWarning(f, { now, config } = {}) {
  if (now !== false) return null;
  const hasGates = ['quick', 'full'].some((k) => Array.isArray(config?.gates?.[k]) && config.gates[k].some((c) => String(c ?? '').trim()));
  const missing = [...(f.ciHosts?.length ? [] : ['no CI config']), ...(hasGates ? [] : ['no gates'])];
  if (!missing.length) return null;
  return { suggest: true, because: `the project has ${missing.join(' and ')}, so push-check should say it, and a push with no gates should ask` };
}

/** The migrations folder found in the project (settingsAdvise.readFacts); empty when the folder set is gone. */
function adviseMigrationsFolder(f, { now } = {}) {
  if (f.migrationsDir)
    return {
      suggest: f.migrationsDir,
      because: `the project has a migrations folder, ${f.migrationsDir}; set, a task that touches it reserves its numbers and merge knows them`,
    };
  if (!now) return null;
  return { suggest: null, because: `the folder ${now} does not exist, so the migration flow guards nothing` };
}

/** The workflow names of a list, trimmed, empty ones left out, as a sorted set (lib/ciWatch.js ciProofSetup reads them so). */
const workflowSet = (v) => [...new Set((Array.isArray(v) ? v : []).filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim()))].sort();

/** dp5 fix round 1 M1: a non-empty workflow list that is not the same set as `ref` weakens (an empty one never does). */
function workflowListChanges(v, ref) {
  const now = workflowSet(v);
  return now.length > 0 && JSON.stringify(now) !== JSON.stringify(workflowSet(ref));
}

/** wiring.stop as one of its three row values: the words "stop" and "off" (lib/wiringItems.js reads both) are true and false. */
const wiringStopValue = (v) => (v === 'stop' ? true : v === 'off' ? false : v);

// ---- push.mode: the weaken warning (PPM-1) ----

/** push.mode from safest to loosest (rankWeakens): threshold and per-merge both weaken owner, per-merge also threshold. */
const PUSH_MODE_RANK = Object.freeze(['owner', 'threshold', 'per-merge']);

/** The row's own "What changes" text (static; the warning for one config is pushModeChanges). */
const MODE_CHANGES =
  'threshold: the orchestrator pushes by itself when the batch is ready. per-merge: every merge is pushed at once in ' +
  'the background, without a local full gate. Never when blocked. Doctor will report it.';

/** The extra line when the production branch is the base branch. */
const PRODUCTION_LINE = 'Your production branch is the base branch: every merge then goes straight to production.';

/**
 * The "What changes" text of the push.mode warning for this configuration: the row's text, plus PRODUCTION_LINE when
 * productionBranch is set and equals baseBranch (default main). Pure. Display only: whether it warns is the row's
 * weakens (rankWeakens over PUSH_MODE_RANK), unchanged by this text.
 * @param {{ productionBranch?: string|null, baseBranch?: string }} [config]
 */
function pushModeChanges(config = {}) {
  const prod = typeof config?.productionBranch === 'string' ? config.productionBranch.trim() : '';
  const base = typeof config?.baseBranch === 'string' && config.baseBranch.trim() ? config.baseBranch.trim() : 'main';
  return prod && prod === base ? `${MODE_CHANGES} ${PRODUCTION_LINE}` : MODE_CHANGES;
}

/**
 * The warning text "What changes" for a row in this configuration: push.mode gets pushModeChanges, every other row its
 * own text. For lib/settingsView.js and the board's 422 answer (WIRE lines in PPM-1's report).
 */
function changesFor(r, config) {
  return r?.key === 'push.mode' ? pushModeChanges(config) : r?.changes ?? null;
}

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 8. Merge and push ----
  // PPM-1: per-merge (opt-in) pushes the base after each merge from a background step (lib/autoPush.js); remote CI runs
  // the full suite. It ranks above threshold: the same confirmation, and pushModeChanges adds the production line.
  row('push.mode', 'push', 'choice', 'Who pushes',
    'owner: only on your word. threshold: the orchestrator may push when the batch is ready. per-merge: the base is ' +
    'pushed in the background after each merge (never when blocked); remote CI runs the full suite.', {
      ...BASIC,
      choices: ['owner', 'threshold', 'per-merge'],
      choiceLabels: { owner: 'Only when I say push', threshold: 'Automatically when a batch is ready', 'per-merge': 'Automatically after each merge' },
      weakens: rankWeakens(PUSH_MODE_RANK),
      protects: 'Pushes, and the CI runs and deploys they start, that you did not ask for.',
      whyNot: 'Every push of the base branch runs the whole CI and may deploy; the orchestrator then decides when.',
      changes: MODE_CHANGES,
    }),
  row('push.minTasks', 'push', 'integer', 'Batch ready at (tasks)',
    'The batch is ready at this many merged tasks. A push below it asks first. 0 = no lower limit.'),
  // CI-PROOF-CADENCE-1 (lib/pushCheck.js). Friction: none; one display line in push-check and the pulse. It never pushes,
  // asks, changes an exit code or blocks, so a high value or 0 weakens no guard.
  row('push.proofNoteCommits', 'push', 'integer', 'Proof note above (unpushed commits)',
    'push-check and the pulse show one PROOF NOTE line when more than this many unpushed commits have had no green full ' +
    'run or CI proof. It blocks nothing. 0 = off.'),
  row('push.allowBranches', 'push', 'list', 'Other branches the main session may push',
    'For pull request flows ("feat/*"). Queue agents never push.'),
  // Friction (GH-4): none while off. On, one branch push and `ravenseat pr` (preview, then --post and a y/N) per batch;
  // the branch must be in push.allowBranches ("ravenseat/batch-*"), so the push guard judges its push as any other.
  // Off by default: it posts on GitHub. One PR per batch, never one per track.
  row('push.pr', 'push', 'choice', 'Draft PR per batch',
    'draft: `ravenseat pr` opens one draft pull request per batch from ravenseat/batch-<date>, after a preview and your ' +
    'yes. The branch must be in push.allowBranches. off: the command refuses.', {
      ...BASIC,
      choices: ['off', 'draft'],
      choiceLabels: { off: 'Off: no pull request', draft: 'A draft pull request per batch' },
      protects: 'A pull request on GitHub, with your login, that you did not see first.',
    }),
  // Friction: one extra question per push while the gates are missing, and in owner mode it comes after the owner already
  // said push. Owner decision 18.11.2026: `ravenseat controls dismiss` stops it for this one project (state in queue.json,
  // lib/controls.js, not a setting). The default stays on: a new user with no gates still hears it once, and the dismissal
  // is one command away in the question itself. PUSH-HOLDS-CUT-1 (owner 26.12): no CI config no longer asks at a push;
  // push-check says it on its Controls line, which this setting also turns off.
  row('push.controlsWarning', 'push', 'onoff', 'Ask on push without gates',
    'A push asks first when the project has no gates; push-check also says when there is no CI config, with no question. ' +
    '`ravenseat controls dismiss` stops the question for this project; push-check still names what goes missing later (undo: ' +
    '`ravenseat controls restore`); off here stops the question and the line everywhere.', {
      weakens: offWeakens,
      protects: 'Pushing code that no gate of the project has checked.',
      whyNot: 'Without gates, the push is the first time anyone can see the code fails.',
      changes: 'Pushes go out without the question even when there are no gates. Doctor will report it.',
      advise: adviseControlsWarning,
    }),
  // Friction: one click per batch push, which in owner mode only happens on the owner's word anyway. On by default in
  // owner mode by the owner's decision of 16.11.2026 (bolk 7): it makes "push only on my word" a rule instead of an
  // instruction a compacted session can lose. No effect in threshold mode.
  row('push.ownerAsk', 'push', 'onoff', 'Owner mode: every push asks',
    'With push mode owner, every push of the base branch by the main session asks you first, also when the batch is ' +
    'ready. In dontAsk and bypassPermissions it is denied instead: push from your terminal. No effect in threshold mode.', {
      weakens: offWeakens,
      protects: 'A push you did not ask for, and the CI runs and deploys it starts, in the mode where only you decide.',
      whyNot: 'Without the question "only on your word" is an instruction: a ready batch with a green gate goes out unasked.',
      changes: 'In owner mode a ready batch is pushed without a question when the orchestrator decides to. Doctor will report it.',
    }),
  // PUSH-CHAT-1 (owner 16.12, "Push in chat, yes"; lib/pushBatch.js chatWordCheck). Friction removed: 21 of 55 dialogs
  // 10.12-16.12 were the push.ownerAsk question right after the owner wrote "push". A hidden row, on by default by the
  // owner's word; off is today's stricter behaviour (every push asks), so on is the owner's default, not a weakening.
  row('push.chatWord', 'push', 'onoff', 'Your "push" in the chat is the push approval',
    'On: with push.ownerAsk, a push of the base goes without the question when your newest chat line with the word ' +
    '"push" is under 24 h old and not spent, and the orchestrator names every later line of yours on the push as read ' +
    'and no stop; it also covers the CI fix re-pushes while CI on a tip it pushed is red or ' +
    'pending, and is spent once CI is green there. Whether the line means push now (a condition, a "no", a delay) is ' +
    "the orchestrator model's call before it pushes, not the guard's. The CI re-push cover outlasts your newer lines, so " +
    'the model decides on them too (a stop line holds the re-pushes). Off: every push asks again.'),
  // Friction: a deny (default) stops the main session's forced push, --all/--mirror, --tags and a delete of the base
  // until the owner does it from their own terminal. Default deny: each one rewrites or removes what others pull, and
  // cannot be undone. ask makes it one question, off judges it as a plain push (lib/pushGuard.js). Subagents stay denied.
  row('push.irreversible', 'push', 'choice', 'Irreversible pushes',
    'The main session\'s forced push, git push --all/--mirror, --tags and deleting the base branch on the remote: deny ' +
    '(push from your own terminal), ask (one question), or off (judged as a plain push). Agents are always denied.', {
      choices: ['deny', 'ask', 'off'],
      choiceLabels: { deny: 'Deny', ask: 'Ask me first', off: 'Off: allow' },
      weakens: rankWeakens(['deny', 'ask', 'off']),
      protects: 'A push that rewrites or deletes history on the remote that others already pulled.',
      whyNot: 'A forced push or a deleted base cannot be undone from the remote, and a model can mistake it for a fix.',
      changes: 'Ask: the main session may do it after your yes. Off: only the plain push rules apply. Doctor will report it.',
    }),
  // Friction: one question in the main session for a push the guard cannot read (a target it cannot determine,
  // send-pack or subtree push, a git subcommand or program known only at run time, an encoded PowerShell line). Default
  // ask: the guard cannot tell such a line from a forced push. off lets them run; queue agents are denied either way.
  row('push.unreadAsk', 'push', 'choice', 'Pushes the guard cannot read',
    'A push in the main session the guard cannot read (no branch it can determine, send-pack, subtree push, a ' +
    'subcommand or program known only at run time, encoded PowerShell): ask, or off (it runs). Queue agents are denied.', {
      choices: ['ask', 'off'],
      choiceLabels: { ask: 'Ask me first', off: 'Off: let it run' },
      weakens: rankWeakens(['ask', 'off']),
      protects: 'A forced push or a push of another branch written in a form the push guard cannot read.',
      whyNot: 'The other push rules only see what they can read; such a line could do anything they would stop.',
      changes: 'The main session runs these lines without a question. Doctor will report it.',
    }),
  // Friction: one question per plain push of the base until `ravenseat gates --full` ran green on the tip. Default on:
  // the full gate is what CI would run, and a push without it is where a red CI costs the most. false drops only this
  // question (lib/pushBatch.js fullGateAskOn); gateEvidence.mode off already makes the full gate not required.
  row('push.fullGateAsk', 'push', 'onoff', 'Ask on push without a green full gate',
    'A plain push of the base asks first when no green full gate is recorded on the tip (or it is red). With push mode ' +
    'per-merge a missing one asks only when another check is red or cannot be read, unless a pre-push run is required. Off: no such ' +
    'question; the red base and the batch count still ask. gateEvidence.mode off also stops it.', {
      weakens: offWeakens,
      protects: 'Pushing a tip the full gate never passed on, so CI is the first to find it red.',
      whyNot: 'The quick gates are a subset: what only the full gate checks goes out unchecked.',
      changes: 'Pushes go out without the full gate question. Doctor will report it.',
    }),
  // PCV (FR-20, FEEDBACK #81). Friction: one question per plain push of the base while push-check says BLOCKED for the
  // tip (or the guard cannot read its verdict), and a deny for an agent that reaches such a push. Default on: push-check
  // already says never push on BLOCKED, the guard only makes that hold at the push itself; in push mode owner the push
  // asks anyway (push.ownerAsk), so the reason joins that dialog. A first push and an empty batch never ask.
  row('push.verdictAsk', 'push', 'onoff', 'Ask on push while push-check says BLOCKED',
    'A plain push of the base asks first (an agent is denied) when push-check says BLOCKED for the tip, or the guard ' +
    'cannot read its verdict. Off: no such question; the other push questions stay.', {
      weakens: offWeakens,
      protects: 'A push that push-check has blocked (a red base or full gate, the remote ahead, commits outside the queue).',
      whyNot: 'push-check is only read when someone runs it; a push right after a BLOCKED verdict would go out unasked.',
      changes: 'Pushes go out without the push-check question. Doctor will report it.',
    }),
  // FR-19. Friction: it removes one: a named tag push from the main session was denied as a branch push, so the owner
  // had to run it with `!`. On: a tag whose commit is already on <remote>/<base> only names a commit the remote has, so
  // one question is enough; a plain `git push --tags` asks too (Q-U2). Agents and a forced or deleted tag are denied.
  // Default on since Q-U2 (owner 12.12: a deny the owner then runs by hand protects nothing); off is the stricter value.
  row('push.tagAsk', 'push', 'onoff', 'Ask on a tag push',
    'On (default): the main session\'s git push <remote> <tag> (the tag\'s commit already on the remote base) and git ' +
    'push --tags ask first; with push.chatWord on, your yes to the one question that names the tag push, or your clear ' +
    'order of it, lets that tag through once. Off: both are denied (push them from your own terminal). Agents stay denied.', {
      weakens: onWeakens,
      protects: 'The remote\'s tags: off, no tag goes out from the session, not even on your yes.',
      whyNot: 'A tag push is rare and its name is the only thing the guard reads; the deny costs one push from your own terminal.',
      changes: 'A tag push asks, or goes on your yes in the chat, instead of being denied.',
    }),
  // Q-U2 (owner 12.12). Friction: deny made every pull request branch push a hand-run line for a user who never set
  // push.allowBranches. ask (default) is one approval question for the main session; agents are denied either way, and
  // a delete and a forced push keep their own deny. deny is the stricter value, so no value weakens a guard.
  row('push.otherBranches', 'push', 'choice', 'Push of another branch',
    'ask (default): the main session\'s plain git push of a branch other than the base asks first; the secret scan and ' +
    'the tracking check still run. deny: denied unless the branch is in push.allowBranches. Agents never push either way.', {
      choices: ['ask', 'deny'],
      choiceLabels: { ask: 'Ask first', deny: 'Deny unless allowed' },
    }),
  // SEC-EASE-2 (owner 17.12): three values, as lib/wiringItems.js doneStopOn reads them: on (true, also written "stop"),
  // warn (the full default) and off (false, also written "off"; the lite default). The words rank as their booleans.
  row('wiring.stop', 'push', 'choice', 'Done waits for the wiring spec',
    'Each WIRE line in a track\'s report becomes an open item on the task. warn (the full default): merge tracks the ' +
    'items, and done passes with a WARNING line while they stay open and listed. on: done (set done, the done step of ' +
    'merge) waits until each is closed with a commit or rejected with a reason. off: no tracking stop; the lite default, ' +
    'the same as reviewItems.stop, since a first try should not meet a hard stop.', {
      choices: [true, 'warn', false],
      choiceLabels: { on: 'Done waits (stop)', warn: 'Warn only', off: 'Off' },
      weakens: (v, std) => rankWeakens([true, 'warn', false])(wiringStopValue(v), wiringStopValue(std)),
      defaultByMode: { lite: false, full: 'warn' },
      protects: 'A built component that stays unwired because the wiring spec in the report was never carried out.',
      whyNot: 'The spec is only text in a report then, and nothing reminds anyone of it after the merge.',
      changes: 'Done passes with open wiring items; it says so, and the items stay open on the task. Doctor will report it.',
    }),
  row('reviewItems.stop', 'push', 'onoff', 'Done waits for the review findings',
    "Each finding on a reviewer's FINDINGS line becomes an item on the task, and merge (before any git step), set done " +
    'and the done step of merge wait until each is fixed, moved to a task or a batch, or rejected with a reason.', {
      weakens: offWeakens,
      protects: 'A reviewer finding that is read once and then forgotten after the merge.',
      whyNot: 'The findings are only text in a transcript then, and nothing reminds anyone of them.',
      changes: 'Done passes with open review items; it says so, and the items stay open on the task.',
      defaultByMode: { lite: false, full: true },
    }),
  // FOLD-3: off by default; it changes how tasks are put together, so the owner turns it on.
  row('fold.auto', 'push', 'onoff', 'Fold related work into tasks',
    'At add, a new waiting task whose files fall inside a waiting task\'s owned files is folded in as a part; a weaker ' +
    'fit prints a FOLD SUGGESTION. At fill, such items are swept into a task just before it starts; a running task ' +
    'never takes a fold. At a fix round the open deferred LOW findings ride the round. Off: no fold, as before.'),
  row('review.requireFindings', 'push', 'onoff', 'Merge needs the chosen reviews',
    'Merge stops when a reviewer chosen for the class has not reported FINDINGS after the review package, or reports H>0. ' +
    'The owner can merge past it with --allow-unreviewed, which is logged.', {
      weakens: offWeakens,
      protects: 'A merge of a D or D+ task that no reviewer looked at, or one with a high finding still open.',
      whyNot: 'The review becomes optional, and a forgotten reviewer is not noticed.',
      changes: 'Merge goes on without checking for the reviews; the findings that exist are still recorded.',
    }),
  // Friction: a PARTIAL delivery stops the merge (cli/merge/mergeChecks.mjs) until a finished receive or --allow-partial
  // per merge. On by default: the track itself said it is unfinished. Off merges it with a WARNING; the task stays in review.
  row('merge.partialStop', 'push', 'onoff', 'Merge stops on an unfinished delivery',
    'Merge stops when the last receive was a PARTIAL delivery; --allow-partial goes past it once, logged. Off: merge ' +
    'goes on with a WARNING line, and the task stays in review until a finished delivery. While merge.autoAgreed is on ' +
    '(the default), agreed work merges as partial-auto instead, so this stop holds only tasks that are not agreed.', {
      weakens: offWeakens,
      protects: 'Unfinished work going into the base branch without anyone deciding it should.',
      whyNot: 'The track said the work is not done, and no gates ran on a PARTIAL delivery at receive.',
      changes: 'A PARTIAL delivery is merged with only a warning. Doctor will report it.',
    }),
  // AUTO-MERGE-1 (owner 11.12: "auto merge agreed work, only push is sacred"; lib/autoAgreed.js). Friction removed: a
  // PARTIAL delivery, a track's own test file and a small technical choice no longer wait for an owner yes. Not a
  // weakened guard either way: the owner chose on as the default, and off is today's stricter behaviour.
  row('merge.autoAgreed', 'push', 'onoff', 'Agreed work goes on without an owner yes',
    'On: a PARTIAL delivery of an agreed task merges its finished part as partial-auto (logged; the task stays in ' +
    'review for the rest), a track may add its own test files and the files its mission names, also existing ones in ' +
    'the protected code folder (logged), and a track\'s question about a small technical choice is refused so the ' +
    'track decides it. Push always needs the owner. Off: merge stops on PARTIAL until --allow-partial, those files ' +
    'need the owner, and every question is registered.'),
  // PARTIAL-SPLIT-1 (owner 15.12; lib/partialSplit.js). Friction removed: a merged partial no longer sits in review with
  // every dependent blocked until someone resumes it by hand. Not a weakened guard: the done gate (open review and WIRE
  // items) still holds the merged part, and off is today's behaviour.
  row('merge.partialSplit', 'push', 'onoff', 'A partial merge closes the task and splits the rest',
    'On: after a green merge of a PARTIAL delivery (partial-auto or --allow-partial) the task is set done the same way ' +
    'as any merge (open review and WIRE items still hold it), and <id>-REST is added in waiting, with only the open ' +
    'points of the newest report (none open: no rest task). Tasks that depend on it are released; one the rest ' +
    'names waits on <id>-REST. Off: the task stays in review until a finished delivery.'),
  row('merge.autoBatch', 'push', 'integer', 'Auto batch merge above this many ready tasks', 'With more than this many tasks ready to merge (received, the quick gate green on the tip, no open block), the pulse starts one run by itself: merge --batch --plan, the batch, then the cost-solo merges in delivery order, under a lock and once per set of tasks. 0 = off (the default for now; set 3 once RV-BM1 and RV-BM2 are merged): the pulse only names MERGE BATCH.'),
  row('merge.maxTracks', 'push', 'integer', 'Small batches: merge at this many green tracks', 'Closes a batch once it holds this many tasks ready to merge (received, the quick gate green on the tip, no open block), oldest delivery first: the pulse runs that batch alone (its plan, the quick gate it needs or none, a fast-forward of the base), and the next batch starts from the new base head. A class K task whose green receive gate ran on a branch that already contains the base head counts alone. Pulse and receive name the batch and the slots left. 0 = off (the default): merge.autoBatch decides as before. Wins over merge.autoBatch when both are set; cut to mergeBatch.maxSize.'),
  row('merge.strategy', 'push', 'choice', 'Merge strategy', 'merge (default): one merge commit per task. squash: one commit per task with one parent (for a linear history), with Queue-Task and Queue-Tip trailers.', { choices: ['merge', 'squash'] }),
  row('git.commitStyle', 'push', 'choice', 'Merge commit subjects', 'plain (default): the queue subject. conventional: <type>(<area>): <title> (<id>), accepted by commitlint config-conventional.', { choices: ['plain', 'conventional'] }),
  row('push.ciWatch', 'push', 'choice', 'CI watch after push',
    'off, or github: after a batch push the CI runs are followed, and a failure gives a fix task.',
    { choices: ['off', 'github'], choiceLabels: { off: 'Off', github: 'Watch the GitHub Actions run' } }),
  row('push.ciWatchIntervalSec', 'push', 'integer', 'CI watch interval (seconds)',
    'How often the CI watch asks GitHub how the runs are going. Lower answers sooner and makes more calls.'),
  row('push.ciWatchTimeoutMin', 'push', 'integer', 'CI watch limit (minutes)',
    'The CI watch stops with a timeout when CI has not finished after this many minutes, so it never waits forever. A ' +
    'timeout gives no fix task.'),
  // JAM-2 (owner 07.12, FR-28; lib/baseHealth.js CI_FILE). Friction: none added by default; it removes one. A red CI
  // stops the next push until the CI fix task is merged or a newer run of the same workflow is green, but merges go on
  // (a flaky CI test froze every merge for 11.5 h on 07.12). True is the stricter side (today's behaviour before JAM-2:
  // merges refused until it clears), so it weakens nothing.
  row('push.ciRedBlocksMerge', 'push', 'onoff', 'A red CI also stops merges',
    'Off (default): a failed CI check after a push stops the next push of the base branch until its fix task is merged ' +
    'or a newer run of the same workflow is green, and ravenseat merge goes on. On: the base is marked red as well, so ' +
    'merge lets only the CI fix task through until CI is green again. Needs push.ciWatch github to have any effect.'),
  // DP-5 (lib/gateEvidence.js pushProof). Friction: none added; it removes a local full run (often the longest wait before a push) when CI
  // already ran green on exactly the tip, at the cost of one gh call per push-check and per guarded base push while on.
  // Default off: it trusts the remote CI setup in place of the local full gate, so turning it on needs --i-understand
  // and doctor reports it, like the other switches that loosen the push check.
  row('push.ciProof', 'push', 'onoff', 'Green CI on the tip counts as the full gate',
    'On: push-check and the push guard accept a tip with no local full gate when every workflow in ' +
    'push.ciProofWorkflows already finished green on exactly that commit (one gh call, never a wait; for a commit CI ran ' +
    'on a pushed branch, such as a PR branch). Off (default): only a local full gate or delta proof counts.', {
      weakens: onWeakens,
      protects: 'The local full gate before a push: what it runs is what the push is judged on.',
      whyNot: 'The CI workflow decides what was tested, and it can run less than gates.full; a green CI is only as good as it.',
      changes: 'A tip CI already ran green on is READY without a local full gate run. Doctor will report it.',
    }),
  // dp5 fix round 1 M1: the list decides what the CI proof means (a lint-only workflow would make it always green), so
  // any change to a non-empty list needs the confirmation too, and a track never makes it; emptying it does not.
  row('push.ciProofWorkflows', 'push', 'list', 'Workflows that make the CI proof',
    'The GitHub workflow names (as in the Actions tab) whose newest push and pull_request runs must be completed and ' +
    'successful on exactly the tip. Skipped, neutral or pending runs do not count. Empty = no CI proof.', {
      weakens: workflowListChanges,
      protects: 'What the CI proof stands for: only the workflows you named can stand in for the local full gate.',
      whyNot: 'A workflow that runs less than gates.full (lint only, docs) would make every tip READY without its tests.',
      changes: 'These workflows, and only these, decide whether CI proves a tip. Doctor will report it.',
    }),
  // PREPUSH-1 (owner 15.12: "this one needs an on/off option"). Friction: one `ravenseat prepush` run (about 2 min) per
  // new tip before a push of the base, only while push.ciProof is on and push.prepush names a command. Default on: CI
  // proof skips the local full gate, and this short run is what catches the heavy tests before CI does.
  row('push.prepushRequired', 'push', 'onoff', 'Require a green pre-push run on the tip',
    'With CI proof on and push.prepush set, a plain push of the base is BLOCKED until `ravenseat prepush` ran green on ' +
    'exactly the tip (unit, consistency, the red-team set and the heavy tests the batch reaches). Off: push-check only ' +
    'shows the last pre-push result and nothing blocks on it.', {
      weakens: offWeakens,
      protects: 'A push whose heavy tests only CI would run, so a red CI is the first to show them.',
      whyNot: 'With CI proof on no local full gate runs; without this run the slow and red-team tests the batch touches go out untested.',
      changes: 'Pushes no longer wait for a green pre-push run. Doctor will report it.',
    }),
  row('migrations.folder', 'push', 'text', 'Migrations folder',
    'The folder with numbered migrations. Empty turns the whole migration flow off.',
    { ...BASIC, advise: adviseMigrationsFolder }),
  row('migrations.filePattern', 'push', 'text', 'Migration file pattern',
    'A regular expression whose first group is the migration number.'),
  row('migrations.blockSize', 'push', 'integer', 'Migration numbers per task',
    'How many numbers a task that touches migrations reserves.'),
  row('migrations.pushCommand', 'push', 'text', 'Apply migrations command (database)',
    'The command merge runs to apply migrations to the database (for example supabase db push); not git push. ' +
    'Empty = merge never applies them.', { edit: 'file' }),
  row('migrations.pushTimeoutSec', 'push', 'integer', 'Migration push time limit (seconds)', 'Merge stops the migration push after this long (300 by default) and keeps the merge state, so ravenseat merge <id> --resume continues once the cause is fixed.'),
  row('migrations.environmentFile', 'push', 'text', 'Linked environment file',
    'The file that says which environment is linked, checked before a migration push.', { edit: 'file' }),
  row('migrations.allowedEnvironment', 'push', 'list', 'Allowed environments',
    'The environments a migration push may go to. Merge pushes migrations only when the linked environment file names ' +
    'one of them, so a wrong link cannot reach the wrong database.',
    { protects: 'A migration pushed to the wrong database because the wrong environment is linked.' }),
  row('merge.hooks', 'push', 'object', 'Commands at named merge steps',
    'Optional argv-only commands (string[]) run before the merge commit on the track tip (preGate: a hold or fail ' +
    'leaves the base untouched), after gates and before done on the merge commit (postGate: a hold blocks push-check ' +
    'until answered), and asynchronously after a detected push (postPush), with a per-hook timeoutSec (1 to 300, ' +
    'default 60). Receives allowlisted RAVENSEAT_* env vars and JSON on stdin; exit 0 passes, 2 holds with an owner ' +
    'question (answered once, the step passes on the next run), any other code fails.', { edit: 'file' }),
  // GIT-SIGN-1 (lib/commitSign.js). Friction: none; an empty list adds nothing, and the time limit only applies when
  // git signs commits (commit.gpgsign on).
  row('commits.trailers', 'push', 'list', 'Trailers on merge commits',
    'Lines in "Token: value" form (for example "Signed-off-by: Name <mail>") added once each to ravenseat\'s merge ' +
    'commit messages. A line in another form is left out, and doctor names it. Empty = none.', { edit: 'file' }),
  row('commits.signTimeoutSec', 'push', 'integer', 'Commit signing time limit (seconds)',
    'With commit.gpgsign on, a ravenseat commit is stopped after this long with one COMMIT SIGNING line, so a signing ' +
    'prompt in a hidden shell cannot hang a merge. 5 to 600; another value means 60.'),
  // GL-6 (lib/gateClass.js). Here, not under Gates (at its cap of 25 rows): it is the gate receive and merge run on one
  // track. Friction: none by default ({} runs gates.quick for every class). Set, a K track runs a lighter list at
  // receive and merge; the full gate before push and CI still run everything, and a track whose diff touches a
  // protected path runs the D+ list whatever its class, so no weakens.
  row('gates.byClass', 'push', 'object', 'Quick gate per risk class',
    'Optional command lists per task class ({ "U": [...], "K": [...], "D": [...], "D+": [...] }) for the quick gate ' +
    'receive and merge run on one track. A class with no entry runs gates.quick. A track whose changes touch a ' +
    'protected path runs the D+ list. The full gate, the base gate and pre-push never read it.', {
      edit: 'file',
      protects: 'A risky track that slips through on the lighter gate of a low class.',
    }),
  // RAISE-1 (lib/gateClass.js). Friction: none by default (null keeps protectedPaths as the raise list).
  row('gates.raisePaths', 'push', 'list', 'Paths that raise a track to D+',
    'Optional list of paths (folders end in /, globs allowed) whose change runs a track on the D+ list whatever its ' +
    'class. Empty (null): the protected paths. Set it when protectedPaths covers most of the code, so a small change ' +
    'there does not run the full D+ gate. The core floor (.claude/, CLAUDE.md, queue.config.json ...) always raises; ' +
    'the merge guard keeps reading protectedPaths.', {
      edit: 'file',
      protects: 'A risky track on a guard, hook or merge file that slips through on the lighter gate of a low class.',
    }),
]);

module.exports = { ROWS, PUSH_MODE_RANK, PRODUCTION_LINE, pushModeChanges, changesFor };
