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
  'stat.chart.costPhases': {
    tip: "Each class's measured cost split in build, review and fix rounds. A task gets its phase cost when ravenseat set marks it done.",
    more: {
      text: 'Over a quarter in fix rounds: the tasks are too large or the done command is unclear; split D tasks.',
    },
  },
  'stat.chart.tokens': {
    tip: 'Cost per token kind per day. Cache read is cheap; cache write is context sent again after a pause or a new agent.',
    more: {
      text: 'Cache write over 30 % of the cost: the context is written again. Smaller tasks or fewer pauses help.',
    },
  },
  'stat.chart.cacheExpiry': {
    tip: 'Cache expiries per day. A pause longer than the cache lifetime writes the whole context again, at the cache write price.',
    more: { text: 'Many expiries: agents wait, on a gate slot or on an answer from you.', settings: ['gateQueue.slots'] },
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
    tip: 'How long a gate run waited for a free gate slot, per day. p50 is the typical wait; p95 is the slowest 1 in 20.',
    more: { text: 'Wait p95 longer than the gate itself: more gate slots, if the machine has the memory.', settings: ['gateQueue.slots'] },
  },
  'stat.chart.concurrency': {
    tip: 'The typical (p50) gate time by the number of tracks running when the gate started (from the queue: started to delivered).',
    more: { text: 'The gate time more than doubles from 2 to 4 tracks: lower the most at a time.', settings: ['limits.maxConcurrent'] },
  },
  // ---- UX-3: one "?" toggletip in the header of every board page (the TIP-1 rollout) ----
  'board.columns': {
    tip: 'Cards move left to right: In queue, In progress, Review and Built. Ready now can start at once; Next up is what the queue starts in the next free slot.',
    help: 'work',
  },
  'board.card': {
    tip: 'A card is one task. Its letter is the risk class: K Small, D Medium, D+ Heavy, U Investigation.',
    more: { text: 'The badges on a card say what it waits on or what is special about it; the legend in the help lists each one.' },
    help: 'legend',
  },
  'panel.task': {
    tip: 'The task panel: the actions first, then the mission the agent works from, and the technical facts under Details. Esc closes it.',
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
});
