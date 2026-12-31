// =============================================================
// settings/project.js: the rows of Project and git, Limits and cost, and Machine load (sections 1 to 3).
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

const { row, BASIC, QUEUE, offWeakens, onWeakens, rankWeakens, WHY_ONE_TYPE, WHY_ONE_DOMAIN } = require('./rowKit.js');

// ---- advise(facts, { now, config }) for `ravenseat settings advise` (ST-1, lib/settingsAdvise.js) ----
// Each gives { suggest, because } or null (no opinion). The facts are read by settingsAdvise.readFacts: memGb, cores,
// platform, gateSec { quick, full } (medians from the time log), migrationsDir, ciHosts, branches, packs, dailyUsd,
// and the live load: freeMemGb, cpuBusyPct, otherProcesses.
const known = (n) => Number.isFinite(n) && n > 0;

/** The fixed estimate from RAM and CPU (lib/machineAdvice.js), as `ravenseat machine` gives it. */
function adviseMaxConcurrent(f, { config } = {}) {
  if (!known(f.memGb) || !known(f.cores)) return null;
  const MA = require('../machineAdvice.js'); // lazily: the registry loads before anything else
  const gateQueue = config?.gateQueue?.enabled !== false;
  const n = MA.suggestedTracks({ memGb: f.memGb, cores: f.cores, gateQueue });
  return {
    suggest: n,
    because: `this machine has ${MA.machineText(f)}, and ${MA.CAPACITY_WORDS} is ${n} track(s)` +
      (gateQueue ? '' : ' with the gate queue off (checks run side by side)'),
  };
}

/** Off until the time log shows at least 3 days of usage; then 1.5 times the highest day, in whole USD. */
function adviseDailyBudget(f, { now } = {}) {
  const days = (f.dailyUsd ?? []).filter(known);
  if (now != null || days.length < 3) return null;
  const top = Math.max(...days);
  const n = Math.ceil(top * 1.5);
  return {
    suggest: n,
    because: `the highest of the last ${days.length} days with usage was ${top.toFixed(2)} USD; a quota at 1.5 times ` +
      'that stops a runaway day and lets a normal one through',
  };
}

/** With migrations, two at once: they share the one database their probes run against. */
function adviseMaxDb(f, { config } = {}) {
  if (!config?.migrations?.folder && !f.migrationsDir) return null;
  return {
    suggest: 2,
    because: 'the project has migrations, and migration tracks run their probes against the same database; ' +
      'two at once keep it busy without them waiting on each other',
  };
}

/** Off on macOS (the cache counts as used); elsewhere the share that keeps about 3 GB free, from 10 to 25 %. */
function adviseMinFreeMemory(f) {
  if (f.platform === 'darwin')
    return { suggest: null, because: 'macOS counts the file cache as used memory, so a free memory limit stops starts on a machine that has room' };
  if (!known(f.memGb)) return null;
  const pct = Math.min(25, Math.max(10, Math.ceil(300 / f.memGb)));
  return {
    suggest: pct,
    because: `${pct} % of ${f.memGb} GB keeps about ${((pct * f.memGb) / 100).toFixed(1)} GB free for the system, the ` +
      'margin the machine estimate leaves',
  };
}

/** On for an ordinary machine or heavy gates; no opinion on a large machine whose gates are light. */
function adviseGateQueue(f, { config } = {}) {
  const heavy = config?.gateQueue?.heavyAfterSec ?? 120;
  const slowest = Math.max(...[f.gateSec?.quick, f.gateSec?.full].filter(known), 0);
  const large = f.cores >= 16 && f.memGb >= 64;
  if (slowest < heavy && large) return null;
  return {
    suggest: true,
    because: slowest >= heavy
      ? `your gate runs take a median of ${Math.round(slowest)} s, heavy by gateQueue.heavyAfterSec (${heavy} s); side by ` +
        'side they slow each other into timeouts and false reds'
      : 'on a machine under 16 cores and 64 GB, heavy test runs side by side slow each other into timeouts and false reds',
  };
}

// What one heavy gate run takes (lib/machineAdvice.js HEAVY_GB and MARGIN_GB for memory; a test run with workers keeps
// about four cores busy), for the gate slot advice below.
const SLOT_GB = 2;
const SLOT_MARGIN_GB = 3;
const SLOT_CORES = 4;

/**
 * gateQueue.slots from the load measured now (TUNE-OFFER, owner 10.12: from free RAM, CPU and recent gate times, and
 * what else was running; never a flat rule from the core count): the heavy gates that fit in the free memory (less a
 * margin) and the idle cores, at least 1. No opinion without a live reading, with the gate queue off, or when the
 * recent gates are all lighter than gateQueue.heavyAfterSec (no gate then waits for a slot).
 */
function adviseGateSlots(f, { config } = {}) {
  if (config?.gateQueue?.enabled === false) return null;
  if (!known(f.cores) || !known(f.memGb) || !Number.isFinite(f.freeMemGb) || !Number.isFinite(f.cpuBusyPct)) return null;
  const heavy = config?.gateQueue?.heavyAfterSec ?? 120;
  const times = [f.gateSec?.quick, f.gateSec?.full].filter(known);
  const slowest = times.length ? Math.max(...times) : null;
  if (slowest != null && slowest < heavy) return null;
  const byMem = Math.floor((f.freeMemGb - SLOT_MARGIN_GB) / SLOT_GB);
  const idleCores = f.cores * (1 - Math.min(100, Math.max(0, f.cpuBusyPct)) / 100);
  const byCpu = Math.floor(idleCores / SLOT_CORES);
  const n = Math.max(1, Math.min(byMem, byCpu));
  const others = (f.otherProcesses ?? []).filter((p) => p?.name).map((p) => `${p.name} ${p.gb} GB`);
  return {
    suggest: n,
    because:
      `measured now, ${f.freeMemGb} of ${f.memGb} GB is free and the CPU is ${f.cpuBusyPct} % busy` +
      (others.length ? ` (also running: ${others.join(', ')})` : '') +
      `; a heavy gate takes about ${SLOT_GB} GB and ${SLOT_CORES} cores, so ${n} fit side by side` +
      (slowest != null ? `, and your gates take a median of ${Math.round(slowest)} s` : ', with no gate times in the time log yet') +
      '; a reading of one moment, so run the fit check again when the machine is quieter or busier',
  };
}

