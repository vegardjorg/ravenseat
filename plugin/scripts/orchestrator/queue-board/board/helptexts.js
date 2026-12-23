// =============================================================
// helptexts.js: HELP_TEXTS, the board's registry of short help texts (TIP-1), shown by tips.js as a hover/focus tip
// (data-tip-id) or in a "?" toggletip (toggletip(id)).
//
// One of the board's classic scripts in queue-board/board/ (see docs/board.md); it loads right after core.js and before
// tips.js. The keys are `<room>.<thing>` ('stat.window', 'stat.efficiency.window'), so other screens and the onboarding
// course can walk one room (`Object.keys(HELP_TEXTS).filter((k) => k.startsWith('stat.'))`), find the element with
// `[data-tip-id="…"]` and show the same text.
//
// An entry:
//   tip   (required) plain text, no HTML, at most about 200 characters (longer help goes in `more`).
//   more  (optional) { text, settings: ['limits.dailyBudget', …] }: shown only in the toggletip, with a button per
//         setting (settingButton in statistics.js).
//   help  (optional) a section id of the help panel (menus.js HELP): the toggletip gets "More in the help".
// Data-driven text (a server `help` string, a per-day value) goes in `data-tip` directly, not here.
// Append-only: each track adds its block at the END, so merges stay trivial.
// =============================================================
'use strict';

