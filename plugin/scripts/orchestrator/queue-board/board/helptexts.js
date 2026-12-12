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
    tip: 'Statistics counts the last 14 days, unless a card names another window.',
    help: 'statistics',
  },
  'stat.efficiency.window': {
    tip: 'Efficiency counts the last 28 days, the same window as ravenseat cost, so the two agree.',
    help: 'statistics',
  },
});