const PRODUCTION_NAMES = Object.freeze(['production', 'prod', 'release', 'live']);
const DEV_BASES = Object.freeze(['dev', 'develop', 'development']);

/** A branch named like the live one, when none is set: production, prod, release, live, or main beside a dev base. */
function adviseProductionBranch(f, { now, config } = {}) {
  if (now) return null;
  const base = config?.baseBranch || 'main';
  const names = new Set((f.branches ?? []).map((b) => String(b).replace(/^[^/]+\//, '')));
  const hit =
    PRODUCTION_NAMES.find((b) => names.has(b) && b !== base) ??
    (DEV_BASES.includes(base) ? ['main', 'master'].find((b) => names.has(b)) : undefined);
  if (!hit) return null;
  return {
    suggest: hit,
    because: `the branch ${hit} exists beside the base branch ${base}, which is how the branch that goes live is ` +
      'usually named; set, doctor can warn when work goes straight to it',
  };
}

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 1. Project and git ----
  // Owner decision 2026-11-12: switching a full project to lite is a confirmed weakening (lite softens gitSurface and
  // dependencyFiles, lib/queueConfig.js resolveOwn). A new project's first lite (`ravenseat init`) is not a switch and
  // never asks (cli/tasks.mjs cmdInit). The lite state itself is named by doctor's lite INFO line, not as a weakened
  // guard (lib/settingsView.js SWITCH_ONLY), so a new user is not told on day one that a guard is weakened.
  row('mode', 'project', 'choice', 'Mode',
    'Lite runs the core loop with one task type; full adds classes, focus, the batch queue and deeper review. ' +
    'Switch with `ravenseat mode lite|full`.', {
      ...BASIC,
      choices: ['full', 'lite'],
      choiceLabels: { full: 'Full: classes, focus and the batch queue', lite: 'Lite: the core loop with one task type' },
      weakens: rankWeakens(['full', 'lite']),
      protects: 'A changed git hook or git setting and a changed dependency file going through with only a warning.',
      whyNot: 'Lite softens gitSurface and dependencyFiles from stop to warn, unless queue.config.json sets them, so a hook ' +
        'or a new library a track added no longer stops receive and merge.',
      changes: 'gitSurface and dependencyFiles warn instead of stop (unless the file sets them), and the full task format ' +
        'is put away. Doctor will report what lite softens.',
    }),
  row('projectName', 'project', 'text', 'Project name', 'The name used in missions, agent messages and on the board.'),
  row('baseBranch', 'project', 'text', 'Base branch',
    'The integration branch: every track is merged here, and this is what is pushed in batches.',
    { ...BASIC, edit: 'read' }),
  row('remote', 'project', 'text', 'Remote', 'The remote used for push and for cloud sessions.'),
  row('branchPrefix', 'project', 'text', 'Branch prefix', 'Queue tasks run on branches named <prefix><task id>.'),
  row('productionBranch', 'project', 'text', 'Production branch',
    'The branch that goes live. Doctor warns when it is the same as the base branch. Empty = unknown.',
    { ...BASIC, advise: adviseProductionBranch }),
  row('sharedLinks', 'project', 'list', 'Shared folders',
    'Folders linked into each agent worktree instead of being installed again (node_modules by default).'),
  row('excludeBranches', 'project', 'list', 'Branches outside the queue',
    'Branches never counted as queue branches, in addition to the base branch.'),
  ...require('../worktreeSetup.js').PENDING_ROWS, // ECO-3: worktree.copyFiles (the row lives with its code)
  // Friction: a task that owns a file uncommitted in the main tree is skipped by next and fill and refused by start
  // (cli/run.mjs; only --force). On by default: another session is working in that file. Not a guard (no weakens): it
  // protects unsaved work in the main tree, which the merge would meet as a conflict, not a security risk.
  row('start.uncommittedCheck', 'project', 'onoff', 'Hold back tasks on uncommitted files',
    'A task that owns a file with uncommitted changes in the main tree is skipped by next and fill, and start refuses ' +
    'it (start --force goes past it). Off: git status is not read for this, and such a task starts like any other.', {
      protects: 'A track building on a file another session in the main tree is still changing.',
    }),
  row('identity.allow', 'project', 'list', 'Accepted test-like identities',
    'Git addresses the identity guard accepts although they look like a test identity. A missing identity is refused.'),
  row('dataFolder', 'project', 'text', 'Data folder',
    'Where the queue, the plan register and the logs live, relative to the project root (gitignored).', { edit: 'file' }),
  row('timeLog', 'project', 'text', 'Time log', 'The file the time hook writes usage per agent to.', { edit: 'file' }),
  row('largeFileMb', 'project', 'number', 'Large file limit (MB)', 'Doctor warns about tracked files larger than this.'),
  row('sessionLog.warnMb', 'project', 'number', 'Session log warning (MB)',
    'When the orchestrator session\'s own log grows past this size, one line a day says what that costs ' +
    '(the file: disk space and reading time; what each compaction carries over: tokens on every turn) and what a new session clears. 200 by default; 0 = off.'),
  // Tidy (lib/tidy.js, cli/tidy.mjs, roadmap 1b). afterMerge deletes by itself after a merge, and a delete cannot be
  // undone even when the branch is merged (an ignored file, a local note, a build left in the folder is gone), so it is
  // off and the owner turns it on. minAgeHours keeps a fresh worktree with no commits
  // yet, which looks merged, from being deleted. The doctor row is fixed since SETTINGS-CUT-B.
  row('tidy.afterMerge', 'project', 'onoff', 'Tidy after merge',
    'After a merge, the task\'s worktrees anywhere on disk (not only .claude/worktrees) are removed by the tidy rules: ' +
    'merged, clean, not locked, links first, then the folder, git worktree prune, git branch -d. Off by default, ' +
    'because a delete cannot be undone, even when the branch is merged.'),
  row('tidy.minAgeHours', 'project', 'number', 'Tidy minimum age (hours)',
    'ravenseat tidy leaves a worktree changed more recently than this, since a new worktree with no commits yet looks ' +
    'merged. 0 = no minimum.'),
  // GitHub issues (GH-1, GH-2: cli/issues.mjs, lib/issueLink.js). labelMap: none while empty (every import is a plan in
  // the Inbox); a map only changes where an import lands, and an imported task is still proposed and never
  // auto-accepted, so it cannot start work. Empty by default, the owner fills it. The Refs trailer is always on.
  row('issues.labelMap', 'project', 'object', 'Issue label map',
    'Routes `ravenseat issues import` by label, for example { "ready-for-agent": "task", "bug": "K" }, or to one of your own task types. Empty = off: ' +
    'every import is a plan in the Inbox. An imported task is always proposed, never accepted for you.'),
  // Friction (TYPE-DATA-1): none. Empty by default; a fault in a type is one line and its tasks run as their class.
  row('taskTypes', 'project', 'object', 'Task types',
    'Your own task types, each on top of a class: { "payments": { "base": "D+", "label": "Payments" } }. A task names one ' +
    'in its field type, or gets the first whose `match` fits when it is added. `ravenseat types` lists them. Make and change them in Settings > Task types on the board. Empty = only K, U, D and D+.'),
  // Friction (GH-3): none while off. On, two commands after a push (the preview, then --post) and one y/N, with the
  // approval dialog in a Claude Code session. Off by default: it posts on GitHub under your login, often in public, and a
  // post stays. Not a weakening: it opens no guard, it adds an outbound write behind the outbound guard (lib/ghOutbound.js).
  row('issues.onPush', 'project', 'choice', 'Issues after a push',
    'What `ravenseat issues report --post` does to the issues your pushed tasks link to: off, comment (task, title, ' +
    'merge commit, checks) or close (the same comment, then close). Always a preview first and your yes; a secret blocks it.', {
      choices: ['off', 'comment', 'close'],
      protects: 'Posts on GitHub, often public and permanent, that you did not see first.',
    }),
  row('repos', 'project', 'object', 'Other repos', 'Short names for other repos\' folders, relative to this repo\'s root, e.g. { "repo-b": "../repo-b" }. A task may then list repo-b:T-012 in depends_on and waits until that task is done in repo-b\'s queue, which is only read. Empty = off.'),

  // ---- 2. Limits and cost ----
  row('limits.maxConcurrent', 'limits', 'integer', 'Concurrent tracks',
    'How many agents the queue runs at once. Picked tasks do not count.', { ...BASIC, ...QUEUE, advise: adviseMaxConcurrent }),
  row('limits.dailyBudget', 'limits', 'text', 'Daily quota (USD)',
    'When today\'s usage (API equivalent) reaches the quota, no new tasks start. "off" = no quota.',
    { ...BASIC, ...QUEUE, advise: adviseDailyBudget }),
  row('limits.nightRun', 'limits', 'onoff', 'Night run',
    'Off: no new tasks start in the night window. What is running runs to completion.', {
      ...BASIC,
      ...QUEUE,
      // SU-1 item 8: words on the two values, never inverted: on and off keep their meaning and their stored value.
      choiceLabels: { on: 'On: new tasks also start at night', off: 'Off: pause new tasks in the night window' },
    }),
  row('limits.nightWindow', 'limits', 'text', 'Night window (local time)',
    'The hours the night pause applies, like "23-06" (from 23:00 to 06:00).', { ...BASIC, ...QUEUE }),
  row('limits.maxDPlus', 'limits', 'integer', 'Concurrent D+ tracks',
    'The heaviest tracks (D+, two reviewers each). At most as many as concurrent tracks.',
    { ...QUEUE, fullWhy: WHY_ONE_TYPE }),
  row('limits.maxPerDomain', 'limits', 'integer', 'Tracks per domain',
    'At most this many tracks at once in the same domain.', { ...QUEUE, fullWhy: WHY_ONE_DOMAIN }),
  row('limits.maxDb', 'limits', 'integer', 'Tracks with migrations',
    'Tracks with migrations at once, the load on the database. Only shown with migrations.folder set.',
    { ...QUEUE, advise: adviseMaxDb }),
  // JAM-3b: the review WIP limit (JAM-3, maxReviewFor). Not set: the queue's maxConcurrent; "off": no limit.
  row('limits.maxReview', 'limits', 'integer', 'Review column (WIP limit)',
    'At most this many tracks in review or delivered at once; when it is full, only fix and unblock tasks start. ' +
    'Default: the concurrent tracks. "off" = no limit.', QUEUE),
  // SLOT-FREE-1 (owner 12.12): review work being received or merged holds a run slot; review work that waits is set aside.
  row('limits.reviewTakesSlot', 'limits', 'onoff', 'Review holds a run slot',
    'On: a review task being received, reviewed, merged or in a fix round holds a run slot until it is merged; one that ' +
    'waits (owner, base conflict, red gate, idle past spinMin) is set aside and holds none. Off: no review task holds one.', QUEUE),
  row('usageLimit.pause', 'limits', 'onoff', 'Pause at the usage limit',
    'At the subscription\'s usage limit, no new tracks or fix rounds start until the reset time.', {
      weakens: offWeakens,
      protects: 'Tracks and fix rounds that start into a usage limit and stop half done.',
      whyNot: 'A track cut off by the limit leaves a worktree with partial work that has to be picked up by hand.',
      changes: 'New tracks and fix rounds start even after the limit is hit. Doctor will report it.',
    }),
  row('usageLimit.scope', 'limits', 'choice', 'Usage limit pause covers',
    'queue (default): any usage limit the queue sees pauses every new start. account: a limit hit by a track that ' +
    'tracks.launch started on a named account pauses only that account (the launcher gets it as paused_accounts and ' +
    'starts the work elsewhere or later); a limit of the orchestrator session itself still pauses the queue. To never pause, turn ' +
    'usageLimit.pause off.', { choices: ['queue', 'account'] }),
  row('capacity.resetDay', 'limits', 'integer', 'Weekly quota reset day',
    'The day the weekly quota resets, 0-6 with 0 = Sunday. Empty = the reset from Claude\'s own reading (the status line); without one the day is unknown.'),
  row('capacity.resetClock', 'limits', 'text', 'Weekly quota reset time', 'The time the weekly quota resets, "HH:MM".'),
  row('capacity.timeZone', 'limits', 'text', 'Weekly quota time zone',
    'The IANA time zone of the reset, like "Europe/Berlin". Empty = the machine\'s own.'),
  row('capacity.planName', 'limits', 'text', 'Subscription name', 'The subscription name used in the capacity text.'),
  row('capacity.providerCommand', 'limits', 'list', 'External capacity provider command',
    'Optional argv list (string[], no shell string) returning ravenseat.capacity.v1 JSON to cap fill slots. Strictly fail-open.', { edit: 'file' }),
  row('capacity.providerTimeoutSec', 'limits', 'integer', 'Capacity provider timeout (seconds)',
    'Per-call time limit for capacity.providerCommand (1 to 30 seconds, default 10).'),
  row('capacity.acknowledgeMultiAccountTerms', 'limits', 'onoff', 'Acknowledge external multi-account terms warning',
    'Acknowledges the provider terms-of-service warning shown in doctor when tracks.launch or capacity.providerCommand is configured.'),
  row('events.onEventCommand', 'limits', 'list', 'External event stream command',
    'Optional argv list (string[], no shell string) invoked asynchronously and non-blocking with ravenseat.event.v1 NDJSON on stdin.', { edit: 'file' }),
  row('events.filter', 'limits', 'list', 'Event stream filter',
    'Event names forwarded to events.onEventCommand. Empty list forwards every event.', { edit: 'file' }),
  row('events.timeoutSec', 'limits', 'integer', 'Event stream timeout (seconds)',
    'Per-invocation time limit for events.onEventCommand (1 to 30 seconds, default 5).'),
  row('models', 'limits', 'object', 'Model per agent',
    'Agent name to model (opus, sonnet, haiku, fable). Empty = the model in each agent\'s own file.'),
  row('prices', 'limits', 'object', 'Price list',
    'List prices per model for the cost measurement, in USD per million tokens. Empty = the built-in table.'),
  row('cost.contextThresholdK', 'limits', 'integer', 'Context threshold (thousand tokens)',
    'In ravenseat cost, the share of cost from turns whose context is above this many thousand tokens. A measurement only.'),
  // ---- swb: the context and end guards' off switches (owner request 02.12) ----
  // Friction: one extra turn for a track that stops with no commit and no RESULT line, once per agent. On by default
  // (today's behavior): an empty delivery otherwise costs a whole new agent.
  row('trackEnd.gate', 'limits', 'onoff', 'Send back a track that ends with nothing',
    'A track that stops with no own commit and no RESULT, PARTIAL or REFUSE line is sent back once to finish. Off: it ' +
    'stops as it is and the orchestrator sees the empty delivery.',
    { protects: 'A track that loses the thread after a compaction and stops with nothing delivered.' }),
  // Friction: PARTIAL ends a track early and costs a resume round. On by default at 280k (today's behavior): a track far
  // past its window costs much more per turn than a fresh one. TRACK_CONTEXT_WARNING (tokens) wins over the setting.
  row('trackContext.partialK', 'limits', 'integer', 'Tell a track to hand in its work at (thousand tokens)',
    'A track is told to deliver PARTIAL at its second compaction or at this context size. 0 = off (no PARTIAL message; ' +
    'the first compaction reminder stays). The TRACK_CONTEXT_WARNING variable wins.',
    { protects: 'A track that keeps going far past its context window, where every turn costs much more.' }),
  // Off by default (owner 13.12, CTX-SOFT-1): one reminder costs a turn; suggested on values 150 and 80.
  row('trackContext.softK', 'limits', 'integer', 'Soft checkpoint for a track at (thousand tokens)',
    'A track gets ONE reminder to commit what works and wrap up or hand over at this context size. 0 = off (default); ' +
    'suggested 150. The TRACK_SOFT_CONTEXT variable (tokens) wins.',
    { protects: 'A long track that drifts into the slow, expensive context tail without a handover.' }),
  row('trackContext.softTurns', 'limits', 'integer', 'Soft checkpoint for a track after (model turns)',
    'The same soft checkpoint after this many model turns, whichever comes first; once, never after PARTIAL. ' +
    '0 = off (default); suggested 80. The TRACK_SOFT_TURNS variable wins.',
    { protects: 'A long track that drifts into the slow, expensive context tail without a handover.' }),
  // Friction: the block stops the owner's message (a "continue:" prefix sends it anyway). On by default at 550k (today's
  // behavior): each turn there costs about three times one after a compaction. CONTEXT_STOP_ORCHESTRATOR wins.
  row('contextGuard.stopOrchestratorK', 'limits', 'integer', 'Orchestrator stop (thousand tokens)',
    'The orchestrator\'s messages are blocked from this context size until the session is compacted ("continue:" sends ' +
    'one anyway). 0 = off. The CONTEXT_STOP_ORCHESTRATOR variable wins.',
    { protects: 'An orchestrator session that keeps going far past compaction, where every turn costs about three times as much.' }),
  // Friction: start, fill and next refuse (exit 6) until the owner compacts. On by default at 350k (today's behavior):
  // new tracks started that late report into the most expensive turns. CONTEXT_WIND_DOWN wins over the setting.
  row('contextGuard.windDownK', 'limits', 'integer', 'Orchestrator wind-down (thousand tokens)',
    'From this context size the orchestrator starts no new tasks (start, fill and next refuse with exit 6) until the ' +
    'session is compacted. 0 = off, and a wind-down set earlier no longer refuses. The CONTEXT_WIND_DOWN variable wins.',
    { protects: 'New tracks started from an orchestrator session so large that every turn costs about three times as much.' }),

  // ---- 3. Machine load ----
  row('limits.minFreeMemoryPct', 'load', 'integer', 'Minimum free memory (%), this queue',
    'No new starts while free memory is below this share. Overrides loadGuard.minFreeMemoryPct for this queue.', QUEUE),
  // Finding #40: the all-slots line could not be seen or set with `ravenseat limit`. Friction: none, the default is
  // unchanged (empty here = the project's loadGuard.allSlotsFreeMemoryPct, 40 by default, off on macOS).
  row('limits.allSlotsFreeMemoryPct', 'load', 'integer', 'Free memory for all slots (%), this queue',
    'At or above this much free memory every slot is open. Overrides loadGuard.allSlotsFreeMemoryPct for this queue; ' +
    'set it with ravenseat limit allSlotsFreeMemoryPct <percent|off>.', QUEUE),
  row('loadGuard.minFreeMemoryPct', 'load', 'integer', 'Minimum free memory (%), project default',
    'The project default for the hard load limit. Empty = off (the default on macOS, which counts the cache as used).',
    { advise: adviseMinFreeMemory }),
  // IN-14 (finding #51): the guard stopped everything at 8 % free on a Windows machine with no track running. Friction:
  // none added, it only lets one track through; default 5 (why: lib/logic/guards.js idleFloorFor).
  row('loadGuard.idleFloorFreeMemoryPct', 'load', 'integer', 'Free memory floor with no track running (%)',
    'With no track running, one track may start even below the minimum free memory, unless free memory is below this ' +
    'floor. Empty = no exception: the minimum stops also when nothing runs.'),
  // FEEDBACK #67: the guard said memory was low but not what used it. Friction: one process listing (tasklist or ps,
  // 3 s limit) only when a LOAD line is printed, and one or two short lines; default on, as it only reads, stops
  // nothing and costs no tokens beyond those lines. A failed listing gives no list.
  row('loadGuard.topProcesses', 'load', 'onoff', 'Name what uses the memory',
    'Under a LOAD line (and a red gate run\'s LOAD line), the top 5 processes by memory now: name, MB and pid. It never ' +
    'stops or closes anything. Off = no list and no process listing.'),
  // FR-22: on 06.12 the disk hit 0 GB, commits failed and vitest crashed with ENOSPC. Friction: one statfs call per
  // measurement; under the floor next, fill and start hold new tracks until space is freed. Default 5.
  row('loadGuard.minFreeDiskGb', 'load', 'integer', 'Minimum free disk (GB)',
    'No new tracks start while the drive that holds the worktrees has less free disk than this; the line says how much ' +
    'is free and to run ravenseat tidy --execute. A disk that cannot be read never holds. 0 or empty = off.',
    { protects: 'Tracks and gates that start on a nearly full disk and die half-way with failed commits.' }),
  row('loadGuard.adaptive', 'load', 'onoff', 'Load-aware slots',
    'Above the hard limit, the number of parallel slots follows the load instead of always being the maximum.'),
  row('loadGuard.minSlots', 'load', 'integer', 'Slots at the load limit',
    'The number of slots kept open at the hard limit.'),
  row('loadGuard.allSlotsFreeMemoryPct', 'load', 'integer', 'Free memory for all slots (%), project default',
    'At or above this much free memory every slot is open; between it and the hard limit the slots scale down.'),
  row('loadGuard.allSlotsCpuPct', 'load', 'integer', 'CPU for all slots (%)',
    'With minSlotsCpuPct also set, CPU load scales the slots too. Empty = CPU is not measured.'),
  row('loadGuard.minSlotsCpuPct', 'load', 'integer', 'CPU at the load limit (%)',
    'The CPU load at which only the minimum slots stay open. Empty = CPU is not measured.'),
  row('gateQueue.enabled', 'load', 'onoff', 'Queue for heavy gates',
    'A heavy gate run waits for a slot shared by the whole machine, across worktrees and projects.',
    { advise: adviseGateQueue }),
  row('gateQueue.slots', 'load', 'integer', 'Heavy gate slots',
    'How many heavy gate runs the whole machine runs at once (1 by default), so parallel tracks do not slow each other ' +
    'down. Raise it when the machine has room.',
    { advise: adviseGateSlots }),
  row('gateQueue.heavyAfterSec', 'load', 'integer', 'Heavy after (seconds)',
    'A gate counts as heavy when the longest of its last 8 complete runs of the same kind took at least this long.'),
  row('gateQueue.agingMin', 'load', 'integer', 'Longest wait in the gate queue (minutes)',
    'Base runs go first in the gate queue. A run that has waited this long counts as a base run, so it is never starved.'),
  // Friction: none for a live run, it touches one file every 30 s; it only decides how soon a slot whose holder hung
  // (alive but stuck, or a pid reused) is taken over. 5 min by default (roadmap 0s V11): the old fixed 3 h kept the whole
  // machine waiting behind one stuck run, and 10 missed beats is far past any pause of a healthy process. A 6 h ceiling
  // always holds. 0 = no heartbeat (the 3 h rule of older versions).
  row('gateQueue.staleMin', 'load', 'integer', 'Slot stale after (minutes)',
    'A run holding a slot touches it every 30 s. A slot whose heartbeat has stopped this long is taken over by the next ' +
    'run, also when the holder\'s process still exists. 0 = no heartbeat, a slot is taken over after 3 hours.'),
  row('gateQueue.maxWaitMin', 'load', 'integer', 'Longest wait for a gate slot or the evidence lock (minutes)',
    'A gate run that waits this long for a slot or the evidence lock ends NOT COMPLETED (not green, not red) and names who ' +
    'held it. The wait does not count against the run\'s time budget. 0 = the budget, counted from the wait\'s start, ends the wait.'),
  row('gateQueue.stuckMin', 'load', 'integer', 'Gate holder stuck after (minutes)',
    'A run holding a gate slot with no output and no child CPU this long is shown as STUCK with its pid and command. ' +
    'Nothing is stopped automatically. 0 = never.'),
  // GQ-PRIO (FR-78: a base check after a merge waited 13+ min behind three aged track runs). Friction: merge-first can
  // make a track's own heavy run wait longer while merges, base gates and receives queue; it never stops a running one.
  // classes by default (the order as it was), so no project changes behaviour until it chooses a mode.
  row('gateQueue.priority', 'load', 'choice', 'Order in the gate queue',
    'Who takes the next free gate slot. classes: base runs, then receives, then track runs, and a run that waited ' +
    'agingMin counts as base. merge-first: merges, base gates and receives always go before track runs. fifo: first ' +
    'come, first served. In every mode the slot wait is reported apart and does not count against the run\'s time ' +
    'budget (it still ends at maxWaitMin, NOT COMPLETED, never red). A running gate is never stopped.', {
      choices: ['classes', 'merge-first', 'fifo'],
      choiceLabels: { classes: 'Classes with aging', 'merge-first': 'Merges and receives first', fifo: 'First come, first served' },
      protects: 'A merge or base check waiting behind several track test runs while every track waits for it.',
    }),
  // Friction: none for a short targeted run, it no longer waits behind quick or full gates (LH-T2 fast lane); a run in
  // the fast lane that runs past fastMaxMin is ended (exit 124) with a line saying to run it again in the normal line.
  row('gateQueue.fastSlots', 'load', 'integer', 'Fast lane slots',
    'Slots of their own for `ravenseat heavy` on a vitest run that names a few test files, so a short targeted run never ' +
    'waits behind quick or full gates. 0 = no fast lane (QUEUE_FAST_LANE=off does the same for one run).'),
  row('gateQueue.fastMaxFiles', 'load', 'integer', 'Fast lane: most test files',
    'A targeted vitest run naming at most this many test files gets the fast lane.'),
  row('gateQueue.fastMaxMin', 'load', 'integer', 'Fast lane: longest run (minutes)',
    'A run in the fast lane that runs longer than this is ended (exit 124) with a line saying to run it in the normal line.'),
  // Friction: warn adds one short note to the agent's context and stops nothing; deny stops an unwrapped test command in
  // a track until it is run as `ravenseat heavy -- <command>`, which can make a track wait for a slot. Warn by default
  // (roadmap 0s V10): the agent learns the wrapper without a hard stop, and deny is never the default. Tracks only; the
  // hook itself never waits.
  row('processGuard.heavyQueue', 'load', 'choice', 'Heavy commands in tracks',
    'A track agent running a test suite, vitest, playwright or a red team run without `ravenseat heavy --` in front: ' +
    'deny stops it with the wrapped command to use, warn lets it run with a note, off says nothing.', {
      choices: ['deny', 'warn', 'off'],
      choiceLabels: { deny: 'Deny: say to use ravenseat heavy', warn: 'Let it run with a note', off: 'Off: say nothing' },
      weakens: rankWeakens(['deny', 'warn', 'off']),
      protects: 'Parallel tracks running heavy test commands at once, which slows each into timeouts and false reds.',
      whyNot: 'Without the note an agent does not learn to take a machine queue slot for its test runs.',
      changes: 'Track agents get no note when they run a heavy command outside the machine queue.',
    }),
  row('gateTemp.enabled', 'load', 'onoff', 'Temp folder per gate run',
    'Each gate run gets its own temp folder, removed afterwards, so what the tests leave goes with it.'),
  // GATE-WD. In this group, not Gates, for the same reason: the Gates group is at its 25-row cap.
  row('gates.noProgressMin', 'load', 'integer', 'Gate no-progress limit (minutes)', 'A gate step with no output for this long is stopped as STALLED (not completed, not red), the gate slot is freed and the rest of the run is not started. 0 = off.'),
  // The process guard (lib/processGuard.js, roadmap 0s, owner 16.11).
  // Friction: none. One small file per running gate, done, base or wait run in the data folder, removed when it ends;
  // it never stops or slows a run. On: the sweep has nothing to read without it.
  row('processGuard.register', 'load', 'onoff', 'Register the processes Ravenseat starts',
    'Every gate command, done command, base gate and wait run writes one small file (pid, owner, start, max time) in ' +
    'the data folder\'s processes/ folder while it runs, and removes it when it ends. It stops nothing. Off: no file, ' +
    'so doctor and the pulse cannot name leftovers.'),
  // Friction: none, display only. A doctor row, a pulse line and a Checks card for leftovers; it removes register files
  // of dead pids. On: a leftover that holds memory and CPU for days is otherwise never seen (0o: 21 for two days).
  row('processGuard.sweep', 'load', 'onoff', 'Show leftover processes',
    'Doctor, the pulse check and the Checks tab name each registered process that outlived the process that started ' +
    'it or ran past its time budget, with its pid, owner, age and the command that ends it and what it started; long ' +
    'heavy runs without a track are shown too. It never touches a process Ravenseat did not start. Off: no row, line or card.'),
  // Friction: HIGH when on, it can end work: a run that looks over its time but would have finished. Off by default
  // (owner 16.11). Even on, a pid is ended only after its command line confirms it is a Ravenseat guard.
  row('processGuard.autoKill', 'load', 'onoff', 'Stop leftover processes by itself',
    'Doctor and the pulse check also end each leftover the sweep finds (the whole tree), after confirming from its ' +
    'command line that it is a Ravenseat guard; a pid it cannot confirm is only shown. Off by default: it can stop a ' +
    'run that would still have finished. The check is read only, but on Windows it takes a few seconds.'),
  // Friction: high on a saturated Windows machine. A BELOW_NORMAL run gets next to no CPU while normal-priority work
  // (track agents' own test runs, the owner's tools) fills every core, so gate, done and base runs reach their time
  // budget and go red: measured 23.11, the base gate tests timed out at 240 s lowered and passed at normal priority.
  // That can stop work, so it is off by default; on suits a machine with free cores, where it only slows the heavy runs.
  row('processGuard.lowerPriority', 'load', 'onoff', 'Lower priority for heavy runs',
    'Gate commands, done commands and the base gate run at BELOW_NORMAL priority (nice 10 on Linux and macOS), and ' +
    'what they start inherits it. Never IDLE. Dev servers, wait runs and the main session\'s own commands are not ' +
    'touched. Off by default: when other work fills every core, a lowered run gets almost no CPU and can run out of ' +
    'its time budget. Off: they run at normal priority.'),
  // Friction: none, a warning only: a doctor WARN row and a Checks card, never a stop. 2 by owner decision 16.11: a
  // track at twice its estimate is worth a look; earlier would warn on the normal spread of estimates.
  row('tracks.overtimeFactor', 'load', 'number', 'Overtime warning (x estimate)',
    'A running track that has run longer than this many times its estimate gets a WARN row in doctor and a card on ' +
    'the Checks tab. It is never stopped. 0 = off.'),
  row('tracks.launch', 'load', 'list', 'External track launcher command',
    'Optional argv list (string[], no shell string) that launches prepared tracks (local or cloud mode) with RAVENSEAT_LAUNCH_FILE and allowlisted env vars. Empty/null = in-chat agents.', { edit: 'file' }),
  row('tracks.launchTimeoutSec', 'load', 'integer', 'Track launcher timeout (seconds)',
    'Time limit for tracks.launch to accept a launch (1 to 300 seconds, default 60).'),
  row('tracks.launchEnvPass', 'load', 'list', 'Extra env vars passed to track launcher',
    'Opt-in list of environment variable names passed through to tracks.launch (e.g. provider API keys). Ravenseat cloud tokens, QUEUE_* and guard vars are always stripped.', { edit: 'file' }),
  row('tracks.launchRoles', 'load', 'list', 'Roles started by track launcher',
    'Roles tracks.launch may start: track (default), reviewer, triage.', { edit: 'file' }),
  row('tracks.launchPrepareWorktree', 'load', 'onoff', 'Prepare worktree before launching track',
    'On (default): create or reuse the task worktree before calling tracks.launch. Off: the launcher prepares its own checkout.'),
  row('clients.codex.autoLaunch', 'load', 'onoff', 'Launch Codex tasks in the background', 'Off (default): with Claude Code as the orchestrator, a task that names Codex waits for a hand run (ravenseat pick). One that names no client still starts with Codex when the Routing tab says so; ravenseat route build standard (and investigate) takes that back. On: fill starts a ready Codex task of any class itself, with full access to your machine; clients.codex.launch or tracks.launch is used instead when set. Claude tasks keep their Agent line. With Codex as the orchestrator, its own tasks start either way.'),
  row('clients.antigravity.autoLaunch', 'load', 'onoff', 'Launch Antigravity tasks in the background', 'Off (default): a task that names Antigravity waits for a hand run (ravenseat pick). One that names no client still starts with Antigravity when the Routing tab says so; ravenseat route build standard (and investigate) takes that back. On: fill starts a ready Antigravity task of any class itself, with full access to your machine; clients.antigravity.launch or tracks.launch is used instead when set.'),
  row('clients.opencode.autoLaunch', 'load', 'onoff', 'Launch OpenCode tasks in the background', 'Off (default): a task that names OpenCode waits for a hand run (ravenseat pick). One that names no client still starts with OpenCode when the Routing tab says so; ravenseat route build standard (and investigate) takes that back. On: fill starts a ready OpenCode task of any class itself, with full access to your machine; clients.opencode.launch or tracks.launch is used instead when set. Not yet tried with a real OpenCode.'),
  row('clients.grok.autoLaunch', 'load', 'onoff', 'Launch Grok tasks in the background', 'Off (default): a task that names Grok waits for a hand run (ravenseat pick). One that names no client still starts with Grok when the Routing tab says so; ravenseat route build standard (and investigate) takes that back. On: fill starts a ready Grok task of any class itself, with full access to your machine; clients.grok.launch or tracks.launch is used instead when set. Not yet tried with a real Grok.'),
  row('clients.codex.launch', 'load', 'list', 'Codex task launcher command',
    'Optional argv list (string[], no shell string) for Codex tasks only, used instead of tracks.launch when clients.codex.autoLaunch is on. Empty/null = tracks.launch.', { edit: 'file' }),
  row('clients.antigravity.launch', 'load', 'list', 'Antigravity task launcher command',
    'Optional argv list (string[], no shell string) for Antigravity tasks only, used instead of tracks.launch when clients.antigravity.autoLaunch is on. Empty/null = tracks.launch.', { edit: 'file' }),
  row('clients.opencode.launch', 'load', 'list', 'OpenCode task launcher command',
    'Optional argv list (string[], no shell string) for OpenCode tasks only, used instead of tracks.launch when clients.opencode.autoLaunch is on. Empty/null = tracks.launch.', { edit: 'file' }),
  row('clients.grok.launch', 'load', 'list', 'Grok task launcher command',
    'Optional argv list (string[], no shell string) for Grok tasks only, used instead of tracks.launch when clients.grok.autoLaunch is on. Empty/null = tracks.launch.', { edit: 'file' }),
  // AM-1 (owner decision 08.12): the user's plain on/off for the refusal of `run --once --auto-merge` while tracks.launch
  // is on or a plugin is picked for it (cli/runOnce.mjs autoMergeRefusal), and since PLUGIN-DECIDE-2 (owner decision
  // 23.12) for the hold of every task a launcher started in the pulse's automatic merges too (lib/trackLauncher.js
  // launcherHold). Friction while off (default): such a task is merged by hand after a look. On is a weakened guard
  // (onWeakens): launched tracks are merged exactly like in-chat tracks, no class limit and no extra condition.
  row('tracks.autoMerge', 'load', 'onoff', 'Auto-merge launched tracks',
    'Off (default): no automatic merge takes a task a launcher started (run --once --auto-merge, the pulse\'s auto batch ' +
    'and its merge of one), and run --once --auto-merge is refused while tracks.launch is on or a plugin is picked in ' +
    'pluginDecides.launch. You merge such a task with ravenseat merge. On: they merge ' +
    'launched tracks like in-chat ones. It gives up two things: launched tracks run without the agent guards, and ' +
    'nobody sees their code before it is on the base branch.', {
      weakens: onWeakens,
      protects: 'Code from a track that ran without the agent guards reaching the base branch before anyone looked at it.',
      whyNot: 'Launched tracks run without the agent guards, and nobody sees their code before it is on the base branch.',
      changes: 'run --once --auto-merge and the pulse\'s automatic merges take launched tracks like in-chat ones, with no class limit of their own. Doctor will report it.',
    }),
  row('limits.parallelThreshold', 'load', 'number', 'Low parallelism threshold',
    'The share of concurrent tracks below which fill, receive and pulse write a short queue diagnosis. 0 = off.', QUEUE),
  row('limits.silentMin', 'load', 'integer', 'Silent after (minutes)',
    'Minutes without a sign of life before a running track counts as silent. 0 = off.', QUEUE),
  // Friction: none, it never stops work: when a track turns SILENT, the command that noticed it (show, state, pulse)
  // writes one local file once per silence (the transcript tail, background jobs that never reported back, the
  // processes that name the worktree), redacted before writing and size-capped; any failure is skipped. The process
  // list costs a few seconds once per silence (about 4 s measured on a loaded Windows machine). On by default by the owner's decision of 16.11.2026 (roadmap 0y Y4,
  // plans/projectarchitect-vurdering-2026-11-16.md): the evidence is gone by the time someone looks.
  row('silentSnapshot.enabled', 'load', 'onoff', 'Evidence snapshot at SILENT',
    'When a running track turns SILENT, write one local file (in the queue\'s data folder, never pushed) with the tail ' +
    'of its transcript, background jobs that never reported back and the processes that name its worktree, with ' +
    'secrets, env values and URL credentials redacted first. The SILENT line says where it is. Off: nothing is written.'),
  row('silentSnapshot.keep', 'load', 'integer', 'Evidence snapshots kept',
    'How many SILENT snapshots to keep; the oldest beyond this are removed when a new one is written (20 by default).'),
  row('silentSnapshot.maxKB', 'load', 'integer', 'Evidence snapshot size (KB)',
    'The most one SILENT snapshot may hold; the oldest transcript rows are left out first (64 by default).'),
  row('limits.noAgentMin', 'load', 'integer', 'No agent after (minutes)',
    'Minutes before a track marked running, with no agent on its branch and no report, counts as NO AGENT. 0 = off.', QUEUE),
  // Friction: IN-16. When `resume` ends an attempt whose agent the queue showed is gone (the GONE line), it first commits
  // what that agent left uncommitted in its worktree as one WIP commit on the track's branch. That changes a branch, so it
  // is a setting; on by default, since without it the new agent starts without that work and it stays stranded in the old
  // worktree. Off: the attempt is still ended, the work stays where it is and resume names it.
  row('resume.saveUncommitted', 'project', 'onoff', 'Save a gone agent\'s uncommitted work on resume',
    'When resume ends an attempt whose agent is gone (the app closed), the files it left uncommitted in its worktree go ' +
    'on the branch as one WIP commit first. Off: they stay in the old worktree and resume names them.'),
  // Friction: none, it never stops work: a line in show and the pulse, and after an hour a Decisions card with the
  // same choices as SILENT. On by default (the owner's decision of 18.11.2026, roadmap 0æ N3): a track that burns
  // tokens without progress is the costliest quiet failure, and SILENT cannot see it.
  row('limits.spinMin', 'load', 'integer', 'Spinning after (minutes)',
    'Minutes a busy track may go without real work (only to-do lists, tool loading, sleeps or the same reads again, no ' +
    'write, command or commit) before it counts as SPINNING. Shown only; after an hour also a Decisions card. 0 = off.', QUEUE),
]);

module.exports = { ROWS };
