// =============================================================
// settings/review.js: the rows of Review and agents, and Scope and catalog (sections 10 and 11).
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

const { row, BASIC, QUEUE, offWeakens, onWeakens, fewerReviewers, WHY_PLAN_REVIEW } = require('./rowKit.js');

/**
 * advise() for review.packs (ST-1, lib/settingsAdvise.js): core and the stacks the manifests show (facts.packs, from
 * lib/reviewPacks.js detectStacks), added to what is on, as the Checks tab suggests them. A list is not set with
 * `settings set`, so the command is the one that writes them.
 */
function adviseReviewPacks(f, { now } = {}) {
  const on = Array.isArray(now) ? now : [];
  const stacks = f.packs ?? [];
  const missing = ['core', ...stacks].filter((p) => !on.includes(p));
  if (!missing.length) return null;
  return {
    suggest: [...on, ...missing],
    because: stacks.length
      ? `the manifests show ${stacks.join(', ')}; ${missing.join(', ')} add the risky calls of that stack to the review signals`
      : 'the manifests show no known stack; core adds the risky calls any project has to the review signals',
    command: 'checks packs --apply',
  };
}

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 10. Review and agents ----
  row('helpers', 'review', 'object', 'Helper agents',
    'Optional reviewers on top of the fixed ones, switched with `ravenseat helpers on|off` (their conditions are in ' +
    'queue.config.json). In lite, reviewer-light reviews class K tasks when CI or gates are missing.',
    { ...BASIC, ...QUEUE, edit: 'set' }),
  // DR-3 (plans/drift-vurdering-2026-11-21.md). Friction: one gap reviewer run per task that has acceptance criteria; a
  // NOT MET leads to a normal fix round, never a stop. On: the owner opted in per task by writing the criteria, so the
  // cost follows the owner's intent, and with reviewer-gap off by default the criteria were otherwise never checked.
  row('helpers.reviewer-gap.acceptance', 'review', 'onoff', 'Gap review for acceptance criteria',
    'A task with acceptance criteria gets the gap reviewer at receive when the main reviewer does not run, even while ' +
    'reviewer-gap is off, with one reason line ("acceptance: 3 criteria"). It checks each criterion MET or NOT MET. Off: only the helper\'s own conditions.'),
  row('reviewers', 'review', 'object', 'Reviewers per class',
    'The fixed reviewer agents that run after receive for each class (none for K and U by default).', {
      fullWhy: 'lite has no reviewers per class (every lite task is class K)',
      weakens: fewerReviewers,
      protects: 'Database and security changes merged without the reviewers their class gets by default.',
      whyNot: 'D and D+ tasks are the changes that are hardest to undo once merged.',
      changes: 'The classes with fewer reviewers are merged with less review. Doctor will report it.',
    }),
  row('review.classK', 'review', 'onoff', 'Reviewers on small tasks (class K)', 'On: small tasks get reviewers as their conditions say. Off: a class K delivery whose quick gate really ran tests, all green, goes to merge with no reviewer. Without a CI config or a test count the reviewers still come, and the security reviewer always comes on a review signal, a security path or a file granted without you.'), // REVIEW-K-OPTION-1. Friction: none; on is the default, and off is a normal choice, so no weakens
  row('review.signals', 'review', 'object', 'Review signals',
    'What a diff adds can lift a reviewer in on top of the class: sign-in and session changes, secrets, a request URL ' +
    'built from data, raw HTML (lib/reviewSignals.js). Add paths and words per signal, add your own, or switch one off. ' +
    '`ravenseat helpers` shows how often each signal hits.', {
      weakens: (v) => require('../reviewSignals.js').weakens(v),
      protects: 'A client change to sign-in, a secret, a URL from data or raw HTML merged without a security review.',
      whyNot: 'Class K and U tasks have no fixed reviewer, so the signal is the only thing that brings the security reviewer in.',
      changes: 'Tasks that hit the signal get no extra reviewer for it. Doctor will report it.',
    }),
  row('review.packs', 'review', 'list', 'Review signal packs for your stack',
    'Stack packs that add the risky calls of your stack to the review signals (lib/reviewPacks.js). The Checks tab ' +
    'suggests them from your manifests; `ravenseat checks packs --apply` writes them. The built-in ones follow plugin updates.',
    { advise: adviseReviewPacks }),
  // The intake triage's rule (triage.minAgeDays 3, .agentAdded on, .maxPerFill 3, .askAgainMin 60) is fixed since
  // SETTINGS-CUT-B2 (RETIRED_SETTINGS); the triage itself is still switched with helpers.triage.enabled.
  // DR-1 (plans/drift-vurdering-2026-11-21.md). Friction: advisory adds no wait beyond one short read-only agent run on
  // the triage's step, only for risky tasks (class D+ by default, or a task in an accepted zone, none by default); its
  // notes go into the mission. Block can stop a start (an "ask" becomes an owner question), so it is off. Advisory is the
  // default: D+ is rare, it is where a wrong plan costs most, and advisory never stops work.
  // Full only in lite (friction review 22.11): the review runs on the intake triage's step (lib/queueTriage.js, off in
  // lite) and lite has no D+, so the rows would do nothing there.
  row('planReview.mode', 'review', 'choice', 'Plan review before a risky task',
    'Before a risky task starts, the triage step also checks the plan against the code: data model and migrations, ' +
    'public interfaces, irreversible steps, file boundaries, assumptions the code contradicts (file:line or no note). ' +
    'Advisory: the notes go into the mission and the task starts. Block: a point for you becomes a question before the ' +
    'start. Off: no plan review.', {
      choices: ['block', 'advisory', 'off'],
      choiceLabels: { block: 'Wait for the review', advisory: 'Advice only, never waits', off: 'Off' },
      fullWhy: WHY_PLAN_REVIEW,
    }),
  row('planReview.classes', 'review', 'list', 'Plan review for classes',
    'The task classes that get the plan review (default D+). A task in an accepted sensitive zone (catalog kind zone) ' +
    'gets it whatever its class.', { fullWhy: WHY_PLAN_REVIEW }),
  // mission.riskFirst (DR-2) is always on since SETTINGS-CUT-B2 (RETIRED_SETTINGS).
  // mission.toolCatalog (tc1, the "Tools here" block) is always on since SETTINGS-CUT-B2 (RETIRED_SETTINGS).
  // PS-1..4 (planChecks.missionPaths, .emptyOwnership, .sizeNotSet, .ownerQuestionCount) are always on since
  // SETTINGS-CUT-B2 (RETIRED_SETTINGS).
  // Friction: none. Read from the diff receive already has (no tokens, at most two git show calls per manifest), one
  // SIGNALS line and rows in Decided for you, which are not counted in the Decisions tab; it never stops a merge. On by
  // default: a new package or a migration nobody asked about is what the owner most needs to see. A display and a log
  // row only, so off weakens no guard (the merge guard on dependency files and migrations has its own rows).
  row('decisionSignals.enabled', 'review', 'onoff', 'Spot choices at receive',
    'Receive reads the diff for a new package, a migration or schema file, deleted files and choices with no ' +
    'Assumptions, and marks each one not asked when no owner question names it. One line, a time log row and an entry ' +
    'in Decided for you. Never a stop. Off: none of it.'),
  // decisionSignals.deleteMin (3) and .bigDiffLines (300) are fixed since SETTINGS-CUT-B2 (RETIRED_SETTINGS).
  // ADV-REVIEW-1. Friction: one or two long agent runs per everyCommits commits and one wake-up with the list; never a
  // stop, no track slot. Off by default: it costs tokens, and codex and antigravity send code to another provider.
  row('adversarialReview.enabled', 'review', 'onoff', 'External review by itself',
    'Every few commits one or two agents that did not build the work read what is new on the base branch with fresh eyes. You get a ' +
    'short verdict and one list of what is wrong, checked against the code. It costs one or two agent runs each time. Never a stop. ' +
    '`ravenseat xreview now` starts one by hand, also when this is off.'),
  row('adversarialReview.everyCommits', 'review', 'integer', 'Commits between external reviews',
    'How many new commits on the base branch, merges included, start a review: 1 to 500. A lower number costs more agent runs.', { range: [1, 500] }),
  row('adversarialReview.agents', 'review', 'list', 'Agents for the external review',
    'One or two of claude, codex, antigravity, opencode, grok and an agent of your own. The last three are only used when you name them, have no sandbox (they can reach .env files and privatePaths too) and are told to change nothing; opencode sends the code to the provider of its model, grok to xAI and your own to the company it uses. With none chosen it is one of another provider than the one that built the code, and turning the review on says which. With codex the code is sent to OpenAI, with antigravity to Google; ' +
    'claude stays with the provider of this session when it leads the queue, else the code is sent to Anthropic. Files under privatePaths are left out of the package and secrets are ' +
    'masked, but the codex read-only sandbox can also read other files on this machine, .env files and privatePaths too. ' +
    'antigravity runs with full access and is told to change nothing: an instruction, not a block. `adversarial` in clientRoutes comes before this list.'),
  // The two below stand under More on the board: the three above are what to know first.
  // ADV-TRIGGERS-1. Friction: one or two agent runs per start and one wake-up with the list. Empty by default: it costs tokens.
  row('adversarialReview.starts', 'review', 'list', 'Other starts of an external review',
    'What else starts one, each on its own and also when the count of commits is off: push (the commits to push), plan (a ' +
    'plan whose text changed), investigation (the report of a class U task) and dplus (a delivered class D+ task). One at ' +
    'a time: a start that comes while a review runs waits for it. Empty: none.'),
  // ADV-VERIFY-1. Friction: one more read-only agent run per review with findings, before the same one wake-up. propose
  // by default: a task never starts before the owner's yes.
  row('adversarialReview.confirmed', 'review', 'choice', 'Confirmed findings of an external review',
    'One more read-only agent checks every finding against the code first. propose: each one it confirms and would build is a ' +
    'proposed task, and one yes takes the list. auto: it is approved at once, but one that needs a choice of design, architecture ' +
    'or security, or names a protected path, still waits for you. `findings` in clientRoutes says which client checks.', {
      choices: ['propose', 'auto'],
      weakens: (v, std) => v === 'auto' && std !== 'auto',
      protects: 'Tasks, and the tokens they use, that start without your approval.',
      whyNot: 'Auto approves every finding the helper confirms, on the word of one agent; each task runs an agent and changes code without asking.',
      changes: 'Confirmed findings are approved by the queue itself. Doctor will report it.',
    }),
  row('proposals.autoAccept.enabled', 'limits', 'onoff', 'Auto-accept proposals',
    'A proposal from an agent that fits the rules is approved by the queue itself, logged and can be undone.', {
      ...QUEUE,
      weakens: onWeakens,
      protects: 'Tasks proposed by agents that start without you seeing them first.',
      whyNot: 'An agent can propose work you would not choose, and each accepted task runs an agent and uses tokens.',
      changes: 'Proposals that fit the rules are approved without you (never D or D+). Doctor will report it.',
    }),
  row('proposals.autoAccept.classes', 'limits', 'list', 'Auto-accept classes',
    'The classes auto-accept may approve (never D or D+).', QUEUE),
  row('proposals.autoAccept.maxEstimateMin', 'limits', 'integer', 'Auto-accept size limit (minutes)',
    'Proposals estimated above this are left for you.', QUEUE),
  row('proposals.autoAccept.maxValue', 'limits', 'integer', 'Auto-accept value limit',
    'Proposals valued above this are left for you. Empty = no limit.', QUEUE),
  row('architectureRules', 'review', 'list', 'Architecture rules',
    'Short rules written into every mission and cloud mission, in the project\'s own words.'),
  row('attempts.reservationTtlMin', 'review', 'integer', 'Reservation expires after (minutes)',
    'A reservation with no start for this long counts as expired, and the next start takes a new attempt.'),

  // ---- 11. Scope and catalog ----
  // What a delivery adds beside its task (the scope notes) and the project catalog of design choices. Split out of Review
  // and agents by the owner decision of 2026-11-17 (H2, L1: catalog.planLinks came from Plans); the keys stayed.
  // The reuse and scope facts at receive (lib/scopeNotes.js). The reuse, new folder (depth 2) and second library notes
  // are always on since SETTINGS-CUT-B2 (scopeNotes.reuse, .newFolders, .dependencies and .folderDepth in
  // RETIRED_SETTINGS): each is one NOTE line, costs no tokens and stops nothing. The drift count stays a row.
  row('scopeNotes.drift', 'scope', 'onoff', 'Count changed files outside the task',
    'How many changed files lie outside the task\'s files and reads, and in which folders; a task with no files named ' +
    'gets the number of folders it touches. One NOTE line, it stops nothing. On in full mode. Off in lite, where a ' +
    'task names no files, so every changed file would count as outside it.', { defaultByMode: { lite: false, full: true } }),
  row('scopeNotes.ignoreNames', 'scope', 'list', 'Names a helper note skips',
    'More names the helper note never reports (main, run, setup and a few others are skipped already).'),
  // The opt-in scope drift guards (bolk B7, V6 and V7). Off by default: V6 costs a reviewer run, V7 may make a track
  // stop and ask when owned_files was a rough guess. Full mode only: a lite task names no files, so nothing drifts.
  // Off is the default, so it is no weakening.
  row('scopeNotes.driftGap', 'scope', 'onoff', 'Gap review on large drift',
    'At receive, the gap reviewer is added when at least scopeNotes.driftGapFiles changed files, and over ' +
    'scopeNotes.driftGapShare percent of them, lie outside the task\'s files and reads. One reason line; costs one ' +
    'reviewer run when it fires.', { fullWhy: 'a lite task names no files, so there is no drift to measure' }),
  row('scopeNotes.driftGapFiles', 'scope', 'integer', 'Gap review: files outside',
    'How many changed files must lie outside the task\'s files before the gap reviewer is added (1 to 100, default 4).',
    { fullWhy: 'a lite task names no files, so there is no drift to measure' }),
  row('scopeNotes.driftGapShare', 'scope', 'integer', 'Gap review: share outside (%)',
    'The share of the changed files outside the task\'s files that must be passed (1 to 99, default 40).',
    { fullWhy: 'a lite task names no files, so there is no drift to measure' }),
  row('scopeNotes.driftWarn', 'scope', 'onoff', 'Write warning for drift',
    'While a track writes a file outside its files and reads, it gets one note per file (never a denial) saying it ' +
    'need not stop for it, and to name the file in its report.', { fullWhy: 'a lite task names no files, so there is no drift to measure' }),
  // The project catalog (lib/catalog.js, docs/queue/catalog/): the doctor row, the plan link warning, the excerpt in the
  // mission and the review package (1500 tokens), the stack facts, the dependency rows and the gate proposal after 3
  // tasks are always on since SETTINGS-CUT-B2 (catalog.doctor, .planLinks, .missionExcerpt, .reviewExcerpt,
  // .excerptTokens, .stackFacts, .depsExcerpt and .gateAfter in RETIRED_SETTINGS). Each only states a fact and does
  // nothing without the folder.
  // The generated index (lib/catalogIndex.js, bolk B5). Off by default: the plan's opt-in list (it builds and stores a
  // file in the data folder, and its worth grows with the project). It stops nothing either way, and off weakens no
  // guard: `catalog find` still works on request.
  row('catalog.index', 'scope', 'onoff', 'Code index for the catalog excerpt',
    'Builds an index of the code\'s exports (JS/TS) at receive and for each mission, cached by file sha in the data ' +
    'folder. The excerpt then gets the helpers tagged `@shared` in the task\'s folders, and the review package the new ' +
    'names that are close to an existing export (V1b). `ravenseat catalog find` works without it.'),
  // The check rules of the design choices (lib/catalogChecks.js, bolk B6). checks is on: a rule exists only when the
  // owner writes one, and a hit is one line at receive. Off weakens: an accepted choice's rule is then not checked.
  // checkStop is off: it is the one part that can stop work. It is the group's Basic row since SETTINGS-CUT-B2-REST
  // retired scopeNotes.reuse (the old Basic row); as a guard row it is covered by settingsAdvise's GUARD reason.
  row('catalog.checks', 'scope', 'onoff', 'Check rules of the design choices',
    'Receive tries the `check:` rule of each design choice on the delivery\'s added lines in the choice\'s paths. An ' +
    'accepted choice gives a CATALOG line, a proposed one a NOTE. It stops nothing unless catalog.checkStop is on.', {
      ...BASIC,
      weakens: offWeakens,
      protects: 'A delivery that breaks a design choice the owner accepted, where the rule says so line by line.',
      whyNot: 'The rule is the owner\'s own, written narrow with examples; without the check only the reviewer can see it.',
      changes: 'The rules are not tried at receive or merge, and no gate is proposed from them. Doctor will report it.',
    }),
  row('catalog.checkStop', 'scope', 'onoff', 'Stop the merge on a rule in mode stop',
    'A rule with `mode: stop` of a choice the owner accepted stops the merge when an added line breaks it ' +
    '(`merge --allow-catalog` overrides, logged). Off by default: the rule is then a warning.',
    { protects: 'A merged line that breaks a catalog rule you accepted with mode stop.' }),
  // The way into the catalog (roadmap 0z Z-A, plans/decision-keeper-vurdering-2026-11-17.md). Friction: none at the
  // default; explicit writes a draft only when the owner asks (resolve --keep, the board's button), and a draft is only
  // proposed, never accepted. suggest adds a hint on questions that read like a lasting rule, which can be noise, so it is
  // not the default. off makes resolve --keep, the button and catalog propose refuse. No guard reads it: no weakening.
  row('catalog.captureAnswers', 'scope', 'choice', 'Owner answers into the catalog',
    'explicit: `resolve --keep` and "Keep as design choice" in Decisions turn your answer into a proposed design choice ' +
    'that you accept yourself. suggest: also marks the questions that read like a lasting rule. off: never, and ' +
    '`catalog propose` refuses too.', { choices: ['off', 'explicit', 'suggest'] }),
  // "Not building" (roadmap 0f, lib/notBuilding.js) is always on since SETTINGS-CUT-B2 (notBuilding.match in
  // RETIRED_SETTINGS): one INFO line at add, receive and plan capture, and a doctor row for a passed revisit date.
]);

module.exports = { ROWS };