const HELP_TEXTS = Object.freeze({
  // ---- TIP-1: the Statistics windows (the review's defaults Q1 and Q2) ----
  'stat.window': {
    tip: 'Statistics counts the window picked here (7, 14 or 28 days; 14 by default), unless a card shows its own window as a chip.',
    help: 'statistics',
  },
  'stat.efficiency.window': {
    tip: 'Efficiency counts the last 28 days, the same window as ravenseat cost, so the two agree.',
    help: 'statistics',
  },
  // ---- ST-A: the "?" on each Statistics chart (statistics.js graph(): definition, what to do, the settings) ----
  'stat.chart.costDays': {
    tip: 'Cost per day in dollars: the list price of the tokens (API equivalent), not the invoice. Night is the night-run window.',
    more: {
      text: 'Set or lower the daily quota; a large night share is work the night run can take.',
      settings: ['limits.dailyBudget', 'limits.nightRun'],
    },
  },
  'stat.chart.costPerMergedDay': {
    tip: "Each day's cost (orchestrator included) / the tasks merged that day, at the tokens' list price (API equivalent), not the invoice. Cost and no merge: 'no merge'.",
    more: {
      text: 'A rising line means each merged task costs more: look for fix rounds, large tasks or work that never merged.',
    },
  },
  'stat.chart.costPhases': {
    tip: "Each class's measured cost split in build, review and fix rounds. A task gets its phase cost when ravenseat set marks it done.",
    more: {
      text: 'Over a quarter in fix rounds: the tasks are too large or the done command is unclear; split D tasks.',
    },
  },
  'stat.chart.tokens': {
    tip: 'Cost per token kind per day. Cache write is context sent again after a pause or a new agent; a cache expiry is a pause longer than the cache lasts.',
    more: {
      text: 'Cache write over 30 % of the cost: the context is written again. Smaller tasks or fewer pauses (on a check slot or on you) help.',
      settings: ['gateQueue.slots'],
    },
  },
  'stat.chart.context': {
    tip: "Each dot is one track's context at its end. The cap is autoCompactWindow (settings.json) or the 300k default; near is over 80 % of it.",
    more: { text: 'More than 1 in 5 near the cap: make the tasks smaller.' },
  },
  'stat.chart.dialogNights': {
    tip: 'Minutes a permission dialog waited inside the night window, per night, from the time log. An alert is a notification sent while it waited.',
    more: {
      text: 'Many minutes most nights: the night stops on a dialog; let more run without asking, or get alerted sooner.',
      settings: ['limits.nightWindow'],
    },
  },
  'stat.chart.queue': {
    tip: 'Tasks finished per day, stacked by class, and the tasks added per day as a line.',
    more: {
      text: 'More added than finished for weeks: fewer new tasks, or more tracks if the machine has room.',
      settings: ['limits.maxConcurrent'],
    },
  },
  'stat.chart.taskTime': {
    tip: 'Median per class. Work is start to delivered; review and merge is delivered to done. The line is the estimate; 1.00 × is as estimated.',
    more: { text: 'Far from the estimate line: calibrate the class weights with ravenseat calibrate.' },
  },
  'stat.chart.machine': {
    tip: 'Fills and starts the load guard delayed (limited) or stopped per day because free memory was low.',
    more: {
      text: 'Often limited or stopped: fewer tracks at a time, or close other programs to free memory.',
      settings: ['limits.maxConcurrent'],
    },
  },
  'stat.chart.gateWait': {
    tip: 'How long a check run waited for a free check slot, per day. Typical is the middle wait (p50); slow is the slowest 1 in 20 (p95).',
    more: { text: 'The slow wait longer than a typical check: more check slots, if the machine has the memory.', settings: ['gateQueue.slots'] },
  },
  'stat.chart.concurrency': {
    tip: 'The typical check time by the number of tracks running when the check started. Under 5 runs it says too few.',
    more: { text: 'The check time more than doubles from 2 to 4 tracks: lower the most at a time.', settings: ['limits.maxConcurrent'] },
  },
  // ---- UX-3: one "?" toggletip in the header of every board page (the TIP-1 rollout) ----
  'board.columns': {
    tip: 'Cards move left to right: In queue, In progress, Review and Built. Ready now can start at once; Next up is what the queue starts in the next free slot.',
    more: { text: 'A card is one task. Its letter is the risk class: K Small, D Medium, D+ Heavy, U Investigation. The badges on a card say what it waits on or what is special about it; the legend in the help lists each one.' },
    help: 'work',
  },
  'panel.task': {
    tip: 'The task panel: the actions first, then the mission the agent works from, and the technical facts under Details. Esc closes it.',
    more: { text: 'To ask how a finished task was done, write /ravenseat:ask <task id> <question> in the chat. It answers from what was stored, and says unknown when that is not enough.' },
    help: 'panel',
  },
  'decide.page': {
    tip: 'What waits on you: owner questions, QA, proposals and stuck work, one card each. Number keys pick a choice, Enter takes the recommendation.',
    help: 'waiting',
  },
  'plans.page': {
    tip: 'The plan register: area, project and plan entry in the list, the details on the right. The copy buttons give the start line for /plans.',
    help: 'plans',
  },
  'checks.page': {
    tip: 'What your project has for checking its code (CI, gates, scripts, hooks), read from your files. Nothing here was run, so it shows what is set up.',
    more: { text: 'Suggestions become tasks made for your stack.' },
    help: 'checks',
  },
  'timeline.page': {
    tip: 'What ran, what runs now, and the queue played forward. Bars are rough; a step shows its typical finish and a safe estimate (85 %).',
    help: 'timeline',
  },
  'graph.page': {
    tip: 'Each circle is a task and each ? square an owner question. Arrows point from what must finish first to what waits. Select a task to light up its chain.',
    more: { text: 'A B badge marks a task in the batch queue: it is packed into one track with others.' },
  },
  // ---- ST-B: the price note in the Statistics header ----
  'stat.price': {
    tip: 'Every $ here is the API list price of the measured tokens, not what your plan bills. On Pro or Max the quota is the real limit.',
    help: 'statistics',
  },
  // ---- ST-C: the "?" on the figure cards of the Statistics sub-tabs (each figure's own definition is its tip) ----
  'stat.card.models': {
    tip: 'The measured cost per model over the window. A model without its own price is priced as the named one.',
    more: { text: 'A large share on the strongest model for small tasks: a lighter model for those roles saves cost.' },
  },
  // ---- ST-INSIGHT-ROLES: the Roles & models card and the 1 h cache line ----
  'stat.roles.card': {
    tip: 'Agents per role, or tasks per model or effort, with cost and fix rate in the window. Fix rate is fix rounds per task: 40 % is 4 rounds in 10 tasks.',
    more: {
      text: 'A cheaper model or effort with a much higher fix rate can cost more than it saves. Under 5 shows too few.',
    },
  },
  'stat.roles.cache1h': {
    tip: 'With a 1 hour cache, subagents pay 2x the input price per write, against 1.25x for 5 min. It pays off only when reads come after a gap of more than 5 min.',
    more: { text: 'The verdict: under 10 % of reads after 5 min, the 5 min cache is likely cheaper; 10 % or more, the 1h cache pays off.' },
  },
  'stat.roles.thinking': {
    tip: "Thinking share of output: the part of each role's output tokens spent thinking, not on text or tool calls. An estimate.",
    more: { text: 'A role that mostly thinks may do as well at a lower effort; check its fix rate in Roles and models first.' },
  },
  // ---- ST-INSIGHT-HEALTH: the health signals (tokens per turn, CI after push, check load, slow guards, compactions) ----
  'stat.health.turnCheck': {
    tip: 'Median output and thinking tokens per turn per agent type, the last hours against the days before. Over 2x warns: often a model or Claude Code update.',
    more: { text: 'The same jump for several agent types at once points outside the work. ravenseat cost shows the same check.' },
  },
  'stat.health.ci': {
    tip: 'Green CI runs over green and red ones after a push, from the CI watch. No run, a time-out and an infrastructure failure are counted apart.',
    more: { text: 'Green local checks but red CI: the local gates miss something CI checks; compare the two.' },
  },
  'stat.health.load': {
    tip: 'Latest green check time against its best. Calm is the median on a machine with enough free memory. Calm over 1.5x: the check got slower.',
    more: { text: 'High now but low calm: the machine was busy. High calm: look at what made the check slower. Not measured: under 3 calm runs.' },
  },
  'stat.health.flakyFiles': {
    tip: 'Test files that went green on a file rerun while the run stayed red, the 5 seen most often in the window.',
    more: { text: 'A file that shows up often: fix its timing or shared state before it hides a real red.' },
  },
  'stat.health.slowGuards': {
    tip: 'Guard runs that took 5 s or more (the hook limit is 30 s). A slow guard holds up every tool call it checks.',
    more: { text: 'Many slow runs: the machine is loaded, or a guard reads too much; ravenseat doctor lists them too.' },
  },
  'stat.health.compactions': {
    tip: 'Context compactions in the window: tracks and main sessions apart, the orchestrator among the main sessions. Each loses detail and writes the cache again.',
    more: { text: 'Many main-session compactions: shorter sessions or a smaller brief keep the context.' },
  },
  'stat.health.unlinked': {
    tip: 'Agent cost whose label names no queue task, split by why: no agent type, no task id in the mission, or a label that is no task.',
    more: { text: 'Give every agent a task id in its mission, so its cost lands on the task.' },
  },
  // ---- STATS-THINKING-BOX-1: the Thinking share card, and the track class labels' meaning (one map for every chart) ----
  'stat.thinking.card': {
    tip: "The part of each role's output tokens spent thinking, an estimate. The dashed line is a suggested cap per model: opus 50 %, sonnet 40 %, haiku 30 %, else 50 %.",
    more: {
      text: 'The caps are a starting point, not measured. A role over its cap may do as well at a lower effort or a lighter model; check its fix rate in Roles and models after a try.',
      settings: ['models'],
    },
  },
  // The key of D+ is stat.class.Dp (a key has no "+"); statistics.js classTip maps the label to its key.
  'stat.class.K': { tip: 'K: a code track, the usual size (about 90 to 120 min).' },
  'stat.class.D': { tip: 'D: a database, contract or access change (about 40 min), with extra review.' },
  'stat.class.Dp': { tip: 'D+: a high-risk D change (25 to 30 min), with a security review.' },
  'stat.class.U': { tip: 'U: an investigation, no code (about 60 min).' },
  // ---- STATS-QA-UI-1: the question cards of Quality and autonomy (one "?" per card), and their terms and headers ----
  'stat.qa.land': {
    tip: 'Whether merged work holds: fix rounds, defects found after merge, a red main branch and CI after a push. A rate over fewer than 5 tasks says too few.',
    more: { text: 'Many fix rounds or defects after merge: smaller tasks and a clearer done command help most.' },
  },
  'stat.qa.missed': {
    tip: 'Why merged tasks were not right first time. A task can count under more than one reason; a reason with no task is left out.',
  },
  'stat.qa.runs': {
    tip: 'How long work runs with no action from you, and what gets fixed without you. The usual bottleneck is By hand first: tasks someone had started by hand before the automatic step.',
    more: {
      text: 'Often by hand first: the step may be safe to leave to the queue. Often failed: ravenseat autonomy has the reasons. Many edits: write the mission sharper before the start.',
    },
  },
  'stat.qa.stops': {
    tip: 'Per question category: how often your answer was the recommendation, and the median time from asked to answered.',
    more: { text: 'A category you nearly always follow is a candidate for more autonomy. Approve, QA and bulk answers do not count.' },
  },
  'stat.qa.followed': { tip: 'Answers that were the recommendation, of all answers in the category. Under 5 answers shows too few.' },
  'stat.qa.canRun': {
    tip: 'Yes: you followed the recommendation 90 % of the time or more, over at least 5 answers. Security, legal, database, delete and uncategorized questions are kept manual.',
  },
  'stat.qa.keptManual': {
    tip: 'A wrong answer here is hard to undo, or the question has no category, so it stays with you however often you follow the recommendation.',
  },
  'stat.qa.briefs': {
    tip: 'Over the last 28 days, by the briefs the mission had at start. Before briefs: started before briefs were recorded. Fewer than about 15 tasks in a set is a signal, not proof.',
  },
  // ---- STATS-QA-UI-2: the review and the checks cards of Quality and autonomy ----
  'stat.qa.review': {
    tip: 'Where high and medium findings were caught, and what each reviewer led to. Early catches are the cheap ones; a fix round counts for a reviewer only when it is linked to it.',
    more: {
      text: 'Many only review caught: a check could learn that class. A reviewer with no fix yet may guard a rare fault: read some of its findings before you change the helpers.',
      settings: ['helpers'],
    },
  },
  'stat.qa.checks': {
    tip: 'Per check command, the slowest first: runs, red and flaky ones, the typical and the slow time (1 in 20). Under 5 runs a time says too few.',
    more: {
      text: 'Flaky: fix the files named under the table. Silent: verify with a red-case test (a change that must turn it red) that it still catches its fault.',
      settings: ['gates.quick', 'gates.full'],
    },
  },
  'stat.qa.perCatch': { tip: 'The run time of the command in the window / the times it went red. A dash: no red run, or no measured time.' },
  'stat.qa.verdict': {
    tip: 'Silent, or verify red-case test: no red or flaky run in 50 or more runs. It may guard a rare fault, so test that it can go red. Flaky: red and green on the same code.',
  },
  // ---- MODEL-BOARD-SIMPLE-1: the Models card in Settings ----
  'settings.models': {
    tip: 'Which model new tasks of each type start with, and how much effort (thinking) they use. A task with its own model or effort keeps it. Reviewers are not changed here.',
    more: {
      text: 'An effort can start another agent, and that agent can have another model: a choice lists both before you save it. What a choice saves is not measured beforehand. After a try, compare the fix rate in Statistics, Roles and models: many more fix rounds can cost more than a lighter model saves.',
    },
  },
  // ---- BOARD-CLOUD-INTRO-1: the "?" of the intro line in the Cloud tab ----
  'cloud.page': {
    tip: 'A copied command, run in the project folder, starts a cloud session: it sees only what is pushed to the base branch and gives each task its own branch.',
    more: {
      text: "ravenseat cloud collect fetches a finished branch and runs the checks here, then you review and merge it like any track. It counts against your plan's usage limits; the cost in dollars is not measured.",
    },
  },
});
