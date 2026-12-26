// =============================================================
// settings/permissions.js: the rows of Permission prompts (the master switch and the six rule groups).
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. A new row goes into the area file of its category, inside the section of that category,
// with its "Friction:" comment, as row(key, category, type, title, explanation, options) from ./rowKit.js; its default
// goes into lib/queueConfig.js STANDARD and its table row into plugin/docs/queue.md. A `requires` goes into
// ./requires.js. The row's place in this list is its place on the board and in `ravenseat settings`.
//
// Why (PERM-3, plans/orchestrator-permissions-2026-12-07.md section 8): Ravenseat is to keep a small set of allow and
// ask rules in the owner's .claude/settings.local.json so queue work does not prompt for every step. The owner's
// requirement: every allowance has an off switch in the CLI and on the board, so no rule exists only in a settings file
// the owner never sees. Stored per person in queue.json (owner answer Q1, 07.12: settings.local.json is personal).
// Rows only: nothing reads them yet; the rule generator (PERM-4), the managed write (PERM-5) and the sync on `settings
// set` (PERM-6) do. A switch changes the rules only after the owner ran `ravenseat setup --settings` once.
//
// Used by: lib/settingsRegistry.js.
// Tested in: lib/__tests__/settingsRegistry.test.ts (coverage, complete rows, the PERM-3 block).
// =============================================================
'use strict';

const { row, BASIC, QUEUE, offWeakens } = require('./rowKit.js');

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 7b. Permission prompts ('permissions'), shown right after Command and secret guards ----
  // Friction: removes prompts, adds none. Off is the one-click undo: every rule Ravenseat wrote goes, the owner's own
  // rules stay. Nothing is written before the owner runs setup, so on by default costs nothing.
  row('permissions.enabled', 'permissions', 'onoff', 'Permission rules from Ravenseat',
    'Ravenseat keeps a small set of allow and ask rules in your .claude/settings.local.json so queue work runs without a ' +
      'prompt for every step. Off: Ravenseat removes every rule it wrote and adds none; your own rules stay.',
    { ...BASIC, ...QUEUE }),
  // Friction: removes the prompt on queue commands that mostly only read. Some also have a form that writes local queue
  // data (the text names examples); the owner overrides among them still ask through the guard.
  row('permissions.queueRead', 'permissions', 'onoff', 'Reading queue commands without a prompt',
    'Queue commands that read (show, info, state, since, stats, cost, doctor, checks, decide list) run without a prompt. ' +
      'Some can also write, for example plan, pulse-check --hold and push-check.',
    QUEUE),
  // Friction: removes the prompt on local queue changes; they are logged and `undo` exists, and every override still
  // asks through the guard.
  row('permissions.queueWork', 'permissions', 'onoff', 'Local queue work without a prompt',
    'Queue commands that change only the local queue (add, edit, fill, start, receive, merge, triage, gates, test, ' +
      'question, resolve, handover and similar) run without a prompt. Overrides such as --force, --allow-* and --by owner ' +
      'still ask you.',
    QUEUE),
  // Friction: removes the prompt on local, reversible git steps; the risky forms stay asked by the checkpoints group.
  row('permissions.gitLocal', 'permissions', 'onoff', 'Local git steps without a prompt',
    'Local git steps run without a prompt: git add, git commit, git worktree add and prune, git fetch, git branch for a ' +
      'new branch. Push, reset --hard, clean, branch -D and worktree remove still ask.',
    QUEUE),
  // Friction: removes the prompt on file access in queue folders outside the project; file access only, no settings
  // are loaded from them, and nothing is written while no such folder exists.
  row('permissions.folders', 'permissions', 'onoff', 'Queue folders as working folders',
    'Queue worktrees and the data folder that lie outside the project become working folders (file access only, no ' +
      "settings are loaded from them), so reading and editing a track's files does not ask.",
    QUEUE),
  // Friction: adds asks, but only on the must-confirm steps that the guards already stop or ask about; defense in depth
  // that holds even with the plugin turned off. Off is a weakened guard.
  row('permissions.checkpoints', 'permissions', 'onoff', 'Ask rules for the must-confirm steps',
    'Ask rules for the steps that must have your yes: force push, publishing to GitHub, deleting branches and worktrees, ' +
      'reset --hard, clean, installing packages, stopping other programs. They hold even if the plugin is turned off.',
    {
      ...QUEUE,
      weakens: offWeakens,
      protects: 'A force push, a GitHub publish, a deletion or an install running without your yes.',
      whyNot: 'These steps are hard to undo, and the ask rules hold even when a hook or the plugin does not run.',
      changes: 'Ravenseat writes no ask rules for these steps; only the guards still ask. Doctor will report it.',
    }),
  // Friction: off by default. The test commands run the project's own code and can be npx; `ravenseat test` and
  // `ravenseat gates` are covered by queue work, so this is rarely needed.
  row('permissions.tests', 'permissions', 'onoff', 'Test commands without a prompt',
    "The project's own test commands from queue.config.json (gates.quick and gates.full, as written) run without a " +
      'prompt when called directly. Prefer ravenseat test and ravenseat gates, which are covered by queue work.',
    QUEUE),
]);

module.exports = { ROWS };
