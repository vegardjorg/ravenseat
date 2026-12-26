// =============================================================
// settings/stuck.js: the rows of the stuck sweep (JAM-9, lib/stuckSweep.js), shown under Machine load next to the
// silent and no-agent limits.
//
// Part of the settings registry (SPLIT-1): lib/settingsRegistry.js puts the area files together, in the order of
// AREAS there, into SETTINGS. Each row's default is lib/stuckSweep.js (DEFAULTS, and on for every switch) and goes into
// lib/queueConfig.js STANDARD as `stuck: { ... }` (the WIRE lines of JAM-9); the rows read the same keys.
//
// Why (owner 07.12): every automatic action of the sweep is switchable, in the CLI and on the board. A switch that is off
// leaves the line (what is stuck and the command that fixes it) and only stops the fix the sweep would take by itself;
// a row that only reports is hidden when its switch is off.
//
// Used by: lib/settingsRegistry.js (AREAS, after settings/project.js). Tested in: lib/__tests__/stuckSweep.test.ts
// (every state has a row, the defaults match lib/stuckSweep.js).
// =============================================================
'use strict';

const { row } = require('./rowKit.js');

/** The rows of this area, in the order they are shown. */
const ROWS = Object.freeze([
  // ---- 3b. The stuck sweep ('load'), after the silent and no-agent limits ----
  // Friction: each fix runs once per stuck instance and is a time-log row (stuck-fixed); a second find asks. Off: the
  // line stays, the fix is the orchestrator's.
  row('stuck.delivered', 'load', 'onoff', 'Stuck sweep: receive a waiting delivery',
    'A track-result.md with a RESULT line, or a task handed in with ravenseat deliver, that nobody received for ' +
      'stuck.receiveAfterMin minutes: the sweep starts ravenseat receive for it in the background, once. With no commits ' +
      'on the branch it only gives the line. Off: only the line.'),
  // Friction: one full gate run in the gate queue, once per base tip; it never makes a fix round.
  row('stuck.unverified', 'load', 'onoff', 'Stuck sweep: rerun a base gate that ran out of time',
    'The base gate stopped only by its time budget (unverified): the pulse reruns the full gate once with no budget, in ' +
      'the gate queue. Never a fix round. Off: only the line.'),
  // Friction: one CI watch per red tip (the gh CLI); it only clears a red the CI watch set itself.
  row('stuck.ciGreen', 'load', 'onoff', 'Stuck sweep: clear a CI red that is green again',
    'A red base set by the CI watch: the sweep runs the watch again for that commit, and a green rerun clears the red. ' +
      'Off: only the line.'),
  // Friction: a label on the base fix task, logged in its remarks; the hard stops (budget, night, memory) still apply.
  row('stuck.fixFirst', 'load', 'onoff', 'Stuck sweep: base fix task first',
    'The base is red and its fix task waits behind the run slots: the sweep labels it unblock, so it takes the next ' +
      'slot. Off: only the line.'),
  // Friction: one resume (a new round for the agent to start) per silence, only with a scratchpad; the second time asks.
  row('stuck.silent', 'load', 'onoff', 'Stuck sweep: resume a silent track once',
    'A track silent past limits.silentMin with no gate run of its own: the pulse runs resume --reason context once, ' +
      'then asks. A track waiting for a gate slot is not silent. Off: only the line.'),
  row('stuck.partialGates', 'load', 'onoff', 'Stuck sweep: delivery unfinished only because its gates never ran',
    'A PARTIAL delivery whose only gap is gates that never ran (a full gate queue): a line with the receive command, ' +
      'which runs the gates. Off: no line.'),
  row('stuck.staleReview', 'load', 'onoff', 'Stuck sweep: old reviews',
    'A task in review for stuck.reviewDays days: a line for the board and the morning decide list. Off: no line.'),
  row('stuck.lostWaiter', 'load', 'onoff', 'Stuck sweep: killed background wait',
    'The background ravenseat wait stopped without ending (its heartbeat stopped and its process is gone): one line, ' +
      'so it is started again. Off: no line.'),
  row('stuck.stuckRun', 'load', 'onoff', 'Stuck sweep: runs without output',
    'A gate, receive or merge run in the background with no new output for stuck.runQuietMin minutes: a line with the ' +
      'command that shows it. Also a gate slot holder alive with no progress. Off: no line.'),
  row('stuck.pickedLong', 'load', 'onoff', 'Stuck sweep: picked for too long',
    'A task picked by another session for stuck.pickedHours hours (its owned files block other tasks): a line with the ' +
      'way back. Off: no line.'),
  // Friction: a dependency rewritten only when the replacement is unambiguous (the diagnose rule); logged in remarks.
  row('stuck.cancelledDep', 'load', 'onoff', 'Stuck sweep: move a dependency off a cancelled task',
    'A waiting task depends on a cancelled task that was merged into exactly one other: the sweep moves the dependency ' +
      'to that task. Several candidates: only the line. Off: only the line.'),
  row('stuck.pulseStale', 'load', 'onoff', 'Stuck sweep: watchdog on the pulse',
    'A rescue loop or an away loop was started, and its last tick, or the last full sweep that succeeded, is older than ' +
      'twice stuck.pulseEveryMin (or twice the interval of the rescue loop): the board says the pulse has stopped. Off: no line.'),
  row('stuck.receiveAfterMin', 'load', 'integer', 'Stuck sweep: receive after (minutes)',
    'Minutes a delivery may wait before the sweep receives it (15 by default).'),
  row('stuck.reviewDays', 'load', 'integer', 'Stuck sweep: review old after (days)',
    'Days in review before the sweep flags the task (3 by default).'),
  row('stuck.runQuietMin', 'load', 'integer', 'Stuck sweep: run quiet after (minutes)',
    'Minutes without new output before a background run is reported (15 by default).'),
  row('stuck.pickedHours', 'load', 'integer', 'Stuck sweep: picked too long after (hours)',
    'Hours a task may stay picked before the sweep reports it (24 by default).'),
  // Friction: the throttle of the piggyback run: one small file write and the cheap detectors at most this often.
  row('stuck.everyMin', 'load', 'integer', 'Stuck sweep: piggyback at most every (minutes)',
    'How often other ravenseat commands and the hooks may run the sweep\'s cheap checks (5 by default; 0 = every time).'),
  row('stuck.pulseEveryMin', 'load', 'integer', 'Stuck sweep: pulse interval (minutes)',
    'The interval of the recurring pulse; twice this without a full sweep and the pulse counts as stopped (30 by default).'),
  row('stuck.onceDays', 'load', 'integer', 'Stuck sweep: remember a fix for (days)',
    'How long the sweep remembers that it fixed an instance, so it never fixes the same one twice (7 by default).'),
  // REVIEW-PILE (11.12): pulse-check was blind to the review column; tasks sat there for a day.
  row('stuck.reviewIdleMin', 'load', 'integer', 'Pulse: review task untouched after (minutes)',
    'Minutes a task may sit in review untouched before pulse-check lists it as RESUME, STUCK or IDLE (60 by default; 0 = off).'),
]);

module.exports = { ROWS };
